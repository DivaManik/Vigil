// What the price writer does, without the network: when a price is posted to PriceBoard, when a source is not
// believed, and when the price source is asked to record the closing price. Prices have 18 decimals.

/** A change this large is posted as soon as the board allows. */
export const CHANGE_BPS = 50n;
/** What PriceBoard is deployed with. The writer reads the board's own; the simulation and tests use these. */
export const BOARD_LIMITS: BoardLimits = { maxAge: 5_400, minInterval: 600, maxStepBps: 1_500n };

/** The board's limits: how long a price lasts, how soon after a post another is taken (seconds), and how far. */
export interface BoardLimits {
  maxAge: number;
  minInterval: number;
  maxStepBps: bigint;
}

/**
 * The price to post on the way from `posted` to `price`: the price itself, or the furthest the board takes,
 * `abs(new - old) * 10000 <= old * maxStepBps` in integers. The price source's jump guard uses the same test.
 */
export function stepToward(posted: bigint, price: bigint, maxStepBps: bigint): bigint {
  if (posted === 0n) return price;
  const most = (posted * maxStepBps) / 10_000n;
  if (price > posted + most) return posted + most;
  return price < posted - most ? posted - most : price;
}

/** An unchanged price is posted again at four ninths of its life (40 of 90 minutes): one miss leaves another. */
export const renewAfter = ({ maxAge, minInterval }: Pick<BoardLimits, 'maxAge' | 'minInterval'>) =>
  Math.max(minInterval, Math.floor((maxAge * 4) / 9));
/** Both servers must give the same price within this. */
export const AGREE_BPS = 50n;
/**
 * A reading this far from the last stored one is read again, and once more a minute later, before it is posted.
 * In 1,500 hourly moves of the price from 1 November to 29 December 2026, one was over 3% (6.1%); 99.9% were
 * under 1.7%. The board's own limit of 15% a post stands whatever this does.
 */
export const ALARM_BPS = 300n;
/** No reading is held this close to the price's expiry, or to the end of a session. */
const EXPIRY_MARGIN = 300;
const CLOSE_MARGIN = 180;

export const farFrom = (reference: bigint, price: bigint) =>
  (price > reference ? price - reference : reference - price) * 10_000n > reference * ALARM_BPS;

/** Whether a far reading may wait a minute: not one already waited for, nor where waiting could cost a price. */
export function mayHold(
  view: { heldLast: boolean; postedAt: number; now: number; close: number },
  limits: Pick<BoardLimits, 'maxAge'>,
): boolean {
  return (
    !view.heldLast &&
    view.now - view.postedAt < limits.maxAge - EXPIRY_MARGIN &&
    (view.close === 0 || view.close - view.now > CLOSE_MARGIN)
  );
}

/** Outside $10 to $10,000 the source is taken to be broken (wrong units, wrong asset). */
const LOWEST = 10n * 10n ** 18n;
const HIGHEST = 10_000n * 10n ** 18n;
/** The part of a real session in which `read()` records its closing price (VenusPriceSource). */
export const CLOSING_WINDOW = 1_800;
/** How long after a failed or unconfirmed recording it is tried again. */
export const CLOSE_RETRY = 120;

const DAY = 86_400;

export interface WriterState {
  /** What the board holds; price 0 before the first post. */
  posted: { price: bigint; at: number };
  /** Posts made in the UTC day `day`. */
  posts: { day: number; count: number };
}

export function newWriterState(): WriterState {
  return { posted: { price: 0n, at: 0 }, posts: { day: 0, count: 0 } };
}

const movedBps = (from: bigint, to: bigint) => ((to > from ? to - from : from - to) * 10_000n) / from;

/** The price the servers agree on, or why there is none. It is never made up from one answer. */
export function agreed(answers: bigint[]): { price: bigint } | { refused: string } {
  if (answers.length < 2) return { refused: 'fewer than two servers gave a price' };
  const [a, b] = [answers[0]!, answers[1]!];
  if (a < LOWEST || a > HIGHEST || b < LOWEST || b > HIGHEST) return { refused: 'price out of range' };
  if (movedBps(a, b) > AGREE_BPS) return { refused: 'the two servers disagree' };
  return { price: a };
}

/** `price` is what to post; `catchingUp`: the real price is further away than one step. */
export type Decision = { post: 'change' | 'renewal' | 'close'; price: bigint; catchingUp: boolean } | { wait: string };

/**
 * What goes to the board now, for the real price `price`. `maxPosts` a day, of which enough are kept back that
 * every remaining renewal can still be made. `close` is the end of the running real session, 0 outside one.
 */
export function decide(
  state: WriterState,
  price: bigint,
  now: number,
  maxPosts: number,
  limits: BoardLimits,
  close = 0,
): Decision {
  const { posted } = state;
  const day = Math.floor(now / DAY);
  const count = state.posts.day === day ? state.posts.count : 0;
  if (count >= maxPosts) return { wait: 'the posts of this day are used up' };
  // The board refuses it.
  if (posted.price > 0n && now - posted.at < limits.minInterval) return { wait: 'too soon after the last post' };
  const next = stepToward(posted.price, price, limits.maxStepBps);
  const catchingUp = next !== price;
  const post = (kind: 'change' | 'renewal' | 'close'): Decision => ({ post: kind, price: next, catchingUp });
  const renew = renewAfter(limits);
  if (posted.price === 0n || now - posted.at >= renew - 60) return post('renewal');
  // The closing price is read from the board: in its window the board gets a fresh price, and every change.
  if (close !== 0 && close - now <= CLOSING_WINDOW) {
    return posted.at < close - CLOSING_WINDOW || next !== posted.price ? post('close') : { wait: 'no change to post' };
  }
  if (movedBps(posted.price, next) < CHANGE_BPS) return { wait: 'no change to post' };
  // A board far from the market is put right even with the posts kept for renewals.
  if (catchingUp) return post('change');
  const renewalsLeft = Math.ceil(((day + 1) * DAY - now) / renew);
  return count < maxPosts - renewalsLeft ? post('change') : { wait: 'posts are kept for the renewals' };
}

export function notePost(state: WriterState, price: bigint, now: number): void {
  const day = Math.floor(now / DAY);
  state.posts = { day, count: (state.posts.day === day ? state.posts.count : 0) + 1 };
  state.posted = { price, at: now };
}

/** Public values about the closing price, all from one block. Times in seconds; 0 as the contracts give it. */
export interface CloseView {
  now: number;
  /** `calendar.currentSessionClose()` and `previousSessionClose()`: real sessions only. */
  current: number;
  previous: number;
  /** `priceSource.lastClose()`: the session of the record. */
  recorded: number;
  /** The recorded price is not the one on the board. */
  differs?: boolean;
}

/** Whether `priceSource.read()` is due: in the closing window, until the record is this session's and current. */
export function closeDue(view: CloseView, lastTry: number): boolean {
  return (
    view.current !== 0 &&
    view.current - view.now <= CLOSING_WINDOW &&
    (view.recorded !== view.current || !!view.differs) &&
    view.now - lastTry >= CLOSE_RETRY
  );
}

/** True when the last session ended without a record: loans are refused until the next open. */
export function closeMissed(view: CloseView): boolean {
  return view.current === 0 && view.previous !== 0 && view.recorded !== view.previous;
}
