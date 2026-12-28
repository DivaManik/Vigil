// How long keeper-timed.mjs runs: a number of seconds, or up to RUN_UNTIL, which survives restarts.
export function runWindow(env, argument, now) {
  if (env.RUN_UNTIL) {
    const end = Date.parse(env.RUN_UNTIL);
    if (Number.isNaN(end)) throw new Error('RUN_UNTIL must be a time such as 2027-01-05T00:00:00Z.');
    return { seconds: Math.max(0, Math.floor((end - now) / 1000)), end };
  }
  const seconds = Number(argument);
  if (!(seconds > 0)) throw new Error('Give the number of seconds, or set RUN_UNTIL.');
  return { seconds, end: null };
}

/** The timer fires within a few seconds of the end; anything before that is a stop from outside. */
export const endedEarly = (end, now) => end !== null && now < end - 5_000;
