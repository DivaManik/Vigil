// In-memory implementation of VigilClient. Nothing here touches a chain.
import { BORROW_APR_BPS, KEEPER_STEPS, LENDER_APR_BPS, LENDER_APR_PAUSED_BPS, SAVINGS_HELD, STRANGER_DENIED } from "../../content/copy.ts";
import { guestStore, guestWallets, lastUsed, used } from "../guest/client.ts";
import { sessionAt } from "./calendar.ts";
import * as engine from "./engine.ts";
import { UNIT } from "./units.ts";
import type {
  Account, ActionResult, Choices, ForcedSession, MarketState, PreviewControls, PublicState, Revealed, VigilClient,
} from "./types";

export const BASE_PRICE_CENTS = 40_000n; // the practice preview's own price; the real one comes from the chain
export const OVERRIDE_MS = 3_600_000;
export const DEMO_COOLDOWN_MS = 120_000; // 30 minutes without demo mode (D13)
export const FAUCET_SHARES = 10n * UNIT;
export const FAUCET_DOLLARS = 1_000n * UNIT;
export const SEED_LIQUIDITY = 5_000n * UNIT;
export const GUEST_GAS_WEI = 6_000_000_000_000_000n; // 0.006 tBNB, as the faucet grants

interface Wallet {
  account: Account;
  gasWei: bigint;
  plainShares: bigint;
  wrappedShares: bigint;
  dollars: bigint;
  vault: (engine.Vault & { borrowSnap: bigint }) | null;
  lender: { balance: bigint; snap: bigint } | null;
  history: { at: number; code: number }[];
}

export interface PreviewOptions {
  now?: () => number;
  /** Simulated latency, so loading states are visible. */
  delayMs?: number;
}

/** Preview account id of the browser's guest wallet number `index`. */
const guestId = (index: number) => (index ? `guest-${index + 1}` : "guest");

const done: ActionResult = { status: "done" };
const nothing: ActionResult = { status: "nothing-moved" };
const refused = (reason: string): ActionResult => ({ status: "refused", reason });

export class PreviewVigilClient implements VigilClient, PreviewControls {
  readonly preview = true;
  private listeners = new Set<() => void>();
  private clockNow: () => number;
  private delayMs: number;
  private state!: PublicState;
  private wallets = new Map<string, Wallet>();
  private currentId: string | null = null;
  private offset = 0;
  private version = 0;
  private priceOverride: { bps: number; until: number } | null = null;
  private sessionOverride: { session: ForcedSession; until: number } | null = null;
  private paused = false;
  private yieldPaused = false;
  private faucetEmpty = false;
  private failNext = false;
  private keeper: {
    done: number;
    running: boolean;
    startedAt: number;
    plans: Map<Wallet, engine.Plan>;
    /** Sold but not yet recorded. */
    results: Map<Wallet, engine.TickEvent>;
  } | null = null;
  private interruptAt: number | null = null;
  // Rate accumulators in bps-seconds (D7).
  private borrowAcc = 0n;
  private lenderAcc = 0n;
  private lastCheckpoint = 0;
  private tier = 0;
  /** Public index of the mock savings ledger, and the emergency reserve (10% of borrower interest). */
  private savingsIndex = engine.INDEX_ONE;
  private reserve = 0n;

  constructor(options: PreviewOptions = {}) {
    this.clockNow = options.now ?? Date.now;
    this.delayMs = options.delayMs ?? 450;
    this.lastCheckpoint = this.now();
    this.publish();
  }

  // ---- reading

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
  getState() {
    return this.state;
  }
  private returned = false;

  refresh() {
    // After a reload the wallets this browser already has are connected again; nothing new is made.
    if (!this.returned) {
      this.returned = true;
      if (!this.currentId && lastUsed() !== "own" && lastUsed() !== "none" && guestWallets.count()) {
        this.openGuestWallets();
        guestStore.restored();
      }
    }
    this.publish();
  }
  private now() {
    return this.clockNow() + this.offset;
  }
  private current() {
    return this.currentId ? this.wallets.get(this.currentId)! : null;
  }

  private market(): MarketState {
    const now = this.now();
    const priceOn = this.priceOverride && now < this.priceOverride.until ? this.priceOverride : null;
    const sessionOn = this.sessionOverride && now < this.sessionOverride.until ? this.sessionOverride : null;
    const ends = [priceOn?.until, sessionOn?.until].filter((t): t is number => t !== undefined);
    const session = sessionAt(now, sessionOn?.session ?? null);
    return {
      priceCents: priceOn ? (BASE_PRICE_CENTS * BigInt(priceOn.bps)) / engine.BPS : BASE_PRICE_CENTS,
      ...session,
      // The preview's robot always records the close, without any test scale.
      closePriceCents: session.open ? null : BASE_PRICE_CENTS,
      priceProblem: null,
      forcedSession: sessionOn?.session ?? null,
      priceMultiplierBps: priceOn?.bps ?? null,
      demoEndsAt: ends.length ? Math.min(...ends) : null,
    };
  }

  private publish() {
    const wallet = this.current();
    const now = this.now();
    this.state = {
      version: this.version,
      now,
      account: wallet?.account ?? null,
      accounts: [...this.wallets.values()].map((w) => w.account),
      market: this.market(),
      hasVault: !!wallet?.vault,
      isLender: !!wallet?.lender,
      plainShares: wallet?.plainShares ?? 0n,
      gasWei: wallet?.gasWei ?? 0n,
      tickTimes: wallet?.history.map((h) => h.at) ?? [],
      paused: this.paused,
      yieldPaused: this.yieldPaused,
      faucetEmpty: this.faucetEmpty,
      keeper: this.keeper && { done: this.keeper.done, total: KEEPER_STEPS.length, running: this.keeper.running },
    };
    this.listeners.forEach((listener) => listener());
  }

  private cooldownEnd(v: engine.Vault) {
    return v.lastSellAt === 0n ? 0 : Number(v.lastSellAt) * 1000 + DEMO_COOLDOWN_MS;
  }

  private wait() {
    return this.delayMs ? new Promise((resolve) => setTimeout(resolve, this.delayMs)) : Promise.resolve();
  }

  async reveal(): Promise<Revealed> {
    await this.wait();
    const w = this.current();
    if (!w) throw new Error("No wallet connected.");
    const market = this.market();
    const rates = {
      borrowAprBps: BORROW_APR_BPS[this.tier]!,
      lenderAprBps: LENDER_APR_BPS[this.tier]!,
      lenderAprPausedBps: LENDER_APR_PAUSED_BPS[this.tier]!,
    };
    let vault: Revealed["vault"] = null;
    if (w.vault) {
      const live = { ...w.vault, debt: w.vault.debt + this.borrowInterest(w) };
      vault = {
        stock: live.stock,
        debt: live.debt,
        savings: engine.savingsValue(live, this.indexNow()),
        anchorPriceCents: live.anchorPriceCents,
        health: engine.healthOf(live, market.priceCents),
        maxBorrow: engine.borrowRoom(live, market),
        borrowAprBps: rates.borrowAprBps,
        choices: { trigger: live.trigger, share: live.share, caution: live.caution },
        cooldownEndsAt: this.cooldownEnd(live) > this.now() ? this.cooldownEnd(live) : null,
      };
    }
    return {
      balances: { wrappedShares: w.wrappedShares, dollars: w.dollars, supplied: this.lenderBalance(w), ...rates },
      vault,
      history: [...w.history].reverse(),
    };
  }

  async readDebtAsStranger() {
    await this.wait();
    return { denied: true, message: STRANGER_DENIED };
  }

  // ---- pool and interest

  private secondsSince(ms: number) {
    return BigInt(Math.max(0, Math.floor((this.now() - ms) / 1000)));
  }
  private lenderApr() {
    return (this.yieldPaused ? LENDER_APR_PAUSED_BPS : LENDER_APR_BPS)[this.tier]!;
  }
  private checkpoint() {
    const dt = this.secondsSince(this.lastCheckpoint);
    this.borrowAcc += BigInt(BORROW_APR_BPS[this.tier]!) * dt;
    this.lenderAcc += BigInt(this.lenderApr()) * dt;
    this.savingsIndex = this.indexNow();
    this.lastCheckpoint += Number(dt) * 1000;
  }
  private indexNow() {
    if (this.yieldPaused) return this.savingsIndex;
    const dt = this.secondsSince(this.lastCheckpoint);
    return this.savingsIndex + (this.savingsIndex * engine.IDLE_APR_BPS * dt) / (engine.BPS * engine.YEAR);
  }
  private borrowInterest(w: Wallet) {
    const dt = this.secondsSince(this.lastCheckpoint);
    const acc = this.borrowAcc + BigInt(BORROW_APR_BPS[this.tier]!) * dt;
    return engine.ceilDiv(w.vault!.debt * (acc - w.vault!.borrowSnap), engine.BPS * engine.YEAR);
  }
  private lenderBalance(w: Wallet) {
    if (!w.lender) return 0n;
    const dt = this.secondsSince(this.lastCheckpoint);
    const acc = this.lenderAcc + BigInt(this.lenderApr()) * dt;
    return w.lender.balance + (w.lender.balance * (acc - w.lender.snap)) / (engine.BPS * engine.YEAR);
  }
  /** Books interest for one wallet. Call after checkpoint(). */
  private accrue(w: Wallet) {
    if (w.vault) {
      const interest = this.borrowInterest(w);
      w.vault.debt += interest;
      w.vault.borrowSnap = this.borrowAcc;
      this.reserve += interest / 10n;
    }
    if (w.lender) {
      w.lender.balance = this.lenderBalance(w);
      w.lender.snap = this.lenderAcc;
    }
  }
  private totals() {
    let supplied = SEED_LIQUIDITY;
    let debt = 0n;
    for (const w of this.wallets.values()) {
      supplied += w.lender?.balance ?? 0n;
      debt += w.vault?.debt ?? 0n;
    }
    return { supplied, debt };
  }
  private cash() {
    const { supplied, debt } = this.totals();
    return engine.satSub(supplied, debt);
  }
  /** Last step of every state change (D7, D9, D11). */
  private refreshRate() {
    const { supplied, debt } = this.totals();
    this.tier = debt * 10n > supplied * 8n ? 2 : debt * 2n > supplied ? 1 : 0;
  }

  private readonly rules: engine.Rules = {
    ...engine.DEFAULT_RULES,
    cooldownSeconds: BigInt(DEMO_COOLDOWN_MS / 1000),
  };
  /** Public inputs of a tick. Interest is already booked by accrue(), so dt is 0. */
  private tickMarket(): engine.Market {
    const market = this.market();
    return {
      priceCents: market.priceCents,
      valid: true,
      confirmed: true, // the demo override is applied after the jump guard (D2)
      possiblyStale: false,
      open: market.open,
      strict: market.strictTarget,
      preClose: market.inPreCloseWindow,
      closePriceCents: market.closePriceCents ?? undefined,
      now: BigInt(Math.floor(this.now() / 1000)),
      dt: 0n,
      savingsIndex: this.savingsIndex,
      reserve: this.reserve,
    };
  }

  // ---- writing

  /** Common path for every transaction: latency, injected failure, checkpoint, publish. */
  private async send(run: (w: Wallet) => ActionResult, needsWallet = true): Promise<ActionResult> {
    await this.wait();
    if (this.failNext) {
      this.failNext = false;
      throw new Error("Test error: the network failed, so nothing was sent. Try again.");
    }
    const w = this.current();
    if (needsWallet && !w) return refused("Connect a wallet first: choose Try as guest.");
    this.checkpoint();
    if (w) this.accrue(w);
    const result = run(w!);
    this.refreshRate();
    this.version++;
    this.publish();
    return result;
  }

  private addWallet(id: string, label: string) {
    this.wallets.set(id, {
      account: { id, label },
      gasWei: this.faucetEmpty ? 0n : GUEST_GAS_WEI,
      plainShares: 0n,
      wrappedShares: 0n,
      dollars: 0n,
      vault: null,
      lender: null,
      history: [],
    });
  }

  async tryAsGuest() {
    return this.send(() => {
      if (this.faucetEmpty) return refused("The free test money has run out. Use your own wallet (MetaMask) instead.");
      if (!guestWallets.count()) guestWallets.create();
      this.openGuestWallets();
      return done;
    }, false);
  }

  async newGuestWallet() {
    return this.send(() => {
      if (this.faucetEmpty) return refused("The free test money has run out. Use your own wallet (MetaMask) instead.");
      guestWallets.create();
      this.openGuestWallets();
      return done;
    }, false);
  }

  /** Gives every wallet the browser keeps its own preview account, and shows the selected one. */
  private openGuestWallets() {
    for (let i = 0; i < guestWallets.count(); i++) {
      const address = guestWallets.address(i);
      if (!this.wallets.has(guestId(i))) this.addWallet(guestId(i), `Guest wallet ${i + 1} · ${address.slice(0, 6)}…${address.slice(-4)}`);
    }
    this.currentId = guestId(guestWallets.active());
    used("guest");
  }

  disconnect(): ActionResult {
    this.currentId = null;
    used("none");
    guestStore.leave();
    this.version++;
    this.publish();
    return done;
  }

  switchAccount(id: string) {
    if (!this.wallets.has(id)) return;
    guestWallets.select([...this.wallets.keys()].indexOf(id));
    this.currentId = id;
    this.version++;
    this.publish();
  }

  takeTestShares() {
    return this.send((w) => {
      if (this.faucetEmpty) return refused("The free test shares have run out for now. Try again later.");
      w.plainShares += FAUCET_SHARES;
      return done;
    });
  }
  wrap(amount: bigint) {
    return this.send((w) => {
      if (amount > w.plainShares) return refused("You do not have that many ordinary shares to make private. Try a smaller number.");
      w.plainShares -= amount;
      w.wrappedShares += amount;
      return done;
    });
  }
  openVault(choices: Choices) {
    return this.send((w) => {
      if (w.vault) return refused("This wallet already has a vault. Go to Borrow to use it.");
      w.vault = {
        stock: 0n, debt: 0n, savingsShares: 0n, anchorPriceCents: 0n, lastSellAt: 0n, ...choices,
        version: 0n, paidSinceCode: 0n, awaitingLayer1: null,
        borrowSnap: this.borrowAcc,
      };
      return done;
    });
  }
  private vaultAction(run: (w: Wallet, v: NonNullable<Wallet["vault"]>) => ActionResult) {
    return this.send((w) => {
      return w.vault ? run(w, w.vault) : refused("Open a vault first.");
    });
  }
  setChoices(choices: Choices) {
    return this.vaultAction((_, v) => {
      Object.assign(v, choices);
      v.version++; // cancels only the profit lock of a pending plan (D20)
      return done;
    });
  }
  deposit(amount: bigint) {
    return this.vaultAction((w, v) => {
      if (amount > w.wrappedShares) return nothing;
      w.wrappedShares -= amount;
      engine.deposit(v, amount, this.tickMarket());
      return done;
    });
  }
  borrow(amount: bigint) {
    return this.vaultAction((w, v) => {
      if (this.paused) return refused("The admin has paused borrowing. You can still pay back and take things out.");
      if (amount > this.cash()) return nothing;
      const lent = engine.borrow(v, amount, this.tickMarket());
      w.dollars += lent;
      return lent > 0n ? done : nothing;
    });
  }
  repay(amount: bigint) {
    return this.vaultAction((w, v) => {
      const pay = engine.min(amount, v.debt);
      if (pay === 0n || pay > w.dollars) return nothing;
      w.dollars -= engine.repay(v, pay);
      return done;
    });
  }
  withdrawStock(amount: bigint) {
    return this.vaultAction((w, v) => {
      const out = engine.withdrawStock(v, amount, this.tickMarket());
      w.wrappedShares += out;
      return out > 0n ? done : nothing;
    });
  }

  withdrawSavings(amount: bigint) {
    return this.vaultAction((w, v) => {
      const market = this.tickMarket();
      // Public state: a run has accrued and not yet repaid from savings (D27).
      const held = v.awaitingLayer1 !== null && !engine.planIsStale(v.awaitingLayer1, market);
      const out = engine.withdrawSavings(v, amount, market);
      w.dollars += out;
      if (out > 0n) return done;
      return held ? refused(SAVINGS_HELD) : nothing;
    });
  }

  takeTestDollars() {
    return this.send((w) => {
      w.dollars += FAUCET_DOLLARS;
      return done;
    });
  }
  supply(amount: bigint) {
    return this.send((w) => {
      if (this.paused) return refused("The admin has paused new deposits. You can still take things out.");
      if (amount > w.dollars) return nothing;
      w.lender ??= { balance: 0n, snap: this.lenderAcc };
      w.dollars -= amount;
      w.lender.balance += amount;
      return done;
    });
  }
  withdrawSupply(amount: bigint) {
    return this.send((w) => {
      if (!w.lender) return nothing;
      const paid = engine.min(engine.min(amount, w.lender.balance), this.cash());
      if (paid === 0n) return nothing;
      w.lender.balance -= paid;
      w.dollars += paid;
      return done;
    });
  }

  // ---- keeper and demo switches

  async runKeeper() {
    if (this.keeper?.running) return refused("The robot is already checking. Wait for it to finish.");
    this.keeper = { done: 0, running: false, startedAt: this.now(), plans: new Map(), results: new Map() };
    return this.continueKeeper();
  }

  async continueKeeper() {
    const run = this.keeper;
    if (!run || run.done >= KEEPER_STEPS.length) return refused("There is no unfinished check to continue. Press Check my loan now.");
    if (run.running) return refused("The robot is already checking. Wait for it to finish.");
    // Owner calls do not cancel a plan (D20); age, price, session or flags do (D25).
    const market = this.tickMarket();
    const stale = [...run.plans.values()].some((plan) => engine.planIsStale(plan, market));
    // Once the vault has been sold from, what is left only records it, so the pass is not started again.
    const old = Number(this.now() - run.startedAt) > Number(engine.MAX_PLAN_AGE) * 1000;
    if (!run.results.size && (stale || old)) {
      Object.assign(run, { done: 0, startedAt: this.now(), plans: new Map() });
    }
    run.running = true;
    this.publish();
    try {
      while (run.done < KEEPER_STEPS.length) {
        if (this.interruptAt === run.done) {
          this.interruptAt = null;
          return refused(`The robot stopped after step ${run.done} of ${KEEPER_STEPS.length}. Press Continue.`);
        }
        const { phase } = KEEPER_STEPS[run.done]!;
        await this.send(() => {
          if (phase === "accrue") this.startAll();
          // The preview sizes the sale and the profit lock in one call, so "lock" has nothing left to do.
          if (phase === "defend") this.planAll(run.plans);
          if (phase === "sell") this.sellAll(run.plans, run.results);
          if (phase === "finish") this.finishAll(run.results);
          run.done++;
          return done;
        }, false);
      }
      return done;
    } finally {
      run.running = false;
      this.publish();
    }
  }

  /** Accrue: add interest. Savings stay put until the plan phase (D27). */
  private startAll() {
    for (const w of this.wallets.values()) {
      this.accrue(w);
      if (w.vault) engine.startTick(w.vault, this.tickMarket(), this.rules);
    }
  }

  /** Plan: repay from savings now, and size any sale or lock. */
  private planAll(plans: Map<Wallet, engine.Plan>) {
    for (const w of this.wallets.values()) {
      this.accrue(w);
      if (w.vault) plans.set(w, engine.planTick(w.vault, this.tickMarket(), this.rules));
    }
  }

  /** Sell: check each vault again, then sell or lock. */
  private sellAll(plans: Map<Wallet, engine.Plan>, results: Map<Wallet, engine.TickEvent>) {
    for (const [w, plan] of plans) {
      this.accrue(w);
      const market = this.tickMarket();
      if (!w.vault || engine.planIsStale(plan, market)) continue;
      results.set(w, engine.settleTick(w.vault, plan, market, this.rules));
    }
  }

  /** Finish: take any uncovered loss from the reserve and record the action code. */
  private finishAll(results: Map<Wallet, engine.TickEvent>) {
    for (const [w, result] of results) {
      this.reserve -= result.covered;
      w.history.push({ at: this.now(), code: result.code });
    }
    results.clear();
  }

  setPriceMultiplier(bps: number) {
    return this.send(() => {
      if (!Number.isInteger(bps) || bps < 5_000 || bps > 15_000) return refused("The test price must stay between 50% and 150%. Choose a price in that range.");
      this.priceOverride = { bps, until: this.now() + OVERRIDE_MS };
      return done;
    }, false);
  }
  forceSession(session: ForcedSession) {
    return this.send(() => {
      this.sessionOverride = { session, until: this.now() + OVERRIDE_MS };
      return done;
    }, false);
  }
  endScenario() {
    return this.send(() => {
      this.priceOverride = null;
      this.sessionOverride = null;
      return done;
    }, false);
  }

  // ---- preview-only controls

  setPaused(paused: boolean) {
    this.paused = paused;
    this.publish();
  }
  setYieldPaused(paused: boolean) {
    this.checkpoint(); // time already passed keeps the rates that applied during it
    this.yieldPaused = paused;
    this.version++;
    this.publish();
  }
  setFaucetEmpty(empty: boolean) {
    this.faucetEmpty = empty;
    this.publish();
  }
  failNextAction() {
    this.failNext = true;
  }
  interruptKeeperAfter(steps: number) {
    this.interruptAt = steps;
  }
  advanceClock(seconds: number) {
    this.offset += seconds * 1000;
    this.version++;
    this.publish();
  }
  reset() {
    this.wallets.clear();
    this.currentId = null;
    this.offset = 0;
    this.priceOverride = this.sessionOverride = null;
    this.paused = this.yieldPaused = this.faucetEmpty = this.failNext = false;
    this.keeper = null;
    this.interruptAt = null;
    this.borrowAcc = this.lenderAcc = 0n;
    this.lastCheckpoint = this.now();
    this.tier = 0;
    this.savingsIndex = engine.INDEX_ONE;
    this.reserve = 0n;
    this.version++;
    this.publish();
  }
}
