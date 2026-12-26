// The owner's checklist, items 13 to 19, as contract tests: the real price source and calendar in demo
// mode, a mock oracle at $400, each case a new vault with 10 shares. The demo panel's buttons are the
// calls made here. Local FHEVM cleartext mock only.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SHARE, USD, connect, setup, type Hex } from './fixtures.js';
import { poolValues } from './scenarios.js';

const net = await connect();
const DOLLARS = 10n ** 18n;
const FORCE = { open: 1, closed: 2, closingSoonBeforeWeekend: 4 } as const;

async function demo(choices: { trigger?: number; share?: number; caution?: number; debt?: bigint } = {}) {
  const { viem } = net;
  const oracle = await viem.deployContract('MockResilientOracle');
  await oracle.write.setPrice([400n * DOLLARS]);
  const asset = await viem.deployContract('MockToken', [18]);
  const calendar = await viem.deployContract('UsEquityCalendar', [1n, 4n, true]);
  const source = await viem.deployContract('VenusPriceSource', [
    oracle.address,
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

  /** "Force market open" and friends. A forced session and price last one hour. */
  const force = (mode: keyof typeof FORCE) => calendar.write.forceSession([FORCE[mode]]);
  /** The demo price, in percent of the normal $400. */
  const demoPrice = (percent: bigint) => source.write.setPriceOverride([percent * 100n]);

  await force('open');
  await env.lender(env.bob);
  await env.position(env.alice, choices);
  if (choices.debt) assert.equal(await env.moved(env.alice), choices.debt * USD);

  /** "Run keeper now". */
  async function run(user = env.alice) {
    await env.tick(user);
    return env.view(user);
  }
  return { env, oracle, calendar, source, force, demoPrice, run };
}

void describe('owner checklist', () => {
  void it('13: keeps part of a 25% gain, and does nothing at 10%', async () => {
    const d = await demo({ trigger: 1 });
    await d.demoPrice(110n);
    let v = await d.run();
    assert.deepEqual([v.action, v.stock, v.savings], [0, 10n * SHARE, 0n]);
    await d.demoPrice(125n);
    v = await d.run();
    assert.equal(v.action, 1); // "Price rose — part of the gain was saved."
    assert.ok(v.stock < 10n * SHARE && v.savings > 0n);
  });

  async function filled() {
    const d = await demo({ share: 2, debt: 1_500n });
    await d.demoPrice(125n);
    const v = await d.run();
    assert.equal(v.action, 1);
    return { ...d, filled: v };
  }

  void it('14: repays from the savings at $280 and keeps every share', async () => {
    const d = await filled();
    await d.demoPrice(70n);
    const v = await d.run();
    assert.equal(v.action, 2); // "Price fell — debt reduced from savings."
    assert.equal(v.stock, d.filled.stock);
    assert.ok(v.debt < d.filled.debt && v.savings < d.filled.savings);
  });

  void it('15: sells at most 5% at $280 with the market open', async () => {
    const d = await demo({ debt: 1_600n });
    await d.demoPrice(70n);
    const v = await d.run();
    assert.equal(v.action, 4); // "Savings short — a small slice of shares sold while the market is open."
    const sold = 10n * SHARE - v.stock;
    assert.ok(sold > 0n && sold <= SHARE / 2n, `${sold}`);
    // No penalty: all the proceeds at $278.60 (the 0.5% spread) pay the debt.
    assert.ok(1_600n * USD - v.debt >= sold * 278n, `${v.debt}`);
  });

  void it('15: sells nothing at $280 with the market closed, and says Danger', async () => {
    const d = await demo({ debt: 1_600n });
    await d.demoPrice(70n);
    await d.force('closed');
    const v = await d.run();
    assert.deepEqual([v.action, v.stock], [6, 10n * SHARE]);
  });

  void it('16: sells what safety needs at $200, without a penalty', async () => {
    const d = await demo({ debt: 1_600n });
    await d.demoPrice(50n);
    const v = await d.run();
    assert.equal(v.action, 5); // "Emergency — shares sold to bring the vault back to safety, no penalty."
    const sold = 10n * SHARE - v.stock;
    assert.ok(sold > SHARE / 2n && v.stock > 0n, `${sold}`);
    assert.ok((v.stock * 20_000n * 7_000n) / 100n / v.debt >= 16_999n, 'back at the target');
  });

  void it('17: covers a loss from the reserve first, and lenders lose nothing', async () => {
    const d = await demo({ debt: 1_600n });
    const { env } = d;
    await env.networkHelpers.time.increase(365 * 86_400); // a year of interest fills the reserve
    await d.force('open');
    await env.step('tickAccrue', env.alice);
    const owed = (await env.view(env.alice)).debt;
    const { reserveFund } = await poolValues(env);
    const lent = await env.read(await env.vault.read.lenderOf([env.bob.account.address]));

    // A crash no demo button can make: the oracle itself falls until ten shares miss the debt by half
    // the reserve. Such a jump is sold at only once it has lasted ten minutes.
    const cents = ((owed - reserveFund / 2n) * 10_000n) / (SHARE / 10n) / 9_950n;
    await d.oracle.write.setPrice([cents * 10n ** 16n]);
    let v = await d.run();
    assert.equal(v.stock, 10n * SHARE);
    await env.networkHelpers.time.increase(601);
    await d.force('open');
    v = await d.run();

    assert.deepEqual([v.stock, v.debt], [0n, 0n]);
    assert.ok((await poolValues(env)).reserveFund < reserveFund);
    assert.equal(await env.read(await env.vault.read.lenderOf([env.bob.account.address])), lent);
  });

  void it('18: Very careful acts at $280 while Balanced does not', async () => {
    const d = await demo({ debt: 1_150n });
    const { env } = d;
    await env.position(env.carol, { debt: 1_150n, caution: 2 });
    await d.demoPrice(70n);
    assert.equal((await d.run(env.alice)).action, 0); // "All safe."
    assert.equal((await d.run(env.carol)).action, 4);
  });

  void it('19: makes the vault safer before a weekend', async () => {
    const d = await filled();
    await d.demoPrice(85n);
    const calm = await d.run();
    assert.equal(calm.action, 0);
    await d.force('closingSoonBeforeWeekend');
    const v = await d.run();
    assert.equal(v.action, 3); // "Long market close ahead or under way — vault made safer."
    assert.equal(v.stock, calm.stock);
    assert.ok(v.debt < calm.debt);
  });
});
