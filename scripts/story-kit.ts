// What the live evidence scripts share: journalled sends, decryption of the owner's own values, the demo
// controls and one full tick. Each step is sent once (deploy/lib/send.ts).
import { encodeFunctionData, parseAbi, type Abi, type Address, type Hex } from 'viem';

import type { Chain, Position, Step } from '../keeper/src/chain.ts';
import { freshReads } from '../keeper/src/fresh.ts';
import { tickPosition } from '../keeper/src/tick.ts';
import { artifact } from '../deploy/lib/artifacts.ts';
import { createSender, type SenderOptions } from '../deploy/lib/send.ts';
import type { Fhe } from '../deploy/lib/fhe.ts';
import { WRAPPER_ABI } from '../deploy/testnet-core.ts';

export interface KitContext extends Omit<SenderOptions, 'journal'> {
  journal: string;
  fhe: Fhe;
}

export interface Deployment {
  vault: Address;
  contracts: Record<
    'calendar' | 'priceSource' | 'stockWrapper' | 'moneyWrapper' | 'stockToken' | 'moneyToken',
    Address
  >;
}

export interface StoryStep {
  id: string;
  title: string;
  transactions: { call: string; hash: Hex; url: string; gasUsed: string }[];
  expected: Record<string, string>;
  observed: Record<string, string>;
  pass: boolean;
}

export const DEMO_ABI = parseAbi([
  'function setPriceOverride(uint256)',
  'function endScenario()',
  'function activeOverride() view returns (uint256 multiplierBps, uint64 expiry)',
  'function peek() view returns (uint64 priceCents, bool valid, bool confirmed, bool possiblyStale)',
  'function read() returns (uint64 priceCents, bool valid, bool confirmed, bool possiblyStale)',
  'function forceSession(uint8 mode)',
  'function forcedSession() view returns (uint8 mode, uint64 expiry)',
]);
export const EXPLORER = 'https://testnet.bscscan.com/tx/';
/** Position of the vault's "open" forced session. */
const SESSION_OPEN = 1;

export function createKit(context: KitContext, deployment: Deployment) {
  const { publicClient, account, fhe, log = () => {} } = context;
  const vault = deployment.vault;
  const { calendar, priceSource } = deployment.contracts;
  const sender = createSender(context);
  const me = account.address;
  const vaultAbi = artifact('contracts/VigilVault.sol').abi;

  const fresh = freshReads(publicClient);
  /** Never from a block older than our last transaction. */
  const read = <T>(address: Address, abi: Abi, functionName: string, args: unknown[] = []) =>
    fresh.read<T>({ address, abi, functionName, args });
  /** Sends a step, or finds it sent, and remembers its block. */
  const sendOnce = async (key: string, build: Parameters<typeof sender.send>[1]) => {
    // The gas estimate may reach a node that is behind and see the call refused. Nothing is journalled
    // then, so asking again is safe. A transaction that was mined and reverted is never repeated here.
    let receipt;
    for (let attempt = 1; !receipt; attempt++) {
      try {
        receipt = await sender.send(key, build);
      } catch (error) {
        if ((error as { receipt?: unknown }).receipt || attempt >= 6) throw error;
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
    }
    fresh.sawBlock(receipt.blockNumber);
    return receipt;
  };
  const view = <T>(functionName: string, args: unknown[] = [me]) => read<T>(vault, vaultAbi, functionName, args);
  const now = async () => Number((await publicClient.getBlock()).timestamp);

  /**
   * The step that is running. Every key it sends starts with its id, so that its record also lists what
   * was sent by an earlier run that stopped halfway.
   */
  let current = 'setup';
  const send = (key: string, to: Address, abi: Abi, functionName: string, args: unknown[]) =>
    sendOnce(`${current}.${key}`, async () => ({ to, data: encodeFunctionData({ abi, functionName, args }) }));
  const encrypted = (key: string, functionName: string, types: 'uint8' | 'uint64', values: bigint[]) => {
    return sendOnce(`${current}.${key}`, async () => {
      const input = await fhe.encrypt(
        values.map((value) => ({ type: types, value })),
        vault,
        me,
      );
      return {
        to: vault,
        data: encodeFunctionData({ abi: vaultAbi, functionName, args: [...input.handles, input.proof] }),
      };
    });
  };

  const decrypt = async (handle: Hex, contract: Address = vault) =>
    (await fhe.decrypt([handle], contract, account))[0]!;
  const position = async () => {
    const p = await view<{ stock: Hex; debt: Hex; savingsShares: Hex; lastAction: Hex }>('positionOf');
    const [stock, debt, savings, action] = await fhe.decrypt(
      [p.stock, p.debt, p.savingsShares, p.lastAction],
      vault,
      account,
    );
    return { stock: stock!, debt: debt!, savings: savings!, action: action!, debtHandle: p.debt };
  };
  const moved = async () => decrypt(await view<Hex>('lastMoved'));
  const lent = async () => decrypt(await view<Hex>('lenderOf'));
  const balance = async (token: Address) =>
    decrypt(await read<Hex>(token, WRAPPER_ABI, 'confidentialBalanceOf', [me]), token);

  /** Demo controls expire after an hour, so each step asks the contracts and renews what it needs. */
  async function ensureSession() {
    const [mode, expiry] = await read<readonly [number, bigint]>(calendar, DEMO_ABI, 'forcedSession');
    if (mode === SESSION_OPEN && Number(expiry) - (await now()) > 600) return;
    await send(`session:${await now()}`, calendar, DEMO_ABI, 'forceSession', [SESSION_OPEN]);
  }
  async function ensurePrice(bps: bigint) {
    const [multiplier, expiry] = await read<readonly [bigint, bigint]>(priceSource, DEMO_ABI, 'activeOverride');
    const left = Number(expiry) - (await now());
    if (multiplier === bps && (bps === 10_000n || left > 600)) return;
    await send(`price:${bps}:${await now()}`, priceSource, DEMO_ABI, 'setPriceOverride', [bps]);
  }
  async function operator(token: Address, label: string) {
    if (await read<boolean>(token, WRAPPER_ABI, 'isOperator', [me, vault])) return;
    const until = (await now()) + 7 * 86_400;
    await send(`${label}:${until}`, token, WRAPPER_ABI, 'setOperator', [vault, until]);
  }

  /** One full tick, the keeper's own code, resumed wherever a failed run left it. */
  async function tick() {
    const key = current;
    const startRuns = BigInt(await sender.note(`${key}.runs`, async () => String(await view<bigint>('runCount'))));
    const chain = {
      async position(): Promise<Position> {
        return {
          phase: Number(await view<number>('phaseOf')),
          stale: await view<boolean>('planStale'),
          runs: await view<bigint>('runCount'),
        };
      },
      async tick(step: Step) {
        let n = 1;
        while (await sender.done(`${key}.${step}#${n}`)) n++;
        await send(`${step}#${n}`, vault, vaultAbi, step, [me]);
      },
    } as unknown as Chain;
    if ((await view<bigint>('runCount')) === startRuns) {
      const outcome = await tickPosition(chain, me, () => false);
      if (outcome !== 'completed') throw new Error(`The tick "${key}" ended as ${outcome}.`);
    }
  }

  const steps: StoryStep[] = [];
  async function step(
    id: string,
    title: string,
    run: () => Promise<{ expected: Record<string, unknown>; observed: Record<string, unknown>; pass: boolean }>,
  ) {
    const record = await sender.note<StoryStep>(`step.${id}`, async () => {
      current = id;
      const result = await run();
      const transactions = [];
      for (const key of await sender.keys(`${id}.`)) {
        const receipt = await sendOnce(key, async () => ({}));
        const hash = receipt.transactionHash;
        const call = key.slice(id.length + 1).split(/[:#]/)[0]!;
        transactions.push({ call, hash, url: `${EXPLORER}${hash}`, gasUsed: String(receipt.gasUsed) });
      }
      const text = (o: Record<string, unknown>) =>
        Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]));
      return {
        id,
        title,
        transactions,
        expected: text(result.expected),
        observed: text(result.observed),
        pass: result.pass,
      };
    });
    log(`${record.pass ? 'ok  ' : 'FAIL'} ${title}`);
    steps.push(record);
  }

  return {
    sender,
    vault,
    vaultAbi,
    read,
    view,
    send,
    sendOnce,
    encrypted,
    decrypt,
    position,
    moved,
    lent,
    balance,
    now,
    ensureSession,
    ensurePrice,
    operator,
    tick,
    step,
    steps,
  };
}
