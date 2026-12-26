// GATE PROTOTYPE (G6): the server side of the guest wallet. Shape of a Next.js route handler (POST).
// Server-only: GUEST_FAUCET_KEY stays in the server env. Never expose it to the browser.
import { type Address, type PublicClient, type WalletClient, isAddress, parseAbi, parseEther } from 'viem';

export const TSLAB: Address = '0x10d63B1203E5A0719AbbE927C8BFc87135b2F129';
export const GAS_GRANT = parseEther('0.004');
export const STOCK_GRANT = 10n * 10n ** 18n;

const abi = parseAbi(['function faucet(uint256)', 'function transfer(address,uint256) returns (bool)']);

export type GuestFaucetDeps = {
  publicClient: PublicClient;
  walletClient: WalletClient; // carries the faucet account
  dailyCap?: number;
  now?: () => number;
};

export function createGuestFaucet({ publicClient, walletClient, dailyCap = 50, now = Date.now }: GuestFaucetDeps) {
  // In memory only: a serverless deployment needs a shared store for these limits.
  const served = new Map<string, number>();
  let queue: Promise<unknown> = Promise.resolve(); // one faucet account, so one grant at a time (nonces)

  async function grant(guest: Address) {
    const account = walletClient.account!;
    const chain = walletClient.chain;
    const balance = await publicClient.getBalance({ address: account.address });
    if (balance < GAS_GRANT * 2n) return { status: 503, body: { error: 'The test faucet is empty. Use your own wallet.' } };

    const hashes: `0x${string}`[] = [];
    const wait = async (hash: `0x${string}`) => {
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error(`transaction ${hash} reverted`);
      hashes.push(hash);
    };
    await wait(await walletClient.sendTransaction({ account, chain, to: guest, value: GAS_GRANT }));
    // The Venus faucet mints to its caller, so mint to the faucet account and forward.
    await wait(await walletClient.writeContract({ account, chain, address: TSLAB, abi, functionName: 'faucet', args: [STOCK_GRANT] }));
    await wait(await walletClient.writeContract({ account, chain, address: TSLAB, abi, functionName: 'transfer', args: [guest, STOCK_GRANT] }));
    return { status: 200, body: { hashes } };
  }

  return async function POST(request: Request): Promise<Response> {
    const { address } = (await request.json().catch(() => ({}))) as { address?: string };
    if (!address || !isAddress(address)) return Response.json({ error: 'Invalid address' }, { status: 400 });

    const day = Math.floor(now() / 86_400_000);
    for (const [key, when] of served) if (when !== day) served.delete(key);
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
    const keys = [`ip:${ip}`, `to:${address.toLowerCase()}`];
    if (keys.some((key) => served.has(key)) || served.size >= dailyCap * 2)
      return Response.json({ error: 'Rate limit reached. Try again tomorrow or use your own wallet.' }, { status: 429 });
    for (const key of keys) served.set(key, day); // reserve before any await

    const run = queue.then(() => grant(address));
    queue = run.catch(() => {});
    try {
      const { status, body } = await run;
      if (status !== 200) for (const key of keys) served.delete(key);
      return Response.json(body, { status });
    } catch {
      for (const key of keys) served.delete(key);
      return Response.json({ error: 'The faucet transaction failed. Use your own wallet.' }, { status: 502 });
    }
  };
}
