// Counters behind the guest faucet's limits. A serverless host runs many short-lived instances, so the
// counters have to live in one shared store with an atomic increment: Redis (Upstash's REST API here).

export interface Limit {
  key: string;
  max: number;
}

export interface LimitStore {
  /** Takes one unit of every limit, or none of them if any is already used up. */
  reserve(limits: Limit[], ttlSeconds: number): Promise<boolean>;
  /** Gives the units back. Only for a request that sent nothing. */
  release(limits: Limit[]): Promise<void>;
}

/** For one long-running process (local development). Counts are lost on restart. */
export function memoryStore(): LimitStore {
  const counts = new Map<string, number>();
  const add = (limits: Limit[], by: number) => limits.forEach(({ key }) => counts.set(key, (counts.get(key) ?? 0) + by));
  return {
    async reserve(limits) {
      if (limits.some(({ key, max }) => (counts.get(key) ?? 0) >= max)) return false;
      add(limits, 1);
      return true;
    },
    async release(limits) {
      add(limits, -1);
    },
  };
}

export function redisStore(url: string, token: string, request: typeof fetch = fetch): LimitStore {
  async function transaction(commands: (string | number)[][]) {
    const response = await request(`${url.replace(/\/$/, "")}/multi-exec`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify(commands),
      cache: "no-store",
    });
    const replies = (await response.json()) as { result?: number; error?: string }[];
    if (!response.ok || !Array.isArray(replies) || replies.some((r) => r.error)) throw new Error("limit store failed");
    return replies.map((r) => Number(r.result));
  }
  const release = async (limits: Limit[]) => void (await transaction(limits.map(({ key }) => ["DECR", key])));
  return {
    // Increment first, then judge: two instances can never both take the last unit.
    async reserve(limits, ttlSeconds) {
      const replies = await transaction(limits.flatMap(({ key }) => [["INCR", key], ["EXPIRE", key, ttlSeconds]]));
      if (limits.every(({ max }, i) => replies[i * 2]! <= max)) return true;
      await release(limits);
      return false;
    },
    release,
  };
}

/**
 * Redis when it is configured. Memory only when the operator says this is a single process, so that a
 * serverless deployment without a shared store refuses instead of running with limits that do not hold.
 */
export function limitStoreFromEnv(env: Record<string, string | undefined>): LimitStore | null {
  if (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN) {
    return redisStore(env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_REST_TOKEN);
  }
  return env.GUEST_LIMITS_IN_MEMORY === "1" ? memoryStore() : null;
}
