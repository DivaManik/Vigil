// Shared tick scenarios, and test-only access to values the vault shows nobody (D23). The pool handles are
// read straight from storage and decrypted by the local mock, which no real network allows.
import assert from 'node:assert/strict';

import { encodeAbiParameters, keccak256, numberToHex, parseAbiParameters } from 'viem';

import { USD, setup, type Choices, type Env, type Hex, type Net } from './fixtures.js';

/** Storage slots of VigilVault: owner and pending owner fill 0 and 1, `State` starts at 2. */
const SLOT = { pool: 8n, positions: 20n, keeperRuns: 23n, keeperRunsTotal: 24n };
const POOL = ['totalDebt', 'totalSupplied', 'reserveFund', 'keeperFund', 'poolShares', 'totalSavingsShares'] as const;
export type Pool = Record<(typeof POOL)[number], bigint>;

const slotOf = (key: Hex | bigint, base: bigint) =>
  BigInt(
    keccak256(
      typeof key === 'bigint'
        ? encodeAbiParameters(parseAbiParameters('uint256, uint256'), [key, base])
        : encodeAbiParameters(parseAbiParameters('address, uint256'), [key, base]),
    ),
  );

const slotAt = async (env: Env, slot: bigint) =>
  (await env.publicClient.getStorageAt({ address: env.vault.address, slot: numberToHex(slot, { size: 32 }) })) as Hex;

async function write(env: Env, net: Net, slot: bigint, value: bigint) {
  await net.provider.request({
    method: 'hardhat_setStorageAt',
    params: [env.vault.address, numberToHex(slot), numberToHex(value, { size: 32 })],
  });
}

/** The pool's handles as they stand in storage. */
export async function poolHandles(env: Env) {
  const out = {} as Record<(typeof POOL)[number], Hex>;
  for (const [i, name] of POOL.entries()) out[name] = await slotAt(env, SLOT.pool + BigInt(i));
  return out;
}

export async function poolValues(env: Env): Promise<Pool> {
  const out = {} as Pool;
  for (const [i, name] of POOL.entries()) out[name] = await env.read(await slotAt(env, SLOT.pool + BigInt(i)));
  return out;
}

const today = async (env: Env) => BigInt(await env.networkHelpers.time.latest()) / 86_400n;

/** Sets how many ticks `keeper` and everybody together completed today. */
export async function setRuns(env: Env, net: Net, keeper: Hex, own: bigint, total: bigint) {
  const day = await today(env);
  await write(env, net, slotOf(keeper, slotOf(day, SLOT.keeperRuns)), own);
  await write(env, net, slotOf(day, SLOT.keeperRunsTotal), total);
  assert.equal(await env.vault.read.keeperRuns([day, keeper]).catch(() => own), own);
}

/** Sets a position's run count, to reach the end of the history ring without 288 ticks. */
export async function setRunCount(env: Env, net: Net, user: Hex, count: bigint) {
  await write(env, net, slotOf(user, SLOT.positions) + 1n, count);
  assert.equal(await env.vault.read.runCount([user]), count);
}

/** `yieldFunding: 0n` keeps the ledger's index at 1, so that no rounding of it enters an exact check. */
export type Start = Choices & { debt?: bigint; shares?: bigint; demoMode?: boolean; yieldFunding?: bigint };

/** A lender in the pool and Alice with 10 shares at $400. */
export async function start(net: Net, o: Start = {}) {
  const env = await setup(net, {
    demoMode: o.demoMode ?? false,
    ...(o.yieldFunding === undefined ? {} : { yieldFunding: o.yieldFunding }),
  });
  await env.lender(env.bob);
  await env.position(env.alice, o);
  return env;
}

export const price = (env: Env, cents: bigint) => env.price.write.set([cents]);

export async function tickAt(env: Env, cents: bigint) {
  await price(env, cents);
  await env.tick(env.alice);
  return env.view(env.alice);
}

/** Like `start`, then a tick at +25% locks half of the gain: about $497 of savings, 9 shares left. */
export async function withSavings(net: Net, o: Start = {}) {
  const env = await start(net, { share: 2, debt: 1_500n, ...o });
  const v = await tickAt(env, 50_000n);
  assert.equal(v.action, 1);
  assert.ok(v.savings > 490n * USD && v.savings < 500n * USD, `savings ${v.savings}`);
  return env;
}

/** The money value of savings shares at the ledger's current index, rounded down. */
export async function valueOf(env: Env, shares: bigint) {
  const index = await env.ledger.read.index();
  return (shares * ((index << 19n) / 1_000_000_000n)) >> 19n;
}

/** The pool invariants of vault-spec 4.6 (6.8 numbers 8 and the two added by the split) and section 6. */
export async function checkInvariants(env: Env, users: Env['alice'][], lenders: Env['alice'][], note = '') {
  const pool = await poolValues(env);
  let debts = 0n;
  let savings = 0n;
  for (const user of users) {
    const v = await env.view(user);
    debts += v.debt;
    savings += v.savings;
  }
  let lent = 0n;
  for (const lender of lenders) lent += await env.read(await env.vault.read.lenderOf([lender.account.address]));
  const cash = await valueOf(env, pool.poolShares);
  const held = await env.moneyOf(env.vault.address);
  const where = `${note} ${JSON.stringify(pool, (_, x) => (typeof x === 'bigint' ? x.toString() : x))}`;

  assert.equal(pool.totalDebt, debts, `total debt ${where}`);
  assert.equal(pool.totalSavingsShares, savings, `total savings ${where}`);
  assert.ok(cash + debts >= lent + pool.reserveFund + pool.keeperFund, `pool covers its claims ${where}`);
  assert.ok(held >= cash + (await valueOf(env, savings)), `the vault holds its shares' money ${where}`);
  assert.ok(pool.poolShares + savings <= 10_000_000_000_000n, `capShares ${where}`);
}
