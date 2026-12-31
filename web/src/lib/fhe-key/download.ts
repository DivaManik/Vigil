// Downloads a whole file, however often it stops. Zama's public key and CRS sit on S3, and from some of its
// addresses the answer simply stops after a few hundred KB, without an error and without ending; the SDK waits on
// it for ever. Others only trickle. So a quiet or very slow connection is dropped and the rest asked for on a new one
// (a Range request).

export interface DownloadOptions {
  request?: typeof fetch;
  /** A connection that brings less than `minBytes` in this long is given up. */
  idleMs?: number;
  minBytes?: number;
  /** Attempts in a row that bring nothing new before giving up. */
  deadTries?: number;
  totalMs?: number;
}

export async function downloadWhole(url: string, { request = fetch, idleMs = 4_000, minBytes = 100_000, deadTries = 5, totalMs = 150_000 }: DownloadOptions = {}) {
  let parts: Uint8Array[] = [];
  let have = 0;
  let total = 0;
  const end = Date.now() + totalMs;
  for (let dead = 0; dead < deadTries && Date.now() < end; ) {
    const before = have;
    const stop = new AbortController();
    let mark = have;
    const timer = setInterval(() => {
      if (have - mark < minBytes) stop.abort();
      mark = have;
    }, idleMs);
    try {
      const response = await request(url, { headers: have ? { range: `bytes=${have}-` } : {}, signal: stop.signal, cache: "no-store" });
      if (!response.ok || !response.body) throw new Error(`answered ${response.status}`);
      if (response.status !== 206) [parts, have, mark] = [[], 0, 0];
      total = Number(response.headers.get("content-range")?.split("/")[1] ?? response.headers.get("content-length") ?? 0);
      const reader = response.body.getReader();
      while (Date.now() < end) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        have += value.length;
      }
      // Without a stated size, an answer that ends is taken as whole.
      if (!total && Date.now() < end) total = have;
    } catch {
      // dropped, refused or gone quiet: ask again for what is missing
    } finally {
      clearInterval(timer);
      stop.abort();
    }
    if (total && have === total) {
      const file = new Uint8Array(total);
      let at = 0;
      for (const part of parts) {
        file.set(part, at);
        at += part.length;
      }
      return file;
    }
    dead = have > before ? 0 : dead + 1;
  }
  throw new Error(`Download stopped at ${have} of ${total || "?"} bytes: ${url}`);
}
