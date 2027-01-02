// Drives the built site in the installed Edge at phone and desktop width, and saves screenshots.
// Run `npm run build && npm start -- -p 3117` first. Env: BASE_URL, BROWSER_CHANNEL (msedge or chrome).
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { helpers, openAround, QUIET } from "./chain-browser.mjs";

const base = process.env.BASE_URL ?? "http://localhost:3117";
const out = fileURLToPath(new URL("../.screenshots/", import.meta.url));
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "msedge" });
const problems = [];

for (const [size, viewport] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 850 }]]) {
  const page = await browser.newPage({ viewport, reducedMotion: "reduce" });
  // The guest route answers 503 when no faucet key is set; the browser logs that as a failed resource.
  page.on("console", (m) => m.type() === "error" && !m.location().url.endsWith("/api/guest") && problems.push(`${size} console: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`${size} page error: ${e.message}`));

  const shot = async (name, labelled = true) => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (overflow > 0) problems.push(`${size} ${name}: ${overflow}px horizontal overflow`);
    if (labelled && (await page.getByText("Practice preview, not on the blockchain").count()) === 0) problems.push(`${size} ${name}: no preview label`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: `${out}${size}-${name}.png`, fullPage: true });
  };
  const h = helpers(page);
  const { press, said, nav, heading, button } = h;
  const navMore = async (label, title) => {
    await page.locator(".more-menu > summary").click();
    await page.locator(".more-menu").getByRole("link", { name: label, exact: true }).click();
    await page.getByRole("heading", { level: 1, name: title }).waitFor();
  };
  const expectSaid = async (name, got, want) => (await got).includes(want) || problems.push(`${size} ${name}: expected "${want}"`);
  const appPage = async () => {
    await page.goto(`${base}/app`);
    await page.getByTestId("price").waitFor();
  };

  await page.goto(base);
  await page.locator("body.ready").waitFor();
  await shot("01-home", false);
  await appPage();
  await shot("02-borrow-empty");

  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await press("Try as guest");
  await heading("Get free test shares");
  await said("Free test money is switched off on this site");
  await shot("02b-guest-faucet-off");
  await press("Get 10 test shares");
  await heading("Make them private");
  await h.step("10", "Set up your robot");
  await press("Open my vault");
  await heading("Lock your shares");
  await h.step("10", "Borrow test dollars");
  // Today may be a weekend: force a session so the loan can be shown.
  await h.session("Open");
  await nav("Borrow", /./);
  await expectSaid("borrow too much", h.amount("5000"), QUIET);
  await shot("03-borrow-sealed-refused");
  await h.step("1600", "Your loan is private");
  await press("Show my numbers");
  await page.getByTestId("debt").getByText("$1,600").waitFor();
  await openAround(page, page.locator("button", { hasText: "Let a stranger try to read my loan" }));
  await press("Let a stranger try to read my loan");
  await said("Only the vault owner can read how much is owed.");
  await shot("04-borrow-revealed");

  await h.setPrice(280);
  await openAround(page, page.locator("button", { hasText: "Stop the next check halfway" }));
  await press("Stop the next check halfway");
  await press("Check my loan now");
  await said("The robot stopped after step 2 of 5. Press Continue.");
  await shot("05-demo-interrupted");
  await press("Continue the check");
  await page.locator(".outcome h2").waitFor();
  await shot("06-demo-done");

  await nav("History", "What the robot did");
  await button("Hide my numbers").click();
  await shot("07-history-sealed");
  await press("Show my numbers");
  await page.getByTestId("history-text").first().waitFor();
  await shot("08-history-revealed");

  await nav("Lend", /Lend and earn|You earn/);
  await expectSaid("test dollars", h.act("Get 1,000 free test dollars"), "1,000 test dollars are in your wallet.");
  await expectSaid("lend", h.amount("400"), "Done.");
  await page.getByTestId("supplied").getByText("$400").waitFor();
  await shot("09-lend");

  await h.test();
  await openAround(page, page.locator("button", { hasText: "Fail the next action" }));
  await press("Fail the next action");
  await press("Back to normal");
  await said("the network failed, so nothing was sent");
  await shot("10-demo-error");

  await navMore("Replay on past prices", /ahead|behind|Replay/);
  await shot("11-simulate");
  await nav("Privacy", "Only you can see your numbers");
  await shot("12-privacy");
  await navMore("Before real money", "Not ready for real money");
  await shot("13-mainnet");

  // Two vaults side by side: a second guest wallet in the wallet menu.
  await appPage();
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await press("Try as guest");
  await h.newGuestWallet();
  await shot("15-second-guest-wallet");
  const listed = async () => {
    await page.locator(".wallet-menu > summary").click();
    const names = await page.locator(".wallet-menu button", { hasText: /^Guest wallet/ }).allTextContents();
    await page.keyboard.press("Escape");
    return names;
  };
  const names = await listed();
  if (names.length < 2) problems.push(`${size}: the wallet menu lists ${names.length} wallet(s)`);
  await page.reload();
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await press("Try as guest");
  await page.locator(".wallet-menu > summary").waitFor();
  const kept = await listed();
  if (kept.join() !== names.join()) problems.push(`${size}: wallets differ after reload: ${kept} vs ${names}`);

  // Keyboard: the first Tab reaches the skip link.
  await appPage();
  await page.keyboard.press("Tab");
  const focused = await page.evaluate(() => document.activeElement?.textContent);
  if (focused !== "Skip to content") problems.push(`${size}: first Tab reached "${focused}"`);
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await press("Connect wallet");
  await said("No wallet found in this browser.");
  await shot("14-no-wallet");
  await page.close();
}

await browser.close();
console.log(problems.length ? problems.join("\n") : "No console errors, overflow or missing labels.");
console.log(`Screenshots in ${out}`);
process.exitCode = problems.length ? 1 : 0;
