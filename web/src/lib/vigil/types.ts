// The only surface the UI uses to talk to the chain. The preview adapter implements it in memory;
// the Zama SDK adapter will implement the same interface once the contracts exist.
// Amounts never appear in PublicState: they are returned only by the reveal calls, as with FHE.

export type Choice = 0 | 1 | 2;
export interface Choices {
  trigger: Choice;
  share: Choice;
  caution: Choice;
}
export type ForcedSession = "open" | "closed" | "closing-soon-daily" | "closing-soon-long";
export type Health = "Safe" | "Watch" | "Danger";

/** What an action under way is waiting for. Each one begins and ends with a real event, never with a timer. */
export type Stage = "ready" | "hiding-amount" | "hiding-settings" | "approve" | "sending" | "chain" | "reading";

export type ActionResult =
  | { status: "done" }
  | { status: "nothing-moved" }
  | { status: "refused"; reason: string };

export interface Account {
  id: string;
  label: string;
}

export interface MarketState {
  priceCents: bigint;
  open: boolean;
  inPreCloseWindow: boolean;
  strictTarget: boolean;
  /** While closed: the recorded closing price of the session that just closed. null when there is none. Public. */
  closePriceCents: bigint | null;
  /** Why the price cannot be used for new loans: "old" (none given) or "unsure" (jumped, or unchanged too long). */
  priceProblem: "old" | "unsure" | null;
  forcedSession: ForcedSession | null;
  priceMultiplierBps: number | null;
  /** Epoch ms when the earliest active demo override ends. */
  demoEndsAt: number | null;
}

export interface PublicState {
  version: number;
  now: number;
  account: Account | null;
  accounts: Account[];
  market: MarketState;
  hasVault: boolean;
  isLender: boolean;
  /** Plain (unwrapped) test shares: an ordinary token balance, public on chain. 6 decimals. */
  plainShares: bigint;
  /** Test BNB for gas, in wei. */
  gasWei: bigint;
  /** Times at which the keeper passed this vault. Public. */
  tickTimes: number[];
  paused: boolean;
  /** The savings ledger is not accruing: savings do not grow and the lower lender tiers apply (D34). Public. */
  yieldPaused: boolean;
  faucetEmpty: boolean;
  /** Set while the chain adapter carries out an action. */
  working?: Stage;
  /** The chain could not be read just now. */
  problem?: string;
  /** Progress of the latest keeper pass, which takes `total` transactions. */
  keeper: { done: number; total: number; running: boolean } | null;
}

export interface VaultView {
  stock: bigint;
  debt: bigint;
  savings: bigint;
  /** The price the robot measures gains from. Readable by the owner only; 0 before there is one. */
  anchorPriceCents: bigint;
  health: Health;
  maxBorrow: bigint;
  /** null when this account may not read the current rate yet. */
  borrowAprBps: number | null;
  choices: Choices;
  /** When the next 5% sale is allowed. lastSellAt is encrypted, so only the owner can know it. */
  cooldownEndsAt: number | null;
}

export interface Balances {
  /** Wrapped confidential shares not yet deposited. 6 decimals. */
  wrappedShares: bigint;
  /** Test dollars. 6 decimals. */
  dollars: bigint;
  supplied: bigint;
  borrowAprBps: number | null;
  /** The lender rate while the ledger accrues, and while it does not; PublicState.yieldPaused says which applies. */
  lenderAprBps: number | null;
  lenderAprPausedBps: number | null;
}

export interface Revealed {
  balances: Balances;
  vault: VaultView | null;
  history: { at: number; code: number }[];
}

export interface VigilClient {
  readonly preview: boolean;
  subscribe(listener: () => void): () => void;
  /** null until the first read has come back. */
  getState(): PublicState | null;
  /** Re-reads the clock so countdowns and sessions move. */
  refresh(): void;

  tryAsGuest(): Promise<ActionResult>;
  switchAccount(id: string): void;
  /**
   * Lets go of the connected wallet, and stays that way after a reload. Guest keys are kept and nothing is sent.
   * Refused while an action is under way, which would otherwise be lost from the page.
   */
  disconnect(): ActionResult;
  /** Makes another test wallet in this browser and switches to it. tryAsGuest brings back all of them. */
  newGuestWallet(): Promise<ActionResult>;

  reveal(): Promise<Revealed>;
  readDebtAsStranger(): Promise<{ denied: boolean; message: string }>;

  takeTestShares(): Promise<ActionResult>;
  wrap(shares: bigint): Promise<ActionResult>;
  openVault(choices: Choices): Promise<ActionResult>;
  setChoices(choices: Choices): Promise<ActionResult>;
  deposit(shares: bigint): Promise<ActionResult>;
  borrow(dollars: bigint): Promise<ActionResult>;
  repay(dollars: bigint): Promise<ActionResult>;
  withdrawStock(shares: bigint): Promise<ActionResult>;
  withdrawSavings(dollars: bigint): Promise<ActionResult>;

  takeTestDollars(): Promise<ActionResult>;
  supply(dollars: bigint): Promise<ActionResult>;
  withdrawSupply(dollars: bigint): Promise<ActionResult>;

  /** Starts a keeper pass and sends its transactions in turn. */
  runKeeper(): Promise<ActionResult>;
  /** Resumes an interrupted pass; starts again if the plan is no longer valid. */
  continueKeeper(): Promise<ActionResult>;
  setPriceMultiplier(bps: number): Promise<ActionResult>;
  forceSession(session: ForcedSession): Promise<ActionResult>;
  endScenario(): Promise<ActionResult>;
}

/** Controls that exist only in the preview, to reach states a real chain would produce on its own. */
export interface PreviewControls {
  setPaused(paused: boolean): void;
  /** Stops or restarts the mock savings ledger (D34). */
  setYieldPaused(paused: boolean): void;
  setFaucetEmpty(empty: boolean): void;
  failNextAction(): void;
  /** Stops the next keeper pass after this many transactions. */
  interruptKeeperAfter(steps: number): void;
  advanceClock(seconds: number): void;
  reset(): void;
}
