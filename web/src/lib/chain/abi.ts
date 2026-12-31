// Vault: contracts/interfaces/IVigilVault.sol (a test compares the two). The rest: the calls the site makes.
import { parseAbi } from "viem";

export const VAULT_ABI = parseAbi([
  "struct PositionView { bool open; uint64 lastTick; bytes32 stock; bytes32 debt; bytes32 savingsShares; bytes32 anchorPrice; bytes32 trigger; bytes32 share; bytes32 caution; bytes32 lastSellAt; bytes32 lastAction; }",
  "function openVault(bytes32 trigger, bytes32 share, bytes32 caution, bytes inputProof)",
  "function setChoices(bytes32 trigger, bytes32 share, bytes32 caution, bytes inputProof)",
  "function deposit(bytes32 amount, bytes inputProof)",
  "function borrow(bytes32 amount, bytes inputProof)",
  "function repay(bytes32 amount, bytes inputProof)",
  "function withdrawStock(bytes32 amount, bytes inputProof)",
  "function withdrawSavings(bytes32 amount, bytes inputProof)",
  "function supply(bytes32 amount, bytes inputProof)",
  "function withdrawSupply(bytes32 amount, bytes inputProof)",
  "function accrueLender(address lender)",
  "function tickAccrue(address user)",
  "function tickDefend(address user)",
  "function tickLockPlan(address user)",
  "function tickSell(address user)",
  "function tickFinish(address user)",
  "function phaseOf(address user) view returns (uint8)",
  "function planStartedAt(address user) view returns (uint64)",
  "function layer1Pending(address user) view returns (bool)",
  "function planStale(address user) view returns (bool)",
  "function runCount(address user) view returns (uint256)",
  "function historyAt(address user, uint256 i) view returns (uint64 at, bytes32 code)",
  "function lastMoved(address account) view returns (bytes32)",
  "function positionOf(address user) view returns (PositionView)",
  "function lenderOf(address account) view returns (bytes32)",
  "function currentRates() view returns (bytes32 borrowApr, bytes32 lenderAprOn, bytes32 lenderAprOff)",
  "function lenderPaused() view returns (bool)",
  "function paused() view returns (bool)",
  "function demoMode() view returns (bool)",
  "function stockToken() view returns (address)",
  "function moneyToken() view returns (address)",
  "function priceSource() view returns (address)",
  "function calendar() view returns (address)",
  "function ledger() view returns (address)",
  "error BadParameter()",
  "error VaultAlreadyOpen()",
  "error VaultNotOpen()",
  "error PriceNotUsable()",
  "error NoClosingPrice()",
  "error ActionPaused()",
  "error DemoOnly()",
  "error TickOutOfOrder(uint8 phase)",
  "error PlanExpired()",
  "error PlanStillFresh()",
]);

export const PRICE_ABI = parseAbi([
  "function peek() view returns (uint64 priceCents, bool valid, bool confirmed, bool possiblyStale)",
  "function activeOverride() view returns (uint256 multiplierBps, uint64 expiry)",
  "function lastClose() view returns (uint64 priceCents, uint64 sessionClose)",
  "function setPriceOverride(uint256 multiplierBps)",
  "function endScenario()",
  "error DemoDisabled()",
  "error MultiplierOutOfRange()",
]);

export const CALENDAR_ABI = parseAbi([
  "function isOpen() view returns (bool)",
  "function inPreCloseWindow() view returns (bool)",
  "function previousSessionClose() view returns (uint256)",
  "function strictTargetActive() view returns (bool)",
  "function forcedSession() view returns (uint8 mode, uint64 expiry)",
  "function forceSession(uint8 mode)",
  "function endScenario()",
  "error DemoDisabled()",
]);

export const LEDGER_ABI = parseAbi([
  "function index() view returns (uint64)",
  "function pendingIndex() view returns (uint64)",
  "function accrue() returns (uint64)",
]);

export const ERC20_ABI = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function faucet(uint256 amount)",
  "function mint(address to, uint256 amount)",
]);

export const WRAPPER_ABI = parseAbi([
  "function underlying() view returns (address)",
  "function rate() view returns (uint256)",
  "function wrap(address to, uint256 amount)",
  "function confidentialBalanceOf(address) view returns (bytes32)",
  "function isOperator(address holder, address spender) view returns (bool)",
  "function setOperator(address operator, uint48 until)",
]);
