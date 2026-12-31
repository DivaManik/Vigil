// NYSE core session, mirroring contracts/UsEquityCalendar.sol (holidays and early closes 2026-2027,
// 1 hour daily window, 4 hour window before a long close; docs/decisions.md D1 and D5).
import type { ForcedSession } from "./types";

const HOLIDAYS = new Set([
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03",
  "2026-09-07", "2026-11-26", "2026-12-25",
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05",
  "2027-09-06", "2027-11-25", "2027-12-24",
]);
const EARLY_CLOSES = new Set(["2026-11-27", "2026-12-24", "2027-11-26"]);
const OPEN_AT = 9 * 60 + 30;

const NEW_YORK = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export interface Session {
  open: boolean;
  inPreCloseWindow: boolean;
  strictTarget: boolean;
}

function newYork(ms: number) {
  const parts = Object.fromEntries(NEW_YORK.formatToParts(ms).map((p) => [p.type, p.value]));
  return {
    day: Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)),
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

/** Close time in minutes after New York midnight, or 0 when that day has no session. */
function closeOf(day: number): number {
  const date = new Date(day);
  const iso = date.toISOString().slice(0, 10);
  if (date.getUTCDay() === 0 || date.getUTCDay() === 6 || HOLIDAYS.has(iso)) return 0;
  if (iso < "2026-01-01" || iso > "2027-12-31") return 0;
  return EARLY_CLOSES.has(iso) ? 13 * 60 : 16 * 60;
}

const DAY = 86_400_000;

export function sessionAt(ms: number, forced: ForcedSession | null = null): Session {
  if (forced) {
    return {
      open: forced !== "closed",
      inPreCloseWindow: forced === "closing-soon-daily" || forced === "closing-soon-long",
      strictTarget: forced === "closing-soon-long",
    };
  }
  const { day, minutes } = newYork(ms);
  const close = closeOf(day);
  if (close === 0) return { open: false, inPreCloseWindow: false, strictTarget: true };
  const longAhead = closeOf(day + DAY) === 0;
  if (minutes < OPEN_AT) return { open: false, inPreCloseWindow: false, strictTarget: closeOf(day - DAY) === 0 };
  if (minutes >= close) return { open: false, inPreCloseWindow: false, strictTarget: longAhead };
  const left = close - minutes;
  return {
    open: true,
    inPreCloseWindow: left <= (longAhead ? 4 : 1) * 60,
    strictTarget: longAhead && left <= 4 * 60,
  };
}
