// The daily spending cap. It counts what the keeper's own mined transactions cost, per UTC day: public data.

export interface Spent {
  /** Unix days. */
  day: number;
  /** What was spent on the real price: everything but the checks a test switch asked for. */
  wei: bigint;
  /** Spent on checks a test switch asked for, under its own cap. */
  test?: bigint;
}

const DAY = 86_400;

const today = (spent: Spent, now: number): Spent => {
  const day = Math.floor(now / DAY);
  return spent.day === day ? spent : { day, wei: 0n };
};

export function addSpend(spent: Spent, wei: bigint, now: number, test = false): Spent {
  const before = today(spent, now);
  if (test) return { ...before, test: (before.test ?? 0n) + wei };
  return { ...before, wei: before.wei + wei };
}

/**
 * Whether a check a test switch asked for may start. Its cap is apart from the other one: pressing the test
 * buttons, which anyone can, leaves what is kept for the real price alone.
 */
export function mayTest(spent: Spent, cap: bigint, now: number): boolean {
  return (today(spent, now).test ?? 0n) < cap;
}

/**
 * Whether another tick may start. Ordinary work stops at three quarters of the cap; the last quarter is for
 * the ticks before a long market close. A tick that has started is finished, so the cap can be passed by one.
 */
export function maySpend(spent: Spent, cap: bigint, urgent: boolean, now: number): boolean {
  return today(spent, now).wei < (urgent ? cap : (cap * 3n) / 4n);
}
