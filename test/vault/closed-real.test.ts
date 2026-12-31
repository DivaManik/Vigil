// D38 end to end: the real calendar, VenusPriceSource and PriceBoard behind the vault, with the test
// switches on. Local FHEVM cleartext mock only.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { USD, connect, setup, type Env, type Hex } from './fixtures.js';

// New York 16:00 on Tuesday 5 January 2027.
const CLOSE = 1_799_182_800;
const HOUR = 3_600;
const E18 = 10n ** 18n;

/** Forced modes of UsEquityCalendar. */
const OPEN = 1;
const CLOSED = 2;

/** A $400 board, two hours before the close, and Alice with 10 shares. */
async function real() {
  const net = await connect();
  const { viem, networkHelpers } = net;
  const [admin] = await viem.getWalletClients();
  const asset = await viem.deployContract('MockToken', [18]);
  const calendar = await viem.deployContract('UsEquityCalendar', [1n, 4n, true]);
  await networkHelpers.time.increaseTo(CLOSE - 2 * HOUR);
  const writer = admin!.account.address;
  // The deployed limits: a price lasts 90 minutes, and posts are 10 minutes and at most 15% apart.
  const board = await viem.deployContract('PriceBoard', [asset.address, writer, writer, 5_400n, 600n, 1_500n]);
  await board.write.post([400n * E18]);
  const source = await viem.deployContract('VenusPriceSource', [
    board.address,
    asset.address,
    calendar.address,
    1_500n,
    600n,
    0n,
    true,
  ]);
  const env = await setup(net, {
    demoMode: true,
    priceAt: source.address as Hex,
    calendarAt: calendar.address as Hex,
  });
  await env.lender(env.bob);
  await env.position(env.alice);
  const at = (time: number) => networkHelpers.time.increaseTo(time);
  const post = (dollars: bigint) => board.write.post([dollars * E18]);
  /** The robot's two calls just before the close. */
  async function closeAt(dollars: bigint) {
    await at(CLOSE - 120);
    await post(dollars);
    await source.write.read();
  }
  return { env, board, source, calendar, at, post, closeAt };
}

async function borrowed(env: Env, amount: bigint) {
  await env.call(env.alice, 'borrow', amount);
  return env.moved(env.alice);
}

void describe('closed-market loans on the real calendar, price source and board (D38)', () => {
  void it('lends 30% of the close at night, with a pumped test price held down', async () => {
    const { env, source, post, at, closeAt } = await real();
    await closeAt(400n);
    await at(CLOSE + 2 * HOUR);
    await post(400n);
    await source.write.setPriceOverride([11_000n]);
    assert.equal(await borrowed(env, 1_200n * USD + 1n), 0n);
    assert.equal(await borrowed(env, 1_200n * USD), 1_200n * USD);
    await env.call(env.alice, 'withdrawStock', 1n);
    assert.equal(await env.moved(env.alice), 0n);
  });

  void it('takes a fall at night at once', async () => {
    const { env, post, at, closeAt } = await real();
    await closeAt(400n);
    await at(CLOSE + 2 * HOUR);
    await post(360n);
    assert.equal(await borrowed(env, 1_080n * USD + 1n), 0n);
    assert.equal(await borrowed(env, 1_080n * USD), 1_080n * USD);
  });

  void it('gives no loan before the first recorded close, and none on the record of an older session', async () => {
    const { env, post, at } = await real();
    await at(CLOSE + HOUR);
    await post(400n);
    await env.reverts(env.call(env.alice, 'borrow', USD), 'NoClosingPrice');
    const DAY = 86_400;
    await at(CLOSE + DAY - 120);
    await post(400n);
    await env.call(env.alice, 'deposit', 1n); // any vault call that reads the price records it
    await at(CLOSE + DAY + HOUR);
    await post(400n);
    assert.equal(await borrowed(env, USD), USD);
    await at(CLOSE + 2 * DAY + HOUR); // Thursday's close went by unread
    await post(400n);
    await env.reverts(env.call(env.alice, 'borrow', USD), 'NoClosingPrice');
  });

  void it('stops with a board that is too old', async () => {
    const { env, at, closeAt } = await real();
    await closeAt(400n);
    await at(CLOSE + 4 * HOUR);
    await env.reverts(env.call(env.alice, 'borrow', USD), 'PriceNotUsable');
  });

  void it('under a forced session: closed by day uses the last close, open by night records nothing', async () => {
    const { env, source, calendar, post, at, closeAt } = await real();
    await closeAt(400n);
    await at(CLOSE + 24 * HOUR - 2 * HOUR); // Wednesday, market really open
    await post(440n);
    await calendar.write.forceSession([CLOSED]);
    assert.equal(await borrowed(env, 1_200n * USD + 1n), 0n);
    assert.equal(await borrowed(env, 1_200n * USD), 1_200n * USD);

    await at(CLOSE + 24 * HOUR + 2 * HOUR); // Wednesday night, nobody read at the close
    await post(440n);
    await calendar.write.forceSession([OPEN]);
    await source.write.read();
    assert.deepEqual(await source.read.lastClose(), [40_000n, BigInt(CLOSE)]);
  });

  void it('forced closed in the last 30 real minutes finds no record (documented gap)', async () => {
    const { env, source, calendar, post, at, closeAt } = await real();
    await closeAt(400n);
    await at(CLOSE + 24 * HOUR - 600);
    await post(400n);
    await source.write.read(); // replaces Tuesday's record with Wednesday's
    await calendar.write.forceSession([CLOSED]);
    await env.reverts(env.call(env.alice, 'borrow', USD), 'NoClosingPrice');
  });

  // The three findings of the blind review of 851a3f0.
  void it('refuses posts seconds apart and steps over 15%, so a wrong writer is slowed', async () => {
    const { env, board, source, post, at, closeAt } = await real();
    await closeAt(400n);
    await env.reverts(post(460n), 'TooSoon');
    await at(CLOSE + HOUR);
    await env.reverts(post(461n), 'BadPrice');
    await post(460n);
    await env.reverts(post(529n), 'TooSoon');
    await source.write.read();
    assert.equal(await board.read.price(), 460n * E18);
  });

  void it('lends for 90 minutes at most on the price of a writer that stopped, and records none of it', async () => {
    const { env, board, source, at } = await real(); // the only post: two hours before the close
    const posted = Number(await board.read.updatedAt());
    await at(posted + 5_300);
    assert.equal(await borrowed(env, USD), USD);
    await at(posted + 5_401);
    await env.reverts(env.call(env.alice, 'borrow', USD), 'PriceNotUsable');
    await at(CLOSE - 60);
    await source.write.read();
    assert.deepEqual(await source.read.lastClose(), [0n, 0n]);
  });

  void it('records a late fall that is not yet confirmed, and does not lend on the price before it', async () => {
    const { env, source, post, at } = await real();
    await at(CLOSE - 29 * 60);
    await post(400n);
    await source.write.read();
    await at(CLOSE - 18 * 60);
    await post(340n); // not read, so the next step is 20% from the last reading
    await at(CLOSE - 5 * 60);
    await post(320n);
    await source.write.read();
    assert.deepEqual(await source.read.lastClose(), [32_000n, BigInt(CLOSE)]);
    await at(CLOSE + 2 * HOUR);
    await post(368n);
    await at(CLOSE + 2 * HOUR + 600);
    await post(400n);
    await source.write.read();
    await at(CLOSE + 2 * HOUR + 1_300);
    await source.write.read();
    assert.equal(await borrowed(env, 960n * USD + 1n), 0n);
    assert.equal(await borrowed(env, 960n * USD), 960n * USD);
  });
});
