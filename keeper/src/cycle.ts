// One pass: find new vaults, lenders and owner actions, tick the vaults that are due (schedule.ts), and once
// a heartbeat book some lenders. The ledger index is moved only before there is something else to do.
import type { Spent } from './budget.ts';
import type { Action, Address, Chain } from './chain.ts';
import {
  forget,
  isActive,
  isTester,
  judgedOn,
  newVault,
  note,
  safeAgain,
  safeChecked,
  safeDue,
  safePrice,
  switchOver,
  ACTIVE_SECONDS,
  windowBegan,
  type SafeReason,
  type SafeRule,
  type Saving,
  type Vault,
} from './safe.ts';
import { completed, due, type Acted, type Reason, type Schedule, type Signals, type Watch } from './schedule.ts';
import { tickPosition } from './tick.ts';

/** Blocks looked at again each time, in case the chain reorganised. */
const OVERLAP = 20n;

export interface State {
  fromBlock: bigint;
  /** Last block whose events are known. */
  scannedTo: bigint;
  positions: Set<Address>;
  /** Vaults opened with no deposit since: no stock, so no savings either, and nothing to guard. */
  empty: Set<Address>;
  /** What the keeper's transactions cost today. */
  spent: Spent;
  lenders: Set<Address>;
  /** Which lender is booked next. */
  cursor: number;
  watches: Map<Address, Watch>;
  /** Owners who acted since their vault's last tick. */
  acted: Map<Address, Exclude<Acted, null>>;
  /** Vaults first seen after the first look at the events: they were opened since, and are empty. */
  opened: Set<Address>;
  started: boolean;
  /** Owner events already counted, with their block. */
  seen: Map<string, bigint>;
  lendersBookedAt: number | null;
  /** Oldest block the node still has logs for, once it has refused an older one. */
  historyFrom: bigint | null;
  /** The cheaper rule (safe.ts). */
  records: Map<Address, Vault>;
  /** Owner events and checks not yet applied, and whether a test switch or admin action was seen. */
  inbox: Action[];
  switched: { test: boolean; admin: boolean };
  /** Who pressed a test switch, and when it was seen; and whether a sender was not told. */
  pressers: Map<Address, number>;
  unnamed: boolean;
  pressed: (Address | undefined)[];
  /** True while a check a test switch asked for is being sent: its cost goes to the test budget. */
  charging: boolean;
  /** Events may be missing: nothing is assumed about any vault. */
  forgot: boolean;
  /** When a test switch was last seen. */
  switchedAt: number | null;
  /** The last public values read, and when. */
  last: (Signals & { now: number; real?: Signals }) | null;
  /** The price at the last `readPrice`, and when. */
  priceRead: { cents: number; at: number } | null;
}

export interface CycleOptions {
  /** Most blocks asked for in one log request. */
  logRange: bigint;
  lendersPerCycle: number;
  /** Seconds without a public change after which a vault is ticked anyway. */
  heartbeat: number;
  followUps: number;
  longCloseFollowUps?: number;
  /** The cheaper rule of safe.ts instead of a check on every public change. */
  safe?: { routine: number; interval: number; without?: ReadonlySet<Saving> };
  /** False once the daily cap is reached; `urgent` work may use the reserve. */
  maySpend?: (urgent: boolean) => boolean;
  /** The same for checks a test switch asked for, which have a cap of their own. */
  mayTest?: () => boolean;
  /** Wei of the wallet a test switch's check leaves for the real price. */
  keepForReal?: bigint;
}

export interface CycleResult {
  /** Why each vault that was due was ticked. */
  reasons: (Reason | SafeReason)[];
  completed: number;
  skipped: number;
  errors: string[];
  /** Something was due that the wallet could not pay for, so it was not sent. */
  lowBalance: boolean;
  /** Something was due that the daily cap did not allow. */
  capReached: boolean;
  /** A check a test switch asked for was not sent: its cap is used up, or the wallet is down to what is kept. */
  testsPaused: boolean;
  /** Vaults that were due and were not checked, for the cap or for want of gas. */
  leftOut: Address[];
}

export function newState(fromBlock: bigint): State {
  return {
    fromBlock,
    scannedTo: fromBlock - 1n,
    positions: new Set(),
    empty: new Set(),
    spent: { day: 0, wei: 0n },
    lenders: new Set(),
    cursor: 0,
    watches: new Map(),
    acted: new Map(),
    opened: new Set(),
    started: false,
    seen: new Map(),
    lendersBookedAt: null,
    historyFrom: null,
    records: new Map(),
    inbox: [],
    switched: { test: false, admin: false },
    pressers: new Map(),
    unnamed: false,
    pressed: [],
    charging: false,
    forgot: false,
    switchedAt: null,
    last: null,
    priceRead: null,
  };
}

/** First line of an error, without URLs: an RPC address may carry a key. */
export function safeMessage(error: unknown): string {
  const e = error as { shortMessage?: string; message?: string; details?: string };
  const first = (text: string) => text.split('\n')[0]!;
  // The short message of a refused transaction says nothing: the node's own answer is in the details.
  const short = first(e?.shortMessage ?? e?.message ?? String(error));
  const line = e?.details ? `${short} (${first(e.details)})` : short;
  return line.replace(/\b(?:https?|wss?):\/\/[^\s)]+/g, '<url>').slice(0, 300);
}

const isPruned = (error: unknown) => /pruned history/i.test(String((error as Error)?.message));
/** A public address may stand for several nodes that keep different amounts of history. */
const PRUNED_TRIES = 8;
/** The window of kept logs moves with the chain, so reading starts this far inside it. */
const PRUNED_MARGIN = 1_000n;

/** One log request, asked again while the node that got it says the logs are gone. */
async function users(chain: Chain, from: bigint, to: bigint) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await chain.users(from, to);
    } catch (error) {
      if (!isPruned(error) || attempt >= PRUNED_TRIES) throw error;
    }
  }
}

/** The oldest block the node still answers for, between one it refused and the head. */
async function oldestKept(chain: Chain, refused: bigint, head: bigint): Promise<bigint> {
  let low = refused;
  let high = head;
  while (high - low > 1n) {
    const middle = (low + high) / 2n;
    try {
      await users(chain, middle, middle);
      high = middle;
    } catch (error) {
      if (!isPruned(error)) throw error;
      low = middle;
    }
  }
  return high;
}

/** Reads events up to the head, halving the block range each time the RPC refuses it. */
async function discover(chain: Chain, state: State, logRange: bigint, stopped: () => boolean) {
  const head = await chain.head();
  const resume = state.scannedTo + 1n - OVERLAP;
  let from = resume > state.fromBlock ? resume : state.fromBlock;
  let range = logRange;
  while (from <= head && !stopped()) {
    const to = from + range - 1n < head ? from + range - 1n : head;
    try {
      const found = await users(chain, from, to);
      for (const who of found.positions) {
        if (!state.records.has(who)) state.records.set(who, newVault('known'));
        if (!state.positions.has(who)) {
          state.empty.add(who);
          if (state.started) state.opened.add(who);
        }
        state.positions.add(who);
      }
      for (const who of found.lenders) state.lenders.add(who);
      for (const action of found.actions) {
        if (action.kind === 'deposit') state.empty.delete(action.user);
        if (state.seen.has(action.id)) continue;
        state.seen.set(action.id, action.block);
        state.inbox.push(action);
        if (action.kind === 'ticked') continue;
        if (action.kind === 'choices' || !state.acted.has(action.user)) {
          state.acted.set(action.user, action.kind === 'choices' ? 'choices' : 'owner');
        }
      }
      for (const change of found.switches ?? []) {
        if (state.seen.has(change.id)) continue;
        state.seen.set(change.id, change.block);
        state.switched[change.test ? 'test' : 'admin'] = true;
        if (change.test) state.pressed.push(change.by);
      }
    } catch (error) {
      if (isPruned(error) && from < head) {
        // Those events are gone from this node: vaults opened then come from the saved list or KNOWN_VAULTS.
        const inside = (await oldestKept(chain, from, head)) + PRUNED_MARGIN;
        from = state.historyFrom = inside < head ? inside : head;
        // A deposit may be among the lost events, or a borrow.
        state.empty.clear();
        state.forgot = true;
        continue;
      }
      if (to === from) throw error;
      range = (to - from + 1n) / 2n;
      continue;
    }
    if (to > state.scannedTo) state.scannedTo = to;
    from = to + 1n;
    if (range < logRange) range = range * 2n < logRange ? range * 2n : logRange;
  }
  if (from > head) state.started = true;
  // Older events are not read again.
  for (const [id, block] of state.seen) if (block < state.scannedTo - 2n * OVERLAP) state.seen.delete(id);
}

/** What one pass needs from the other: the guarded send, the error list and the ledger accrual. */
function tools(chain: Chain, options: CycleOptions, stopped: () => boolean) {
  const result: CycleResult = {
    reasons: [],
    completed: 0,
    skipped: 0,
    errors: [],
    lowBalance: false,
    capReached: false,
    testsPaused: false,
    leftOut: [],
  };
  /** A transaction the wallet cannot pay would only be refused, again and again. */
  const canPay = async (urgent = false, test = false) => {
    if (test) {
      if ((!options.mayTest || options.mayTest()) && (await chain.canPay(options.keepForReal))) return true;
      result.testsPaused = true;
      return false;
    }
    if (options.maySpend && !options.maySpend(urgent)) {
      result.capReached = true;
      return false;
    }
    if (await chain.canPay()) return true;
    result.lowBalance = true;
    return false;
  };
  /** One failure must not keep the others waiting. */
  const attempt = async (what: string, work: () => Promise<void>) => {
    if (stopped()) return;
    try {
      await work();
    } catch (error) {
      result.errors.push(`${what}: ${safeMessage(error)}`);
    }
  };
  let accrued = false;
  const accrueFirst = async () => {
    if (accrued) return;
    if (await chain.ledgerDue()) await chain.accrueLedger();
    accrued = true;
  };
  return { result, canPay, attempt, accrueFirst };
}

/** Books a few lenders' interest, in turns, once every `every` seconds. */
async function bookLenders(
  chain: Chain,
  state: State,
  options: CycleOptions,
  every: number,
  stopped: () => boolean,
  { canPay, attempt }: ReturnType<typeof tools>,
) {
  await attempt('lenders', async () => {
    const lenders = [...state.lenders];
    if (lenders.length === 0) return;
    const { now } = await chain.signals();
    if (state.lendersBookedAt !== null && now - state.lendersBookedAt < every) return;
    state.lendersBookedAt = now;
    for (let i = 0; i < Math.min(options.lendersPerCycle, lenders.length) && !stopped(); i++) {
      const lender = lenders[state.cursor++ % lenders.length]!;
      await attempt(`lender ${lender}`, async () => {
        if (await canPay()) await chain.accrueLender(lender);
      });
    }
  });
}

export async function runCycle(
  chain: Chain,
  state: State,
  options: CycleOptions,
  stopped: () => boolean,
): Promise<CycleResult> {
  if (options.safe) return runSafe(chain, state, options, options.safe, stopped);
  const tool = tools(chain, options, stopped);
  const { result, canPay, attempt, accrueFirst } = tool;

  await attempt('events', () => discover(chain, state, options.logRange, stopped));
  state.inbox.length = 0;
  for (const user of state.positions) {
    if (state.empty.has(user)) continue;
    await attempt(`tick ${user}`, async () => {
      const rule: Schedule = { ...options, cooldown: await chain.cooldown() };
      const { now, ...signals } = await chain.signals();
      const watch = state.watches.get(user);
      const { phase } = await chain.position(user);
      const reason = due(watch, signals, phase, state.acted.get(user) ?? null, now, rule, state.opened.has(user));
      // A sale is possible now and the market is about to be closed for long.
      if (!reason || !(await canPay(signals.strict && signals.open))) return;
      result.reasons.push(reason);
      await attempt('ledger', accrueFirst);
      const outcome = await tickPosition(chain, user, stopped);
      if (outcome === 'completed') result.completed++;
      if (outcome === 'skipped') result.skipped++;
      // Anything else leaves the vault due, and so does a skip that the price does not explain.
      if (outcome === 'completed' || (outcome === 'skipped' && !signals.valid)) {
        // The signals are those read before the tick: a change during it is still seen next time.
        state.watches.set(user, completed(watch, signals, reason, (await chain.signals()).now, rule));
        state.acted.delete(user);
      }
    });
  }
  await bookLenders(chain, state, options, options.heartbeat, stopped, tool);
  return result;
}

/** Above this move since the last look, the jump guard is shown the price, so that its reference keeps up. */
const REFERENCE_DRIFT = 0.05;
/** The wait of VenusPriceSource before a jump is confirmed. */
const CONFIRM_DELAY = 600;

function priceNeedsReading(state: State, s: Signals & { now: number }): boolean {
  if (!s.valid) return false;
  const seen = state.priceRead;
  if (!seen) return !s.confirmed;
  const move = Math.abs(Number(s.cents) - seen.cents) / seen.cents;
  // Unconfirmed: one look starts the wait; another after it ends it, or restarts it on the other side.
  if (!s.confirmed) return move > 0.01 || s.now - seen.at >= CONFIRM_DELAY;
  return move > REFERENCE_DRIFT;
}

/** How long an owner's own run is given before the keeper takes a step of it, or starts one beside it. */
export const OWNER_GRACE = 300;
/** The same for a run under way in a real closing window: its plan expires after this long anyway. */
const CLOSING_GRACE = 120;

/** The owner was just here, or just pressed a test switch: the website lets them run the check themselves. */
const ownersTurn = (vault: Vault, switchedAt: number | null, now: number) =>
  (vault.actedAt !== null && now - vault.actedAt < OWNER_GRACE) ||
  (switchedAt !== null && now - switchedAt < OWNER_GRACE && isActive(vault, now));

/** Applies the events seen since the last pass, with the price at each, or else the price sampled then and now. */
function applyEvents(
  state: State,
  s: Signals & { now: number; real?: Signals },
  maxGap: number,
  without: ReadonlySet<Saving> | undefined,
  atEvent: Map<bigint, { low: number; high: number } | null>,
) {
  const before = state.last;
  if (state.forgot) {
    for (const vault of state.records.values()) forget(vault);
    state.forgot = false;
  }
  // A vault found before this rule, or named by hand: its history is not known.
  for (const who of state.positions) if (!state.records.has(who)) state.records.set(who, newVault('unknown'));
  // The samples bound the price of an event only if they are close together and no switch came between.
  const switched = state.switched.test || state.switched.admin;
  const known = !!before && !!before.valid && s.valid && !switched && s.now - before.now <= maxGap;
  const prices = [before?.cents, s.cents].map(Number).filter((c) => c > 0);
  const around = { low: Math.min(...prices), high: Math.max(...prices), known };
  for (const action of state.inbox) {
    const vault = state.records.get(action.user);
    const exact = atEvent.get(action.block);
    if (vault) note(vault, action.kind, exact ? { ...exact, known: true } : around, s.now);
  }
  state.inbox.length = 0;
  state.acted.clear();

  // A test switch is shown to whoever pressed it. Without a sender, to every owner who was just here.
  for (const by of state.pressed) {
    if (by) state.pressers.set(by, s.now);
    else state.unnamed = true;
  }
  state.pressed.length = 0;
  if (!s.real) state.unnamed = false;
  for (const [who, vault] of state.records) {
    if (state.unnamed) vault.bystander = false;
    else if (state.pressers.size > 0) {
      const at = state.pressers.get(who);
      vault.bystander = at === undefined || s.now - at >= ACTIVE_SECONDS;
    }
    // Pressing a switch is an owner's act as much as a transaction with the vault.
    if (state.pressers.has(who) && state.switched.test) vault.actedAt = s.now;
    if (!s.real) vault.shown = false;
    if (!vault.borrowed) continue;
    if (state.switched.admin) vault.forced = true;
    if (state.switched.test) {
      if (without?.has('switches')) vault.forced = true;
      else if (s.real && isTester(vault, s.now)) vault.shown = true;
    }
    // A switch came between two looks: a check since then may not have seen what the vault saw.
    if (switched && before && vault.checkedAt !== null && vault.checkedAt >= before.now) {
      vault.covered = null;
      vault.tested = true;
    }
    if (!s.real && vault.tested) switchOver(vault);
  }
  if (state.switched.test) state.switchedAt = s.now;
  state.switched = { test: false, admin: false };
  // A window beginning is judged on the real session: a forced one is not news about the market.
  if (before && windowBegan(before.real ?? before, s.real ?? s)) {
    for (const vault of state.records.values()) safeAgain(vault);
  }
  state.last = s;
}

/**
 * The cheaper pass: safe.ts says who is checked. For the daily cap, forced checks go first and then the highest
 * safe price: in the simulation this left slightly fewer sales missed than serving the latest owners first
 * (sim/results/order.txt).
 */
async function runSafe(
  chain: Chain,
  state: State,
  options: CycleOptions,
  safe: { routine: number; interval: number; without?: ReadonlySet<Saving> },
  stopped: () => boolean,
): Promise<CycleResult> {
  const tool = tools(chain, options, stopped);
  const { result, canPay, attempt, accrueFirst } = tool;

  await attempt('events', () => discover(chain, state, options.logRange, stopped));
  // Without a full read of the events nothing is applied: they stay for the next pass.
  if (result.errors.length === 0) {
    await attempt('price', async () => {
      const s = await chain.signals();
      const prices = new Map<bigint, { low: number; high: number } | null>();
      for (const { block } of state.inbox) {
        if (!prices.has(block)) prices.set(block, (await chain.priceAt?.(block)) ?? null);
      }
      applyEvents(state, s, 3 * safe.interval, safe.without, prices);
      // The jump guard looks at the real price, so a test price is no reason to show it anything.
      const real = { ...(s.real ?? s), now: s.now };
      if (real.valid && real.confirmed) state.priceRead ??= { cents: Number(real.cents), at: s.now };
      if (priceNeedsReading(state, real) && chain.readPrice && (await canPay(s.strict && s.open))) {
        await chain.readPrice();
        state.priceRead = { cents: Number(real.cents), at: s.now };
      }
    });
  }

  const now = state.last?.now ?? 0;
  const exposed = [...state.records].sort(
    ([, a], [, b]) => Number(b.forced) - Number(a.forced) || safePrice(b, false, now) - safePrice(a, false, now),
  );
  for (const [user, vault] of exposed) {
    if (!state.positions.has(user)) continue;
    await attempt(`tick ${user}`, async () => {
      const signals = await chain.signals();
      const rule: SafeRule = { routine: safe.routine, cooldown: await chain.cooldown(), without: safe.without };
      const judged = judgedOn(vault, signals, signals.real, signals.now, rule);
      if (judged.valid && Number(judged.cents) >= safePrice(vault, judged.strict, signals.now)) safeAgain(vault);
      const { phase, startedAt } = await chain.position(user);
      const reason = safeDue(vault, signals, phase, signals.now, rule, signals.real);
      if (!reason) return;
      const real = signals.real ?? signals;
      const closing = real.open && real.strict;
      // Somebody's run is under way, most likely the owner's on the website: it is left to them for a while.
      if (reason === 'pending') {
        if (startedAt && signals.now - startedAt < (closing ? CLOSING_GRACE : OWNER_GRACE)) return;
      } else if (!closing && ownersTurn(vault, state.switchedAt, signals.now)) return;
      // What a test switch asks for is paid from its own budget; what the real price asks for is not.
      const test =
        !!signals.real &&
        isTester(vault, signals.now) &&
        !(real.valid && Number(real.cents) < safePrice(vault, real.strict, signals.now));
      if (!(await canPay(closing, test))) {
        if (!test) result.leftOut.push(user);
        return;
      }
      result.reasons.push(reason);
      state.charging = test;
      await attempt('ledger', accrueFirst);
      const outcome = await tickPosition(chain, user, stopped).finally(() => (state.charging = false));
      if (outcome === 'completed') result.completed++;
      if (outcome === 'skipped') result.skipped++;
      if (outcome === 'completed' || (outcome === 'skipped' && !signals.valid)) {
        safeChecked(vault, signals, reason, (await chain.signals()).now, rule, signals.real);
      }
    });
  }
  await bookLenders(chain, state, options, safe.routine, stopped, tool);
  return result;
}
