// A busy node may refuse a transaction because its queue is full. It has then not taken it, so asking
// again cannot send it twice, and another node behind the same address may have room.
const TRIES = 10;
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 2_000));

export async function submit<T>(send: () => Promise<T>, wait: () => Promise<void> = pause): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await send();
    } catch (error) {
      const { message, details } = error as { message?: string; details?: string };
      if (attempt >= TRIES || !/txpool is full/i.test(`${message} ${details}`)) throw error;
      await wait();
    }
  }
}
