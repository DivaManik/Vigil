/**
 * Runs `work` every `intervalMs`, measured start to start, until `signal` aborts. A run in progress is
 * allowed to finish; a wait ends at once.
 */
export async function loop(work: () => Promise<void>, intervalMs: number, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    const started = Date.now();
    await work();
    if (signal.aborted) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, Math.max(0, intervalMs - (Date.now() - started)));
      signal.addEventListener("abort", done, { once: true });
    });
  }
}
