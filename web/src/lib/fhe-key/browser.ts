// The key files as this site serves them, in the shape the SDK takes (`fheEncryptionKey`).
import type { KeyInfo, KeyPart } from "./server.ts";

let loaded: Promise<{ info: KeyInfo; publicKey: Uint8Array; crs: Uint8Array }> | null = null;

async function load(request: typeof fetch) {
  const ask = async (path: string) => {
    const answer = await request(path, { signal: AbortSignal.timeout(170_000) });
    if (!answer.ok) throw new Error(`${path} answered ${answer.status}`);
    return answer;
  };
  const info = (await (await ask("/api/fhe-key")).json()) as KeyInfo;
  const file = async (part: KeyPart) => new Uint8Array(await (await ask(`/api/fhe-key?part=${part}&id=${info[part].id}`)).arrayBuffer());
  const [publicKey, crs] = await Promise.all([file("publicKey"), file("crs")]);
  return { info, publicKey, crs };
}

/** Kept for the page; a failed load is forgotten, so the next press asks again. */
export async function siteKey(relayerUrl: string, chainId: number, request: typeof fetch = fetch) {
  loaded ??= load(request);
  const mine = loaded;
  mine.catch(() => {
    if (loaded === mine) loaded = null;
  });
  const { info, publicKey, crs } = await mine;
  return {
    publicKeyBytes: { id: info.publicKey.id, bytes: publicKey },
    crsBytes: { id: info.crs.id, capacity: info.crs.capacity, bytes: crs },
    metadata: { relayerUrl, chainId },
  };
}
