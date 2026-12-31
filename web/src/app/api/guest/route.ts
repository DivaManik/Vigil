// POST /api/guest { address }. Settings are read from the server environment only; see .env.example.
import { createPublicClient, createWalletClient, http, isHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { limitStoreFromEnv } from "@/lib/guest/limits.ts";
import { answer, createGuestFaucet, dailyLimitsFromEnv } from "@/lib/guest/server.ts";

export const runtime = "nodejs";
export const maxDuration = 60; // three transactions, each waited for

let handler: ((request: Request) => Promise<Response>) | null = null;

function fromEnv() {
  const { GUEST_FAUCET_KEY: key, GUEST_IP_SALT: ipSalt, GUEST_RPC_URL: rpc } = process.env;
  const store = limitStoreFromEnv(process.env);
  if (!key || !isHex(key) || key.length !== 66 || !ipSalt || !store) return null;
  const transport = http(rpc || "https://bsc-testnet-rpc.publicnode.com");
  return createGuestFaucet({
    publicClient: createPublicClient({ chain: bscTestnet, transport }),
    walletClient: createWalletClient({ account: privateKeyToAccount(key), chain: bscTestnet, transport }),
    store,
    ipSalt,
    dailyLimits: dailyLimitsFromEnv(process.env),
  });
}

export async function POST(request: Request) {
  handler ??= fromEnv();
  return handler ? handler(request) : answer({ ok: false, reason: "not-set-up" });
}
