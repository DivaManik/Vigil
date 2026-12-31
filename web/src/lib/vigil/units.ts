export const UNIT = 1_000_000n; // shares and test dollars both use 6 decimals

/** "12.5" -> 12500000n. Returns null for anything that is not a positive amount with up to 6 decimals. */
export function parseAmount(text: string): bigint | null {
  const match = /^(\d{1,9})(?:\.(\d{0,6}))?$/.exec(text.trim());
  if (!match) return null;
  const value = BigInt(match[1]!) * UNIT + BigInt((match[2] ?? "").padEnd(6, "0"));
  return value > 0n ? value : null;
}

export function formatUnits6(value: bigint, digits = 2): string {
  return (Number(value) / 1e6).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

export const dollars = (value: bigint) => `$${formatUnits6(value)}`;
export const shares = (value: bigint) => `${formatUnits6(value, 4)} ${value === UNIT ? "share" : "shares"}`;
export const price = (cents: bigint) =>
  `$${(Number(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const percent = (bps: number) => `${bps / 100}%`;

export function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

export function countdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}
