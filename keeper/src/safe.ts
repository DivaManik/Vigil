// The cheaper rule for when a vault is checked: a safe price per vault, from public data only.
//
// Every successful borrow or stock withdrawal leaves the vault at or above its target health T at the price of
// that moment, and the guardian does nothing above its guard G. So a vault needs no check until the price has
// fallen below G/T of that price, the anchor. The owner's choice is private, so the highest G/T of the three is
// used: 1.4/1.7 in ordinary hours, 1.9/2.0 while the strict target of a long close applies. Debt only grows by
// interest, so the safe price rises with the highest borrower rate times the age of the anchor.
//
// What cannot be seen is always taken at its worst: a refused borrow looks like a successful one, so the anchor
// only rises; a capped sale leaves no trace, so follow-ups are counted from the worst health the public data allows.
//
// Three more things follow from public data and save checks:
// - A sale's money goes to the debt, so savings come only from a profit lock. A vault that no check could ever
//   have locked for has none, and while nothing can be sold its check would only book interest.
// - Once a run of checks and follow-ups is complete, the vault is at or above its guard at that price, whatever
//   happened in secret. The next fall is counted from there, not from the anchor again.
// - While a test price or a forced session is on, only a vault whose owner acted in the last day is judged on
//   what the vault sees. The others are judged on the real price and session, and wait if those are fine.

import type { Signals } from './schedule.ts';

export const YEAR = 365 * 86_400;
/** The highest of the three borrower rates (VaultCore.refreshRate: 500, 700, 1200). */
export const MAX_BORROW_RATE = 0.12;
/** An action's price is only sampled once a read: the anchor is taken this much above the samples. */
export const SAMPLE_MARGIN = 1.01;
export const RATIO = 14 / 17;
export const STRICT_RATIO = 19 / 20;
/** The smallest profit lock trigger, and the step between two checks on a rise. */
const LOCK_TRIGGER = 1.1;
const RISE_STEP = 1.02;
/** Target and guards of the three cautions (docs/vault-spec.md 4). */
const CAUTIONS = [
  { target: 1.7, guard: 1.4, strict: 1.6 },
  { target: 2.0, guard: 1.6, strict: 1.9 },
  { target: 2.3, guard: 1.8, strict: 2.1 },
];
/** Below this health a sale is uncapped (VaultCore.EMERGENCY_HF). */
const UNCAPPED_BELOW = 1.05;
/** Most capped sales a position can need before health is back at its guard. */
export const MOST_SALES = 14;
/** How long after an owner's action the test switches are checked for that owner. */
export const ACTIVE_SECONDS = 86_400;

/** What is remembered about one vault. Everything in it comes from public data. Prices in cents. */
export interface Vault {
  /** A `Borrowed` event was seen, or the history is not known. A vault that never borrowed is not checked. */
  borrowed: boolean;
  /** No safe price can be given: the price at an action is not known. */
  unknown: boolean;
  /** The owner changed choices after borrowing: the target of the last borrow no longer bounds the guard. */
  changed: boolean;
  /** The highest price at which health may only just meet the target. Only rises. */
  anchor: number;
  anchorAt: number;
  /** The lowest price the profit lock can be measuring from; null before the first deposit. */
  floor: number | null;
  /** The highest price a check has looked at for a profit lock since the owner last acted. */
  high: number | null;
  /** The price of the check that the current fall is measured from; null: none, so any fall is checked. */
  low: number | null;
  /** Follow-ups still owed for capped sales, and when the next one is due. */
  left: number;
  next: number | null;
  checkedAt: number | null;
  /** A check is owed whatever the price: choices, savings withdrawal, a test switch, an admin action. */
  forced: boolean;
  /** The vault may hold savings: some check could have locked a gain. Never goes back. */
  savings: boolean;
  /** At `price`, at time `at`, the vault was at or above its guard (the strict one if `strict`). */
  covered: { price: number; at: number; strict: boolean } | null;
  /** When the owner last did something, as far as the keeper saw. */
  actedAt: number | null;
  /** Checked while a test switch was on: looked at afresh once it is over. */
  tested: boolean;
  /** A test switch is on and its sender is the owner: one check shows them its effect. */
  shown?: boolean;
  /** Somebody else pressed the test switches: this vault is judged on the real price. */
  bystander?: boolean;
}

export type Kind = 'deposit' | 'borrow' | 'withdraw' | 'repay' | 'savings' | 'choices' | 'ticked';

/** The lowest and highest price sampled around an event; `known` is false when the samples cannot bound it. */
export interface Around {
  low: number;
  high: number;
  known: boolean;
}

export type SafeReason = 'pending' | 'forced' | 'below' | 'follow-up' | 'rise' | 'routine';

/** The savings on top of the safe price, named so that the simulation can leave one out and price it. */
export type Saving = 'closed' | 'follow-ups' | 'switches';

export interface SafeRule {
  /** Seconds between two routine checks, for interest. */
  routine: number;
  cooldown: number;
  /** For the simulation only. */
  without?: ReadonlySet<Saving>;
}

export function newVault(history: 'known' | 'unknown'): Vault {
  const unknown = history === 'unknown';
  return {
    borrowed: unknown,
    unknown,
    changed: false,
    anchor: 0,
    anchorAt: 0,
    floor: unknown ? 0 : null,
    high: null,
    low: null,
    left: 0,
    next: null,
    checkedAt: null,
    forced: false,
    savings: unknown,
    covered: null,
    actedAt: null,
    tested: false,
  };
}

/** The vault's events may be incomplete: nothing about it can be assumed any more. */
export function forget(v: Vault): void {
  v.borrowed = v.unknown = v.savings = true;
  v.floor = 0;
  v.high = v.low = null;
  v.covered = null;
}

function raise(v: Vault, price: number, now: number) {
  if (price > v.anchor) {
    v.anchor = price;
    v.anchorAt = now;
  }
}

const lockPossible = (v: Vault, cents: number) => v.floor !== null && cents >= v.floor * LOCK_TRIGGER;

export function note(v: Vault, kind: Kind, around: Around, now: number): void {
  if (kind !== 'ticked') v.actedAt = now;
  // These can take health below what the last checks established.
  if (kind === 'borrow' || kind === 'withdraw' || kind === 'choices') v.covered = null;
  switch (kind) {
    case 'deposit':
      v.floor = Math.min(v.floor ?? Infinity, around.known ? around.low : 0);
      v.high = null;
      return;
    case 'borrow':
    case 'withdraw':
      // A withdrawal before any borrow leaves no debt to guard.
      if (kind === 'withdraw' && !v.borrowed) return;
      v.borrowed = true;
      if (around.known) raise(v, Math.ceil(around.high * SAMPLE_MARGIN), now);
      else v.unknown = true;
      v.high = v.low = null;
      v.checkedAt ??= now;
      return;
    case 'repay':
      // Health only improves; a profit lock may have become possible.
      v.high = null;
      return;
    case 'savings':
      v.forced = true;
      return;
    case 'choices':
      if (v.borrowed) v.changed = v.forced = true;
      v.high = null;
      return;
    case 'ticked':
      // Somebody's check: it may have locked a gain, which leaves the target met at that price only.
      if (!around.known) v.savings = true;
      if (lockPossible(v, around.high)) {
        v.savings = true;
        v.covered = null;
        if (v.borrowed) raise(v, around.high, now);
      }
  }
}

const interest = (since: number, now: number) => 1 + (MAX_BORROW_RATE * Math.max(0, now - since)) / YEAR;
const growth = (v: Vault, now: number) => interest(v.anchorAt, now);
/** After a change of choices the last borrow may have met only the lowest target, under the highest guard. */
const LOWEST_TARGET = CAUTIONS[0]!.target;
const HIGHEST = { guard: CAUTIONS[2]!.guard, strict: CAUTIONS[2]!.strict };

/** Below this price the vault may need the guardian. */
export function safePrice(v: Vault, strict: boolean, now: number): number {
  if (v.unknown) return Infinity;
  const ratio = v.changed ? (strict ? HIGHEST.strict : HIGHEST.guard) / LOWEST_TARGET : strict ? STRICT_RATIO : RATIO;
  return v.anchor * ratio * growth(v, now);
}

/** Most capped sales a vault can need at this price, whatever its owner chose. */
export function salesNeeded(v: Vault, cents: number, strict: boolean, now: number): number {
  const held = v.covered;
  if (v.unknown && !held) return MOST_SALES;
  let most = 0;
  for (const c of CAUTIONS) {
    // The lowest health this owner can have: from the last borrow, or from the last complete run of checks.
    const borrowed = v.unknown ? 0 : ((v.changed ? LOWEST_TARGET : c.target) * cents) / (v.anchor * growth(v, now));
    const checked = held ? ((held.strict ? c.strict : c.guard) * cents) / (held.price * interest(held.at, now)) : 0;
    const lowest = Math.max(borrowed, checked);
    const guard = strict ? c.strict : c.guard;
    if (lowest >= guard) continue;
    // Below 1.05 the sale is uncapped and one is enough. The bound may be below it while the vault itself is
    // not, so the capped sales are counted from 1.05 at the lowest.
    let sales = 0;
    let stock = 1;
    let debt = 0.7 / Math.max(lowest, UNCAPPED_BELOW);
    while (sales < MOST_SALES && (0.7 * stock) / debt < guard) {
      debt -= stock * 0.05 * 0.995;
      stock *= 0.95;
      sales++;
    }
    most = Math.max(most, sales);
  }
  return most;
}

const sellable = (s: Signals) => s.valid && s.open && s.confirmed;

/**
 * Public changes that concern every vault: a check made before them did not cover what is possible now. A
 * pre-close or long-close window beginning, a sale becoming possible again, or the stale flag changing.
 */
export function windowBegan(before: Signals, after: Signals): boolean {
  return (
    (after.preClose && !before.preClose) ||
    (after.strict && !before.strict) ||
    (sellable(after) && !sellable(before)) ||
    after.possiblyStale !== before.possiblyStale
  );
}

export const isActive = (v: Vault, now: number) => v.actedAt !== null && now - v.actedAt < ACTIVE_SECONDS;
/** Judged on what the vault sees while a test switch is on. */
export const isTester = (v: Vault, now: number) => isActive(v, now) && !v.bystander;

/** True while a test switch is on and this vault is judged on the real price and session instead. */
const waits = (v: Vault, real: Signals | undefined, now: number, rule: SafeRule): real is Signals =>
  !!real && !isTester(v, now) && !rule.without?.has('switches');

/** The values a vault is judged on: `seen` is what the vault sees, `real` is given while a test switch is on. */
export const judgedOn = (v: Vault, seen: Signals, real: Signals | undefined, now: number, rule: SafeRule): Signals =>
  waits(v, real, now, rule) ? real : seen;

/** Why a vault is checked now, or null. */
export function safeDue(
  v: Vault,
  seen: Signals,
  phase: number,
  now: number,
  rule: SafeRule,
  real?: Signals,
): SafeReason | null {
  if (phase !== 0) return 'pending';
  // Without a price a check only books interest, which the next one does as well.
  if (!v.borrowed || !seen.valid) return null;
  const waiting = waits(v, real, now, rule);
  const s = judgedOn(v, seen, real, now, rule);
  if (!s.valid) return null;
  // Nothing can be sold or locked and there are no savings to repay from: the same, only interest.
  if (!v.savings && !rule.without?.has('closed') && !(sellable(seen) && sellable(s))) return null;
  if ((v.forced || (v.shown && !!real)) && !waiting) return 'forced';
  const cents = Number(s.cents);
  if (cents < safePrice(v, s.strict, now)) {
    if (v.low === null || cents < v.low) return 'below';
    if (v.left > 0 && v.next !== null && now >= v.next) return 'follow-up';
  }
  if (waiting) return null;
  if (sellable(s) && !s.possiblyStale && lockPossible(v, cents) && (v.high === null || cents >= v.high * RISE_STEP)) {
    return 'rise';
  }
  return v.checkedAt === null || now - v.checkedAt >= rule.routine ? 'routine' : null;
}

/** Notes a completed check that saw `seen`, with `real` as for `safeDue`. */
export function safeChecked(
  v: Vault,
  seen: Signals,
  reason: SafeReason,
  now: number,
  rule: SafeRule,
  real?: Signals,
): void {
  const s = judgedOn(v, seen, real, now, rule);
  // A check this soon after the last one cannot sell if that one did.
  const cooled = v.checkedAt !== null && now - v.checkedAt < rule.cooldown;
  v.checkedAt = now;
  if (!waits(v, real, now, rule)) v.forced = v.shown = false;
  if (real) v.tested = true;
  if (!seen.valid || !s.valid) return;
  const cents = Number(s.cents);
  if (cents < safePrice(v, s.strict, now)) {
    const following = reason === 'follow-up';
    const needed = salesNeeded(v, cents, s.strict, now);
    // This check is itself the first of the sales that may be needed.
    const after = cooled || rule.without?.has('follow-ups') ? needed : Math.max(0, needed - 1);
    v.left = sellable(s) ? (following ? Math.min(v.left - 1, after) : after) : 0;
    // A follow-up at a higher price may stop selling there, so the fall is measured from the highest one.
    v.low = following ? Math.max(v.low ?? cents, cents) : cents;
    v.next = v.left > 0 ? now + rule.cooldown : null;
    // The run is complete: whichever check sold or did not, the vault is at its guard at this price. Not so
    // under a test switch, where the vault may have sold nothing, or with a price too doubtful to sell on fully.
    if (v.left === 0 && !real && sellable(s) && !s.possiblyStale && !rule.without?.has('follow-ups')) {
      v.covered = { price: v.low * SAMPLE_MARGIN, at: now, strict: s.strict };
    }
  } else {
    safeAgain(v);
  }
  // What the vault saw decides what it could have locked.
  if (sellable(seen) && !seen.possiblyStale) {
    const price = Number(seen.cents);
    v.high = Math.max(v.high ?? price, price);
    if (lockPossible(v, price)) {
      v.savings = true;
      v.covered = null;
      raise(v, price, now);
    }
  }
}

/** The price is at or above the safe price: the next fall below it is checked afresh. */
export function safeAgain(v: Vault): void {
  v.low = v.next = null;
  v.left = 0;
}

/** A test switch was on: what was judged under it says nothing about the real price. */
export function switchOver(v: Vault): void {
  safeAgain(v);
  v.high = null;
  v.tested = false;
}
