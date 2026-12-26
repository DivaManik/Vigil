// The parts of IVigilVault and ITBillLedger the keeper uses. test/chain checks them against the artifacts.
import { parseAbi, parseAbiItem } from "viem";

export const vaultAbi = parseAbi([
  "function phaseOf(address user) view returns (uint8)",
  "function planStale(address user) view returns (bool)",
  "function runCount(address user) view returns (uint256)",
  "function ledger() view returns (address)",
  "function tickAccrue(address user)",
  "function tickDefend(address user)",
  "function tickLockPlan(address user)",
  "function tickSell(address user)",
  "function tickFinish(address user)",
  "function accrueLender(address lender)",
  "error TickOutOfOrder(uint8 phase)",
  "error PlanExpired()",
  "error PlanStillFresh()",
  "error VaultNotOpen()",
]);

export const ledgerAbi = parseAbi([
  "function index() view returns (uint64)",
  "function pendingIndex() view returns (uint64)",
  "function accrue() returns (uint64)",
]);

export const userEvents = [
  parseAbiItem("event VaultOpened(address indexed user)"),
  parseAbiItem("event Supplied(address indexed lender)"),
];
