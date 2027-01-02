// Clicks through the demo scenes at a calm pace, at 1920x1080, so a screen recording can be repeated.
// Off camera first: two guest wallets (test shares wrapped, vaults opened, the second one already borrowing).
// Then the recorded part, under three minutes on the local chain. Waits longer than 4 s are listed in
// scenes.txt so they can be cut; a public chain has many of them.
//
//   npm run walkthrough                      rehearsal: deploys to the local node, builds, serves, clicks
//   BASE_URL=https://… npm run walkthrough   any deployment; sends real transactions from a new guest wallet
//
// VIDEO=1        also records .screenshots/walkthrough/*.webm (needs `npx playwright-core install ffmpeg` once)
// PACE=1.5       longer (or shorter, below 1) pauses
// ZOOM=1.25      page zoom
// EXPLORER_URL=  a block explorer page to show in scene 2 (deployments only)
// HEADED=1       show the browser, for an external screen recorder
// SKIP_BUILD=1 VAULT=0x…   local mode: reuse the last build
//
// On a deployment the price and session switches change them for every visitor until "Back to normal" or one hour
// has passed; the script presses "Back to normal" also when it stops early.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const local = !process.env.BASE_URL;
const pace = Number(process.env.PACE ?? 1);
const zoom = Number(process.env.ZOOM ?? 1.25);
const out = fileURLToPath(new URL("../.screenshots/walkthrough/", import.meta.url));
const SIZE = { width: 1920, height: 1080 };
const REHEARSAL = "REHEARSAL · local test chain, mock encryption · not evidence";

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

let base = process.env.BASE_URL?.replace(/\/$/, "");
let server;
let chain; // local mode only
const { guardLocalClock, helpers, openAround } = await import("./chain-browser.mjs");
if (local) {
  chain = await import("../test/chain/deploy.ts");
  const { BASE, serve } = await import("./chain-browser.mjs");
  const vault = process.env.SKIP_BUILD ? process.env.VAULT : (await chain.deployAll()).vault;
  server = await serve(vault);
  base = BASE;
}

/** Zoom, a visible pointer (recordings have none) and, on the local chain, a label on every frame. */
function stage({ zoom, label }) {
  addEventListener("DOMContentLoaded", () => {
    document.documentElement.style.zoom = String(zoom);
    const add = (css, text = "") => {
      const el = document.body.appendChild(document.createElement("div"));
      el.setAttribute("aria-hidden", "true");
      el.style.cssText = `position:fixed;z-index:2147483647;pointer-events:none;${css}`;
      el.textContent = text;
      return el;
    };
    const dot = add(
      "width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:#f5b700aa;border:2px solid #111;left:-40px;top:0",
    );
    addEventListener("mousemove", (e) => {
      dot.style.left = `${e.clientX / zoom}px`;
      dot.style.top = `${e.clientY / zoom}px`;
    });
    if (label) add("right:12px;bottom:12px;padding:8px 14px;background:#b00020;color:#fff;font:700 15px sans-serif", label);
  });
}

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "msedge", headless: !process.env.HEADED });
let context;
let page;
let ui;
let saved; // the two guest wallets (their keys are only ever held in this process's memory)
/** A fresh window with the saved wallets. */
async function open(record) {
  context = await browser.newContext({
    viewport: SIZE,
    storageState: saved,
    ...(record ? { recordVideo: { dir: out, size: SIZE } } : {}),
  });
  await context.addInitScript(stage, { zoom, label: local ? REHEARSAL : "" });
  page = await context.newPage();
  page.setDefaultTimeout(5 * 60_000); // a public chain and the relayer can be slow
  // The local chain has no faucet: the route answers "off" and the script funds the guest's gas itself.
  if (local) {
    await guardLocalClock(context, (then) => note(`  local chain clock fault: a gas estimate ran a second early; asked again, ${then}`));
    await page.route("**/api/guest", (route) => route.fulfill({ status: 503, json: { ok: false, reason: "not-set-up" } }));
  }
  await page.goto(`${base}/app`);
  await page.getByTestId("price").waitFor();
  ui = helpers(page);
}

let started = Date.now();
const log = [];
const note = (line) => {
  const at = Math.round((Date.now() - started) / 1000);
  const text = `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}  ${line}`;
  log.push(text);
  console.log(text);
};

const rest = (seconds = 2) => page.waitForTimeout(seconds * 1000 * pace);
const show = async (locator, seconds = 1) => {
  await locator.first().waitFor();
  await locator.first().evaluate((el) => el.scrollIntoView({ behavior: "smooth", block: "center" }));
  await rest(seconds);
};
/** Scrolls to it, moves the pointer there, clicks. */
const click = async (locator) => {
  await show(locator, 0.3);
  const box = await locator.boundingBox();
  if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
  await rest(0.15);
  await locator.click();
};
const button = (name, scope = page) => scope.getByRole("button", { name, exact: true });
const settled = (scope) => scope.locator('[data-outcome]:not([data-outcome="pending"])').last();
/** Runs a wait and lists it for cutting if it was long. */
const waited = async (what) => {
  const from = Date.now();
  const result = await what();
  const seconds = Math.round((Date.now() - from) / 1000);
  if (seconds > 4) note(`  cut: the ${seconds} s wait that ends here`);
  return result;
};
/** The text of what a control said, once it has finished. */
const said = (scope) => waited(() => settled(scope).innerText());
const heading = (name) => waited(() => ui.heading(name));

/** Presses a key and reads what it says. */
const act = async (name) => {
  const box = page.locator(".act").filter({ has: page.locator(".name", { hasText: name }) }).first();
  await openAround(page, box);
  await click(box.getByRole("button"));
  const text = await said(box);
  note(`  ${name} -> ${text}`);
  await show(settled(box), 0.8);
  return text;
};
/** Types an amount and sends it. `next` is the heading of the setup step it leads to; otherwise it reads the answer. */
const amount = async (value, next) => {
  const form = ui.form();
  const input = form.getByRole("textbox");
  await click(input);
  await input.fill("");
  await input.pressSequentially(value, { delay: 60 * pace });
  await click(form.locator("button.wide"));
  if (next) {
    await heading(next);
    note(`  ${value} -> done`);
    return rest(0.8);
  }
  const text = await said(form);
  note(`  ${value} -> ${text}`);
  await show(settled(form), 0.8);
  return text;
};
const nav = async (label, title, seconds = 0.7) => {
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
  await click(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: label, exact: true }));
  await page.getByRole("heading", { level: 1, name: title }).waitFor();
  await rest(seconds);
};
const borrowPage = (seconds) => nav("Borrow", /./, seconds);
const testPage = (seconds) => nav("Test", /What if Tesla/, seconds);
const lendPage = (seconds) => nav("Lend", /Lend and earn|You earn/, seconds);
/** A page behind "More" in the menu. */
const navMore = async (label, title, seconds) => {
  await click(page.locator(".more-menu > summary"));
  await click(page.locator(".more-menu").getByRole("link", { name: label, exact: true }));
  await page.getByRole("heading", { level: 1, name: title }).waitFor();
  await rest(seconds);
};
/** Opens the numbers again, so that what is shown is from after the last transaction, and notes them. */
const reveal = async (testids, seconds = 2.5) => {
  if (await button("Hide my numbers").count()) await button("Hide my numbers").click();
  await click(button("Show my numbers"));
  for (const id of testids) await openAround(page, page.getByTestId(id));
  await waited(async () => {
    for (const id of testids) await page.getByTestId(id).getByText(/\d|Safe|Watch|Danger/).first().waitFor();
  });
  const values = [];
  for (const id of testids) values.push((await page.getByTestId(id).innerText()).replace(/\s+/g, " "));
  note(`  revealed: ${values.join(" | ")}`);
  await show(page.getByTestId(testids[0]), seconds);
};
/** The test page's switches, each one a transaction. */
const session = async (label) => {
  await click(page.getByRole("group", { name: "US stock market" }).getByRole("button", { name: label, exact: true }));
  await waited(() => ui.session(label));
  note(`  market: ${label}`);
  await rest(0.3);
};
const setPrice = async (dollars) => {
  await show(page.getByRole("group", { name: "Test price" }), 0.3);
  await waited(() => ui.setPrice(dollars));
  note(`  price: $${dollars}`);
  await rest(0.5);
};
/** One keeper pass, continued if a step stops (a slow chain, or another keeper in between). */
const keeper = async () => {
  await click(button("Check my loan now"));
  for (let attempt = 0; ; attempt++) {
    const end = page.locator('.outcome h2, .send [data-outcome="error"], .send [data-outcome="refused"]').first();
    await waited(() => end.waitFor());
    const text = await end.innerText();
    note(`  keeper -> ${text}`);
    await show(end, 0.8);
    if (!(await end.getAttribute("data-outcome"))) return rest(1);
    if (attempt === 3) throw new Error(`The keeper did not finish: ${text}`);
    const next = button("Continue the check");
    await click((await next.isVisible()) ? next : button("Check my loan now"));
  }
};
const VALUES = ["collateral", "debt", "savings", "health"];
/** The vault's own numbers after a keeper pass. */
const vaultNow = async () => {
  await borrowPage(0.3);
  await reveal(VALUES);
};
/** The robot's reports, newest first. */
const reports = async (seconds) => {
  await nav("History", "What the robot did", 0.3);
  if (!(await button("Hide my numbers").count())) await click(button("Show my numbers"));
  const entries = page.getByTestId("history-text");
  await waited(() => entries.first().waitFor());
  for (const entry of await entries.allInnerTexts()) note(`  history: ${entry.replace(/\s+/g, " ")}`);
  await show(entries.first(), seconds);
};
const useWallet = async (name) => {
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
  await show(page.locator(".wallet-menu > summary"), 0.5);
  await ui.useWallet(name);
  note(`  wallet: ${name}`);
  await rest(1);
};

/** Waits for the guest wallet's gas and shares. */
const funded = async () => {
  const address = await ui.guestAddress();
  if (local) return chain.fundGas(address);
  const notice = page.getByRole("region", { name: "Guest wallet" }).locator(".note");
  const got = notice.getByText("Your guest wallet got test coins");
  await got.or(notice.getByRole("button", { name: "Connect wallet" })).first().waitFor();
  if (!(await got.count())) throw new Error(`Guest faucet: ${await notice.innerText()}`);
};
/** Test shares, made private, and an empty vault: all public steps, done before recording. */
const vaultReady = async () => {
  await borrowPage(0);
  await click(button("Get 10 test shares")); // moves on to step 2 once it worked
  await heading("Make them private");
  await amount("10", "Set up your robot");
  await click(button("Open my vault"));
  await heading("Lock your shares");
};

let demoUsed = false;
let failed = false;
let video;
try {
  note("Off camera: two guest wallets");
  await open(false);
  await click(button("Connect"));
  await click(button("Try as guest"));
  await heading("Get free test shares");
  await funded();
  const first = await ui.accountName();
  await vaultReady();
  await lendPage(0);
  await act("Get 1,000 free test dollars");
  await testPage(0);
  demoUsed = true;
  await session("Open");
  await ui.newGuestWallet();
  const second = await ui.accountName();
  await funded();
  await vaultReady();
  await amount("10", "Borrow test dollars");
  await amount("1600", "Your loan is private"); // the second vault: left untouched until the emergency scene
  await useWallet(first);
  saved = await context.storageState();
  await context.close();

  await open(!!process.env.VIDEO);
  await page.goto(base);
  await page.locator("body.ready").waitFor();
  started = Date.now();
  note("Scene 1: the problem (recording starts)");
  await rest(6); // the holds in this part leave room for the voice (submission/video-script.md)
  await show(page.getByRole("table"), 8);

  note("Scene 2: deposit, borrow, reveal, stranger");
  await page.goto(`${base}/app`);
  await page.getByTestId("price").waitFor();
  if (await button("Connect").isVisible()) {
    await click(button("Connect"));
    await click(button("Try as guest"));
  }
  await amount("10", "Borrow test dollars");
  await amount("1600", "Your loan is private");
  await reveal(VALUES, 5);
  const stranger = page.locator("button", { hasText: "Let a stranger try to read my loan" });
  await openAround(page, stranger);
  await click(stranger);
  const answer = page.getByText("Refused. A brand-new wallet").first();
  await waited(() => answer.waitFor());
  note(`  stranger -> ${await answer.innerText()}`);
  await show(answer, 5);
  if (process.env.EXPLORER_URL && !local) {
    const explorer = await context.newPage();
    await explorer.goto(process.env.EXPLORER_URL);
    await explorer.waitForTimeout(8000 * pace);
    await explorer.close(); // its video is a separate file
  }

  note("Scene 3: the price rises, the robot saves part of the gain");
  await testPage(0.3);
  await setPrice(500);
  await keeper();
  await vaultNow();
  await rest(5);

  note("Scene 4: a weekend is coming, the robot makes the vault safer");
  await testPage(0.3);
  await session("Before a weekend");
  await setPrice(360);
  await keeper();
  await vaultNow();

  note("Scene 5: the price falls: repaid from savings, then a small slice is sold");
  await testPage(0.3);
  await session("Open");
  await setPrice(280);
  await keeper();
  await vaultNow();
  await testPage(0.3);
  await setPrice(240);
  await keeper();
  await vaultNow();
  await reports(3);

  note("Scene 6: a vault with no savings: the emergency sale");
  await useWallet(second);
  await testPage(0.3);
  await setPrice(200);
  await keeper();
  await reports(2.5);
  await vaultNow();

  note("Scene 7: the lending pool");
  await useWallet(first);
  await lendPage(0.3);
  await amount("400");
  await openAround(page, page.getByTestId("lender-rate"));
  await reveal(["supplied", "lender-rate", "borrow-rate"], 8);

  note("Scene 8: the simulation, a winning and a losing case");
  await navMore("Replay on past prices", /ahead|behind/, 1);
  await show(page.getByTestId("caption"), 7); // the 2022 crash: ahead
  await click(button("Crash, then recovery"));
  await show(page.getByTestId("caption"), 8); // behind

  note("Scene 9: mainnet readiness");
  await navMore("Before real money", "Not ready for real money", 2);
  const technical = page.getByText("Show technical details");
  await openAround(page, technical);
  await click(technical);
  await show(page.locator("dl.evidence"), 5);
  await page.goto(base);
  await rest(3);
  note("End (recording stops)");
} catch (error) {
  failed = true;
  note(`STOPPED: ${error.message}`);
  await page.screenshot({ path: `${out}failure.png`, fullPage: true }).catch(() => {});
} finally {
  video = page?.video();
  saved ??= await context?.storageState().catch(() => undefined);
  await context?.close();
  if (video) note(`video: ${await video.path()}`);
  // Off camera: give the shared price and session back.
  if (demoUsed) {
    try {
      await open(false);
      if (await button("Connect").isVisible()) {
    await click(button("Connect"));
    await click(button("Try as guest"));
  }
      await ui.backToNormal();
      await context.close();
    } catch {
      note("Could not end the demo scenario; it ends by itself within an hour.");
    }
  }
  await browser.close();
  server?.kill();
}
writeFileSync(
  `${out}scenes.txt`,
  `${local ? REHEARSAL : base}\n${new Date().toISOString()}\n\n${log.join("\n")}\n`,
);
console.log(`Log in ${out}scenes.txt`);
process.exitCode = failed ? 1 : 0;
