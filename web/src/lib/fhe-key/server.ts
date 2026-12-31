// The server's copy of Zama's public key and CRS, fetched once and handed to browsers from this site. Both are
// public. The SDK checks whatever it is given against the chain, so a wrong or old copy is refused there.
import { bscTestnet } from "@zama-fhe/sdk/chains";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { downloadWhole } from "./download.ts";

export const KEY_PARTS = ["publicKey", "crs"] as const;
export type KeyPart = (typeof KEY_PARTS)[number];
export type KeyInfo = Record<KeyPart, { id: string }> & { crs: { capacity: number } };
type Source = Record<KeyPart, { id: string; url: string }>;

const files = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();

let asked: { at: number; source: Promise<Source> } | null = null;

/** Where the relayer says the current files are, asked at most every ten minutes. */
export function keySource(): Promise<Source> {
  if (!asked || Date.now() - asked.at > 600_000) {
    const mine = { at: Date.now(), source: askRelayer() };
    mine.source.catch(() => {
      if (asked === mine) asked = null;
    });
    asked = mine;
  }
  return asked.source;
}

async function askRelayer(request: typeof fetch = fetch): Promise<Source> {
  const answer = await request(`${bscTestnet.relayerUrl}/v2/keyurl`, { signal: AbortSignal.timeout(10_000), cache: "no-store" });
  if (!answer.ok) throw new Error(`keyurl answered ${answer.status}`);
  const { response } = (await answer.json()) as {
    response: {
      fheKeyInfo: { fhePublicKey: { dataId: string; urls: string[] } }[];
      crs: Record<string, { dataId: string; urls: string[] }>;
    };
  };
  const key = response.fheKeyInfo[0]!.fhePublicKey;
  const crs = response.crs["2048"]!;
  return { publicKey: { id: key.dataId, url: key.urls[0]! }, crs: { id: crs.dataId, url: crs.urls[0]! } };
}

/** A whole download is kept on disk, so a restart does not depend on S3. Where the disk is read-only, it is not. */
export async function kept(url: string, folder: string, download: (url: string) => Promise<Uint8Array<ArrayBuffer>>) {
  // The last two parts of the address say which file it is: kind and id.
  const path = join(folder, url.split("/").slice(-2).join("-").replace(/[^\w-]/g, "_"));
  try {
    return new Uint8Array(await readFile(path));
  } catch {
    // not kept yet
  }
  const file = await download(url);
  try {
    await mkdir(folder, { recursive: true });
    await writeFile(`${path}.part`, file);
    await rename(`${path}.part`, path);
  } catch (error) {
    console.warn("fhe-key: not kept:", (error as Error).message);
  }
  return file;
}

/** One download per file, shared by everyone who asks; a failed one is forgotten. */
export function keyFile(url: string) {
  let file = files.get(url);
  if (!file) {
    file = kept(url, join(process.cwd(), ".cache", "fhe-key"), (from) => downloadWhole(from, { idleMs: 3_000 }));
    files.set(url, file);
    file.catch(() => files.delete(url));
  }
  return file;
}

/** Fetches both ahead of the first visitor. */
export async function warm() {
  const source = await keySource();
  await Promise.all(KEY_PARTS.map((part) => keyFile(source[part].url)));
}
