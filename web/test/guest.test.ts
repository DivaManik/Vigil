// T-26. No network: the chain is a mock JSON-RPC that decodes every signed transaction it is given.
import { createPublicClient, createWalletClient, custom, decodeFunctionData, keccak256, parseEther, parseTransaction, toHex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { describe, expect, it } from "vitest";
import { GUEST_PROBLEMS } from "../src/content/copy.ts";
import { fundGuest, guestAccount, guestStore, guestWallets } from "../src/lib/guest/client.ts";
import { limitStoreFromEnv, memoryStore, redisStore, type LimitStore, redisFromEnv } from "../src/lib/guest/limits.ts";
import { clientIp, createGuestFaucet, dailyLimitsFromEnv, DEFAULT_LIMITS } from "../src/lib/guest/server.ts";
import { GAS_GRANT, STOCK_GRANT, TSLAB, TSLAB_ABI } from "../src/lib/guest/shared.ts";
import { POST } from "../src/app/api/guest/route.ts";

function mockChain({ balance = parseEther("1"), chainId = 97, faucetReverts = false, down = false, nonceClash = 0 } = {}) {
  const sent: { to: string; value: bigint; call: string | null; args: readonly unknown[] }[] = [];
  const transport = custom(
    {
      async request({ method, params }: { method: string; params?: any }) {
        if (down) throw new Error("connection refused");
        switch (method) {
          case "eth_chainId": return toHex(chainId);
          case "eth_getBalance": return toHex(balance);
          case "eth_getTransactionCount": return toHex(sent.length);
          case "eth_estimateGas": return toHex(100_000);
          case "eth_gasPrice": return toHex(100_000_000);
          case "eth_maxPriorityFeePerGas": return toHex(100_000_000);
          case "eth_blockNumber": return "0x2";
          case "eth_getBlockByNumber": return { number: "0x1", baseFeePerGas: "0x0", timestamp: "0x1", transactions: [] };
          case "eth_call":
            if (faucetReverts) throw new Error("execution reverted");
            return "0x";
          case "eth_sendRawTransaction": {
            if (nonceClash-- > 0) throw new Error("nonce too low");
            const tx = parseTransaction(params[0]);
            const decoded = tx.data ? decodeFunctionData({ abi: TSLAB_ABI, data: tx.data }) : null;
            sent.push({ to: tx.to!.toLowerCase(), value: tx.value ?? 0n, call: decoded?.functionName ?? null, args: decoded?.args ?? [] });
            return keccak256(params[0]);
          }
          case "eth_getTransactionReceipt":
            return { status: "0x1", transactionHash: params[0], blockNumber: "0x1", blockHash: params[0], logs: [] };
          default: throw Object.assign(new Error(`method not found: ${method}`), { code: -32601 });
        }
      },
    },
    { retryCount: 0 },
  );
  return { sent, transport };
}

const address = () => privateKeyToAccount(generatePrivateKey()).address; // throwaway, never stored or funded

function faucet(options: Parameters<typeof mockChain>[0] = {}, store: LimitStore = memoryStore()) {
  const chain = mockChain(options);
  const account = privateKeyToAccount(generatePrivateKey());
  const handler = createGuestFaucet({
    publicClient: createPublicClient({ chain: bscTestnet, transport: chain.transport, pollingInterval: 5 }),
    walletClient: createWalletClient({ account, chain: bscTestnet, transport: chain.transport }),
    store,
    ipSalt: "salt",
  });
  const post = async (to: unknown, ip = "203.0.113.1") => {
    const response = await handler(
      new Request("http://local/api/guest", { method: "POST", headers: { "x-real-ip": ip }, body: JSON.stringify({ address: to }) }),
    );
    return { status: response.status, body: await response.json() };
  };
  return { ...chain, account, post };
}

describe("guest faucet route", () => {
  it("sends 0.006 tBNB, then mints TSLAB and forwards it to the address", async () => {
    const t = faucet();
    const guest = address();
    expect(await t.post(guest)).toMatchObject({ status: 200, body: { ok: true, stock: "sent" } });
    expect(t.sent).toEqual([
      { to: guest.toLowerCase(), value: GAS_GRANT, call: null, args: [] },
      { to: TSLAB.toLowerCase(), value: 0n, call: "faucet", args: [STOCK_GRANT] },
      { to: TSLAB.toLowerCase(), value: 0n, call: "transfer", args: [guest, STOCK_GRANT] },
    ]);
  });

  it("sends gas only when the TSLAB faucet refuses", async () => {
    const t = faucet({ faucetReverts: true });
    expect(await t.post(address())).toMatchObject({ body: { ok: true, stock: "self" } });
    expect(t.sent).toHaveLength(1);
  });

  it("limits per address, per IP and per day, and sends nothing past a limit", async () => {
    const t = faucet();
    const guest = address();
    await t.post(guest);
    expect(await t.post(guest, "203.0.113.2")).toEqual({ status: 429, body: { ok: false, reason: "limit" } });
    for (let i = 1; i < DEFAULT_LIMITS.perIp; i++) expect((await t.post(address())).status).toBe(200);
    expect((await t.post(address())).status).toBe(429);
    const before = t.sent.length;
    for (let i = DEFAULT_LIMITS.perIp; i < DEFAULT_LIMITS.total; i++) expect((await t.post(address(), `198.51.100.${i}`)).status).toBe(200);
    expect((await t.post(address(), "192.0.2.9")).status).toBe(429);
    expect(t.sent.length).toBe(before + (DEFAULT_LIMITS.total - DEFAULT_LIMITS.perIp) * 3);
  });

  it("reads the daily limits from the environment", () => {
    expect(dailyLimitsFromEnv({})).toEqual({ perAddress: 1, perIp: 10, total: 50 });
    const env = { GUEST_LIMIT_PER_ADDRESS: "2", GUEST_LIMIT_PER_IP: "25", GUEST_LIMIT_TOTAL: "0" };
    expect(dailyLimitsFromEnv(env)).toEqual({ perAddress: 2, perIp: 25, total: 0 });
    expect(dailyLimitsFromEnv({ GUEST_LIMIT_PER_IP: "many", GUEST_LIMIT_TOTAL: "-1" })).toEqual(DEFAULT_LIMITS);
  });

  it("holds the address limit when requests arrive together", async () => {
    const t = faucet();
    const guest = address();
    const replies = await Promise.all([t.post(guest, "203.0.113.1"), t.post(guest, "203.0.113.2")]);
    expect(replies.map((r) => r.status).sort()).toEqual([200, 429]);
  });

  it.each([
    ["an empty faucet", { balance: GAS_GRANT }, 503, "empty"],
    ["an RPC failure", { down: true }, 502, "rpc"],
    ["an RPC for another chain", { chainId: 56 }, 503, "not-set-up"],
  ])("says so for %s, sends nothing and does not use up the limit", async (_, options, status, reason) => {
    const store = memoryStore();
    const guest = address();
    const bad = faucet(options, store);
    expect(await bad.post(guest)).toEqual({ status, body: { ok: false, reason } });
    expect(bad.sent).toHaveLength(0);
    expect((await faucet({}, store).post(guest)).status).toBe(200);
  });

  it("repeats a send that lost its nonce to another instance", async () => {
    const t = faucet({ nonceClash: 1 });
    expect((await t.post(address())).body).toMatchObject({ ok: true, stock: "sent" });
    expect(t.sent).toHaveLength(3);
  });

  it("refuses a bad address, and is off without settings", async () => {
    expect((await faucet().post("not-an-address")).status).toBe(400);
    const response = await POST(new Request("http://local/api/guest", { method: "POST", body: JSON.stringify({ address: address() }) }));
    expect(await response.json()).toEqual({ ok: false, reason: "not-set-up" });
  });

  it("never hands a store a raw IP address", async () => {
    const keys: string[] = [];
    const inner = memoryStore();
    const t = faucet({}, { ...inner, reserve: (limits, ttl) => (keys.push(...limits.map((l) => l.key)), inner.reserve(limits, ttl)) });
    await t.post(address(), "203.0.113.77");
    expect(keys).toHaveLength(3);
    expect(keys.join()).not.toContain("203.0.113");
  });

  it("reads the address the proxy added, and groups IPv6 by /64", () => {
    expect(clientIp(new Headers({ "x-forwarded-for": "1.1.1.1, 203.0.113.5" }))).toBe("203.0.113.5");
    expect(clientIp(new Headers({ "x-real-ip": "2001:db8::1" }))).toBe(clientIp(new Headers({ "x-real-ip": "2001:0db8:0:0:ffff::2" })));
  });
});

describe("limit storage", () => {
  it("refuses to run without a shared store unless told there is one process", () => {
    expect(limitStoreFromEnv({})).toBeNull();
    expect(limitStoreFromEnv({ GUEST_LIMITS_IN_MEMORY: "1" })).not.toBeNull();
    expect(limitStoreFromEnv({ UPSTASH_REDIS_REST_URL: "https://x", UPSTASH_REDIS_REST_TOKEN: "t" })).not.toBeNull();
  });

  it("counts in Redis with one transaction and gives units back over the limit", async () => {
    const counts = new Map<string, number>();
    const request = (async (url: string, init: RequestInit) => {
      expect(url).toBe("https://redis.example/multi-exec");
      const commands = JSON.parse(init.body as string) as [string, string][];
      return Response.json(
        commands.map(([name, key]) => {
          if (name !== "EXPIRE") counts.set(key, (counts.get(key) ?? 0) + (name === "INCR" ? 1 : -1));
          return { result: counts.get(key) };
        }),
      );
    }) as typeof fetch;
    const store = redisStore("https://redis.example/", "t", request);
    const limits = [{ key: "a", max: 1 }, { key: "b", max: 5 }];
    expect(await store.reserve(limits, 60)).toBe(true);
    expect(await store.reserve(limits, 60)).toBe(false);
    expect([...counts.values()]).toEqual([1, 1]);
  });
});

describe("guest wallet in the browser", () => {
  const reply = (body: unknown) => {
    const bodies: string[] = [];
    const request = (async (_: string, init: RequestInit) => (bodies.push(init.body as string), Response.json(body))) as typeof fetch;
    return { bodies, request };
  };

  it("sends the server the address and nothing else, and keeps one wallet", async () => {
    guestWallets.forgetAll();
    const { bodies, request } = reply({ ok: true, gasHash: "0x01", stock: "sent" });
    await fundGuest({ request });
    const { address } = guestAccount();
    expect(bodies).toEqual([JSON.stringify({ address })]);
    expect(guestStore.get()).toEqual({ state: "funded", address });
  });

  it("calls the faucet itself when the server sent gas only", async () => {
    guestWallets.forgetAll();
    const chain = mockChain();
    await fundGuest({ request: reply({ ok: true, gasHash: `0x${"1".repeat(64)}`, stock: "self" }).request, transport: chain.transport });
    expect(guestStore.get().state).toBe("funded");
    expect(chain.sent).toEqual([{ to: TSLAB.toLowerCase(), value: 0n, call: "faucet", args: [STOCK_GRANT] }]);
  });

  it("reports each problem, including a server that cannot be reached", async () => {
    for (const reason of ["empty", "limit", "rpc"] as const) {
      guestWallets.forgetAll();
      await fundGuest({ request: reply({ ok: false, reason }).request });
      expect(guestStore.get()).toMatchObject({ state: "problem", reason });
      expect(GUEST_PROBLEMS[reason]).toMatch(/use your own wallet/i);
    }
    guestWallets.forgetAll();
    await fundGuest({ request: (async () => Promise.reject(new Error("offline"))) as typeof fetch });
    expect(guestStore.get()).toMatchObject({ state: "problem", reason: "rpc" });
  });
});

describe("where the counters are", () => {
  it("reads Upstash's names, or the ones Vercel's integration creates, and needs both halves", () => {
    expect(redisFromEnv({ KV_REST_API_URL: "https://a", KV_REST_API_TOKEN: "t" })).toEqual({ url: "https://a", token: "t" });
    expect(redisFromEnv({ UPSTASH_REDIS_REST_URL: "https://b", UPSTASH_REDIS_REST_TOKEN: "u", KV_REST_API_URL: "https://a", KV_REST_API_TOKEN: "t" })).toEqual({ url: "https://b", token: "u" });
    expect(redisFromEnv({ KV_REST_API_URL: "https://a" })).toBeNull();
    expect(limitStoreFromEnv({ KV_REST_API_URL: "https://a", KV_REST_API_TOKEN: "t" })).not.toBeNull();
  });
});
