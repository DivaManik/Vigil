// The price writer: copies Venus's TSLAB price on BNB Chain mainnet to PriceBoard on testnet, and has the price
// source record the closing price. Its own process, key, daily cap and status file. See README.md.
import { existsSync, readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, defineChain, formatEther, formatUnits, http, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { addSpend, type Spent } from './budget.ts';
import { safeMessage } from './cycle.ts';
import { loop } from './loop.ts';
import { writeStatus } from './status.ts';
import { submit } from './submit.ts';
import { readWriterConfig, type WriterDeployment } from './writer-config.ts';
import {
  agreed,
  CLOSING_WINDOW,
  closeDue,
  closeMissed,
  decide,
  farFrom,
  mayHold,
  newWriterState,
  notePost,
  stepToward,
  type BoardLimits,
} from './writer.ts';
import { serverPool, type Pauses } from './servers.ts';
import { MAIN_STOCK, openHistory, type Reading } from './history.ts';
import { SEND_EVERY, sendSeries, type AllSeries } from './history-send.ts';

const boardAbi = parseAbi([
  'function price() view returns (uint256)',
  'function updatedAt() view returns (uint256)',
  'function writer() view returns (address)',
  'function maxAge() view returns (uint256)',
  'function minInterval() view returns (uint256)',
  'function maxStepBps() view returns (uint256)',
  'function post(uint256 price18)',
]);
const sourceAbi = parseAbi([
  'function read() returns (uint64 priceCents, bool valid, bool confirmed, bool possiblyStale)',
  'function lastClose() view returns (uint64 priceCents, uint64 sessionClose)',
  'function calendar() view returns (address)',
  'function maxJumpBps() view returns (uint256)',
  'function referencePrice() view returns (uint256)',
]);
const calendarAbi = parseAbi([
  'function currentSessionClose() view returns (uint256)',
  'function previousSessionClose() view returns (uint256)',
]);

const deploymentFile =
  process.env.DEPLOYMENT_FILE || new URL('../../web/src/lib/chain/deployment.json', import.meta.url);
const config = readWriterConfig(
  process.env,
  existsSync(deploymentFile) ? (JSON.parse(readFileSync(deploymentFile, 'utf8')) as WriterDeployment) : undefined,
);
const over = () => config.runUntil !== null && Date.now() >= config.runUntil;
if (over()) {
  console.log('the run is over (RUN_UNTIL)');
  process.exit(0);
}
const account = privateKeyToAccount(config.privateKey);
const transport = http(config.rpcUrl);
const id = await createPublicClient({ transport }).getChainId();
if (id === 56) throw new Error('The price writer is for testnet: it must not write on BNB Chain mainnet.');
const network = defineChain({
  id,
  name: `chain ${id}`,
  nativeCurrency: { name: 'native', symbol: 'native', decimals: 18 },
  rpcUrls: { default: { http: [config.rpcUrl] } },
});
const client = createPublicClient({ chain: network, transport, pollingInterval: 1_000 });
const wallet = createWalletClient({ account, chain: network, transport });
const pauses: Pauses = new Map();
const pool = (asset: string, timeout?: number) =>
  serverPool(config.mainnetRpcUrls, config.mainnetOracle, asset, fetch, Date.now, pauses, timeout);
const mainnet = pool(config.mainnetAsset);
/** The other stocks, for the history only: a short wait, after TSLAB's work is done. */
const others = config.stocks.map((stock) => ({ ...stock, ask: pool(stock.asset, 4_000) }));

const state = newWriterState();
let spent: Spent = { day: 0, wei: 0n };
if (existsSync(config.stateFile)) {
  const saved = JSON.parse(readFileSync(config.stateFile, 'utf8')) as {
    posts: { day: number; count: number };
    spent: { day: number; wei: string };
  };
  state.posts = saved.posts;
  spent = { day: saved.spent.day, wei: BigInt(saved.spent.wei) };
}

const stop = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stop.signal.aborted) process.exit(1);
    console.log(`${signal}: stopping after the current step`);
    stop.abort();
  });
}

const status = {
  writer: account.address,
  board: config.board,
  startedAt: new Date().toISOString(),
  lastRunAt: null as string | null,
  /** The mainnet price last agreed on, in dollars. */
  price: null as string | null,
  /** What the board holds, in dollars. */
  postedPrice: null as string | null,
  /** The mainnet price is more than one step from the board's: **the vault is seeing an old price.** */
  catchingUp: false,
  lastPostAt: null as string | null,
  postsToday: 0,
  balanceTbnb: null as string | null,
  lowGas: false,
  spentTodayTbnb: '0',
  dailyCapTbnb: formatEther(config.dailyCap),
  capReached: false,
  /** Why nothing is being posted, when that is not the ordinary reason. */
  warning: null as string | null,
  /** The last session closed without a closing price: loans are refused until the next open. */
  closeMissed: false,
  lastError: null as string | null,
  lastErrorAt: null as string | null,
  /** The price history database is not working: prices are still read and posted. */
  historyWarning: null as string | null,
  /** The chart series could not be sent to the website's store. */
  sendWarning: null as string | null,
  stopped: false,
};

const history = await openHistory(config.historyFile);
/** This minute's row, filled as the run goes and stored after it, whatever became of the run. */
let row: Reading | null = null;
let heldLast = false;
let lastSend = 0;
let sending = false;

async function send(call: { address: `0x${string}`; abi: unknown; functionName: string; args?: unknown[] }) {
  const { request } = await client.simulateContract({ ...call, account } as never);
  const hash = await submit(() => wallet.writeContract(request as never));
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
  spent = addSpend(spent, receipt.gasUsed * receipt.effectiveGasPrice, Math.floor(Date.now() / 1000));
  if (receipt.status !== 'success') throw new Error(`${call.functionName} reverted in ${hash}`);
  return hash;
}

/** The cap stops the writer from emptying its wallet; 100 posts cost a small part of the default. */
const mayspend = (now: number) => addSpend(spent, 0n, now).wei < config.dailyCap;

let lastCloseTry = 0;
let warned = '';
let source: { calendar: `0x${string}` } | undefined;
let limits: BoardLimits | undefined;
/** The last post was a clamped step: the real price is not on the board yet. */
let behind = false;

const dollars = (price: bigint) => Number(formatUnits(price, 18));

async function run() {
  // Read first, so that the minute is stored also when the testnet server fails.
  const result = agreed(await mainnet());
  row = {
    stock: MAIN_STOCK,
    t: Math.floor(Date.now() / 1000),
    price: 'price' in result ? dollars(result.price) : null,
    board: null,
    post: null,
    held: false,
    session: 0,
  };
  const block = await client.getBlock({ blockTag: 'latest' });
  const now = Number(block.timestamp);
  const at = { blockNumber: block.number };
  const [onBoard, updatedAt] = await Promise.all([
    client.readContract({ address: config.board, abi: boardAbi, functionName: 'price', ...at }),
    client.readContract({ address: config.board, abi: boardAbi, functionName: 'updatedAt', ...at }),
  ]);
  state.posted = { price: onBoard, at: Number(updatedAt) };

  limits ??= await Promise.all([
    client.readContract({ address: config.board, abi: boardAbi, functionName: 'maxAge' }),
    client.readContract({ address: config.board, abi: boardAbi, functionName: 'minInterval' }),
    client.readContract({ address: config.board, abi: boardAbi, functionName: 'maxStepBps' }),
    client.readContract({ address: config.priceSource, abi: sourceAbi, functionName: 'maxJumpBps' }),
  ]).then(([maxAge, minInterval, step, jump]) => ({
    maxAge: Number(maxAge),
    minInterval: Number(minInterval),
    // A step must pass the board and the jump guard both.
    maxStepBps: step < jump ? step : jump,
  }));
  const bounds: BoardLimits = limits!;
  source ??= {
    calendar: await client.readContract({ address: config.priceSource, abi: sourceAbi, functionName: 'calendar' }),
  };
  const [current, previous, [recordedCents, recorded]] = await Promise.all([
    client.readContract({ address: source.calendar, abi: calendarAbi, functionName: 'currentSessionClose', ...at }),
    client.readContract({ address: source.calendar, abi: calendarAbi, functionName: 'previousSessionClose', ...at }),
    client.readContract({ address: config.priceSource, abi: sourceAbi, functionName: 'lastClose', ...at }),
  ]);
  const view = {
    now,
    current: Number(current),
    previous: Number(previous),
    recorded: Number(recorded),
    differs: recordedCents !== onBoard / 10n ** 16n,
  };
  const inWindow = view.current !== 0 && view.current - now <= CLOSING_WINDOW;
  status.closeMissed = closeMissed(view);
  const recording = closeDue(view, lastCloseTry);
  row.session = view.current;
  if (view.recorded && recordedCents) history.recorded(MAIN_STOCK, view.recorded, Number(recordedCents) / 100);

  let warning: string | null = 'refused' in result ? result.refused : null;
  let posted = false;
  /** The source's reference follows the board, or the next full step would look like a jump to it. */
  const referenceBehind = async () =>
    (await client.readContract({ address: config.priceSource, abi: sourceAbi, functionName: 'referencePrice' })) !==
    state.posted.price;
  const readPrice = async () => {
    await send({ address: config.priceSource, abi: sourceAbi, functionName: 'read' });
  };
  /** A transaction that fails is tried again at the next look, and must not stop the rest of this one. */
  const attempt = async (work: () => Promise<void>) => {
    try {
      await work();
      return true;
    } catch (error) {
      status.lastError = safeMessage(error);
      status.lastErrorAt = new Date().toISOString();
      console.error(status.lastError);
      return false;
    }
  };
  /** The alarm: a reading far from the last stored one waits a minute. Without a database there is none. */
  let holding = false;
  let real = 'price' in result ? result.price : null;
  if (real !== null) {
    const last = history.reference(MAIN_STOCK);
    const reference = last === null ? null : BigInt(Math.round(last * 1e8)) * 10n ** 10n;
    const hold = { heldLast, postedAt: state.posted.at, now, close: view.current };
    if (reference !== null && farFrom(reference, real) && mayHold(hold, bounds)) {
      // Both servers again at once: a single wrong answer ends here.
      const again = agreed(await mainnet());
      if ('price' in again && !farFrom(reference, again.price)) {
        real = again.price;
        row.price = dollars(real);
      } else {
        holding = row.held = true;
        warning = `the price moved over 3% from the last reading, to ${formatUnits(real, 18)}: read again in a minute`;
        status.price = formatUnits(real, 18);
      }
    }
    heldLast = holding;
  }
  if (real !== null && !holding) {
    status.price = formatUnits(real, 18);
    const target = real;
    const step = () => stepToward(state.posted.price, target, bounds.maxStepBps);
    const decision = decide(state, real, now, config.maxPosts, bounds, view.current);
    if ('post' in decision) {
      if (mayspend(now)) {
        if (decision.catchingUp && (await referenceBehind())) await attempt(readPrice);
        posted = await attempt(async () => {
          row!.post = await send({
            address: config.board,
            abi: boardAbi,
            functionName: 'post',
            args: [decision.price],
          });
          notePost(state, decision.price, now);
          status.lastPostAt = new Date().toISOString();
        });
        // Two unread steps are further from the reference than the jump guard allows. The last one is read too.
        if (posted && (decision.catchingUp || behind) && !inWindow) await attempt(readPrice);
        if (posted) behind = decision.catchingUp;
      }
    }
    status.catchingUp = state.posted.price > 0n && (behind || step() !== real);
    // A read that failed after a step is made up for.
    if (status.catchingUp && !posted && mayspend(now) && (await referenceBehind())) await attempt(readPrice);
    if (status.catchingUp) {
      warning =
        `catching up: the real price is ${formatUnits(real, 18)}, the board holds ` +
        `${formatUnits(state.posted.price, 18)}` +
        (inWindow ? '; the closing price recorded now is NOT the real one' : '');
    }
  }
  status.postedPrice = state.posted.price > 0n ? formatUnits(state.posted.price, 18) : null;
  row.board = state.posted.price > 0n ? dollars(state.posted.price) : null;
  // Without an agreed price the board's own, if still valid, is what gets recorded.
  // A post inside the window is read at once, whenever the last read was.
  if ((recording || (posted && inWindow)) && mayspend(now)) {
    lastCloseTry = now;
    await send({ address: config.priceSource, abi: sourceAbi, functionName: 'read' });
  }

  const held = await client.getBalance({ address: account.address });
  status.balanceTbnb = formatEther(held);
  status.lowGas = held < config.lowBalance;
  status.capReached = !mayspend(now);
  status.spentTodayTbnb = formatEther(addSpend(spent, 0n, now).wei);
  status.postsToday = state.posts.day === Math.floor(now / 86_400) ? state.posts.count : 0;
  status.warning =
    warning ??
    (status.closeMissed ? 'the last session closed without a record: loans are refused until the next open' : null);
  if ((status.warning ?? '') !== warned) {
    warned = status.warning ?? '';
    console.warn(warned ? `warning: ${warned}` : 'the warning has cleared');
  }
  writeStatus(config.stateFile, { posts: state.posts, spent: { day: spent.day, wei: String(spent.wei) } });
}

/** The other stocks' prices, all at once. One that fails is a gap for that stock. */
async function readOthers(main: Reading): Promise<Reading[]> {
  return Promise.all(
    others.map(async ({ symbol, us, ask }) => {
      const result = agreed(await ask().catch(() => []));
      return {
        stock: symbol,
        t: main.t,
        price: 'price' in result ? dollars(result.price) : null,
        board: null,
        post: null,
        held: false,
        session: us ? main.session : 0,
      };
    }),
  );
}

/** Stores the minute, copies the file once a day, and sends the series if it is time to. */
async function keep() {
  if (!row) return;
  const main = row;
  row = null;
  // TSLAB is stored before the others are asked for.
  history.add(main);
  if (!history.warning) history.add(main, ...(await readOthers(main)));
  history.copy(main.t);
  status.historyWarning = history.warning;
  const at = main.t;
  if (!config.send || sending || at - lastSend < SEND_EVERY) return;
  const series: AllSeries = {};
  for (const stock of [MAIN_STOCK, ...others.map((o) => o.symbol)]) {
    const made = history.series(stock, at);
    if (!made) return;
    series[stock] = made;
  }
  lastSend = at;
  sending = true;
  sendSeries(config.send.url, config.send.token, series)
    .then(
      () => (status.sendWarning = null),
      (error: unknown) => (status.sendWarning = safeMessage(error)),
    )
    .finally(() => (sending = false));
}

const registered = await client.readContract({ address: config.board, abi: boardAbi, functionName: 'writer' });
if (registered.toLowerCase() !== account.address.toLowerCase()) {
  throw new Error(`The board's writer is ${registered}, not this key's address.`);
}
console.log(
  `price writer ${account.address} on chain ${id}: every ${config.intervalMs / 1000} s, at most ${config.maxPosts} posts ` +
    `and ${formatEther(config.dailyCap)} a day`,
);
await loop(
  async () => {
    if (over()) return stop.abort();
    status.lastRunAt = new Date().toISOString();
    try {
      await run();
    } catch (error) {
      status.lastError = safeMessage(error);
      status.lastErrorAt = new Date().toISOString();
      console.error(status.lastError);
    }
    try {
      await keep();
    } catch (error) {
      status.historyWarning = safeMessage(error);
    }
    try {
      writeStatus(config.statusFile, status);
    } catch (error) {
      console.error(`status file: ${safeMessage(error)}`);
    }
  },
  config.intervalMs,
  stop.signal,
);
status.stopped = true;
writeStatus(config.statusFile, status);
// As the keeper's: a stop before RUN_UNTIL is a failure, so that systemd starts it again.
process.exitCode = config.runUntil !== null && !over() ? 1 : 0;
