import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "../src");
const text = (readdirSync(root, { recursive: true }) as string[])
  .filter((f) => /\.(tsx?|css)$/.test(f))
  .map((f) => readFileSync(resolve(root, f), "utf8"))
  .join("\n");

describe("claims the site must not make", () => {
  it.each([
    /leaks nothing/i,
    /zero leak/i,
    /protects? (you )?against (the )?price/i,
    /no number about the pool leaks/i,
    /published or decrypted/i,
    /chainlink|gelato/i,
  ])("%s", (claim) => expect(text).not.toMatch(claim));
});
