// The decided rules (docs/decisions.md D1-D19, order in docs/vault-spec.md).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_RULES,
  INDEX_ONE,
  SHARE,
  deposit,
  healthBps,
  maxBorrow,
  openVault,
  savingsValue,
  tick,
  valueOf,
  type Market,
  type Rules,
  type Vault,
} from "../src/vigil.ts";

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
const rules = (more: Partial<Rules> = {}): Rules => ({ ...DEFAULT_RULES, spreadBps: 0n, ...more });

/** 100 shares with the anchor at $100, Balanced, lock +20% / 30%. */
function vault(debtUsd: bigint, savingsUsd = 0n): Vault {
  const v = openVault({ stock: 100n * SHARE, debt: debtUsd * USD, priceCents: 10_000n });
  v.savingsShares = savingsUsd * USD;
  return v;
}
const savings = (v: Vault) => savingsValue(v, INDEX_ONE);

describe("D12 gross-up sale", () => {
  it("T-11: an emergency sale reaches the target, with no penalty", () => {
    const v = vault(5_000n);
    const event = tick(v, at(7_000n), rules()); // HF 0.98
    assert.equal(event.code, 5);
    assert.ok(healthBps(v, 7_000n) >= 17_000n, `${healthBps(v, 7_000n)}`);
    assert.ok(healthBps(v, 7_000n) < 17_010n);
    assert.equal(5_000n * USD - v.debt, valueOf(100n * SHARE - v.stock, 7_000n));
  });

  it("still reaches the target when the market maker takes a spread", () => {
    const v = vault(5_000n);
    tick(v, at(7_000n), rules({ spreadBps: 200n }));
    assert.ok(healthBps(v, 7_000n) >= 17_000n, `${healthBps(v, 7_000n)}`);
  });

  it("is clamped to the shares held", () => {
    const v = vault(9_000n);
    tick(v, at(3_000n), rules());
    assert.equal(v.stock, 0n);
    assert.equal(v.debt, 6_000n * USD);
  });
});

describe("D13 cooldown", () => {
  const later = (seconds: bigint) => at(7_000n, { now: NOW + seconds });

  it("T-10: layer 2 sells 5%, then waits 30 minutes", () => {
    const v = vault(4_000n);
    assert.equal(tick(v, later(0n), rules()).code, 4);
    assert.equal(v.stock, 95_000_077n); // 5% is floor(2^20 / 20) / 2^20
    assert.equal(tick(v, later(1_799n), rules()).sold, 0n);
    assert.ok(tick(v, later(1_800n), rules()).sold > 0n);
  });

  it("lasts 2 minutes in demo mode", () => {
    const v = vault(4_000n);
    const demo = rules({ cooldownSeconds: 120n });
    tick(v, later(0n), demo);
    assert.ok(tick(v, later(120n), demo).sold > 0n);
  });

  it("does not delay an emergency with a confirmed, fresh price", () => {
    const v = vault(4_000n);
    tick(v, later(0n), rules());
    assert.equal(tick(v, at(5_000n, { now: NOW + 60n }), rules()).code, 5);
  });

  it("D4: a possibly stale price keeps the emergency under the 5% cap and the cooldown", () => {
    const v = vault(5_000n);
    assert.equal(tick(v, at(7_000n, { possiblyStale: true }), rules()).code, 4);
    assert.equal(v.stock, 95_000_077n); // 5% is floor(2^20 / 20) / 2^20
    assert.equal(tick(v, at(7_000n, { possiblyStale: true, now: NOW + 60n }), rules()).sold, 0n);
  });

  it("does not delay layer 1", () => {
    const v = vault(4_000n);
    tick(v, later(0n), rules());
    v.savingsShares = 3_000n * USD;
    assert.equal(tick(v, later(60n), rules()).code, 2);
  });
});

describe("D2 price flags", () => {
  it("an unconfirmed price allows layer 1 only", () => {
    const v = vault(5_000n, 100n);
    const event = tick(v, at(7_000n, { confirmed: false }), rules());
    assert.equal(event.paidFromSavings, 100n * USD);
    assert.equal(event.sold, 0n);
    assert.equal(tick(vault(4_000n), at(13_000n, { confirmed: false }), rules()).locked, 0n);
  });

  it("an invalid price changes nothing but the accrual", () => {
    const v = vault(5_000n, 100n);
    const event = tick(v, at(0n, { valid: false, dt: 31_536_000n }), rules({ borrowAprBps: 500n }));
    assert.equal(event.code, 0);
    assert.equal(v.debt, 5_250_003_139n); // 2^-52 units rounded up
    assert.equal(savings(v), 100n * USD);
  });
});

describe("D5 strict target and D18 action code", () => {
  it("T-13: between 1.4 and 1.6 only the strict target repays, with code 3", () => {
    const v = vault(4_600n, 3_000n); // HF 1.52
    assert.equal(tick(v, at(10_000n), rules()).code, 0);
    assert.equal(tick(v, at(10_000n, { strict: true, open: false }), rules()).code, 3);
    assert.equal(healthBps(v, 10_000n), 17_000n);
  });

  it("below the defend target the code is 2, strict or not", () => {
    assert.equal(tick(vault(5_500n, 3_000n), at(10_000n, { strict: true }), rules()).code, 2);
  });

  it("T-12: market closed, still unsafe: code 6 and nothing sold", () => {
    const v = vault(5_000n);
    assert.equal(tick(v, at(7_000n, { open: false }), rules()).code, 6);
    assert.equal(v.stock, 100n * SHARE);
  });

  it("T-14: three caution choices, three targets", () => {
    const after = ([0, 1, 2] as const).map((caution) => {
      const v = vault(5_000n, 9_000n);
      v.caution = caution;
      tick(v, at(7_000n), rules());
      return healthBps(v, 7_000n);
    });
    assert.deepEqual(after, [17_000n, 20_000n, 23_000n]);
  });
});

describe("D14 borrow limit", () => {
  it("stops at the target health factor of the caution choice", () => {
    const limits = ([0, 1, 2] as const).map((caution) => {
      const v = vault(0n);
      v.caution = caution;
      return maxBorrow(v, 10_000n);
    });
    assert.deepEqual(limits, [4_117_645_263n, 3_500_000_000n, 3_043_475_341n]);
  });

  it("subtracts the debt already owed and never goes below zero", () => {
    assert.equal(maxBorrow(vault(4_000n), 10_000n), 117_645_263n);
    assert.equal(maxBorrow(vault(9_000n), 10_000n), 0n);
  });
});

describe("D15 anchor price per share", () => {
  it("rises with a deposit above it and never falls", () => {
    const v = vault(0n);
    deposit(v, 10n * SHARE, at(9_000n));
    assert.equal(v.anchorPriceCents, 10_000n);
    deposit(v, 10n * SHARE, at(11_000n));
    assert.equal(v.anchorPriceCents, 11_000n);
    assert.equal(v.stock, 120n * SHARE);
  });

  it("a deposit is not mistaken for a gain", () => {
    const v = vault(0n);
    deposit(v, 100n * SHARE, at(10_000n));
    assert.equal(tick(v, at(10_000n), rules()).locked, 0n);
  });

  it("T-07: after a lock the anchor is the current price", () => {
    const v = vault(2_000n);
    const event = tick(v, at(12_500n), rules());
    assert.equal(event.code, 1);
    assert.equal(savings(v), 749_998_125n); // the lock rounds down
    assert.equal(v.stock, 94_000_015n);
    assert.equal(v.anchorPriceCents, 12_500n);
  });

  it("T-08: +10% is below a 20% trigger", () => {
    assert.equal(tick(vault(2_000n), at(11_000n), rules()).code, 0);
  });
});

describe("D16 profit lock limits", () => {
  it("does not run while the market is closed or the price is possibly stale", () => {
    assert.equal(tick(vault(2_000n), at(12_500n, { open: false }), rules()).locked, 0n);
    assert.equal(tick(vault(2_000n), at(12_500n, { possiblyStale: true }), rules()).locked, 0n);
  });

  it("sells no more than keeps the target health factor", () => {
    const v = vault(5_000n); // at $125: HF 1.75, only 357.14 USD of room
    tick(v, at(12_500n), rules());
    assert.ok(healthBps(v, 12_500n) >= 17_000n, `${healthBps(v, 12_500n)}`);
    assert.ok(savings(v) > 357n * USD - 2n * 12_500n && savings(v) < 358n * USD);
  });

  it("keeps the anchor when there is no room to sell", () => {
    const v = vault(5_500n); // at $125: HF 1.59, below the 1.7 target
    assert.equal(tick(v, at(12_500n), rules()).locked, 0n);
    assert.equal(v.anchorPriceCents, 10_000n);
  });
});

describe("a vault with no anchor yet (vault-spec P3)", () => {
  const unanchored = () => {
    const v = openVault({ stock: 100n * SHARE, debt: 9_000n * USD, priceCents: 10_000n });
    v.anchorPriceCents = 0n;
    return v;
  };

  it("takes the price even while the vault is unsafe, and locks nothing", () => {
    const v = unanchored();
    assert.equal(tick(v, at(10_000n), rules()).locked, 0n);
    assert.equal(v.anchorPriceCents, 10_000n);
  });

  it("stays without one while the market is closed", () => {
    const v = unanchored();
    tick(v, at(10_000n, { open: false }), rules());
    assert.equal(v.anchorPriceCents, 0n);
  });
});

describe("D17 bad debt", () => {
  const broke = () => {
    const v = vault(1_000n);
    v.stock = 0n;
    return v;
  };

  it("is paid from the reserve once there are no shares and no savings", () => {
    const v = broke();
    assert.equal(tick(v, at(7_000n, { reserve: 400n * USD }), rules()).covered, 400n * USD);
    assert.equal(v.debt, 600n * USD);
  });

  it("needs a confirmed price, an open market and empty savings", () => {
    const market = { reserve: 400n * USD };
    assert.equal(tick(broke(), at(7_000n, { ...market, open: false }), rules()).covered, 0n);
    assert.equal(tick(broke(), at(7_000n, { ...market, confirmed: false }), rules()).covered, 0n);
    const v = broke();
    v.savingsShares = 2_000n * USD;
    assert.equal(tick(v, at(7_000n, market), rules()).covered, 0n);
  });
});

describe("accrual", () => {
  it("rounds borrower interest up; savings grow through the ledger index", () => {
    const v = vault(1_000n, 1_000n);
    tick(v, at(10_000n, { dt: 1n }), rules({ borrowAprBps: 500n }));
    assert.equal(v.debt, 1_000n * USD + 2n); // 1.58 micro-USD rounded up
    assert.equal(savingsValue(v, (INDEX_ONE * 1035n) / 1000n), 1_034_999_847n); // index truncated to 2^-19
  });
});
