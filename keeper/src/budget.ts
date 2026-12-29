// The daily spending cap. It counts what the keeper's own mined transactions cost, per UTC day: public data.

export interface Spent {
  /** Unix days. */
  day: number;
  wei: bigint;
}

const DAY = 86_400;

const today = (spent: Spent, now: number): Spent => {
  const day = Math.floor(now / DAY);
  return spent.day === day ? spent : { day, wei: 0n };
};

export function addSpend(spent: Spent, wei: bigint, now: number): Spent {
  const { day, wei: before } = today(spent, now);
  return { day, wei: before + wei };
}

/**
 * Whether another tick may start. Ordinary work stops at three quarters of the cap; the last quarter is for
 * the ticks before a long market close. A tick that has started is finished, so the cap can be passed by one.
 */
export function maySpend(spent: Spent, cap: bigint, urgent: boolean, now: number): boolean {
  return today(spent, now).wei < (urgent ? cap : (cap * 3n) / 4n);
}
