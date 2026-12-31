// A plain-number model of the vault, its price and its owners, behind the keeper's own Chain interface, so that
// the simulation runs the real cycle, schedule and writer code. No network, no FHE, floating point throughout.
import type { Action, Address, Chain, Position, Step, Switch } from '../src/chain.ts';
import { newState, OWNER_GRACE, runCycle, type CycleOptions, type State } from '../src/cycle.ts';
import type { Kind, Saving } from '../src/safe.ts';
import type { Signals } from '../src/schedule.ts';
import { BOARD_LIMITS, CLOSING_WINDOW, closeDue, decide, newWriterState, notePost } from '../src/writer.ts';

export const HOUR = 3_600;
export const DAY = 86_400;
/** Saturday 2 January 2027 00:00 UTC, the day deployment is assumed. */
export const START = Date.UTC(2027, 0, 2) / 1000;
const POLL = 60;
const COOLDOWN = 120;
const JUMP = 0.15 + 1e-9;
const CONFIRM = 600;
const TARGET = [1.7, 2.0, 2.3];
const GUARD = [1.4, 1.6, 1.8];
const STRICT = [1.6, 1.9, 2.1];
const RATE = 0.12;

/** Gas of one transaction, from the testnet run of 29 December 2026 and estimates for the new ones. */
export const GAS = { check: 10_500_000, ledger: 420_000, lender: 1_100_000, read: 90_000, post: 55_000 };
export const GAS_PRICE_GWEI = 0.1;
export const tbnb = (gas: number) => (gas * GAS_PRICE_GWEI) / 1e9;

export type Scenario = 'calm' | 'falling' | 'crashing' | 'rising' | 'long-close' | 'switches';

/** A small seeded generator, so that a run can be repeated. */
export function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** US sessions of January 2027 (EST): 14:30 to 21:00 UTC, Monday to Friday, without 1 and 18 January. */
function sessionOf(day: number): boolean {
  const weekday = (day + 4) % 7;
  const holiday = day === Date.UTC(2027, 0, 1) / 1000 / DAY || day === Date.UTC(2027, 0, 18) / 1000 / DAY;
  return weekday !== 0 && weekday !== 6 && !holiday;
}
const OPEN = 14.5 * HOUR;
const CLOSE = 21 * HOUR;

export function calendar(t: number) {
  const day = Math.floor(t / DAY);
  const clock = t % DAY;
  const open = sessionOf(day) && clock >= OPEN && clock < CLOSE;
  const long = !sessionOf(day + 1);
  const preClose = open && CLOSE - clock <= (long ? 4 : 1) * HOUR;
  let strict: boolean;
  if (!sessionOf(day)) strict = true;
  else if (clock < OPEN) strict = !sessionOf(day - 1);
  else if (clock >= CLOSE) strict = long;
  else strict = long && CLOSE - clock <= 4 * HOUR;
  const current = open ? day * DAY + CLOSE : 0;
  let previous = 0;
  for (let d = day; d > day - 10 && !previous; d--)
    if (sessionOf(d) && d * DAY + CLOSE <= t) previous = d * DAY + CLOSE;
  return { open, preClose, strict, current, previous };
}

/** The mainnet price in dollars for every poll. */
export function path(scenario: Scenario, days: number, seed: number): number[] {
  const rnd = random(seed);
  const steps = Math.ceil((days * DAY) / POLL);
  const out: number[] = [];
  let noise = 0;
  for (let i = 0; i < steps; i++) {
    const t = START + i * POLL;
    const part = i / steps;
    const { open } = calendar(t);
    // A mean-reverting wobble of about one percent; a third as lively while closed.
    noise += (rnd() - 0.5) * (open ? 0.0014 : 0.0005) - noise * 0.003;
    let trend = 1;
    if (scenario === 'falling') trend = 1 - 0.4 * Math.min(1, part * 1.4);
    if (scenario === 'rising') trend = 1 + 0.6 * Math.min(1, part * 1.4);
    // Thirty percent in one hour of the first Monday, and a second leg of fifteen at once on the Wednesday.
    const monday = Date.UTC(2027, 0, 4, 16) / 1000;
    if (scenario === 'crashing') {
      trend = 1 - 0.3 * Math.min(1, Math.max(0, (t - monday) / HOUR));
      if (t >= monday + 2 * DAY) trend *= 0.83;
    }
    // Falls of five percent over each weekend and holiday, partly won back.
    if (scenario === 'long-close') trend = calendar(t).strict && !open ? 0.86 : 1 - 0.06 * part;
    out.push(400 * trend * (1 + noise));
  }
  return out;
}

export interface Owner {
  who: Address;
  stock: number;
  debt: number;
  savings: number;
  caution: number;
  trigger: number;
  gain: number;
  anchor: number;
  lastSell: number;
  /** When the debt was last brought up to date, and what it was at the last check. */
  accruedAt: number;
  checkedDebt: number;
  borrows: boolean;
  runs: bigint;
  phase: number;
}

export class World implements Chain {
  t = START;
  block = 0n;
  board = { price: 0, at: 0 };
  multiplier = { value: 1, until: 0 };
  forced: { mode: Pick<Signals, 'open' | 'preClose' | 'strict'> | null; until: number } = { mode: null, until: 0 };
  reference = 0;
  jump: { since: number; up: boolean } | null = null;
  close = { cents: 0, session: 0 };
  owners = new Map<Address, Owner>();
  borrowers = new Set<Address>();
  lenders: Address[] = [];
  logs: { block: bigint; kind: Kind | 'open' | 'lender' | 'switch'; who: Address; id: number; by?: Address }[] = [];
  actedAt = new Map<Address, number>();
  sent = { check: 0, ledger: 0, lender: 0, read: 0, post: 0 };
  writerReads = 0;
  private events = 0;
  /** The price the vault saw in each block with an event, in cents: `priceAt`. */
  prices = new Map<bigint, number>();
  /** When an owner's own unfinished run began. */
  startedAt = new Map<Address, number>();
  /** Set to run the keeper as it was before it asked for the price at an action and left owners' runs alone. */
  noPriceAt = false;

  emit(kind: Kind | 'open' | 'lender' | 'switch', who: Address, by?: Address) {
    if (kind === 'borrow') this.borrowers.add(who);
    if (kind !== 'ticked' && kind !== 'switch' && kind !== 'lender') this.actedAt.set(who, this.t);
    this.logs.push({ block: this.block, kind, who, id: this.events++, by });
    if (this.fresh()) this.prices.set(this.block, Math.floor(this.price() * 100));
  }

  session() {
    const real = calendar(this.t);
    const mode = this.forced.mode && this.t < this.forced.until ? this.forced.mode : null;
    return { ...real, ...mode };
  }

  private fresh() {
    return this.board.at > 0 && this.t - this.board.at <= BOARD_LIMITS.maxAge;
  }

  private confirmed() {
    const raw = this.board.price;
    if (!this.reference || Math.abs(raw - this.reference) <= this.reference * JUMP) return true;
    return !!this.jump && this.jump.up === raw > this.reference && this.t - this.jump.since >= CONFIRM;
  }

  /** The dollar price the vault sees: with the test switch, in whole cents. */
  price() {
    const scale = this.t < this.multiplier.until ? this.multiplier.value : 1;
    return Math.floor(this.board.price * scale * 100) / 100;
  }

  /** VenusPriceSource.read(). */
  read() {
    if (!this.fresh()) return;
    const raw = this.board.price;
    const { current } = calendar(this.t);
    const confirmed = this.confirmed();
    if (current && current - this.t <= 1_800 && confirmed)
      this.close = { cents: Math.floor(raw * 100), session: current };
    if (confirmed) {
      this.reference = raw;
      this.jump = null;
    } else if (!this.jump || this.jump.up !== raw > this.reference) {
      this.jump = { since: this.t, up: raw > this.reference };
    }
  }

  async signals(): Promise<Signals & { now: number; real?: Signals }> {
    const valid = this.fresh();
    const look = (
      dollars: number,
      { open, preClose, strict }: { open: boolean; preClose: boolean; strict: boolean },
    ) => ({
      cents: valid ? BigInt(Math.floor(dollars * 100)) : 0n,
      valid,
      confirmed: valid && this.confirmed(),
      possiblyStale: false,
      open,
      preClose,
      strict,
    });
    const seen = { ...look(this.price(), this.session()), now: this.t };
    const switched = this.t < this.multiplier.until || (!!this.forced.mode && this.t < this.forced.until);
    return switched ? { ...seen, real: look(this.board.price, calendar(this.t)) } : seen;
  }

  async head() {
    return this.block;
  }

  async users(from: bigint, to: bigint) {
    const hit = this.logs.filter((l) => l.block >= from && l.block <= to);
    const positions: Address[] = [];
    const lenders: Address[] = [];
    const actions: Action[] = [];
    const switches: Switch[] = [];
    for (const l of hit) {
      if (l.kind === 'open') positions.push(l.who);
      else if (l.kind === 'lender') lenders.push(l.who);
      else if (l.kind === 'switch') switches.push({ id: `s${l.id}`, block: l.block, test: true, by: l.by });
      else actions.push({ id: `a${l.id}`, block: l.block, user: l.who, kind: l.kind });
    }
    return { positions, lenders, actions, switches };
  }

  async priceAt(block: bigint) {
    const cents = this.noPriceAt ? undefined : this.prices.get(block);
    return cents === undefined ? null : { low: cents, high: cents };
  }

  async cooldown() {
    return COOLDOWN;
  }

  async position(user: Address): Promise<Position> {
    const o = this.owners.get(user)!;
    const startedAt = this.noPriceAt || !o.phase ? 0 : this.startedAt.get(user);
    return { phase: o.phase, stale: false, runs: o.runs, startedAt };
  }

  async canPay() {
    return true;
  }

  async ledgerDue() {
    return true;
  }

  async accrueLedger() {
    this.sent.ledger++;
  }

  async accrueLender() {
    this.sent.lender++;
  }

  async readPrice() {
    this.sent.read++;
    this.read();
  }

  async tick(step: Step, user: Address) {
    const o = this.owners.get(user)!;
    if (step === 'tickAccrue') {
      this.read();
      o.phase = this.fresh() ? 1 : 0;
      this.startedAt.set(user, this.t);
      return;
    }
    if (step !== 'tickFinish') {
      o.phase++;
      return;
    }
    this.guardian(o);
    o.phase = 0;
    o.runs++;
    this.sent.check++;
    this.emit('ticked', user);
  }

  accrue(o: Owner) {
    o.debt *= 1 + (RATE * (this.t - o.accruedAt)) / (365 * DAY);
    o.accruedAt = this.t;
  }

  health(o: Owner, price = this.price(), debt = o.debt) {
    return debt > 0.01 ? (o.stock * price * 0.7) / debt : Infinity;
  }

  guardOf(o: Owner) {
    return this.session().strict ? STRICT[o.caution]! : GUARD[o.caution]!;
  }

  /** One complete tick (docs/vault-spec.md 4): savings, then a sale, else a profit lock. */
  guardian(o: Owner) {
    this.accrue(o);
    const price = this.price();
    const net = price * 0.995;
    const { open } = this.session();
    const sellable = open && this.confirmed();
    const before = this.health(o);
    const guard = this.guardOf(o);
    const target = TARGET[o.caution]!;
    if (before < guard) {
      let need = o.debt - (o.stock * price * 0.7) / target;
      const paid = Math.min(need, o.savings);
      o.debt -= paid;
      o.savings -= paid;
      need -= paid;
      if (sellable && need > 0 && this.health(o) < guard) {
        const want = Math.min(o.stock, (need * target) / (target * net - 0.7 * price));
        const cooled = this.t - o.lastSell >= COOLDOWN;
        const sell = before < 1.05 ? want : cooled ? Math.min(want, o.stock * 0.05) : 0;
        if (sell > 0) {
          const repaid = Math.min(sell * net, o.debt);
          o.stock -= sell;
          o.debt -= repaid;
          o.savings += sell * net - repaid;
          o.lastSell = this.t;
        }
      }
    } else if (open && this.confirmed()) {
      if (!o.anchor) o.anchor = price;
      else {
        const amount = this.lockable(o, price);
        if (amount > 0) {
          o.stock -= amount;
          o.savings += amount * net;
          o.anchor = price;
        }
      }
    }
    o.checkedDebt = o.debt;
  }

  lockable(o: Owner, price = this.price()) {
    if (!o.anchor || price < o.anchor * (1 + o.trigger)) return 0;
    const headroom = o.stock - (o.debt * TARGET[o.caution]!) / (price * 0.7);
    return Math.max(0, Math.min(((o.stock * (price - o.anchor)) / price) * o.gain, headroom));
  }

  // ------------------------------------------------------------- owners

  open(o: Owner, shares: number) {
    this.owners.set(o.who, o);
    this.emit('open', o.who);
    this.deposit(o, shares);
  }

  deposit(o: Owner, shares: number) {
    this.read();
    o.stock += shares;
    if (this.fresh() && this.confirmed()) o.anchor = Math.max(o.anchor, this.price());
    this.emit('deposit', o.who);
  }

  /** `part` of the limit; above 1 the request is refused, and looks the same in public. */
  borrow(o: Owner, part: number) {
    if (!this.fresh()) return;
    this.read();
    if (!this.confirmed()) return;
    this.accrue(o);
    const session = this.session();
    let price = this.price();
    let health = TARGET[o.caution]!;
    if (!session.open) {
      if (this.close.session !== session.previous) return;
      price = Math.min(price, this.close.cents / 100);
    }
    if (!session.open || session.preClose) health = 7 / 3;
    const limit = (o.stock * price * 0.7) / health;
    if (part <= 1) o.debt = Math.max(o.debt, limit * part);
    o.checkedDebt = o.debt;
    this.emit('borrow', o.who);
  }

  repay(o: Owner, part: number) {
    this.accrue(o);
    o.debt *= 1 - part;
    this.emit('repay', o.who);
  }

  setChoices(o: Owner, caution: number) {
    o.caution = caution;
    this.emit('choices', o.who);
  }

  withdrawSavings(o: Owner) {
    if (this.health(o) >= TARGET[o.caution]!) o.savings = 0;
    this.emit('savings', o.who);
  }
}

// --------------------------------------------------------------- one run

export interface Result {
  /** Minutes, over all vaults, in which the guardian had something to do and had not done it. */
  missedDefend: number;
  missedLock: number;
  /** The same where only interest since the last check made the difference; and the worst shortfall of health. */
  interestOnly: number;
  worstShortfall: number;
  /** Longest time a moved price stayed unconfirmed, in seconds. */
  longestUnconfirmed: number;
  closesMissed: number;
  /** Profit locks a never-borrowed vault was due and did not get: left out on purpose. */
  unborrowedLocks: number;
  /** Profit locks that waited for a test switch to end: left out on purpose. */
  waitedLocks: number;
  /** Minutes something waited because the owner had just acted and may run the check themselves. */
  heldForOwner: number;
  checks: number;
  posts: number;
  gas: number;
  capReached: boolean;
}

export interface Options {
  scenario: Scenario;
  vaults: number;
  days: number;
  seed: number;
  schedule: 'safe' | 'every';
  /** tBNB a day for the vault checks; unlimited when left out. */
  dailyCap?: number;
  /** False: no owner acts after the start. */
  owners?: boolean;
  /** Called with the world before the first poll and after every one. */
  script?: (world: World, step: number, owners: Owner[]) => void;
  /** Savings of the safe rule to leave out, to price them. */
  without?: Saving[];
}

const FIRST_LOANS = (2 * DAY + 15 * HOUR) / POLL;
const address = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address;

export function newOwner(n: number, rnd: () => number): Owner {
  return {
    who: address(n + 1),
    stock: 0,
    debt: 0,
    savings: 0,
    caution: Math.floor(rnd() * 3),
    trigger: [0.1, 0.2, 0.3][Math.floor(rnd() * 3)]!,
    gain: [0.2, 0.3, 0.5][Math.floor(rnd() * 3)]!,
    anchor: 0,
    lastSell: 0,
    accruedAt: START,
    checkedDebt: 0,
    borrows: n % 5 !== 4,
    runs: 0n,
    phase: 0,
  };
}

/** What owners and visitors do by themselves in this poll. */
function live(world: World, owners: Owner[], rnd: () => number, scenario: Scenario) {
  for (const o of owners) {
    // About one action a day and vault.
    if (rnd() > 1 / (DAY / POLL)) continue;
    const what = rnd();
    if (what < 0.35) {
      if (o.borrows) world.borrow(o, rnd() < 0.3 ? 1.4 : 0.6 + 0.4 * rnd());
    } else if (what < 0.55) world.repay(o, 0.3 * rnd());
    else if (what < 0.7) world.deposit(o, rnd() < 0.5 ? 0.000001 : 1);
    else if (what < 0.8) world.setChoices(o, Math.floor(rnd() * 3));
    else if (what < 0.9) world.withdrawSavings(o);
    else if (o.borrows) world.borrow(o, 1);
  }
  if (scenario !== 'switches' || rnd() > POLL / (8 * HOUR)) return;
  const what = rnd();
  if (what < 0.5) world.multiplier = { value: 0.5 + rnd(), until: world.t + HOUR };
  else if (what < 0.8) {
    const modes = [
      { open: true, preClose: false, strict: false },
      { open: false, preClose: false, strict: false },
      { open: true, preClose: true, strict: true },
      { open: true, preClose: true, strict: false },
    ];
    world.forced = { mode: modes[Math.floor(rnd() * 4)]!, until: world.t + HOUR };
  } else {
    world.multiplier.until = 0;
    world.forced.until = 0;
  }
  world.emit('switch', address(0));
}

export async function simulate(options: Options): Promise<Result> {
  const { scenario, days, seed, schedule } = options;
  const rnd = random(seed * 7919 + options.vaults);
  const mainnet = path(scenario, days, seed);
  const world = new World();
  const writer = newWriterState();
  const state: State = newState(1n);
  let spentDay = -1;
  let spent = 0;
  const cost = () => Object.entries(world.sent).reduce((sum, [k, n]) => sum + n * GAS[k as keyof typeof GAS], 0);
  let dayStartGas = 0;
  let writerGas = 0;
  let capReached = false;
  const cycle: CycleOptions = {
    logRange: 5_000n,
    lendersPerCycle: 5,
    heartbeat: 6 * HOUR,
    followUps: 15,
    safe: schedule === 'safe' ? { routine: 3 * DAY, interval: POLL, without: new Set(options.without) } : undefined,
    maySpend: (urgent) => {
      if (options.dailyCap === undefined) return true;
      spent = tbnb(cost() - writerGas - dayStartGas);
      return spent < (urgent ? options.dailyCap : options.dailyCap * 0.75);
    },
  };
  const result: Result = {
    missedDefend: 0,
    missedLock: 0,
    interestOnly: 0,
    worstShortfall: 0,
    longestUnconfirmed: 0,
    closesMissed: 0,
    unborrowedLocks: 0,
    waitedLocks: 0,
    heldForOwner: 0,
    checks: 0,
    posts: 0,
    gas: 0,
    capReached: false,
  };
  const owners = Array.from({ length: options.vaults }, (_, n) => newOwner(n, rnd));
  let lastCloseTry = 0;
  let switchedAt = -Infinity;
  let switches = 0;
  let unconfirmedSince = 0;
  const closes = new Set<number>();

  const look = () => {
    world.read();
    world.sent.read++;
    writerGas += GAS.read;
  };
  let behind = false;
  const post = (price: number, close: number) => {
    const price18 = BigInt(Math.round(price * 100)) * 10n ** 16n;
    const decision = decide(writer, price18, world.t, 100, BOARD_LIMITS, close);
    if (!('post' in decision)) return false;
    if (decision.catchingUp) look();
    notePost(writer, decision.price, world.t);
    world.board = { price: Number(decision.price) / 1e18, at: world.t };
    world.sent.post++;
    writerGas += GAS.post;
    if (decision.catchingUp || behind) look();
    behind = decision.catchingUp;
    return true;
  };

  for (let step = 0; step < mainnet.length; step++) {
    world.t = START + step * POLL;
    world.block = BigInt(step + 1);
    const day = Math.floor(world.t / DAY);
    if (day !== spentDay) {
      spentDay = day;
      dayStartGas = cost() - writerGas;
    }
    const { current, previous } = calendar(world.t);
    const posted = post(mainnet[step]!, current);
    const inWindow = !!current && current - world.t <= CLOSING_WINDOW;
    const differs = world.close.cents !== Math.floor(world.board.price * 100);
    const due = closeDue({ now: world.t, current, previous, recorded: world.close.session, differs }, lastCloseTry);
    if (due || (posted && inWindow)) {
      lastCloseTry = world.t;
      look();
    }
    if (previous > START && !current && !closes.has(previous)) {
      closes.add(previous);
      if (world.close.session !== previous) result.closesMissed++;
    }

    if (step === 2) {
      owners.forEach((o, n) => {
        world.open(o, 10);
        if (n < 5) world.emit('lender', address(1000 + n));
      });
    }
    // Deployment is on a Saturday, when a first loan is refused: they borrow in the first session, on Monday.
    if (step === FIRST_LOANS) for (const o of owners) if (o.borrows) world.borrow(o, 0.55 + 0.45 * rnd());
    if (step > 60 && options.owners !== false) live(world, owners, rnd, scenario);
    options.script?.(world, step, owners);

    const pressed = world.logs.filter((l) => l.kind === 'switch').length;
    if (pressed > switches) switchedAt = world.t;
    switches = pressed;

    const { capReached: held, errors } = await runCycle(world, state, cycle, () => false);
    if (errors.length) throw new Error(errors[0]);
    capReached ||= held;
    if (step < 3) continue;

    const s = await world.signals();
    if (s.valid && !s.confirmed) {
      unconfirmedSince ||= world.t;
      result.longestUnconfirmed = Math.max(result.longestUnconfirmed, world.t - unconfirmedSince);
    } else unconfirmedSince = 0;
    if (!s.valid) continue;
    for (const o of owners) {
      world.accrue(o);
      const health = world.health(o);
      const guard = world.guardOf(o);
      const sellable = s.open && s.confirmed;
      // While a test switch is on, a vault whose owner has been away is owed only what the real price asks for
      // and a tick could do; its profit lock waits.
      const waiting = !!s.real && world.t - (world.actedAt.get(o.who) ?? -Infinity) >= DAY;
      const real = calendar(world.t);
      const realGuard = (real.strict ? STRICT : GUARD)[o.caution]!;
      const needed = (at: number, debt: number) =>
        world.health(o, world.price(), debt) < guard &&
        (!waiting || world.health(o, world.board.price, debt) < realGuard) &&
        at > 0;
      // A sale may wait for its follow-up: at most two cooldowns after the last one.
      const canSell =
        sellable && (!waiting || real.open) && o.stock > 0.001 && world.t - o.lastSell >= 2 * COOLDOWN + POLL;
      const able = o.savings > 0.01 || canSell ? 1 : 0;
      // The keeper waits for an owner who was just here, except in a closing window.
      const theirs =
        !(real.open && real.strict) &&
        world.t - Math.max(world.actedAt.get(o.who) ?? -Infinity, switchedAt) < OWNER_GRACE + 2 * POLL;
      if (needed(able, o.debt)) {
        if (theirs) result.heldForOwner++;
        else if (needed(able, o.checkedDebt)) result.missedDefend++;
        else {
          result.interestOnly++;
          result.worstShortfall = Math.max(result.worstShortfall, 1 - health / guard);
        }
      } else if (sellable && health >= guard && world.lockable(o, world.price() / 1.02) > 0.001) {
        // Public data knows a borrower by the `Borrowed` event, not by what the owner meant to do.
        if (!world.borrowers.has(o.who)) result.unborrowedLocks++;
        else if (waiting) result.waitedLocks++;
        else if (theirs) result.heldForOwner++;
        else result.missedLock++;
      }
    }
  }
  result.checks = world.sent.check;
  result.posts = world.sent.post;
  result.gas = cost();
  result.capReached = capReached;
  return result;
}
