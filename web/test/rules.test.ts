import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { copiedRule, RULE_FILES } from "../scripts/rules-copy.ts";
import { sessionAt } from "../src/lib/vigil/calendar.ts";
import { parseAmount } from "../src/lib/vigil/units.ts";

describe("shared rules", () => {
  it.each(RULE_FILES)("%s is still identical to sim/ (run `npm run data` if not)", (file) => {
    const copy = readFileSync(resolve(__dirname, "../src/lib/vigil/rules", file), "utf8");
    expect(copy.replace(/\r\n/g, "\n")).toBe(copiedRule(file));
  });
});

describe("calendar", () => {
  const at = (iso: string) => sessionAt(Date.parse(iso));
  it.each([
    ["ordinary open", "2027-01-06T15:00:00Z", true, false, false],
    ["last hour of an ordinary day", "2027-01-06T20:30:00Z", true, true, false],
    ["Friday, four hours before the weekend", "2027-01-08T17:00:00Z", true, true, true],
    ["ordinary night", "2027-01-06T23:00:00Z", false, false, false],
    ["Saturday", "2026-12-26T15:00:00Z", false, false, true],
    ["holiday", "2027-01-18T15:00:00Z", false, false, true],
    ["early close before a long gap", "2026-12-24T15:00:00Z", true, true, true],
    ["summer time open", "2027-07-07T13:31:00Z", true, false, false],
    ["outside the covered years", "2028-03-01T15:00:00Z", false, false, true],
  ])("%s", (_, iso, open, inPreCloseWindow, strictTarget) => {
    expect(at(iso)).toEqual({ open, inPreCloseWindow, strictTarget });
  });
});

describe("amounts", () => {
  it("accepts up to six decimals and rejects the rest", () => {
    expect(parseAmount("2.5")).toBe(2_500_000n);
    for (const bad of ["", "0", "-1", "1e3", "1.1234567", "abc"]) expect(parseAmount(bad)).toBeNull();
  });
});
