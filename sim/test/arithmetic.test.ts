// D33: the fixed-point arithmetic of the contract, its bounds (T-20) and its rounding direction.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACC_UNIT_DOWN,
  ACC_UNIT_UP,
  YEAR,
  borrowInterest,
  lenderInterest,
  splitInterest,
  tierIndex,
} from '../src/rates.ts';
import {
  DEBT_CAP,
  DEFAULT_RULES,
  INDEX_ONE,
  MAX_PRICE_CENTS,
  MAX_STOCK,
  SAVINGS_CAP,
  SHARE,
  borrow,
  deposit,
  ledgerIndex,
  maxBorrow,
  openVault,
  saleQuote,
  planTick,
  savingsValue,
  settleTick,
  sharesForCredit,
  sharesValue,
  tick,
  withdrawSavings,
  withdrawStock,
  type Market,
  type Vault,
} from '../src/vigil.ts';

const USD = 1_000_000n;
const NOW = 1_800_000_000n;
const OPEN: Market = {
  priceCents: 10_000n,
  valid: true,
  confirmed: true,
  possiblyStale: false,
  open: true,
  strict: false,
  now: NOW,
  dt: 0n,
  savingsIndex: INDEX_ONE,
  reserve: 0n,
};
const at = (priceCents: bigint, more: Partial<Market> = {}): Market => ({ ...OPEN, priceCents, ...more });
function vault(stock: bigint, debt: bigint, savingsShares = 0n, anchor = 10_000n): Vault {
  const v = openVault({ stock, debt, priceCents: anchor });
  v.savingsShares = savingsShares;
  return v;
}
/** Small deterministic generator. */
function rng(seed: bigint) {
  let s = seed;
  return (n: bigint) => {
    s = (s * 6_364_136_223_846_793_005n + 1_442_695_040_888_963_407n) % (1n << 64n);
    return (s >> 16n) % n;
  };
}

describe('accumulator units of 2^-52', () => {
  it('round up for borrowers and down for lenders', () => {
    assert.equal(ACC_UNIT_UP, 14_281n);
    assert.equal(ACC_UNIT_DOWN, 14_280n);
    const year = 31_536_000n;
    const principal = 1_000_000n * USD;
    const exact = (principal * 500n) / 10_000n;
    const charged = borrowInterest(principal, 500n * year * ACC_UNIT_UP);
    const paid = lenderInterest(principal, 500n * year * ACC_UNIT_DOWN);
    assert.ok(charged >= exact && charged - exact <= exact / 50_000n + 1n);
    assert.ok(paid <= exact && exact - paid <= exact / 10_000n);
  });

  it('split 10% and 5% by shifted factors, never above the exact share', () => {
    const i = 1_000n * USD;
    assert.deepEqual(splitInterest(i), {
      reserve: (i * 104_857n) >> 20n,
      keeper: (i * 52_428n) >> 20n,
      lenders: i - ((i * 104_857n) >> 20n) - ((i * 52_428n) >> 20n),
    });
  });

  it('the 80% test without a product is the same test', () => {
    for (let s = 0n; s < 200n; s++) {
      for (let d = 0n; d < 200n; d++) {
        assert.equal(d + ((d + 3n) >> 2n) > s, d * 5n > s * 4n, `${d}/${s}`);
        assert.equal(d > s >> 1n, tierIndex(d, s, 'gt') > 0, `${d}/${s}`);
      }
    }
  });
});

describe('savings ledger at 2^-19', () => {
  const index = 1_234_567_891n;

  it('never credits more value than the money, nor burns less than the payment', () => {
    const rand = rng(7n);
    for (let n = 0; n < 2_000; n++) {
      const v = vault(100n * 1_000_000n, 0n, rand(10_000_000n * USD));
      const before = savingsValue(v, index);
      const out = withdrawSavings(v, rand(before + 2n), at(10_000n, { savingsIndex: index }));
      assert.ok(before - savingsValue(v, index) >= out, `${before} ${out}`);
    }
  });

  it('values a share at the index truncated to 2^-19, and stops below 2.0', () => {
    assert.equal(ledgerIndex(INDEX_ONE), 524_288n);
    assert.equal(ledgerIndex(1_200_000_000n), 629_145n);
    assert.equal(ledgerIndex(3n * INDEX_ONE), (1n << 20n) - 1n);
  });
});

describe('gross-up sale rounds towards the pool', () => {
  it('leaves an emergency sale at the target or better at any price', () => {
    const rand = rng(11n);
    for (let n = 0; n < 2_000; n++) {
      const price = 500n + rand(100_000n);
      const stock = (1n + rand(1_000n)) * 1_000_000n;
      const debt = (stock * price * 75n) / 10_000n; // HF 0.93
      const v = vault(stock, debt, 0n, price);
      tick(v, at(price), DEFAULT_RULES);
      assert.ok(v.debt * 17_000n <= v.stock * price * 70n, `price ${price} stock ${stock}`);
    }
  });

  it('sells nothing when savings cover the whole need', () => {
    const v = vault(100n * 1_000_000n, 5_500n * USD, 3_000n * USD);
    const event = tick(v, at(10_000n), DEFAULT_RULES);
    assert.equal(event.sold, 0n);
    assert.equal(event.code, 2);
  });
});

describe('enforced limits (T-20)', () => {
  const top = (1n << 64n) - 1n;

  it('every euint64 product fits at its limit', () => {
    assert.ok(MAX_STOCK * MAX_PRICE_CENTS * 70n <= top); // weighted value
    assert.ok(DEBT_CAP * 23_000n <= top); // debt x health
    assert.ok(MAX_STOCK * (((MAX_PRICE_CENTS * 70n) << 15n) / 17_000n) <= top); // largest safe debt
    assert.ok(SAVINGS_CAP * ((1n << 20n) - 1n) <= top); // savings value
    assert.ok(DEBT_CAP * (1n << 20n) <= top); // debt x factor, factor <= 2^20
    assert.ok(DEBT_CAP * (1n << 19n) <= top); // amount x reciprocal
  });

  const extremes: [string, bigint, bigint, bigint, bigint][] = [
    ['largest values', MAX_STOCK, DEBT_CAP, SAVINGS_CAP, MAX_PRICE_CENTS],
    ['largest debt, lowest price', MAX_STOCK, DEBT_CAP, 0n, 2n],
    ['no debt, price rise', MAX_STOCK, 0n, 0n, MAX_PRICE_CENTS],
    ['one share unit', 1n, DEBT_CAP, SAVINGS_CAP, MAX_PRICE_CENTS],
  ];
  for (const [name, stock, debt, savings, price] of extremes) {
    it(`a whole tick and every owner call run at ${name}`, () => {
      for (const index of [INDEX_ONE, 2n * INDEX_ONE - 1n]) {
        const market = at(price, { savingsIndex: index, dt: 100n * 31_536_000n });
        const v = vault(stock, debt, savings, 1n);
        const rules = { ...DEFAULT_RULES, borrowAprBps: 1_200n };
        settleTick(v, planTick(v, market, rules), { ...market, dt: 0n }, rules);
        maxBorrow(v, price);
        borrow(v, 1n, market);
        deposit(v, 1n, market);
        withdrawStock(v, 1n, market);
        withdrawSavings(v, 1n, market);
        assert.ok(v.debt <= DEBT_CAP && v.savingsShares <= SAVINGS_CAP && v.stock <= MAX_STOCK);
      }
    });
  }

  it('interest stops at the debt cap', () => {
    const v = vault(0n, DEBT_CAP - 5n);
    tick(v, at(10_000n, { dt: 31_536_000n }), DEFAULT_RULES);
    assert.equal(v.debt, DEBT_CAP);
  });

  it('a profit lock never takes savings past 1e13', () => {
    const v = vault(MAX_STOCK, 0n, 10_000_000n * USD - 100n * USD, 1_000n);
    const event = tick(v, at(MAX_PRICE_CENTS), DEFAULT_RULES);
    assert.ok(event.locked > 0n);
    assert.ok(v.savingsShares <= 10_000_000n * USD, `${v.savingsShares}`);
  });

  it('refuses a deposit past 10,000 shares', () => {
    const v = vault(MAX_STOCK - 1n, 0n);
    deposit(v, 2n, OPEN);
    assert.equal(v.stock, MAX_STOCK - 1n);
  });
});

describe('a credit at a truncated index (D33)', () => {
  it("never buys shares that later outgrow the ledger's own index", () => {
    const at = 1_001_001_357n; // just below a step of 2^-19
    for (const later of [1_250_000_000n, 1_500_000_000n]) {
      // exact steps: nothing truncated here
      const money = 1_000_000n * 1_000_000n;
      const shares = sharesForCredit(money, at);
      assert.ok(sharesValue(shares, later) * at <= money * later, `${later}`);
    }
  });
});

describe('room under capShares (D33)', () => {
  it('limits what goes into savings, and nothing else', () => {
    const market: Market = {
      priceCents: 30_000n,
      valid: true,
      confirmed: true,
      possiblyStale: false,
      open: true,
      strict: false,
      now: 1_000_000n,
      dt: YEAR,
      savingsIndex: INDEX_ONE,
      reserve: 0n,
      shareRoom: 0n,
    };
    const v = openVault({ stock: 100n * SHARE, debt: 1_000_000n, priceCents: 20_000n });
    const plan = planTick(v, market, DEFAULT_RULES);
    assert.ok(v.debt > 1_000_000n);
    assert.equal(plan.lockAmount, 0n);
    assert.ok(borrow(v, 1_000_000n, market) > 0n);
  });
});

describe("the buyer's quote is DemoMarketMaker's (D33)", () => {
  it('takes at most 1e10 units, nothing above 1e7 cents, and nothing it would pay 0 for', () => {
    assert.deepEqual(saleQuote(20_000_000_000n, 100n), { sold: 10_000_000_000n, paid: 10_000_000_000n });
    assert.deepEqual(saleQuote(1_000n, 10_000_001n), { sold: 0n, paid: 0n });
    assert.deepEqual(saleQuote(1_000n, 0n), { sold: 0n, paid: 0n });
    assert.deepEqual(saleQuote(1n, 99n), { sold: 0n, paid: 0n });
  });

  it('is a multiplier and right shift, never above the exact quote and short by the stated bound', () => {
    // net 29_999: the largest shift with floor(net * 2^s / 100) <= 1.8e9 is 22.
    const factor = (29_999n << 22n) / 100n;
    assert.equal(saleQuote(9_999_999_999n, 29_999n).paid, (9_999_999_999n * factor) >> 22n);
    for (let i = 1n; i <= 3_000n; i++) {
      const net = ((i * 3_331n) % 10_000_000n) + 1n;
      const sold = ((i * 3_333_337n) % 10_000_000_000n) + 1n;
      const exact = (sold * net) / 100n;
      const { paid } = saleQuote(sold, net);
      assert.ok(paid <= exact && exact - paid <= 1n + exact / 900_000_000n, `${sold} at ${net}`);
    }
  });
});
