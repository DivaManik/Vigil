// The keeper against a stub vault on a local Hardhat chain. Nothing leaves this machine.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { network } from 'hardhat';
import {
  toEventSelector,
  toFunctionSelector,
  type AbiEvent,
  type AbiFunction,
  type PublicClient,
  type WalletClient,
} from 'viem';
import {
  actionEvents,
  calendarAbi,
  ledgerAbi,
  oracleAbi,
  priceAbi,
  switchEvents,
  tickedEvent,
  userEvents,
  vaultAbi,
} from '../../src/abi.ts';
import type { Address, Chain } from '../../src/chain.ts';
import { newState, runCycle } from '../../src/cycle.ts';
import { tickPosition } from '../../src/tick.ts';
import { viemChain } from '../../src/viem-chain.ts';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const go = () => false;
const options = { logRange: 5_000n, lendersPerCycle: 5, heartbeat: 21_600, followUps: 15 };
const user = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address;

async function setup() {
  const { viem, networkHelpers, provider } = await network.create();
  const client = (await viem.getPublicClient()) as unknown as PublicClient;
  const [first, second] = await viem.getWalletClients();
  const ledger = await viem.deployContract('StubLedger');
  const vault = await viem.deployContract('StubVault', [ledger.address]);
  const keeper = (wallet = first, from: PublicClient = client) =>
    viemChain(from, wallet as unknown as WalletClient, vault.address);
  /** Successful calls of the five steps for a position. */
  const counts = async (who: Address) =>
    Promise.all([1, 2, 3, 4, 5].map(async (step) => Number(await vault.read.calls([who, step]))));
  return { client, networkHelpers, provider, ledger, vault, keeper, counts, first, second };
}

/** A keeper that is told to stop once it has sent `steps` transactions, as a shutdown would. */
async function interrupted(chain: Chain, who: Address, steps: number) {
  let sent = 0;
  const counting: Chain = { ...chain, tick: async (step, u) => chain.tick(step, u).then(() => void sent++) };
  return tickPosition(counting, who, () => sent >= steps);
}

describe('the keeper on a local chain', () => {
  it('finds vaults and lenders from events, accrues the ledger and ticks', async () => {
    const { vault, ledger, keeper, counts } = await setup();
    await vault.write.open([user(1)]);
    await vault.write.open([user(2)]);
    await vault.write.join([user(9)]);
    await ledger.write.setPending([1_000_100_000n]);

    const result = await runCycle(keeper(), newState(0n), options, go);
    assert.deepEqual(result, {
      reasons: ['new', 'new'],
      completed: 2,
      skipped: 0,
      errors: [],
      leftOut: [],
      lowBalance: false,
      capReached: false,
      testsPaused: false,
    });
    assert.deepEqual(await counts(user(1)), [1, 1, 1, 1, 1]);
    assert.deepEqual(await counts(user(2)), [1, 1, 1, 1, 1]);
    assert.equal(await ledger.read.accruals(), 1n);
    assert.equal(await vault.read.lenderAccruals([user(9)]), 1n);
  });

  for (let steps = 1; steps <= 4; steps++) {
    it(`another keeper resumes after an interruption following step ${steps}`, async () => {
      const { keeper, counts, vault, second } = await setup();
      assert.equal(await interrupted(keeper(), user(1), steps), 'stopped');
      assert.equal(await vault.read.phaseOf([user(1)]), steps);
      assert.equal(await tickPosition(keeper(second), user(1), go), 'completed');
      // After a sale, the leftover is finished and the vault is ticked once more.
      assert.deepEqual(await counts(user(1)), steps === 4 ? [2, 2, 2, 2, 2] : [1, 1, 1, 1, 1]);
      assert.equal(await vault.read.phaseOf([user(1)]), 0);
    });
  }

  it('restarts an expired plan, and still finishes an old sale', async () => {
    const { keeper, counts, networkHelpers } = await setup();
    await interrupted(keeper(), user(1), 2);
    await networkHelpers.time.increase(121);
    assert.equal(await tickPosition(keeper(), user(1), go), 'completed');
    assert.deepEqual(await counts(user(1)), [2, 2, 1, 1, 1]);

    await interrupted(keeper(), user(2), 4);
    await networkHelpers.time.increase(121);
    assert.equal(await tickPosition(keeper(), user(2), go), 'completed');
    assert.deepEqual(await counts(user(2)), [2, 2, 2, 2, 2]);
  });

  it('only accrues while the price is unusable', async () => {
    const { vault, keeper, counts } = await setup();
    await vault.write.open([user(1)]);
    await vault.write.setPriceValid([false]);
    const result = await runCycle(keeper(), newState(0n), options, go);
    assert.deepEqual(result, {
      reasons: ['new'],
      completed: 0,
      skipped: 1,
      errors: [],
      leftOut: [],
      lowBalance: false,
      capReached: false,
      testsPaused: false,
    });
    assert.deepEqual(await counts(user(1)), [1, 0, 0, 0, 0]);
  });

  it('two keepers at once: no errors, and no step is done twice', async () => {
    const { vault, keeper, counts, second } = await setup();
    for (let n = 1; n <= 3; n++) await vault.write.open([user(n)]);
    const a = newState(0n);
    const b = newState(0n);
    for (let round = 0; round < 3; round++) {
      await vault.write.setPrice([40_100n + BigInt(round)]);
      const results = await Promise.all([runCycle(keeper(), a, options, go), runCycle(keeper(second), b, options, go)]);
      assert.deepEqual(
        results.flatMap((r) => r.errors),
        [],
      );
    }
    for (let n = 1; n <= 3; n++) {
      const runs = Number(await vault.read.runCount([user(n)]));
      assert.ok(runs >= 3, `${runs}`);
      assert.deepEqual(await counts(user(n)), [runs, runs, runs, runs, runs]);
      assert.equal(await vault.read.phaseOf([user(n)]), 0);
    }
  });

  it('of two identical steps in one block, one is refused', async () => {
    const { keeper, counts, provider, second } = await setup();
    await provider.request({ method: 'evm_setAutomine', params: [false] });
    const both = Promise.allSettled([keeper().tick('tickAccrue', user(1)), keeper(second).tick('tickAccrue', user(1))]);
    const mine = setInterval(() => void provider.request({ method: 'evm_mine', params: [] }), 200);
    const results = await both;
    clearInterval(mine);
    assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    assert.deepEqual(await counts(user(1)), [1, 0, 0, 0, 0]);
  });

  it('reads the price, the session and owner actions from the chain', async () => {
    const { vault, keeper } = await setup();
    await vault.write.open([user(1)]);
    const state = newState(0n);
    const cycle = async () => (await runCycle(keeper(), state, options, go)).reasons;
    assert.deepEqual(await cycle(), ['new']);
    assert.deepEqual(await cycle(), []);
    await vault.write.repay([user(1)]);
    assert.deepEqual(await cycle(), ['owner']);
    await vault.write.setPrice([39_000n]);
    assert.deepEqual(await cycle(), ['price']);
  });

  it('under the safe price, checks a borrower only once the price is below it', async () => {
    const { vault, keeper, counts, networkHelpers } = await setup();
    const state = newState(0n);
    const safe = { ...options, safe: { routine: 259_200, interval: 60 } };
    const cycle = async () => {
      await networkHelpers.time.increase(60);
      const result = await runCycle(keeper(), state, safe, go);
      assert.deepEqual(result.errors, []);
      return result.reasons;
    };
    assert.deepEqual(await cycle(), []);
    await vault.write.open([user(1)]);
    assert.deepEqual(await cycle(), [], 'no borrow yet');
    await vault.write.borrow([user(1)]);
    assert.deepEqual(await cycle(), []);
    await vault.write.setPrice([30_000n]);
    // The owner was just here: theirs to check for five minutes.
    assert.deepEqual(await cycle(), []);
    await networkHelpers.time.increase(300);
    assert.deepEqual(await cycle(), ['below']);
    assert.deepEqual(await counts(user(1)), [1, 1, 1, 1, 1]);
  });

  it('reads the real price and session behind a test switch', async () => {
    const { vault, keeper, networkHelpers } = await setup();
    const chain = keeper();
    assert.equal((await chain.signals()).real, undefined);
    await vault.write.setTestPrice([20_000n]);
    const scaled = await chain.signals();
    assert.equal(scaled.cents, 20_000n);
    assert.equal(scaled.real!.cents, 40_000n);
    await networkHelpers.time.increase(3_600);
    await vault.write.forceSession();
    const forced = await chain.signals();
    // Two hours before the real close: the strict target is taken to apply.
    assert.deepEqual(
      [forced.real!.cents, forced.real!.open, forced.real!.strict, forced.real!.preClose],
      [40_000n, true, true, true],
    );
  });

  it('reads events through an RPC that limits the block range', async () => {
    const { vault, keeper, networkHelpers, client } = await setup();
    for (let n = 1; n <= 4; n++) {
      await vault.write.open([user(n)]);
      await networkHelpers.mine(400);
    }
    let refused = 0;
    const limited = {
      ...client,
      getLogs: (args: { fromBlock: bigint; toBlock: bigint }) => {
        if (args.toBlock - args.fromBlock >= 100n) {
          refused++;
          return Promise.reject(new Error('exceed maximum block range'));
        }
        return client.getLogs(args as never);
      },
    } as unknown as PublicClient;
    const state = newState(0n);
    const result = await runCycle(keeper(undefined, limited), state, options, go);
    assert.deepEqual(result.errors, []);
    assert.equal(state.positions.size, 4);
    assert.ok(refused > 0);
  });

  it('uses the calls and events of the committed interfaces', () => {
    const artifact = (file: string, name: string) =>
      path.join(root, 'artifacts', 'contracts', 'interfaces', file, `${name}.json`);
    const vaultFile = artifact('IVigilVault.sol', 'IVigilVault');
    const ledgerFile = artifact('ITBillLedger.sol', 'ITBillLedger');
    assert.ok(existsSync(vaultFile) && existsSync(ledgerFile), 'build the root project first: npm run build');
    const selectors = (abi: readonly unknown[]) =>
      (abi as (AbiFunction | AbiEvent | { type: string })[]).flatMap((item) => {
        if (item.type === 'function') return [toFunctionSelector(item as AbiFunction)];
        return item.type === 'event' ? [toEventSelector(item as AbiEvent)] : [];
      });
    const inVault = new Set<string>(selectors(JSON.parse(readFileSync(vaultFile, 'utf8')).abi));
    const inLedger = new Set<string>(selectors(JSON.parse(readFileSync(ledgerFile, 'utf8')).abi));
    for (const s of selectors([...vaultAbi, ...userEvents])) assert.ok(inVault.has(s), s);
    for (const s of selectors(ledgerAbi)) assert.ok(inLedger.has(s), s);
    for (const s of selectors(actionEvents)) assert.ok(inVault.has(s), s);
    // Events of the contracts themselves: a check, the admin's pause and the test switches.
    const built = (file: string, name: string) =>
      new Set<string>(
        selectors(
          JSON.parse(readFileSync(path.join(root, 'artifacts', 'contracts', file, `${name}.json`), 'utf8')).abi,
        ),
      );
    const vaultItself = built('VigilVault.sol', 'VigilVault');
    for (const s of selectors([tickedEvent, ...switchEvents.slice(1)])) assert.ok(vaultItself.has(s), s);
    for (const name of ['VenusPriceSource', 'UsEquityCalendar']) {
      assert.ok(built(`${name}.sol`, name).has(toEventSelector(switchEvents[0]!)), name);
    }
    // The test switches and the oracle behind them are the contracts' own, not part of the interfaces.
    for (const [name, abi] of [
      ['VenusPriceSource', priceAbi],
      ['UsEquityCalendar', calendarAbi],
    ] as const) {
      const known = built(`${name}.sol`, name);
      for (const s of selectors(abi)) assert.ok(known.has(s), s);
    }
    const oracle = built(path.join('interfaces', 'IResilientOracle.sol'), 'IResilientOracle');
    for (const s of selectors(oracleAbi)) assert.ok(oracle.has(s), s);
  });

  it('the program runs from the environment, writes its status and stops cleanly', async () => {
    const hre = await import('hardhat');
    const server = await hre.network.createServer(undefined, '127.0.0.1', 0);
    const { port, address } = await server.listen();
    const dir = mkdtempSync(path.join(tmpdir(), 'keeper-run-'));
    const statusFile = path.join(dir, 'status.json');
    try {
      const rpc = `http://${address}:${port}`;
      const { createPublicClient, createWalletClient, http } = await import('viem');
      const { privateKeyToAccount } = await import('viem/accounts');
      const { hardhat: local } = await import('viem/chains');
      // The first of Hardhat's published development keys: worthless anywhere but a local chain.
      const key = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' as const;
      const client = createPublicClient({ chain: local, transport: http(rpc) });
      const wallet = createWalletClient({ chain: local, transport: http(rpc), account: privateKeyToAccount(key) });
      const deploy = async (name: string, args: unknown[]) => {
        const { abi, bytecode } = await hre.artifacts.readArtifact(name);
        const hash = await wallet.deployContract({ abi, bytecode: bytecode as Address, args });
        return { abi, address: (await client.waitForTransactionReceipt({ hash })).contractAddress! };
      };
      const ledger = await deploy('StubLedger', []);
      const vault = await deploy('StubVault', [ledger.address]);
      const hash = await wallet.writeContract({
        address: vault.address,
        abi: vault.abi,
        functionName: 'open',
        args: [user(1)],
      });
      await client.waitForTransactionReceipt({ hash });
      // The plainest schedule, so that the first pass has something to send.
      const borrowed = await wallet.writeContract({
        address: vault.address,
        abi: vault.abi,
        functionName: 'borrow',
        args: [user(1)],
      });
      await client.waitForTransactionReceipt({ hash: borrowed });

      const child = spawn(process.execPath, [path.join(root, 'keeper', 'src', 'main.ts')], {
        env: {
          ...process.env,
          KEEPER_PRIVATE_KEY: key,
          SCHEDULE: 'every',
          RPC_URL: rpc,
          VAULT_ADDRESS: vault.address,
          FROM_BLOCK: '0',
          STATUS_FILE: statusFile,
          LOG_FILE: path.join(dir, 'log.jsonl'),
          STATE_FILE: path.join(dir, 'state.json'),
        },
      });
      let output = '';
      child.stdout.on('data', (d) => (output += d));
      child.stderr.on('data', (d) => (output += d));
      const exited = new Promise<number | null>((resolve) => child.on('exit', resolve));
      const deadline = Date.now() + 60_000;
      while (!output.includes('run: ') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
      child.kill('SIGINT');
      assert.equal(await exited, 0, output);
      const status = JSON.parse(readFileSync(statusFile, 'utf8'));
      assert.equal(status.positions, 1);
      assert.equal(status.completed, 1);
      assert.equal(status.lastError, null);
      assert.equal(status.stopped, true);
      const lines = readFileSync(path.join(dir, 'log.jsonl'), 'utf8').trim().split('\n');
      const entries = lines.map((l) => JSON.parse(l));
      assert.equal(entries[0].type, 'start');
      assert.equal(entries.at(-1).type, 'stop');
      assert.equal(entries.filter((e) => e.type === 'sent' && e.ok).length, 5);
      assert.ok(!lines.join('').includes(key.slice(2)));
      assert.ok(!output.includes(key.slice(2)) && !readFileSync(statusFile, 'utf8').includes(key.slice(2)));
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
