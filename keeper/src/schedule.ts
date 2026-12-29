// When a vault is ticked. Only public data goes in, and the rule is the same for every vault.
//
// A tick is due when public data changed since the vault's last tick (price, price flags, session), when
// its owner acted, when a plan is unfinished, and otherwise once a heartbeat.
//
// One thing leaves no public trace: whether a tick sold. A capped sale takes at most 5% of the stock and the
// next one needs the cooldown (D13), so after anything that can create a need to sell, the vault is ticked
// again a cooldown later, `followUps` times. Fifteen covers the most capped sales a position can need: 14, from
// health 1.05 (below it the sale is uncapped) up to the highest guard, Very careful before a long close (2.1),
// after which the vault no longer sells. A smaller `followUps` leaves the rest to later ticks; `longCloseFollowUps`
// keeps the full run before a long close, when there is no later.

/** Public values of the price source and the calendar. */
export interface Signals {
  cents: bigint;
  valid: boolean;
  confirmed: boolean;
  possiblyStale: boolean;
  open: boolean;
  preClose: boolean;
  strict: boolean;
}

/** Times in seconds. */
export interface Schedule {
  heartbeat: number;
  /** The vault's sale cooldown: 1800, or 120 in demo mode. */
  cooldown: number;
  followUps: number;
  /** More follow-ups while the strict target applies (before and through a long close). */
  longCloseFollowUps?: number;
}

/** What the keeper remembers about a vault. */
export interface Watch {
  tickedAt: number;
  signals: Signals;
  /** Follow-ups still owed, and the time from which the next one counts. */
  left: number;
  countedAt: number;
  /** When to tick again, ascending. */
  at: number[];
}

/**
 * `new`: the first tick of a vault that may have a sale outstanding, after the keeper (re)started. `opened`: a
 * vault opened since, still empty. `choices`: the owner changed their choices, the only owner call that can
 * leave a vault below its guard. `owner`: any other owner call.
 */
export type Reason =
  'new' | 'opened' | 'choices' | 'owner' | 'pending' | 'price' | 'session' | 'follow-up' | 'heartbeat';
export type Acted = 'choices' | 'owner' | null;

const sellable = (s: Signals) => s.valid && s.open && s.confirmed;

export function due(
  watch: Watch | undefined,
  signals: Signals,
  phase: number,
  acted: Acted,
  now: number,
  rule: Schedule,
  openedSinceStart = false,
): Reason | null {
  if (phase !== 0) return 'pending';
  if (!watch) return openedSinceStart ? 'opened' : 'new';
  if (acted) return acted;
  const seen = watch.signals;
  if (
    signals.cents !== seen.cents ||
    signals.valid !== seen.valid ||
    signals.confirmed !== seen.confirmed ||
    signals.possiblyStale !== seen.possiblyStale
  ) {
    return 'price';
  }
  if (signals.open !== seen.open || signals.preClose !== seen.preClose || signals.strict !== seen.strict) {
    return 'session';
  }
  if (watch.at.length > 0 && now >= watch.at[0]!) return 'follow-up';
  return now - watch.tickedAt >= rule.heartbeat ? 'heartbeat' : null;
}

/** True when the change since the last tick can make the vault want to sell. */
function needsSelling(seen: Signals, signals: Signals) {
  return (
    !sellable(seen) ||
    signals.cents < seen.cents ||
    (signals.strict && !seen.strict) ||
    signals.possiblyStale !== seen.possiblyStale
  );
}

/** The watch after a tick that saw `signals` and ended at `now`. */
export function completed(
  watch: Watch | undefined,
  signals: Signals,
  reason: Reason,
  now: number,
  rule: Schedule,
): Watch {
  const base = { tickedAt: now, signals };
  if (!sellable(signals)) return { ...base, left: 0, countedAt: now, at: [] };

  let left = watch?.left ?? 0;
  let countedAt = watch?.countedAt ?? now;
  // Whatever the tick was called, it does the work of a follow-up whose time has come.
  const followedUp = !!watch && watch.at.length > 0 && now >= watch.at[0]!;
  const risk = reason === 'new' || reason === 'choices' || (!!watch && needsSelling(watch.signals, signals));
  if (risk) {
    left = signals.strict ? Math.max(rule.followUps, rule.longCloseFollowUps ?? 0) : rule.followUps;
    countedAt = now;
  } else if (followedUp && now - countedAt >= rule.cooldown) {
    left -= 1;
    countedAt = now;
  }
  if (left <= 0) return { ...base, left: 0, countedAt, at: [] };

  // A sale may have happened just now, so there must be a tick a cooldown from here. A time already waiting
  // stays where it is, since the sale may also have been earlier: the keeper cannot tell. Two times are kept,
  // the earliest and the latest, so there are never more than two follow-ups in a cooldown.
  const step = Math.max(1, Math.floor(rule.cooldown / 6));
  const at = (watch?.at ?? []).filter((t) => t > now);
  if (risk || followedUp) {
    const next = Math.ceil((now + rule.cooldown) / step) * step;
    if (!at.includes(next)) at.push(next);
  }
  at.sort((a, b) => a - b);
  return { ...base, left, countedAt, at: at.length > 2 ? [at[0]!, at.at(-1)!] : at };
}
