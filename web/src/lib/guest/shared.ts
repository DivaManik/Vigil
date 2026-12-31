// What the browser and the guest faucet route agree on (F-19). Testnet only.
import { parseAbi, parseEther, parseUnits } from "viem";

export const TSLAB = "0x10d63B1203E5A0719AbbE927C8BFc87135b2F129";
export const TSLAB_ABI = parseAbi(["function faucet(uint256)", "function transfer(address,uint256) returns (bool)"]);
/**
 * Enough for the recorded walkthrough's busier wallet: about 53M gas on testnet (a vault, a deposit, a loan, four
 * keeper passes, a supply), 0.0054 tBNB at 0.1 gwei.
 */
export const GAS_GRANT = parseEther("0.006");
export const STOCK_GRANT = parseUnits("10", 18);
export const GUEST_ROUTE = "/api/guest";

export type GuestProblem = "empty" | "limit" | "rpc" | "not-set-up" | "bad-request";
export type GuestResponse =
  /** `stock: "self"` means the server sent gas only and the guest wallet calls the faucet itself. */
  { ok: true; gasHash: `0x${string}`; stock: "sent" | "self" } | { ok: false; reason: GuestProblem };
