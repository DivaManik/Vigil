// Deploys Vigil's real contracts, and stand-ins for what the testnet already has, on the local mock chain.
// Plain Node can run it too.
import { readFileSync } from "node:fs";
import { type Abi, createPublicClient, createTestClient, createWalletClient, type Hex, http, parseAbi, type PublicClient } from "viem";
import { hardhat } from "viem/chains";
import { localFheFactory } from "../../src/lib/chain/local-fhe.ts";

export const RPC = process.env.CHAIN_RPC ?? "http://127.0.0.1:8545";
export const transport = () => http(RPC);
export const publicClient = createPublicClient({ chain: hardhat, transport: transport(), pollingInterval: 50 }) as PublicClient;
export const node = createTestClient({ chain: hardhat, transport: transport(), mode: "hardhat" });
export const localFhe = () => localFheFactory(publicClient);

const DOLLAR = 1_000_000n;
const LIBRARIES = ["PositionLib", "LendingLib", "TickPlanLib", "TickSettleLib"] as const;

interface Artifact {
  abi: Abi;
  bytecode: Hex;
  linkReferences: Record<string, Record<string, { start: number; length: number }[]>>;
}

export const artifact = (path: string, name: string) =>
  JSON.parse(readFileSync(new URL(`../../chain/artifacts/contracts/${path}/${name}.json`, import.meta.url), "utf8")) as Artifact;

export async function unlocked(): Promise<`0x${string}`[]> {
  return createWalletClient({ chain: hardhat, transport: transport() }).getAddresses();
}

async function admin() {
  const [account] = await unlocked();
  return createWalletClient({ account: account!, chain: hardhat, transport: transport() });
}

async function deploy(path: string, name: string, args: unknown[] = [], libraries: Record<string, Hex> = {}) {
  const wallet = await admin();
  const { abi, bytecode, linkReferences } = artifact(path, name);
  let code: string = bytecode;
  for (const sources of Object.values(linkReferences ?? {})) {
    for (const [library, places] of Object.entries(sources)) {
      if (!libraries[library]) throw new Error(`no address for library ${library}`);
      for (const { start, length } of places) {
        const at = 2 + start * 2;
        code = code.slice(0, at) + libraries[library].slice(2).toLowerCase() + code.slice(at + length * 2);
      }
    }
  }
  const hash = await wallet.deployContract({ abi, bytecode: code as Hex, args });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`deploying ${name} failed`);
  return receipt.contractAddress!;
}

export async function send(address: `0x${string}`, signature: string, args: unknown[] = []) {
  const wallet = await admin();
  const abi = parseAbi([signature] as readonly string[]) as Abi;
  const hash = await wallet.writeContract({ address, abi, functionName: (abi[0] as { name: string }).name, args });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${signature} failed`);
}

export interface Deployment {
  vault: `0x${string}`;
  stock: `0x${string}`;
  money: `0x${string}`;
  stockToken: `0x${string}`;
  moneyToken: `0x${string}`;
  calendar: `0x${string}`;
  price: `0x${string}`;
  ledger: `0x${string}`;
  market: `0x${string}`;
}

/** `lend` is what the deployer supplies to the pool, so that borrowers have something to borrow. */
export async function deployAll({ lend = 100_000n * DOLLAR } = {}): Promise<Deployment> {
  // Permits carry the wall clock; the mock refuses one that starts after the latest block.
  await node.increaseTime({ seconds: 600 });
  await node.mine({ blocks: 1 });

  const doubles = "TestDoubles.sol";
  const own = (name: string) => `generated/${name}.sol`;
  const stockToken = await deploy(doubles, "TestERC20", ["TSLAB", 18]);
  const moneyToken = await deploy(doubles, "TestERC20", ["USDC", 6]);
  const stock = await deploy(own("ConfidentialTSLAB"), "ConfidentialTSLAB", [stockToken]);
  const money = await deploy(doubles, "TestWrapper", [moneyToken]);
  const oracle = await deploy(doubles, "TestOracle");
  const calendar = await deploy(own("UsEquityCalendar"), "UsEquityCalendar", [2n, 4n, true]);
  const price = await deploy(own("VenusPriceSource"), "VenusPriceSource", [oracle, stockToken, calendar, 2_000n, 3_600n, 10n ** 9n, true]);
  const ledger = await deploy(own("TBillLedger"), "TBillLedger", [money, 10_000_000n * DOLLAR]);
  const market = await deploy(own("DemoMarketMaker"), "DemoMarketMaker", [stock, money, price, 50]);
  const libraries: Record<string, Hex> = {};
  for (const name of LIBRARIES) libraries[name] = await deploy(`generated/vault/${name}.sol`, name);
  const [from] = await unlocked();
  const vault = await deploy(own("VigilVault"), "VigilVault", [stock, money, price, calendar, ledger, market, true, from], libraries);
  await send(ledger, "function setVault(address)", [vault]);
  await send(market, "function setVault(address)", [vault]);

  const plenty = 100_000_000n * DOLLAR;
  await send(moneyToken, "function mint(address,uint256)", [from, plenty]);
  await send(moneyToken, "function approve(address,uint256)", [money, plenty]);
  await send(moneyToken, "function approve(address,uint256)", [ledger, plenty]);
  await send(ledger, "function fund(uint256)", [5_000_000n * DOLLAR]); // the yield the ledger pays
  await send(money, "function wrap(address,uint256)", [market, 50_000_000n * DOLLAR]); // what the buyer pays with

  const deployed = { vault, stock, money, stockToken, moneyToken, calendar, price, ledger, market };
  if (lend) await supply(deployed, lend);
  return deployed;
}

/** The deployer lends `amount` to the pool, as the deployment's seeds do. */
export async function supply({ vault, money }: Pick<Deployment, "vault" | "money">, amount: bigint) {
  const wallet = await admin();
  const from = wallet.account.address;
  await send(money, "function wrap(address,uint256)", [from, amount]);
  await send(money, "function setOperator(address,uint48)", [vault, 2 ** 47]);
  const fhe = await (await localFhe())(wallet, { remember: false });
  const { handles, proof } = await fhe.encrypt("euint64", [amount], vault, from);
  await send(vault, "function supply(bytes32,bytes)", [handles[0], proof]);
}

export const fundGas = async (address: `0x${string}`) => node.setBalance({ address, value: 10n ** 19n });
