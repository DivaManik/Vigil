// Screenshots of the site beside the design mockup, at laptop and phone width, into .screenshots/design/.
// Needs a practice build (no vault in deployment.json) on SITE, and the mockup folder for the other half
// (it is only opened, never written). Usage: node scripts/design-shots.mjs [site|mockup|landing ...]
import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const SITE = process.env.SITE ?? "http://localhost:3117";
const MOCK = resolve(import.meta.dirname, "../../Vigil-mockup");
const OUT = resolve(import.meta.dirname, "../.screenshots/design");
const SIZES = { laptop: { width: 1280, height: 800 }, phone: { width: 390, height: 844 } };
const only = process.argv.slice(2);
const wanted = (part) => !only.length || only.includes(part);
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ channel: "msedge", args: ["--use-angle=d3d11", "--ignore-gpu-blocklist", "--allow-file-access-from-files"] });
const problems = [];
async function open(size, motion = "reduce") {
  const context = await browser.newContext({ viewport: SIZES[size], reducedMotion: motion, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.on("pageerror", (e) => problems.push(`${size}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && problems.push(`${size}: ${m.text()}`));
  return page;
}
const shot = async (page, name, full = true) => {
  await page.waitForTimeout(900);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  if (wide > 1) problems.push(`${name}: scrolls sideways by ${wide}px`);
  await page.screenshot({ path: resolve(OUT, `${name}.png`), fullPage: full });
};
const button = (page, name) => page.getByRole("button", { name }).first();

const TABS = [["borrow", "/app"], ["lend", "/lend"], ["history", "/history"], ["test", "/demo"], ["privacy", "/privacy"], ["replay", "/simulate"], ["ready", "/mainnet"]];

async function mockup(size) {
  const page = await open(size);
  const url = pathToFileURL(resolve(MOCK, "app.html")).href;
  await page.goto(`${url}?new`);
  await page.waitForSelector("h1");
  await shot(page, `${size}-start-mockup`);
  await page.goto(url);
  await page.waitForSelector(".nums");
  for (const [name] of TABS) {
    await page.evaluate((n) => (location.hash = n), name);
    await page.waitForTimeout(300);
    await shot(page, `${size}-${name}-mockup`);
    if (["borrow", "history"].includes(name)) {
      await button(page, "Show my numbers").click();
      await page.waitForTimeout(900);
      await shot(page, `${size}-${name}-shown-mockup`);
      await button(page, "Hide my numbers").click();
    }
  }
}

/** A practice loan like the mockup's example, made through the screens. */
async function site(size) {
  const page = await open(size);
  // A trading day with the market open, as in the mockup.
  await page.clock.setFixedTime(new Date("2026-12-29T11:20:00-05:00"));
  const go = async (path) => {
    if (await page.locator(`header a[href="${path}"]`).first().isVisible()) return page.locator(`header a[href="${path}"]`).first().click();
    await page.locator(".more-menu summary").click();
    await page.locator(`header a[href="${path}"]`).first().click();
  };
  const heading = (name) => page.getByRole("heading", { name }).waitFor();
  const submit = () => page.locator("form.amount button.wide").first().click();
  await page.goto(`${SITE}/app`);
  await button(page, "Start borrowing").waitFor();
  await shot(page, `${size}-start-site`);
  await button(page, "Start borrowing").click();
  await button(page, "Try as guest").click();
  await heading("Get free test shares");
  await page.locator(".note .close").click({ timeout: 5000 }).catch(() => {});
  await shot(page, `${size}-setup1-site`);
  await button(page, "Get 10 test shares").click();
  await heading("Make them private");
  await shot(page, `${size}-setup2-site`);
  await submit();
  await heading("Set up your robot");
  await button(page, "Open my vault").click();
  await heading("Lock your shares");
  await submit();
  await heading("Borrow test dollars");
  await submit();
  await heading("Your loan is private");
  await go("/demo");
  await button(page, "+25%").click();
  await page.waitForTimeout(800);
  await button(page, "Check my loan now").click();
  await page.getByRole("heading", { name: "The robot checked your loan" }).waitFor();
  await button(page, "Back to normal").click();
  await page.waitForTimeout(800);
  await go("/lend");
  await button(page, "Get 1,000 free test dollars").click();
  await page.waitForTimeout(700);
  await page.locator("form.amount input").fill("400");
  await submit();
  await page.waitForTimeout(1500);
  for (const [name, path] of TABS) {
    await go(path);
    await page.waitForTimeout(400);
    await shot(page, `${size}-${name}-site`);
    if (["borrow", "history"].includes(name)) {
      await button(page, "Show my numbers").click();
      await page.waitForTimeout(900);
      await shot(page, `${size}-${name}-shown-site`);
      await button(page, "Hide my numbers").click();
    }
  }
}

async function landing(size) {
  const targets = [["site", SITE]];
  if (existsSync(MOCK)) targets.push(["mockup", pathToFileURL(resolve(MOCK, "index.html")).href]);
  for (const [who, url] of targets) {
    const page = await open(size, "no-preference");
    await page.goto(url);
    await page.waitForSelector("body.ready", { timeout: 60_000 });
    if (await page.locator("body.still").count()) problems.push(`${size} ${who}: the 3D scene did not start`);
    await page.waitForTimeout(3500);
    // Positions along the story, then the sections below it.
    for (const [name, at] of [["1-hero", 0], ["2-lock", 0.22], ["3-rise", 0.48], ["4-fall", 0.75], ["5-night", 0.94]]) {
      await page.evaluate((q) => scrollTo({ top: (document.querySelector(".story").offsetHeight - innerHeight) * q, behavior: "instant" }), at);
      await page.waitForTimeout(3000);
      await shot(page, `${size}-landing${name}-${who}`, false);
    }
    for (const id of ["privacy", "compare", "results"]) {
      await page.evaluate((i) => document.getElementById(i).scrollIntoView({ behavior: "instant" }), id);
      await page.waitForTimeout(2000);
      await shot(page, `${size}-landing-${id}-${who}`, false);
    }
    await page.evaluate(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
    await page.waitForTimeout(3000);
    await shot(page, `${size}-landing6-end-${who}`, false);
    await page.context().close();
  }
}

for (const size of Object.keys(SIZES)) {
  if (wanted("mockup") && existsSync(MOCK)) await mockup(size);
  if (wanted("site")) await site(size);
  if (wanted("landing")) await landing(size);
}
await browser.close();
console.log(problems.length ? [...new Set(problems)].join("\n") : "no page errors, nothing scrolls sideways");
process.exitCode = problems.length ? 1 : 0;
