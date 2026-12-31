// Shared by the browser runs on the local chain: build and serve the site for a vault, and the page helpers.
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { RPC } from "../test/chain/deploy.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const next = fileURLToPath(new URL("../node_modules/next/dist/bin/next", import.meta.url));
export const BASE = "http://localhost:3117";

/** Builds (unless SKIP_BUILD) and serves the site on 3117; returns the server process. */
export async function serve(vault) {
  const env = { ...process.env, NEXT_PUBLIC_LOCAL_VAULT: vault, NEXT_PUBLIC_LOCAL_RPC: RPC, NEXT_TELEMETRY_DISABLED: "1" };
  delete env.GUEST_FAUCET_KEY; // no transaction may leave this machine
  if (!process.env.SKIP_BUILD) {
    const build = spawnSync(process.execPath, [next, "build"], { cwd: root, env, stdio: "inherit" });
    if (build.status) process.exit(build.status);
  }
  console.log(`vault ${vault}`);
  const server = spawn(process.execPath, [next, "start", "-p", "3117"], { cwd: root, env, stdio: "ignore" });
  for (let i = 0; i < 60 && !(await fetch(BASE).catch(() => null))?.ok; i++) await new Promise((r) => setTimeout(r, 500));
  return server;
}

/**
 * A fault of the local Hardhat node, not of the contracts: now and then its pending block, on which it estimates
 * gas, is stamped a second before the latest one, and the vault's `block.timestamp - lastCheckpoint` underflows.
 * Given a node answer, returns the one to hand on. Only that case is asked again, once the clock has caught up:
 * an arithmetic panic on a gas estimate that the latest block accepts. Whatever the node says then is handed on,
 * so a real refusal still reaches the site.
 */
export async function pastEarlyEstimate(request, answer, ask, wait = () => new Promise((r) => setTimeout(r, 1_100))) {
  const panic = `0x4e487b71${"11".padStart(64, "0")}`;
  if (request.method !== "eth_estimateGas" || answer.error?.data !== panic) return answer;
  if ((await ask({ ...request, params: [request.params[0], "latest"] })).error) return answer;
  await wait();
  return ask(request);
}

/** Puts the above between the site and the local node; `told` hears of each time it mattered. */
export async function guardLocalClock(context, told) {
  await context.route(`${RPC.replace(/\/$/, "")}/**`, async (route) => {
    const response = await route.fetch();
    const answer = await response.json().catch(() => null);
    if (!answer?.error) return route.fulfill({ response });
    const ask = async (body) => (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
    const next = await pastEarlyEstimate(route.request().postDataJSON(), answer, ask);
    if (next !== answer) told(next.error ? "still refused" : "accepted");
    await route.fulfill({ response, json: next });
  });
}

/** Opens the closed "details" section around an element, if it is in one. */
export async function openAround(page, locator) {
  const summary = page.locator("details:not([open])").filter({ has: locator }).locator("summary").first();
  if (await summary.count()) await summary.click();
}

/** "Nothing moved", as the screens say it. */
export const QUIET = "Nothing moved (refused privately). Nobody else can see why.";

export function helpers(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const settled = (scope) => scope.locator('[data-outcome]:not([data-outcome="pending"])').last().innerText();
  const heading = (name) => page.getByRole("heading", { name }).first().waitFor();
  const group = (label) => page.getByRole("group", { name: label });
  const form = () => page.locator("form.amount").first();
  const fill = async (value, at) => {
    await openAround(page, at);
    const input = at.getByRole("textbox");
    await input.fill(value);
    await input.press("Enter");
  };
  const nav = async (label, title) => {
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: label, exact: true }).click();
    await page.getByRole("heading", { level: 1, name: title }).waitFor();
  };
  /** The test page's switches are locked while their transaction is on its way. */
  const idle = () => page.waitForFunction(() => !document.querySelector('[aria-label="Test price"] button:disabled'));
  const test = () => nav("Test", /What if Tesla/);
  const summary = page.locator(".wallet-menu > summary");
  const menu = async () => {
    if (!(await page.locator(".wallet-menu[open]").count())) await summary.click();
  };
  const closeMenu = () => page.keyboard.press("Escape");
  return {
    button,
    heading,
    nav,
    test,
    form,
    press: (name) => button(name).click(),
    said: (text) => page.getByText(text).first().waitFor(),
    /** Presses a key and returns what it says afterwards. Keys that move on to the next step say nothing. */
    act: async (name) => {
      const box = page.locator(".act").filter({ has: page.locator(".name", { hasText: name }) }).first();
      await openAround(page, box);
      await box.getByRole("button").click();
      return settled(box);
    },
    /** Sends an amount form and returns what it says. */
    amount: async (value) => {
      await fill(value, form());
      return settled(form());
    },
    /** A setup step that moves on by itself once it worked. */
    step: async (value, next) => {
      await fill(value, form());
      await heading(next);
    },
    verb: (name) => group("What do you want to do").getByRole("button", { name, exact: true }).click(),
    /** Both "Show my numbers" again, so that what is read is not from before the last transaction. */
    unseal: async () => {
      if (await button("Hide my numbers").count()) await button("Hide my numbers").click();
      await button("Show my numbers").click();
      await button("Hide my numbers").waitFor();
    },
    session: async (label) => {
      await test();
      const key = group("US stock market").getByRole("button", { name: label, exact: true });
      await key.click();
      await idle();
      await group("US stock market").locator('button[aria-pressed="true"]').filter({ hasText: label }).waitFor();
    },
    /** `dollars` is read against a real price of $400: 500 means a quarter above the real price, whatever it is. */
    setPrice: async (dollars) => {
      await test();
      const slider = page.getByLabel("Test share price", { exact: true });
      const real = Number(await slider.getAttribute("max")) / 1.5;
      const price = Math.round(real * (dollars / 400) * 100) / 100;
      const label = { 200: "−50%", 280: "−30%", 340: "−15%", 400: "Real price", 500: "+25%" }[dollars];
      if (label) await group("Test price").getByRole("button", { name: label, exact: true }).click();
      else await slider.fill(String(price));
      await page.getByTestId("price").getByText(`Tesla $${price.toLocaleString("en-US", { maximumFractionDigits: 2 })}`, { exact: true }).waitFor();
      await idle();
    },
    backToNormal: async () => {
      await test();
      if (!(await button("Back to normal").count())) return;
      await button("Back to normal").click();
      await page.getByText("Normal price and market hours are back.").waitFor();
    },
    /** One pass of the robot, started on the test page. */
    check: async () => {
      await button("Check my loan now").click();
      const end = page.locator('.outcome h2, .send [data-outcome="error"], .send [data-outcome="refused"]').first();
      await end.waitFor();
      if (await end.getAttribute("data-outcome")) throw new Error(`keeper: ${await end.innerText()}`);
    },
    accountName: async () => (await summary.innerText()).trim(),
    useWallet: async (name) => {
      await menu();
      await page.locator(".wallet-menu").getByRole("button", { name: new RegExp(`^${name}( ·|$)`) }).click();
      await summary.filter({ hasText: name }).waitFor();
      await closeMenu();
    },
    newGuestWallet: async () => {
      const before = (await summary.innerText()).trim();
      await menu();
      await page.locator(".wallet-menu").getByRole("button", { name: "New guest wallet" }).click();
      await page.waitForFunction((b) => document.querySelector(".wallet-menu > summary").textContent.trim() !== b, before);
      await page.getByRole("heading", { name: "Get free test shares" }).waitFor();
    },
    guestAddress: async () => {
      await menu();
      const at = page.locator(".wallet-menu .breakall");
      await openAround(page, at);
      const address = (await at.textContent()).trim();
      await closeMenu();
      return address;
    },
  };
}
