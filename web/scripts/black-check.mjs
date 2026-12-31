// No visitor may ever see a black background. Loads every page at phone size several times, switches pages
// quickly, leaves the tab and comes back, resizes, and takes the 3D context away, looking at the pixels each time.
// Run `npm run build && npm start -- -p 3117` first. Env: BASE_URL, BROWSER_CHANNEL, ROUNDS.
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const base = process.env.BASE_URL ?? "http://localhost:3117";
const rounds = Number(process.env.ROUNDS ?? 4);
const out = fileURLToPath(new URL("../.screenshots/black/", import.meta.url));
mkdirSync(out, { recursive: true });
const APP = ["/app", "/lend", "/history", "/demo", "/privacy", "/simulate", "/mainnet"];
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "msedge", args: ["--use-angle=d3d11", "--ignore-gpu-blocklist"] });
const reader = await (await browser.newContext()).newPage();
const problems = [];
let looked = 0;

/** The share of a picture that is black. The darkest night colour is far above the limit. */
const black = (png) =>
  reader.evaluate(async (data) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const c = new OffscreenCanvas(100, Math.round((image.height * 100) / image.width));
    const g = c.getContext("2d");
    g.drawImage(image, 0, 0, c.width, c.height);
    const px = g.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < px.length; i += 4) n += Math.max(px[i], px[i + 1], px[i + 2]) < 8;
    return n / (px.length / 4);
  }, png.toString("base64"));
async function look(page, what, fullPage = false) {
  const png = await page.screenshot({ fullPage });
  looked++;
  const share = await black(png);
  if (share > 0.02) {
    const file = `${out}${problems.length}.png`;
    await page.screenshot({ path: file, fullPage });
    problems.push(`${what}: ${Math.round(share * 100)}% black (${file})`);
  }
}
/** Takes the context away from the canvas, or gives it back. */
const context3d = (page, selector, restore) =>
  page.evaluate(
    ([s, back]) => {
      const canvas = document.querySelector(s);
      if (!canvas) return false;
      window.lost ??= (canvas.getContext("webgl2") ?? canvas.getContext("webgl")).getExtension("WEBGL_lose_context");
      if (back) window.lost.restoreContext();
      else window.lost.loseContext();
      return true;
    },
    [selector, restore],
  );

for (const motion of ["no-preference", "reduce"]) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: motion });
  const page = await context.newPage();
  page.on("pageerror", (e) => problems.push(`${motion} page error: ${e.message}`));
  for (const path of ["/", ...APP]) {
    for (let i = 0; i < rounds; i++) {
      await page.goto(base + path, { waitUntil: "commit" });
      // Early looks, while the pictures load and the first frame is drawn, then settled ones.
      for (const ms of [60, 250, 500, 1500]) {
        await page.waitForTimeout(ms);
        await look(page, `${motion} ${path} load ${i} +${ms}`);
      }
      await look(page, `${motion} ${path} load ${i} whole page`, true);
      await look(page, `${motion} ${path} load ${i} after the whole page`);
    }
    if (path === "/") continue;
    await page.setViewportSize({ width: 390, height: 700 });
    await look(page, `${motion} ${path} shorter window`);
    await page.setViewportSize({ width: 390, height: 844 });
    await look(page, `${motion} ${path} window back`);
    const other = await context.newPage();
    await other.goto("about:blank");
    await other.waitForTimeout(1500);
    await page.bringToFront();
    await look(page, `${motion} ${path} back to the tab`);
    await other.close();
  }
  // Quick switching with the menu, without waiting for anything.
  await page.goto(`${base}/app`);
  await page.waitForTimeout(1500);
  for (let i = 0; i < rounds * 5; i++) {
    await page.locator(`nav[aria-label="Main"] a`).nth(i % 5).click();
    await look(page, `${motion} quick switch ${i}`);
  }
  for (const path of ["/", "/app", "/privacy"]) {
    const canvas = path === "/" ? "#world" : "#sky";
    await page.goto(base + path);
    await page.waitForTimeout(4000);
    await page.evaluate(() => (window.lost = null));
    if (!(await context3d(page, canvas, false))) {
      problems.push(`${motion} ${path}: no canvas to take the context from`);
      continue;
    }
    await page.waitForTimeout(100);
    await look(page, `${motion} ${path} context lost`);
    await look(page, `${motion} ${path} context lost, whole page`, true);
    await context3d(page, canvas, true);
    await page.waitForTimeout(100);
    await look(page, `${motion} ${path} context just given back`);
    await page.waitForTimeout(3000);
    await look(page, `${motion} ${path} context restored`);
    if (path !== "/" && !(await page.locator("#sky.on").count())) problems.push(`${motion} ${path}: the picture did not come back`);
    await page.screenshot({ path: `${out}${motion}-${path.slice(1) || "landing"}-restored.png` });
  }
  await context.close();
}
await browser.close();
console.log(problems.length ? problems.join("\n") : "Never black.");
console.log(`${looked} pictures looked at.`);
process.exitCode = problems.length ? 1 : 0;
