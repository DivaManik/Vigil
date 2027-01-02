// Every sentence that is owner-facing or still open to change lives here, so it changes in one place.
// Plain words, one word per thing: shares, private shares, vault, pool, safety savings, robot, hidden, test money.
// Rules D7-D19 are project decisions made after the build spec; where they differ, they apply.

export const PITCH = "Lock test Tesla shares, borrow test dollars, and keep your amounts private. If the price falls, a robot first pays part of the loan from your safety savings, and sells shares only if it has to. No penalty.";
export const PITCH_SECOND = "On many lending apps, someone profits when your loan fails. Here the robot is paid to keep your loan safe.";

/** Lender tiers (D8), borrow tiers (spec 6.7). Basis points per year. */
export const BORROW_APR_BPS = [500, 700, 1200] as const;
export const LENDER_APR_BPS = [325, 450, 700] as const;
export const SAVINGS_APR_BPS = 350;
/** While the savings ledger is not accruing (D34). Borrower rates do not change. */
export const LENDER_APR_PAUSED_BPS = [0, 275, 700] as const;
export const YIELD_PAUSED_LEND = "Savings interest is paused, so lenders earn only from what borrowers pay.";
/** The two lender rates of docs/vault-spec.md: normal, and while the yield is paused (D34). */
export const LENDER_RATE_NORMAL = "Lenders earn";
export const LENDER_RATE_PAUSED = "Lenders earn if savings interest is paused";
export const RATE_IN_FORCE = "applies now";
export const YIELD_PAUSED_APP = "Savings interest is paused; your safety savings are safe but not growing.";
export const UTILISATION_BANDS = ["Up to half", "More than half, up to 80%", "More than 80%"] as const;
export const LOW_TIER_NOTE = "When half of the pool or less is lent out, much of it sits unused, so lenders earn a little less than the savings interest. The gap is a safety margin.";
export const INTEREST_SPLIT = "Of the interest borrowers pay, 85% goes to lenders, 10% to the emergency fund and 5% to the robot's fee fund.";

/** Borrow limit (D14, D38). */
export const BORROW_LIMIT_NOTE = "You can owe up to about 30% to 41% of what your shares are worth.";
export const WHY_LOWER_CLOSED = "It is lower because the US market is closed: shares cannot be sold until it reopens.";
export const WHY_LOWER_CLOSING = "It is lower because the market is about to close, and then shares cannot be sold until it reopens.";
export const PRICE_OLD = "The share price is too old to use (our price robot may have stopped). New loans wait until it is back.";
export const PRICE_UNSURE = "The share price is being checked after a jump or a long pause. New loans wait until it is confirmed.";
export const PRICE_SOURCE_NOTE = "The share price follows the Venus price on BNB Chain mainnet, copied to this test network by our robot.";
export const CLOSED_RISK = "New loans while the US market is closed are capped at 30% of your shares' value, because shares cannot be sold until it reopens. A price gap of more than 70% before the open could still cause a loss that the reserve may not fully cover.";

/** Pool privacy (D36). The claim never appears without what can be learned. */
export const POOL_CLAIM = "No pool number is ever published.";
export const POOL_LEAK =
  "But anyone can find out which of the three interest levels applies right now (opening an empty vault is enough). That shows roughly how much of the pool is lent out: up to half, half to 80%, or more than 80%. Guessing the exact totals would take many visible, paid transactions.";
export const POOL_CASH_LEAK =
  "A lender who gets back less than they asked for, or a borrower with enough shares locked, can also find out how much unused money the pool has at that moment.";
export const KEEPER_LEAK = "Someone running a robot who was owed a fee and got none learns that the robot's fee fund is nearly empty.";
export const POOL_TABLE_CELL = "No pool number is ever published; anyone can learn the interest level, and lenders and borrowers can probe the unused money";

export const SAVINGS_WARNING = "Your safety savings protect your shares. If you take them out, the robot may have to sell shares sooner.";
export const QUIET_REFUSAL = "Nothing moved (refused privately)";
export const SAVINGS_HELD = `${QUIET_REFUSAL}. The robot is in the middle of checking, so safety savings stay put until it finishes. Continue the check on the Test the robot page, then try again.`;
export const PREVIEW_LABEL = "Practice preview, not on the blockchain";
export const TESTNET_LABEL = "Test money only";
export const MOCK_SAVINGS = "Pretend savings account (a mock) paying 3.5% a year, standing in for short-term US government bonds. A real-money version would use a real product.";
export const MOCK_BUYER = "When the robot sells shares, the buyer is a stand-in (a mock), not a real market. It pays the share price minus 0.5%.";
export const STRANGER_DENIED = "Refused. Only the vault owner can read how much is owed.";

/** Robot report sentences (spec 10, D5, and the later decision that added code 7). */
export const ACTION_TEXT: Record<number, string> = {
  0: "All safe.",
  1: "Price rose — the robot saved part of the gain.",
  2: "Price fell — the robot paid part of your loan from your safety savings.",
  3: "Long market break ahead or under way — the robot made your loan safer.",
  4: "Safety savings were not enough — the robot sold a few shares while the market was open.",
  5: "Emergency — the robot sold shares to make your loan safe again, no penalty.",
  6: "Danger — safety savings are not enough and the market is closed.",
  7: "Not safe enough yet — the robot will act as soon as its rules allow.",
};

/** One keeper pass is several transactions (docs/vault-spec.md section 4). */
// The split is five transactions (docs/gates.md, G4) and may change once the real vault is measured: edit
// only this list. The count, the labels and what the preview does at each step all come from it.
export const KEEPER_STEPS = [
  { phase: "accrue", label: "Add interest" },
  { phase: "defend", label: "Pay from safety savings, work out any sale" },
  { phase: "lock", label: "Plan how much gain to save" },
  { phase: "sell", label: "Sell if needed and update the vault" },
  { phase: "finish", label: "Cover any loss, record what happened" },
] as const;
export const KEEPER_SIGNING =
  "A guest wallet approves each step by itself. With your own wallet you approve each one.";

/** What each safety level on /app means. */
export const HEALTH_MEANING = {
  Safe: "your loan can get through a weekend",
  Watch: "fine for now, but the robot would make it safer before a long market break",
  Danger: "the robot acts as soon as its rules allow",
} as const;

export const CHOICES = {
  trigger: { legend: "Save some profit when the price rises by", options: ["Up 10%", "Up 20%", "Up 30%"] },
  share: { legend: "How much of that gain to save", options: ["20%", "30%", "50%"] },
  caution: { legend: "How careful the robot should be", options: ["Balanced", "Careful", "Very careful"] },
} as const;

/** Categories, not products. A cell says "Varies" where products differ. */
export const COMPARISON: { topic: string; publicLending: string; liquidationBased: string; vigil: string }[] = [
  { topic: "Your locked shares, your debt, and the price where you get in trouble", publicLending: "Public", liquidationBased: "Varies", vigil: "Private (encrypted)" },
  { topic: "Whether your loan is in danger", publicLending: "Anyone can work it out", liquidationBased: "Varies", vigil: "The system never unlocks a safe-or-not answer" },
  { topic: "Totals in the pool", publicLending: "Public", liquidationBased: "Varies", vigil: POOL_TABLE_CELL },
  { topic: "When the price falls", publicLending: "Forced sale (liquidation)", liquidationBased: "Forced sale (liquidation)", vigil: "Pay from safety savings, then sell a few shares, then sell what is needed. No penalty" },
  { topic: "Who is paid to watch the loan", publicLending: "Someone who earns when you fail", liquidationBased: "Someone who earns when you fail", vigil: "A robot, paid from part of borrowers' interest" },
];

/** The guest wallet's real testnet funding (F-19). Every problem message is followed by "Connect wallet". */
export const GUEST_ASKING = "Sending your free test money (coins for network fees and 10 test shares)…";
export const GUEST_FUNDED = "Your guest wallet got test coins for fees and 10 test shares on BSC Testnet. This practice preview does not use them.";
export const GUEST_KEY_NOTE = "Its key was made in this browser and stays here; the server is only told the address. Test money only.";
export const GUEST_WALLETS_WARNING = "Guest wallets are test wallets kept only in this browser. Clearing site data loses them for good. Reloading keeps the wallets but restarts the practice numbers.";
export const GUEST_PROBLEMS = {
  empty: "The free test money has run out, so none was sent. Use your own wallet instead.",
  limit: "The daily free test money limit is reached (per wallet, per network, or for everyone today), so none was sent. Try again tomorrow, or use your own wallet.",
  rpc: "We could not reach the test network or the free test money service, and your test money may not have arrived. Try again later, or use your own wallet.",
  "not-set-up": "Free test money is switched off on this site, so none was sent. You can still practise here; for the test network, use your own wallet.",
  "bad-request": "The request for free test money was not accepted, so none was sent. Use your own wallet instead.",
  stock: "The coins for fees arrived, but the free test shares did not. Try again later, or use your own wallet.",
} as const;

/** On chain. */
export const CHAIN_GUEST_FUNDED = "Your guest wallet got test coins for fees and 10 test shares on BSC Testnet.";
export const CHAIN_GUEST_NOT_SET_UP =
  "Free test money is switched off on this site, so none was sent. Use your own wallet instead.";
export const CHAIN_WALLETS_WARNING = "Guest wallets are kept only in this browser. Clearing site data loses them for good.";

/** A rate is readable by an account until someone else's call changes the pool. */
export const RATE_UNREAD = "Hidden until your next action";

/** What can go wrong on chain. */
export const CHAIN_LABEL = "Test network (BSC Testnet)";
export const LOCAL_LABEL = "Local test chain, mock encryption";
export const CHAIN_PROBLEMS = {
  noWallet: "Connect a wallet first: choose Try as guest or Connect wallet.",
  rejected: "You rejected the request in your wallet, so nothing further was sent. Press the button again when you are ready.",
  sentUnread: "Your request was sent, but the encryption service (Zama) did not answer, so we cannot tell yet whether anything moved. Press Show my numbers again in a moment.",
  noGas: "This wallet does not have enough test BNB to pay the network fee. Get free test BNB from a BNB testnet faucet, or use a guest wallet instead.",
  noGasGuest: "This guest wallet has no test BNB for the network fee, so nothing was sent. Use your own wallet instead, or send a little test BNB to the guest address shown in the wallet menu.",
  notAllowed: "Your wallet has not allowed this site to do that, so nothing was sent. Press Disconnect in the wallet menu, then connect your wallet again.",
  wrongNetwork: "Your wallet is on another network. Switch it to BSC Testnet (chain 97) and try again.",
  relayer: "The encryption service (Zama) did not answer, so nothing could be hidden or shown. Try again in a moment.",
  busy: "The test network is busy, so nothing was sent. Try again in a moment.",
  rpc: "The test network could not be reached. Try again in a moment.",
  stalePlan: "The robot's unfinished check is out of date (it expired, or someone else continued it). Press Check my loan now to start again.",
  tickNoPrice: "The share price cannot be used right now, so the robot only added interest. Ask it to check again later.",
  priceNotUsable: "New loans wait until the share price can be used again. Paying back works.",
  noClosingPrice: "Tonight's closing price was not recorded, so new loans wait until the market opens. Paying back works.",
  paused: "The site's admin has paused new loans and deposits. You can still pay back and take things out.",
  vaultOpen: "This wallet already has a vault. Go to Borrow to use it.",
  noVault: "Open a vault first.",
  demoOnly: "Test switches are off here, so the price and market hours stay as they are. Carry on with the real ones.",
  reverted: "The blockchain turned this step down, so this step changed nothing. Wait a minute, then press the button again.",
  slow: "The test network has not confirmed this yet, so it may still go through. Wait a minute and check your numbers before trying again.",
  unknown: "This did not finish. Check your numbers, then try again. If it keeps happening, reload the page.",
  notPrepared: "Hiding it took too long or failed, so nothing was sent. Press the button again. If it happens twice, reload the page.",
  notApproved: "Your wallet did not answer, so nothing was sent. Press the button again.",
  partSent: "An earlier step of this was sent, but it stopped before the end. Check your numbers, then press the button again.",
} as const;

/** The line under a key while its action is under way, by what is being waited for. */
export const STAGE_WAIT = {
  ready: "Getting ready",
  "hiding-amount": "Hiding the amount",
  "hiding-settings": "Hiding your settings",
  approve: "Waiting for you to approve it in your wallet",
  sending: "Sending it to the test network",
  chain: "Waiting for the blockchain to confirm it",
  reading: "Reading the result",
} as const;
export const WAIT_NOTE = "Usually under a minute. Keep this page open.";

/** The menu that asks how to start. */
export const LAUNCH = {
  title: "How do you want to start?",
  guest: "A ready test wallet. Nothing to install.",
  own: "Uses the wallet in your browser, such as MetaMask. You need a little test BNB for fees.",
  close: "Close",
} as const;

/** Where to get a wallet, and test BNB for its fees. */
export const METAMASK_URL = "https://metamask.io/download";
export const NO_TEST_BNB = "Your wallet has no test BNB, so it cannot pay network fees yet. Get some free, then carry on.";
export const TBNB_FAUCET_URL = "https://docs.bnbchain.org/bnb-smart-chain/developers/faucet/";

/** The wallet menu's "Disconnect", and what it does and does not do, per kind of wallet. */
export const DISCONNECT = {
  key: "Disconnect",
  own: "This only signs you out of this site. Nothing changes on chain: your loan and the robot carry on.",
  guest: "Your guest wallet stays saved in this browser. Try as guest brings it back, with the same loan.",
  wait: "Wait for the current step to finish, then disconnect.",
} as const;

/** "Connect wallet". */
export const WALLET_PROBLEMS = {
  missing: "No wallet found in this browser. Install MetaMask, or choose Try as guest.",
  refused: "You said no in your wallet, so nothing was connected. Press Connect wallet again when you are ready.",
  turnedDown: (wallet: string) =>
    `${wallet} answered no at once, without asking you, so nothing was connected. Open ${wallet} and finish setting it up, or use another wallet.`,
  pending: (wallet: string) => `${wallet} already has a request waiting. Open ${wallet}, answer it, then try again.`,
  locked: (wallet: string) => `${wallet} is locked or has no account to share. Open ${wallet}, unlock it, then try again.`,
  failed: (wallet: string) => `${wallet} did not connect. Open ${wallet} and try again.`,
} as const;

/** The wallet is connected, but not on the site's network. */
export const CHAIN_SWITCH_PROBLEMS = {
  refused: (network: string) => `You said no to changing network. Your wallet is connected; press Switch to ${network} when you are ready.`,
  unconfirmed: (wallet: string) => `${wallet} still needs your OK for the new network. Press Disconnect, then connect your wallet again.`,
  failed: (wallet: string, network: string) => `${wallet} did not add or switch to ${network}. Choose ${network} inside ${wallet}.`,
} as const;

/** Honest notes shown beside the work. */
export const PAUSED_NOTE = "The site's admin has paused new loans and deposits. You can still pay back and take things out.";
export const PRETEND_NOTE = "The savings interest and the buyer of sold shares are pretend, not real markets.";
export const SHARED_PRICE_NOTE = "A price change here counts for every visitor on the test network and ends after 1 hour. A real-money version has no such buttons.";
export const NOT_EXPLORED = "This page has not been checked on a block explorer (a public website that shows every transaction).";
