// The parts of IVigilVault, ITBillLedger, IPriceSource and IUsEquityCalendar the keeper uses. test/chain checks them against the artifacts.
import { parseAbi, parseAbiItem } from 'viem';

export const vaultAbi = parseAbi([
  'function phaseOf(address user) view returns (uint8)',
  'function planStale(address user) view returns (bool)',
  'function runCount(address user) view returns (uint256)',
  'function planStartedAt(address user) view returns (uint64)',
  'function ledger() view returns (address)',
  'function priceSource() view returns (address)',
  'function calendar() view returns (address)',
  'function demoMode() view returns (bool)',
  'function tickAccrue(address user)',
  'function tickDefend(address user)',
  'function tickLockPlan(address user)',
  'function tickSell(address user)',
  'function tickFinish(address user)',
  'function accrueLender(address lender)',
  'error TickOutOfOrder(uint8 phase)',
  'error PlanExpired()',
  'error PlanStillFresh()',
  'error VaultNotOpen()',
]);

export const ledgerAbi = parseAbi([
  'function index() view returns (uint64)',
  'function pendingIndex() view returns (uint64)',
  'function accrue() returns (uint64)',
]);

export const priceAbi = parseAbi([
  'function peek() view returns (uint64 priceCents, bool valid, bool confirmed, bool possiblyStale)',
  'function read() returns (uint64 priceCents, bool valid, bool confirmed, bool possiblyStale)',
  'function activeOverride() view returns (uint256 multiplierBps, uint64 expiry)',
  'function oracle() view returns (address)',
  'function asset() view returns (address)',
]);

export const oracleAbi = parseAbi(['function getPrice(address asset) view returns (uint256)']);

export const calendarAbi = parseAbi([
  'function isOpen() view returns (bool)',
  'function inPreCloseWindow() view returns (bool)',
  'function strictTargetActive() view returns (bool)',
  'function forcedSession() view returns (uint8 mode, uint64 expiry)',
  'function currentSessionClose() view returns (uint256)',
]);

/** Events after which a vault's owner may need the guardian to look again. */
export const actionEvents = [
  parseAbiItem('event ChoicesUpdated(address indexed user)'),
  parseAbiItem('event Deposited(address indexed user)'),
  parseAbiItem('event Borrowed(address indexed user)'),
  parseAbiItem('event Repaid(address indexed user)'),
  parseAbiItem('event Withdrawn(address indexed user)'),
  parseAbiItem('event SavingsWithdrawn(address indexed user)'),
];

/** Somebody's completed check: it may have locked a gain. */
export const tickedEvent = parseAbiItem('event Ticked(address indexed user, uint64 timestamp)');

/** The test switches of the price source and the calendar, and the admin's two calls on the vault. */
export const switchEvents = [
  parseAbiItem('event DemoOverride(uint8 kind, uint64 expiry)'),
  parseAbiItem('event Paused(address account)'),
  parseAbiItem('event Unpaused(address account)'),
];

export const userEvents = [
  parseAbiItem('event VaultOpened(address indexed user)'),
  parseAbiItem('event Supplied(address indexed lender)'),
];
