// The VigilClient over the deployed contracts. Amounts go in encrypted and come out only by user decryption.
import {
  type Abi, type Account as Signer, type Address, type Chain, createWalletClient, type Hex, http, type PublicClient, type Transport, type WalletClient,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { CHAIN_PROBLEMS, DISCONNECT, KEEPER_STEPS, SAVINGS_HELD } from "../../content/copy.ts";
import { guestStore, guestWallets, lastUsed, used } from "../guest/client.ts";
import * as engine from "../vigil/engine.ts";
import type { Account, ActionResult, Choice, Choices, ForcedSession, PublicState, Revealed, Stage, VigilClient } from "../vigil/types";
import { UNIT } from "../vigil/units.ts";
import { CALENDAR_ABI, ERC20_ABI, LEDGER_ABI, PRICE_ABI, VAULT_ABI, WRAPPER_ABI } from "./abi.ts";
import { explain, NoAnswer, retryWhenBusy, sentence, within } from "./errors.ts";
import type { Fhe, FheFactory, Handle } from "./fhe.ts";

export const HISTORY_SHOWN = 20;
const READ_EVERY_MS = 8_000;
const OPERATOR_DAYS = 30;
const SESSIONS: (ForcedSession | null)[] = [null, "open", "closed", "closing-soon-daily", "closing-soon-long"];
const STEP_FUNCTIONS = {
  accrue: "tickAccrue", defend: "tickDefend", lock: "tickLockPlan", sell: "tickSell", finish: "tickFinish",
} as const;
const ZERO = `0x${"0".repeat(64)}`;
/** Waits with nothing to show for them end here: hiding a value, then a wallet asked to sign, then reading. */
export const LIMITS = { hide: 90_000, sign: 300_000, read: 120_000 };
/** The index counts in 1e-9, about one step a second: book it once it has moved for some 15 minutes. */
const ACCRUE_FROM = 1_000n;

export interface ChainOptions {
  vault: Address;
  chain: Chain;
  rpcUrl: string;
  publicClient: PublicClient;
  fhe: FheFactory;
  now?: () => number;
  /** Transport of the guest wallets; tests point it at the local chain. */
  transport?: Transport;
  /** Tests shorten these. */
  limits?: Partial<typeof LIMITS>;
}

interface Contracts {
  stock: Address;
  money: Address;
  price: Address;
  calendar: Address;
  ledger: Address;
  stockToken: Address;
  moneyToken: Address;
  stockRate: bigint;
  moneyRate: bigint;
  demo: boolean;
}

const done: ActionResult = { status: "done" };
const nothing: ActionResult = { status: "nothing-moved" };
const refused = (reason: string): ActionResult => ({ status: "refused", reason });
const guestId = (index: number) => (index ? `guest-${index + 1}` : "guest");
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** A failure whose sentence is already chosen. */
class Told extends Error {}

export class ChainVigilClient implements VigilClient {
  readonly preview = false;
  private listeners = new Set<() => void>();
  private state: PublicState | null = null;
  private currentId: string | null = null;
  private guests = 0;
  private own: WalletClient | null = null;
  private returned?: Promise<void>;
  private signers = new Map<string, Promise<Fhe>>();
  private deployed: Promise<Contracts> | null = null;
  private readAt = 0;
  private reads = 0;
  private seen = "";
  private working: Stage | undefined;
  private version = 0;
  private running = false;
  /** Transactions sent so far: once an action has added one, "nothing was sent" would be untrue of it. */
  private sends = 0;
  /** Actions under way. */
  private pending = 0;
  private limits: typeof LIMITS;
  private wallClock: () => number;
  /** How far the chain's clock is ahead of this computer's. Countdowns and cooldowns end by the chain's. */
  private ahead = 0;

  constructor(private readonly options: ChainOptions) {
    this.wallClock = options.now ?? Date.now;
    this.limits = { ...LIMITS, ...options.limits };
  }

  private now() {
    return this.wallClock() + this.ahead;
  }

  // ---- accounts

  private guestWallet(index: number): WalletClient {
    return createWalletClient({
      account: guestWallets.account(index),
      chain: this.options.chain,
      transport: this.options.transport ?? http(this.options.rpcUrl),
    });
  }
  private accounts(): Account[] {
    const list = Array.from({ length: this.guests }, (_, i) => ({
      id: guestId(i),
      label: `Guest wallet ${i + 1} · ${short(guestWallets.address(i))}`,
    }));
    const address = this.own?.account?.address;
    return address ? [...list, { id: "own", label: `Your wallet · ${short(address)}` }] : list;
  }
  private wallet(): WalletClient | null {
    if (this.currentId === "own") return this.own;
    if (!this.currentId) return null;
    return this.guestWallet(Math.max(0, Number(this.currentId.split("-")[1] ?? 1) - 1));
  }
  private address(): Address | null {
    return this.wallet()?.account?.address ?? null;
  }
  /**
   * After a reload, the guest wallet this browser already has is connected again, unless the own wallet was used
   * last. Nothing is made, asked for or shown: a wallet comes only from a press, and private values stay sealed.
   */
  private restore() {
    return (this.returned ??= this.bringBack());
  }
  private async bringBack() {
    if (lastUsed() === "own" || lastUsed() === "none" || !guestWallets.count()) return;
    // One that never got its grant and holds nothing is left to "Try as guest", which asks the faucet again.
    const index = guestWallets.active();
    if (!guestWallets.funded(index)) {
      const held = await this.options.publicClient.getBalance({ address: guestWallets.address(index) }).catch(() => 0n);
      if (!held) {
        if (this.own) this.currentId ??= "own";
        return;
      }
    }
    this.guests = guestWallets.count();
    this.currentId ??= guestId(guestWallets.active());
    guestStore.restored();
  }
  /**
   * The user's own wallet, or null when it disconnects. `restored` means it came back by itself, not from a
   * press: it is then listed, without replacing a guest wallet that was chosen after it.
   */
  setOwnWallet(wallet: WalletClient | null, { restored = false } = {}) {
    const before = this.own?.account?.address;
    this.own = wallet;
    this.signers.delete("own");
    const last = lastUsed();
    const passedOver = restored && (last === "none" || (last === "guest" && guestWallets.count() > 0));
    if (wallet && wallet.account?.address !== before && !passedOver) {
      this.currentId = "own";
      used("own");
    }
    if (!wallet && this.currentId === "own") this.currentId = this.guests ? guestId(guestWallets.active()) : null;
    void this.changed();
  }
  async tryAsGuest() {
    if (!guestWallets.count()) guestWallets.create();
    this.guests = guestWallets.count();
    this.currentId = guestId(guestWallets.active());
    used("guest");
    await this.changed();
    return done;
  }
  async newGuestWallet() {
    guestWallets.create();
    return this.tryAsGuest();
  }
  switchAccount(id: string) {
    if (!this.accounts().some((a) => a.id === id)) return;
    this.currentId = id;
    used(id === "own" ? "own" : "guest");
    if (id !== "own") guestWallets.select(Math.max(0, Number(id.split("-")[1] ?? 1) - 1));
    // Actions go to the new wallet from now on, so the old one's screen must not stay up while it is read.
    this.state = null;
    this.listeners.forEach((l) => l());
    void this.changed();
  }
  disconnect(): ActionResult {
    if (this.pending) return refused(DISCONNECT.wait);
    [...this.signers.keys()].forEach((id) => this.forgetSigner(id));
    this.own = null;
    this.guests = 0;
    this.currentId = null;
    this.seen = "";
    used("none");
    guestStore.leave();
    // The old wallet's screen must not stay up while the chain is read.
    this.state = null;
    this.listeners.forEach((l) => l());
    void this.changed();
    return done;
  }
  private fhe(): Promise<Fhe> {
    const id = this.currentId!;
    let fhe = this.signers.get(id);
    if (!fhe) {
      fhe = this.options.fhe(id === "own" ? this.announced(this.wallet()!) : this.wallet()!, { remember: true });
      this.signers.set(id, fhe);
      fhe.catch(() => this.signers.delete(id));
    }
    return fhe;
  }

  /** Drops this wallet's SDK, so the next press builds a new one with a new encrypt worker. */
  private forgetSigner(id: string | null) {
    const old = id ? this.signers.get(id) : undefined;
    if (!old) return;
    this.signers.delete(id!);
    void old.then((fhe) => fhe.dispose?.()).catch(() => {});
  }

  /** Signs for reading. A wallet's owner gets longer than the guest wallet, which signs by itself. */
  private async permit(fhe: Fhe, contracts: Address[]) {
    const id = this.currentId;
    try {
      await within(fhe.permit(contracts), this.currentId === "own" ? this.limits.sign : this.limits.hide);
    } catch (error) {
      this.forgetSigner(id);
      throw error;
    }
  }

  /** Hides values before anything is sent: it ends in time, and a failure says nothing was sent. */
  private async hide(type: "euint8" | "euint64", values: bigint[], user: Address, stage: Stage, contracts?: Address[]) {
    const id = this.currentId;
    try {
      const fhe = await within(this.fhe(), this.limits.hide);
      // Sign for reading before anything is sent, so a rejected signature never leaves an unread transaction behind.
      if (contracts) await this.permit(fhe, contracts);
      this.stage(stage);
      return { fhe, ...(await within(fhe.encrypt(type, values, this.options.vault, user), this.limits.hide)) };
    } catch (error) {
      this.forgetSigner(id);
      const said = explain(error);
      // A rejected signature, or Zama saying it failed, already has its own sentence.
      if (said === CHAIN_PROBLEMS.rejected || (said === CHAIN_PROBLEMS.relayer && !(error instanceof NoAnswer))) throw error;
      const slowWallet = error instanceof NoAnswer && this.working === "approve";
      console.warn("Vigil:", error);
      throw new Told(slowWallet ? CHAIN_PROBLEMS.notApproved : CHAIN_PROBLEMS.notPrepared);
    }
  }

  private stage(working: Stage | undefined) {
    if (working === this.working) return;
    this.working = working;
    if (this.state) this.emit({ ...this.state, working });
  }
  /** The user's own wallet, saying on the page while it waits for them to sign. */
  private announced(wallet: WalletClient): WalletClient {
    const signTypedData = (async (args: never) => {
      const before = this.working;
      this.stage("approve");
      try {
        return await wallet.signTypedData(args);
      } finally {
        // A signature given after the action was abandoned must not bring its line back.
        if (this.working === "approve") this.stage(before);
      }
    }) as WalletClient["signTypedData"];
    return { ...wallet, signTypedData };
  }

  // ---- reading

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
  getState() {
    return this.state;
  }
  private emit(state: PublicState) {
    this.state = state;
    this.listeners.forEach((l) => l());
  }
  /** Called every second: moves the clock, and reads the chain every few seconds. */
  refresh() {
    if (this.now() - this.readAt >= READ_EVERY_MS) void this.sync();
    else if (this.state) this.emit({ ...this.state, now: this.now() });
  }
  private async changed() {
    this.version++;
    await this.sync();
  }

  private read<T>(address: Address, abi: Abi, functionName: string, args: unknown[] = [], account?: Address) {
    return this.options.publicClient.readContract({ address, abi, functionName, args, account } as never) as Promise<T>;
  }
  private vaultRead<T>(functionName: string, args: unknown[] = [], account?: Address) {
    return this.read<T>(this.options.vault, VAULT_ABI, functionName, args, account);
  }

  private contracts(): Promise<Contracts> {
    this.deployed ??= (async () => {
      const [stock, money, price, calendar, ledger, demo] = await Promise.all([
        this.vaultRead<Address>("stockToken"), this.vaultRead<Address>("moneyToken"), this.vaultRead<Address>("priceSource"),
        this.vaultRead<Address>("calendar"), this.vaultRead<Address>("ledger"), this.vaultRead<boolean>("demoMode"),
      ]);
      const [stockToken, moneyToken, stockRate, moneyRate] = await Promise.all([
        this.read<Address>(stock, WRAPPER_ABI, "underlying"), this.read<Address>(money, WRAPPER_ABI, "underlying"),
        this.read<bigint>(stock, WRAPPER_ABI, "rate"), this.read<bigint>(money, WRAPPER_ABI, "rate"),
      ]);
      return { stock, money, price, calendar, ledger, demo, stockToken, moneyToken, stockRate, moneyRate };
    })();
    this.deployed.catch(() => (this.deployed = null));
    return this.deployed;
  }

  /** Reads everything public. Never throws: a failure is shown on the last good state. */
  async sync(): Promise<void> {
    this.readAt = this.now();
    const read = ++this.reads; // an older read that ends late must not overwrite a newer one
    try {
      await this.restore();
      const c = await this.contracts();
      const me = this.address();
      const block = await this.options.publicClient.getBlock();
      this.ahead = Math.max(0, Number(block.timestamp) * 1000 - this.wallClock());
      this.readAt = this.now();
      const [price, override, open, preClose, strict, forced, paused, lenderPaused, closePriceCents] = await Promise.all([
        this.read<[bigint, boolean, boolean, boolean]>(c.price, PRICE_ABI, "peek"),
        c.demo ? this.read<[bigint, bigint]>(c.price, PRICE_ABI, "activeOverride") : ([10_000n, 0n] as const),
        this.read<boolean>(c.calendar, CALENDAR_ABI, "isOpen"),
        this.read<boolean>(c.calendar, CALENDAR_ABI, "inPreCloseWindow"),
        this.read<boolean>(c.calendar, CALENDAR_ABI, "strictTargetActive"),
        c.demo ? this.read<[number, bigint]>(c.calendar, CALENDAR_ABI, "forcedSession") : ([0, 0n] as const),
        this.vaultRead<boolean>("paused"),
        this.vaultRead<boolean>("lenderPaused"),
        this.closingPrice(c),
      ]);
      let mine = { hasVault: false, isLender: false, plainShares: 0n, gasWei: 0n, tickTimes: [] as number[], phase: 0 };
      if (me) {
        const [position, lender, shares, gasWei, phase, runs] = await Promise.all([
          this.vaultRead<{ open: boolean }>("positionOf", [me]),
          this.vaultRead<Hex>("lenderOf", [me]),
          this.read<bigint>(c.stockToken, ERC20_ABI, "balanceOf", [me]),
          this.options.publicClient.getBalance({ address: me }),
          this.vaultRead<number>("phaseOf", [me]),
          this.vaultRead<bigint>("runCount", [me]),
        ]);
        const history = await this.history(me, runs);
        mine = {
          hasVault: position.open,
          isLender: lender !== ZERO,
          plainShares: shares / c.stockRate,
          gasWei,
          tickTimes: history.map((h) => h.at).reverse(),
          phase,
        };
      }
      const ends = [override[1], forced[1]].filter((t) => t > 0n).map((t) => Number(t) * 1000);
      const accounts = this.accounts();
      if (read !== this.reads) return;
      // Someone else moved this vault (a keeper, say): what was revealed must be read again.
      const seen = `${this.currentId}|${mine.hasVault}|${mine.isLender}|${mine.tickTimes.join()}`;
      if (this.seen && seen !== this.seen) this.version++;
      this.seen = seen;
      this.emit({
        version: this.version,
        working: this.working,
        now: this.now(),
        account: accounts.find((a) => a.id === this.currentId) ?? null,
        accounts,
        market: {
          priceCents: price[0],
          open,
          inPreCloseWindow: preClose,
          strictTarget: strict,
          closePriceCents: open ? null : closePriceCents,
          priceProblem: !price[1] ? "old" : !price[2] || price[3] ? "unsure" : null,
          forcedSession: SESSIONS[forced[0]] ?? null,
          priceMultiplierBps: override[1] > 0n ? Number(override[0]) : null,
          demoEndsAt: ends.length ? Math.min(...ends) : null,
        },
        hasVault: mine.hasVault,
        isLender: mine.isLender,
        plainShares: mine.plainShares,
        gasWei: mine.gasWei,
        tickTimes: mine.tickTimes,
        paused,
        faucetEmpty: false,
        yieldPaused: lenderPaused,
        keeper: this.running || mine.phase ? { done: mine.phase, total: KEEPER_STEPS.length, running: this.running } : null,
      });
    } catch (error) {
      if (read !== this.reads) return;
      this.emit({ ...(this.state ?? this.unread()), problem: explain(error) ?? CHAIN_PROBLEMS.rpc });
    }
  }

  /** What to show before anything could be read. */
  private unread(): PublicState {
    const market = {
      priceCents: 0n, open: false, inPreCloseWindow: false, strictTarget: false, closePriceCents: null, priceProblem: null,
      forcedSession: null, priceMultiplierBps: null, demoEndsAt: null,
    };
    return {
      version: this.version, working: this.working, now: this.now(), account: this.accounts().find((a) => a.id === this.currentId) ?? null, accounts: this.accounts(), market, hasVault: false, isLender: false,
      plainShares: 0n, gasWei: 0n, tickTimes: [], paused: false, faucetEmpty: false, yieldPaused: false, keeper: null,
    };
  }

  /** The recorded close, if it is the one of the session that just ended. null when there is none. */
  private async closingPrice(c: Contracts) {
    try {
      const [[cents, session], last] = await Promise.all([
        this.read<readonly [bigint, bigint]>(c.price, PRICE_ABI, "lastClose"),
        this.read<bigint>(c.calendar, CALENDAR_ABI, "previousSessionClose"),
      ]);
      return session === last && cents > 0n ? cents : null;
    } catch {
      return null; // unknown is shown as none: the contract decides either way
    }
  }

  private history(user: Address, runs: bigint) {
    const n = Number(runs < BigInt(HISTORY_SHOWN) ? runs : BigInt(HISTORY_SHOWN));
    return Promise.all(
      Array.from({ length: n }, async (_, i) => {
        const [at, code] = await this.vaultRead<[bigint, Hex]>("historyAt", [user, BigInt(i)]);
        return { at: Number(at) * 1000, code };
      }),
    );
  }

  async reveal(): Promise<Revealed> {
    const me = this.address();
    if (!me) throw new Error(CHAIN_PROBLEMS.noWallet);
    try {
      return await this.decryptAll(me);
    } catch (error) {
      if (error instanceof NoAnswer) this.forgetSigner(this.currentId);
      throw new Error(sentence(error), { cause: error });
    }
  }

  private async decryptAll(me: Address): Promise<Revealed> {
    const c = await this.contracts();
    const [fhe, wrapped, dollars, position, lender, runs, index, price] = await Promise.all([
      within(this.fhe(), this.limits.read),
      this.read<Hex>(c.stock, WRAPPER_ABI, "confidentialBalanceOf", [me]),
      this.read<Hex>(c.money, WRAPPER_ABI, "confidentialBalanceOf", [me]),
      this.vaultRead<{ open: boolean } & Record<"stock" | "debt" | "savingsShares" | "anchorPrice" | "trigger" | "share" | "caution" | "lastSellAt", Hex>>("positionOf", [me]),
      this.vaultRead<Hex>("lenderOf", [me]),
      this.vaultRead<bigint>("runCount", [me]),
      this.read<bigint>(c.ledger, LEDGER_ABI, "index"),
      this.read<[bigint, boolean, boolean, boolean]>(c.price, PRICE_ABI, "peek"),
    ]);
    const history = await this.history(me, runs);
    await this.permit(fhe, [this.options.vault, c.stock, c.money]); // one signature for everything below

    const mine = (handle: Hex): Handle => ({ handle, contract: this.options.vault });
    const items: Handle[] = [{ handle: wrapped, contract: c.stock }, { handle: dollars, contract: c.money }, mine(lender)];
    if (position.open) {
      items.push(...(["stock", "debt", "savingsShares", "anchorPrice", "trigger", "share", "caution", "lastSellAt"] as const).map((k) => mine(position[k])));
    }
    items.push(...history.map((h) => mine(h.code)));
    const touched = position.open || lender !== ZERO;
    const rates = touched ? await this.vaultRead<[Hex, Hex, Hex]>("currentRates", [], me) : [];
    let clear: bigint[];
    let rate: (number | null)[] = [null, null, null];
    try {
      clear = await within(fhe.decrypt([...items, ...rates.map(mine)]), this.limits.read);
      if (rates.length) rate = clear.splice(items.length).map(Number);
    } catch (error) {
      // The rate handles are readable only if this account was touched since they last changed.
      if ((error as { code?: string }).code !== "NOT_ENTITLED") throw error;
      clear = await within(fhe.decrypt(items), this.limits.read);
    }

    const [wrappedShares, money, supplied, ...rest] = clear as [bigint, bigint, bigint, ...bigint[]];
    let vault: Revealed["vault"] = null;
    if (position.open) {
      const [stock, debt, savingsShares, anchorPrice, trigger, share, caution, lastSellAt] = rest.splice(0, 8) as bigint[];
      const choices = { trigger: Number(trigger) as Choice, share: Number(share) as Choice, caution: Number(caution) as Choice };
      const v = { stock: stock!, debt: debt!, savingsShares: savingsShares!, ...choices } as engine.Vault;
      const cooldownEnd = lastSellAt ? (Number(lastSellAt) + (c.demo ? 120 : 1800)) * 1000 : 0;
      vault = {
        stock: v.stock,
        debt: v.debt,
        savings: engine.savingsValue(v, index),
        anchorPriceCents: anchorPrice!,
        health: engine.healthOf(v, price[0]),
        maxBorrow: this.state ? engine.borrowRoom(v, this.state.market) : 0n,
        borrowAprBps: rate[0] ?? null,
        choices,
        cooldownEndsAt: cooldownEnd > this.now() ? cooldownEnd : null,
      };
    }
    return {
      balances: {
        wrappedShares, dollars: money, supplied,
        borrowAprBps: rate[0] ?? null, lenderAprBps: rate[1] ?? null, lenderAprPausedBps: rate[2] ?? null,
      },
      vault,
      history: history.map((h, i) => ({ at: h.at, code: Number(rest[i]) })),
    };
  }

  /** A fresh key that owns nothing asks for this debt. It must be refused by the network, not by the site. */
  async readDebtAsStranger() {
    const me = this.address();
    const position = me && (await this.vaultRead<{ open: boolean; debt: Hex }>("positionOf", [me]));
    if (!position || !position.open) return { denied: false, message: CHAIN_PROBLEMS.noVault };
    const stranger = privateKeyToAccount(generatePrivateKey()); // used once, never stored
    const fhe = await this.options.fhe(
      createWalletClient({ account: stranger, chain: this.options.chain, transport: this.options.transport ?? http(this.options.rpcUrl) }),
      { remember: false },
    );
    try {
      await within(fhe.decrypt([{ handle: position.debt, contract: this.options.vault }]), this.limits.read);
    } catch (error) {
      // Only an access refusal counts. An unreachable relayer proves nothing.
      if ((error as { code?: string }).code !== "NOT_ENTITLED") throw new Error(sentence(error), { cause: error });
      return {
        denied: true,
        message: `Refused. A brand-new wallet (${short(stranger.address)}) asked to read how much is owed, and the encryption system (Zama) said no.`,
      };
    }
    return { denied: false, message: "A stranger could read it: this is a bug." };
  }

  // ---- writing

  /** Common path: the right network first, then the call, with failures turned into sentences. */
  private async send(run: (me: Address, wallet: WalletClient, c: Contracts) => Promise<ActionResult>): Promise<ActionResult> {
    const wallet = this.wallet();
    if (!wallet?.account) return refused(CHAIN_PROBLEMS.noWallet);
    const before = this.sends;
    this.pending++;
    try {
      this.stage("ready");
      // A wallet extension that has stopped answering must not hold the button for ever.
      const on = await within(wallet.getChainId(), this.limits.hide).catch((error: unknown) => {
        throw error instanceof NoAnswer ? new Told(CHAIN_PROBLEMS.notApproved) : error;
      });
      if (on !== this.options.chain.id) {
        this.stage("approve");
        try {
          // A wallet that does not know the chain yet is offered it first.
          await within(
            wallet.switchChain({ id: this.options.chain.id }).catch(async () => {
              await wallet.addChain({ chain: this.options.chain });
              await wallet.switchChain({ id: this.options.chain.id });
            }),
            this.limits.sign,
          );
        } catch {
          return refused(CHAIN_PROBLEMS.wrongNetwork);
        }
      }
      return await run(wallet.account.address, wallet, await this.contracts());
    } catch (error) {
      if (!(error instanceof Told)) console.warn("Vigil:", error); // the full report, for whoever looks into it
      const said = error instanceof Told ? error.message : sentence(error);
      if (this.sends > before && said.includes("nothing was sent")) return refused(CHAIN_PROBLEMS.partSent);
      // "Press Try as guest" is no advice for someone who is already using a guest wallet.
      return refused(said === CHAIN_PROBLEMS.noGas && this.currentId !== "own" ? CHAIN_PROBLEMS.noGasGuest : said);
    } finally {
      // Nothing to read if nothing was sent: a refusal keeps the line it had.
      if (this.working === "chain") this.stage("reading");
      await this.changed();
      this.stage(undefined);
      this.pending--;
    }
  }

  /** Simulates first, so a refusal is named before the wallet is asked to pay for it. */
  private async tx(wallet: WalletClient, address: Address, abi: Abi, functionName: string, args: unknown[]) {
    const account = wallet.account as Signer;
    const { publicClient, chain } = this.options;
    // A browser wallet asks its user and sends in one step, so there is no telling the two apart.
    const own = account.type !== "local";
    this.stage(own ? "ready" : "sending");
    await publicClient.simulateContract({ address, abi, functionName, args, account } as never);
    if (own) this.stage("approve");
    const write = () => wallet.writeContract({ address, abi, functionName, args, account, chain } as never);
    // A guest wallet signs here, so a full node is simply tried again. A browser wallet would ask its user twice.
    const hash = await (account.type === "local" ? retryWhenBusy(write) : write());
    this.sends++;
    this.stage("chain");
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error("reverted: the transaction was mined and failed");
    return receipt.blockNumber;
  }

  private vaultTx(wallet: WalletClient, functionName: string, args: unknown[]) {
    return this.tx(wallet, this.options.vault, VAULT_ABI, functionName, args);
  }

  /** A vault call that moves an amount; the vault's `lastMoved` says whether anything did. */
  private amount(functionName: string, value: bigint, operatorOf?: "stock" | "money") {
    return this.send(async (me, wallet, c) => {
      if (value >= 1n << 64n) return nothing;
      // A loan the contract must refuse is public knowledge, so it is said before the slow work of hiding the
      // amount; the contract checks it again.
      if (functionName === "borrow") {
        const [price, open] = await Promise.all([
          this.read<[bigint, boolean, boolean, boolean]>(c.price, PRICE_ABI, "peek"),
          this.read<boolean>(c.calendar, CALENDAR_ABI, "isOpen"),
        ]);
        if (!price[1] || !price[2] || price[3]) return refused(CHAIN_PROBLEMS.priceNotUsable);
        if (!open && (await this.closingPrice(c)) === null) return refused(CHAIN_PROBLEMS.noClosingPrice);
      }
      if (operatorOf) {
        const token = c[operatorOf];
        if (!(await this.read<boolean>(token, WRAPPER_ABI, "isOperator", [me, this.options.vault]))) {
          const until = Math.floor(this.now() / 1000) + OPERATOR_DAYS * 86_400;
          await this.tx(wallet, token, WRAPPER_ABI, "setOperator", [this.options.vault, until]);
        }
      }
      const held = functionName === "withdrawSavings" && (await this.vaultRead<boolean>("layer1Pending", [me]));
      const { fhe, handles, proof } = await this.hide("euint64", [value], me, "hiding-amount", [this.options.vault, c.stock, c.money]);
      const blockNumber = await this.vaultTx(wallet, functionName, [handles[0], proof]);
      this.stage("reading");
      let moved: bigint;
      try {
        const handle = (await this.options.publicClient.readContract({
          address: this.options.vault, abi: VAULT_ABI, functionName: "lastMoved", args: [me], blockNumber,
        })) as Hex;
        [moved = 0n] = await within(fhe.decrypt([{ handle, contract: this.options.vault }]), this.limits.read);
      } catch {
        this.forgetSigner(this.currentId);
        return refused(CHAIN_PROBLEMS.sentUnread);
      }
      if (moved > 0n) return done;
      return held ? refused(SAVINGS_HELD) : nothing;
    });
  }
  deposit(value: bigint) {
    return this.amount("deposit", value, "stock");
  }
  borrow(value: bigint) {
    return this.amount("borrow", value);
  }
  repay(value: bigint) {
    return this.amount("repay", value, "money");
  }
  withdrawStock(value: bigint) {
    return this.amount("withdrawStock", value);
  }
  withdrawSavings(value: bigint) {
    return this.amount("withdrawSavings", value);
  }
  supply(value: bigint) {
    return this.amount("supply", value, "money");
  }
  withdrawSupply(value: bigint) {
    return this.amount("withdrawSupply", value);
  }

  takeTestShares() {
    return this.send(async (_, wallet, c) => {
      await this.tx(wallet, c.stockToken, ERC20_ABI, "faucet", [10n * UNIT * c.stockRate]);
      return done;
    });
  }
  private async wrapRaw(wallet: WalletClient, me: Address, token: Address, wrapper: Address, raw: bigint) {
    await this.tx(wallet, token, ERC20_ABI, "approve", [wrapper, raw]);
    await this.tx(wallet, wrapper, WRAPPER_ABI, "wrap", [me, raw]);
  }
  wrap(shares: bigint) {
    return this.send(async (me, wallet, c) => {
      const raw = shares * c.stockRate;
      if (raw > (await this.read<bigint>(c.stockToken, ERC20_ABI, "balanceOf", [me]))) return refused("You do not have that many ordinary shares to make private. Try a smaller number.");
      await this.wrapRaw(wallet, me, c.stockToken, c.stock, raw);
      return done;
    });
  }
  /** Test dollars: mint the mock USDC, then wrap it. */
  takeTestDollars() {
    return this.send(async (me, wallet, c) => {
      const raw = 1_000n * UNIT * c.moneyRate;
      await this.tx(wallet, c.moneyToken, ERC20_ABI, "mint", [me, raw]);
      await this.wrapRaw(wallet, me, c.moneyToken, c.money, raw);
      return done;
    });
  }

  private choose(functionName: "openVault" | "setChoices", choices: Choices) {
    return this.send(async (me, wallet) => {
      const values = [choices.trigger, choices.share, choices.caution].map(BigInt);
      const { handles, proof } = await this.hide("euint8", values, me, "hiding-settings");
      await this.vaultTx(wallet, functionName, [...handles, proof]);
      return done;
    });
  }
  openVault(choices: Choices) {
    return this.choose("openVault", choices);
  }
  setChoices(choices: Choices) {
    return this.choose("setChoices", choices);
  }

  // ---- keeper (this wallet's vault) and demo switches

  /**
   * What keeper/ does, for this wallet alone: book the ledger's yield, tick its vault from where it stands (a
   * fresh plan is continued, a stale or finished one starts again), then book its lender interest.
   */
  private keeper() {
    if (this.running) return Promise.resolve(refused("The robot is already checking. Wait for it to finish."));
    return this.send(async (me, wallet, c) => {
      const [phase, stale, position, lender, index, pending] = await Promise.all([
        this.vaultRead<number>("phaseOf", [me]),
        this.vaultRead<boolean>("planStale", [me]),
        this.vaultRead<{ open: boolean }>("positionOf", [me]),
        this.vaultRead<Hex>("lenderOf", [me]),
        this.read<bigint>(c.ledger, LEDGER_ABI, "index"),
        this.read<bigint>(c.ledger, LEDGER_ABI, "pendingIndex"),
      ]);
      if (!position.open && lender === ZERO) return refused(CHAIN_PROBLEMS.noVault);
      this.running = true;
      try {
        if (pending - index >= ACCRUE_FROM) await this.tx(wallet, c.ledger, LEDGER_ABI, "accrue", []);
        for (let step = stale ? 0 : phase; position.open && step < KEEPER_STEPS.length; step++) {
          await this.sync();
          await this.vaultTx(wallet, STEP_FUNCTIONS[KEEPER_STEPS[step]!.phase], [me]);
          // An unusable price books interest and leaves no plan behind.
          if (step === 0 && !(await this.vaultRead<number>("phaseOf", [me]))) return refused(CHAIN_PROBLEMS.tickNoPrice);
        }
        if (lender !== ZERO) await this.vaultTx(wallet, "accrueLender", [me]);
        return done;
      } finally {
        this.running = false;
      }
    });
  }
  runKeeper() {
    return this.keeper();
  }
  async continueKeeper() {
    const me = this.address();
    if (me && !(await this.vaultRead<number>("phaseOf", [me]))) return refused("There is no unfinished check to continue. Press Check my loan now.");
    return this.keeper();
  }

  setPriceMultiplier(bps: number) {
    return this.send(async (_, wallet, c) => {
      if (!Number.isInteger(bps) || bps < 5_000 || bps > 15_000) return refused("The test price must stay between 50% and 150%. Choose a price in that range.");
      await this.tx(wallet, c.price, PRICE_ABI, "setPriceOverride", [BigInt(bps)]);
      return done;
    });
  }
  forceSession(session: ForcedSession) {
    return this.send(async (_, wallet, c) => {
      await this.tx(wallet, c.calendar, CALENDAR_ABI, "forceSession", [SESSIONS.indexOf(session)]);
      return done;
    });
  }
  endScenario() {
    return this.send(async (_, wallet, c) => {
      await this.tx(wallet, c.price, PRICE_ABI, "endScenario", []);
      await this.tx(wallet, c.calendar, CALENDAR_ABI, "endScenario", []);
      return done;
    });
  }
}
