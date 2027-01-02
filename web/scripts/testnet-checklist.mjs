// The owner's checklist through the website against the deployed contracts on BSC testnet, with Zama's live relayer.
// SENDS REAL TESTNET TRANSACTIONS. Needs WEB_TEST_PRIVATE_KEY in ../.env (never printed) and a build (`npm run build`).
//
//   node scripts/testnet-checklist.mjs <phase> [<phase> …]     phases are the keys of PHASES below
//
// The test wallet is both the guest faucet's key (server side) and the stand-in for MetaMask (it signs here, in
// Node; the page only sees the address). The browser profile is kept between runs, so a guest wallet survives.
// Each step records its transactions and gas, and is skipped with the shortfall when the payer cannot cover it.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createPublicClient, createWalletClient, formatEther, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { helpers, openAround, QUIET } from "./chain-browser.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = fileURLToPath(new URL("../.screenshots/testnet/", import.meta.url));
const profile = process.env.PROFILE ?? fileURLToPath(new URL("../.screenshots/testnet-profile/", import.meta.url));
mkdirSync(out, { recursive: true });
const BASE = "http://localhost:3117";
const RPC = JSON.parse(readFileSync(`${root}src/lib/chain/deployment.json`)).rpcUrl;

const env = readFileSync(`${root}../.env`, "utf8");
const key = env.match(/^WEB_TEST_PRIVATE_KEY=["']?(0x)?([0-9a-fA-F]{64})/m);
if (!key) throw new Error("WEB_TEST_PRIVATE_KEY is missing from ../.env");
const account = privateKeyToAccount(`0x${key[2]}`);
const publicClient = createPublicClient({ chain: bscTestnet, transport: http(RPC) });
const signer = createWalletClient({ account, chain: bscTestnet, transport: http(RPC) });

const resultsFile = `${out}results.json`;
const results = existsSync(resultsFile) ? JSON.parse(readFileSync(resultsFile)) : [];
let sent = []; // hashes sent since the current step began
let lastSigned = null;

/** window.ethereum: reads go to the RPC, signatures and sends go back to Node. */
function injectedWallet({ address }) {
  const listeners = {};
  let connected = !!sessionStorage.getItem("test-wallet");
  window.ethereum = {
    isMetaMask: true,
    on: (event, l) => void (listeners[event] ??= []).push(l),
    removeListener: (event, l) => void (listeners[event] = (listeners[event] ?? []).filter((x) => x !== l)),
    async request({ method, params }) {
      if (method === "eth_chainId") return "0x61";
      if (method === "eth_requestAccounts" || method === "wallet_requestPermissions") {
        connected = true;
        sessionStorage.setItem("test-wallet", "yes");
        return method === "eth_requestAccounts" ? [address] : [{ parentCapability: "eth_accounts" }];
      }
      if (method === "eth_accounts") return connected ? [address] : [];
      if (method.startsWith("wallet_")) return null;
      return window.nodeWallet(method, params ?? []);
    },
  };
}

async function nodeWallet(_source, method, params) {
  if (method === "eth_sendTransaction") {
    const [tx] = params;
    const big = (v) => (v === undefined ? undefined : BigInt(v));
    lastSigned = await signer.sendTransaction({ to: tx.to, data: tx.data, value: big(tx.value), gas: big(tx.gas) });
    sent.push(lastSigned);
    return lastSigned;
  }
  if (method === "eth_signTypedData_v4") return account.signTypedData(JSON.parse(params[1]));
  return publicClient.request({ method, params });
}

async function serve() {
  const server = spawn(process.execPath, [`${root}node_modules/next/dist/bin/next`, "start", "-p", "3117"], {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
    env: {
      ...process.env,
      NEXT_TELEMETRY_DISABLED: "1",
      GUEST_FAUCET_KEY: `0x${key[2]}`,
      GUEST_IP_SALT: randomBytes(16).toString("hex"),
      GUEST_LIMITS_IN_MEMORY: "1",
      GUEST_RPC_URL: RPC,
    },
  });
  for (let i = 0; i < 60 && !(await fetch(BASE).catch(() => null))?.ok; i++) await new Promise((r) => setTimeout(r, 500));
  return server;
}

const server = await serve();
const context = await chromium.launchPersistentContext(profile, {
  channel: process.env.BROWSER_CHANNEL ?? "msedge",
  viewport: { width: 1280, height: 900 },
});
await context.exposeBinding("nodeWallet", nodeWallet);
await context.addInitScript(injectedWallet, { address: account.address });
const page = context.pages()[0] ?? (await context.newPage());
page.setDefaultTimeout(240_000);
const problems = [];
page.on("pageerror", (e) => problems.push(`page error on ${page.url()}: ${e.message}`));
page.on("console", (m) => m.type() === "error" && problems.push(`console: ${m.text().slice(0, 300)}`));
page.on("response", async (response) => {
  const request = response.request();
  if (request.method() !== "POST") return;
  try {
    if (request.url().endsWith("/api/guest")) {
      const body = await response.json();
      console.log(`  guest route: ${response.status()} ${body.ok ? `stock ${body.stock}` : body.reason}`);
      if (body.ok) sent.push(body.gasHash);
    } else if ((request.postData() ?? "").includes("eth_sendRawTransaction")) {
      const body = await response.json();
      if (body.result) sent.push(body.result);
    }
  } catch {
    // the page moved on before the body was read
  }
});

const ui = helpers(page);
const { press, said, nav, act, amount, button, heading, verb, unseal } = ui;
const text = async (testid) => {
  await openAround(page, page.getByTestId(testid));
  return page.getByTestId(testid).innerText();
};
const number = (s) => Number(s.replace(/[^0-9.]/g, ""));
const oneLine = (s) => s.replace(/\s+/g, " ").trim();

const guestAddress = () => ui.guestAddress();
const borrowPage = () => nav("Borrow", /./);
const lendPage = () => nav("Lend", /Lend and earn|You earn/);
/** An amount sent with one of the keys of the loan or the pool. */
async function send(where, key, value) {
  await where();
  await verb(key);
  return amount(value);
}
const loan = (key, value) => send(borrowPage, key, value);
const pool_ = (key, value) => send(lendPage, key, value);
async function reveal() {
  await borrowPage();
  await unseal();
  await page.getByTestId("debt").getByText("$").waitFor();
  return {
    stock: number(await text("collateral")),
    debt: number(await text("debt")),
    savings: number(await text("savings")),
    status: await text("health"),
    rate: await text("rate"),
    dollars: number(await text("dollars")),
  };
}
async function lending() {
  await lendPage();
  await unseal();
  await page.getByTestId("supplied").getByText("$").waitFor();
  return { supplied: number(await text("supplied")), dollars: number(await text("dollars")) };
}
async function lastHistory() {
  await nav("History", "What the robot did");
  await unseal();
  return oneLine(await page.getByTestId("history-text").first().innerText());
}
const allHistory = async () => (await page.getByTestId("history-text").allInnerTexts()).map(oneLine);
/** A price given as a change from $400 ("+25%"), or the name of a market-hours switch. */
async function demo(label) {
  if (label.includes("%")) await ui.setPrice(400 + 4 * Number(label.replace("−", "-").replace("%", "")));
  else await ui.session(label);
}
async function keeper() {
  await ui.test();
  await ui.check();
  return oneLine(await page.locator(".outcome h2").innerText());
}
/** Steps 1 to 4 of the setup, for a wallet without a vault, with the robot's settings. */
async function setup(share = "30%") {
  await page.getByRole("heading", { name: "Get free test shares" }).or(page.getByRole("heading", { name: "Make them private" })).first().waitFor();
  if (await button("Get 10 test shares").count()) await press("Get 10 test shares");
  await heading("Make them private");
  await ui.step("10", "Set up your robot");
  await page.getByLabel("How much of the gain to save", { exact: true }).selectOption({ label: share });
  await press("Open my vault");
  await heading("Lock your shares");
  await ui.step("10", "Borrow test dollars");
  await press("Not now");
}

const PRICE = 100_000_000n; // 0.1 gwei, what testnet charges
const balance = (address) => publicClient.getBalance({ address });
class Short extends Error {}

/** One checklist step. `gas` is what it is expected to cost the payer; `run` returns [pass, what was seen]. */
async function step(item, what, { gas = 0, payer } = {}, run) {
  sent = [];
  const record = { item, what, at: new Date().toISOString(), result: "FAIL", seen: "", transactions: [] };
  try {
    if (gas) {
      const have = await balance(payer);
      const need = (BigInt(Math.round(gas * 1e6)) * PRICE * 12n) / 10n;
      if (have < need) throw new Short(`short: ${payer} holds ${formatEther(have)} tBNB and needs ${formatEther(need)}`);
    }
    const [pass, seen] = await run();
    record.result = pass === null ? "NOT CHECKED" : pass ? "PASS" : "FAIL";
    record.seen = String(seen);
  } catch (error) {
    record.result = error instanceof Short ? "SKIPPED" : "FAIL";
    record.seen = error.message.split("\n").slice(0, 3).join(" ");
    await page.screenshot({ path: `${out}fail-${item}-${Date.now()}.png`, fullPage: true }).catch(() => {});
  }
  for (const hash of [...new Set(sent)]) {
    try {
      const r = await publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
      record.transactions.push({ hash, url: `https://testnet.bscscan.com/tx/${hash}`, status: r.status, gasUsed: Number(r.gasUsed), from: r.from });
    } catch {
      record.transactions.push({ hash, status: "unknown" });
    }
  }
  results.push(record);
  writeFileSync(resultsFile, JSON.stringify(results, null, 2));
  console.log(`${record.result.padEnd(7)} ${item} ${what}  [${record.seen}]`);
  for (const t of record.transactions) console.log(`        ${t.status} ${t.gasUsed ?? "?"} gas ${t.hash}`);
  await page.screenshot({ path: `${out}${String(results.length).padStart(2, "0")}-item${item}.png`, fullPage: true }).catch(() => {});
  return record.result === "PASS";
}

async function open() {
  await page.goto(`${BASE}/app`);
  await page.getByTestId("price").waitFor();
}
const summary = () => page.locator(".wallet-menu > summary");
/** Selects the guest wallet, making one first if there is none. */
async function useGuest() {
  await borrowPage();
  if (await page.getByRole("button", { name: "Connect", exact: true }).count()) {
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await press("Try as guest");
    await summary().waitFor();
  }
  await ui.useWallet("Guest wallet 1");
  await borrowPage();
}
/** Selects the own wallet. It has to be connected again after a new browser process. */
async function useOwn() {
  await borrowPage();
  if (await summary().count()) {
    if ((await summary().innerText()).includes("Your wallet")) return;
    await summary().click();
    const listed = page.locator(".wallet-menu").getByRole("button", { name: /^Your wallet/ });
    if (await listed.count()) await listed.click();
    else await page.locator(".wallet-menu").getByRole("button", { name: "Connect wallet" }).click();
  } else {
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await press("Connect wallet");
  }
  await summary().filter({ hasText: "Your wallet" }).waitFor();
  await page.keyboard.press("Escape");
}

const HISTORY = {
  gain: "The price rose. The robot saved part of the gain.",
  repaid: "The price fell. The robot paid part of your loan from your safety savings.",
  danger: "Danger. The market is closed, so no shares can be sold yet.",
};
const same = (vault) => `${vault.stock} shares, debt $${vault.debt}, savings $${vault.savings}, ${vault.status}`;
/** The sum of the gas a step is expected to cost, in millions. */
const GAS = { faucet: 0.2, wrap: 0.5, open: 1.8, deposit: 2.3, borrow: 2.7, tick: 11, dollars: 0.6, supply: 2.5, demo: 0.1 };

async function readBoth() {
  await useGuest();
  const g = { ...(await reveal()), history: await lastHistory() };
  await useOwn();
  const o = { ...(await reveal()), history: await lastHistory() };
  return { g, o };
}

const PHASES = {
  async pages() {
    for (const [label, heading] of [["Replay on past prices", /ahead|behind/], ["Privacy", /Only you can see/], ["Before real money", /Not ready for real money/]]) {
      await step(label === "Replay on past prices" ? 23 : "G/H", `${label} page renders on a chain build`, {}, async () => {
        if (label === "Privacy") await nav(label, heading);
        else {
          await page.locator(".more-menu > summary").click();
          await page.locator(".more-menu").getByRole("link", { name: label, exact: true }).click();
          await page.getByRole("heading", { level: 1, name: heading }).waitFor();
        }
        const body = await page.locator("main").innerText();
        return [!/preview/i.test(body) && body.length > 500, `${body.length} characters`];
      });
    }
  },
  async lendRules() {
    await open();
    await useGuest();
    await step(9, "Lend page states the rate rules and the split, and no pool figure", {}, async () => {
      await lendPage();
      const closed = page.locator("main details:not([open]) > summary");
      while (await closed.count()) await closed.first().click();
      const body = await page.locator("main").innerText();
      const rules = ["5%", "7%", "12%", "85%", "10%"].every((r) => body.includes(r));
      const figure = /\$\s?[\d,]+ (lent|borrowed)|\d+(\.\d+)?% (of the pool is|utilised|in use now)/i.test(body);
      return [rules && !figure, `rules ${rules}, pool figure ${figure}`];
    });
  },
  async guest() {
    await open();
    await step(1, "Try as guest: an address and test gas appear", {}, async () => {
      await useGuest();
      await page.locator('[aria-label="Guest wallet"] .note').waitFor();
      await page.waitForFunction(() => !/Sending/.test(document.querySelector('[aria-label="Guest wallet"] .note')?.textContent ?? "Sending"));
      const address = await guestAddress();
      const gas = await balance(address);
      return [gas > 0n, `${address} holds ${formatEther(gas)} tBNB`];
    });
    await step(1, "The guest has test shares and a button to get more", { gas: GAS.faucet, payer: await guestAddress() }, async () => {
      await useGuest();
      // The key that gets shares is step 1 of the setup; a wallet that already has shares finds it under "Lock shares".
      const before = number(await text("plain-shares"));
      const said_ = await act("Get 10 test shares").catch(() => "moved on to step 2");
      await page.waitForFunction((n) => Number(document.querySelector('[data-testid="plain-shares"]')?.textContent?.replace(/[^0-9.]/g, "")) > n, before);
      return [before === 10, `${before} from the faucet route, then ${said_}`];
    });
  },
  async guestVault() {
    await open();
    await useGuest();
    const payer = await guestAddress();
    await step(3, "Wrap 10 TSLAB, open a vault with one click and lock the shares", { gas: GAS.wrap + GAS.open + GAS.deposit, payer }, async () => {
      await setup("50%");
      return [true, "made private, vault opened, shares locked"];
    });
    await step(4, "Reveal the 10 locked shares", {}, async () => {
      const v = await reveal();
      return [v.stock === 10, same(v)];
    });
    await step(5, "With the US market closed, a loan past what may be owed moves nothing, or waits with the reason", {}, async () => {
      if (/open/i.test(await page.locator("main").innerText()) && !/closed/i.test(await page.locator("main").innerText())) return [null, "the market is open now"];
      const said_ = await loan("Borrow", "100");
      return [/closing price was not recorded|Nothing moved/.test(said_), said_];
    });
  },
  async guestBorrow() {
    await open();
    await useGuest();
    const payer = await guestAddress();
    await step(12, "Open the market: the banner shows with its end time", { gas: GAS.demo, payer }, async () => {
      await demo("Open");
      const banner = await page.getByRole("region", { name: "Test mode" }).innerText();
      return [/come back in \d/.test(banner), banner.replace(/\s+/g, " ")];
    });
    await step(5, "Borrow $1,500 (encrypted in the browser through Zama's relayer)", { gas: GAS.borrow, payer }, async () => {
      const done = await loan("Borrow", "1500");
      const v = await reveal();
      return [done === "Done." && v.dollars === 1500, `${done} ${same(v)}, wallet $${v.dollars}, rate ${v.rate}`];
    });
    await step(5, "Borrowing too much is mined, moves nothing, and the site says so", { gas: GAS.borrow, payer }, async () => {
      const said_ = await loan("Borrow", "5000");
      const v = await reveal();
      return [said_ === QUIET && v.dollars === 1500, `${said_}; wallet still $${v.dollars}`];
    });
    await step(6, "A stranger asking to read the debt is refused by the relayer", {}, async () => {
      await borrowPage();
      await openAround(page, page.locator("button", { hasText: "Let a stranger try to read my loan" }));
      await press("Let a stranger try to read my loan");
      const answer = page.getByText("Refused. A brand-new wallet").first();
      await answer.waitFor();
      return [true, await answer.innerText()];
    });
  },
  async guestLock() {
    await open();
    await useGuest();
    const payer = await guestAddress();
    await step(13, "Price +25%, run the keeper: part of the gain is saved", { gas: GAS.demo + GAS.tick, payer }, async () => {
      await demo("+25%");
      const run = await keeper();
      const v = await reveal();
      const h_ = await lastHistory();
      return [v.stock < 10 && v.savings > 0 && h_ === HISTORY.gain, `${run} ${same(v)}; history: ${h_}`];
    });
  },
  /** Reads only: the guest vault and its whole history. Costs nothing. */
  async guestRead() {
    await open();
    await useGuest();
    await step(20, "History shows the time and a sentence for each pass, only to the owner", {}, async () => {
      const v = await reveal();
      await nav("History", "What the robot did");
      if (await button("Hide my numbers").count()) await press("Hide my numbers");
      const sealed = await page.getByTestId("history-text").count();
      await unseal();
      const lines = await allHistory();
      return [sealed === 0 ? lines.length > 0 : null, `${same(v)}; newest first: ${lines.join(" | ")}`];
    });
  },
  async guestDefend() {
    await open();
    await useGuest();
    const payer = await guestAddress();
    await step(14, "Price −30%, run the keeper: debt repaid from savings, no shares sold", { gas: GAS.demo + GAS.tick, payer }, async () => {
      const before = await reveal();
      await demo("−30%");
      const run = await keeper();
      const v = await reveal();
      const h_ = await lastHistory();
      return [v.debt < before.debt && v.savings < before.savings && v.stock === before.stock && h_ === HISTORY.repaid, `${run} ${same(before)} -> ${same(v)}; history: ${h_}`];
    });
  },
  async endScenario() {
    await open();
    await useGuest();
    await step(12, "Back to normal restores the real price and session", { gas: GAS.demo, payer: await guestAddress() }, async () => {
      await ui.backToNormal();
      await borrowPage();
      await page.getByRole("region", { name: "Test mode" }).waitFor({ state: "detached" });
      return [(await page.getByRole("region", { name: "Test mode" }).count()) === 0, "back to the real price"];
    });
  },
  async own() {
    await open();
    const payer = account.address;
    await step(2, "Connect wallet connects (injected stand-in) with a testnet label", {}, async () => {
      await useOwn();
      const shown = await page.locator("body").innerText();
      return [/testnet/i.test(shown), "connected on chain 97"];
    });
    await step(22, "Own wallet: get, wrap, open, deposit 10 shares", { gas: GAS.faucet + GAS.wrap + GAS.open + GAS.deposit, payer }, async () => {
      await borrowPage();
      await setup();
      const v = await reveal();
      return [v.stock === 10, same(v)];
    });
  },
  async ownLoan() {
    await open();
    await useOwn();
    const payer = account.address;
    await step(22, "Borrow $1,200, repay $200, take 1 share back", { gas: GAS.demo + 3 * GAS.borrow, payer }, async () => {
      if ((await page.getByRole("region", { name: "Test mode" }).count()) === 0) await demo("Open");
      const borrowed = await loan("Borrow", "1200");
      const repaid = await loan("Pay back", "200");
      const took = await loan("Unlock shares", "1");
      const v = await reveal();
      return [borrowed === "Done." && repaid === "Done." && took === "Done." && v.stock === 9 && v.debt > 999 && v.debt < 1001, `${borrowed} ${repaid} ${took} ${same(v)}`];
    });
    await step(22, "A withdrawal that would leave the vault unsafe moves nothing", { gas: GAS.borrow, payer }, async () => {
      const said_ = await loan("Unlock shares", "8");
      const v = await reveal();
      return [said_ === QUIET && v.stock === 9, `${said_}; ${v.stock} shares`];
    });
  },
  async ownRefused() {
    await open();
    await useOwn();
    await step(22, "A withdrawal that would leave the vault unsafe moves nothing", { gas: GAS.borrow, payer: account.address }, async () => {
      const said_ = await loan("Unlock shares", "8");
      const v = await reveal();
      return [said_ === QUIET && v.stock === 9, `${said_}; ${v.stock} shares`];
    });
  },
  async lend() {
    await open();
    await useOwn();
    const payer = account.address;
    await step(8, "Lend: get test dollars, supply $400, reveal the balance and the rate", { gas: GAS.dollars + GAS.supply, payer }, async () => {
      await lendPage();
      const got = await act("Get 1,000 free test dollars");
      const done = await pool_("Put in", "400");
      const pool = await lending();
      const rate = (await text("lender-rate")).replace(/\s+/g, " ");
      return [done === "Done." && pool.supplied === 400 && /% a year/.test(rate), `${got} ${done} lent $${pool.supplied}, rate ${rate}`];
    });
    await step(10, "A lender takes $100 back", { gas: GAS.supply, payer }, async () => {
      const done = await pool_("Take back", "100");
      const pool = await lending();
      return [done === "Done." && pool.supplied >= 300 && pool.supplied < 301, `${done} still lent $${pool.supplied}`];
    });
  },
  async settings() {
    await open();
    await useOwn();
    await step(7, "Robot settings can be changed and are only readable by the owner", { gas: GAS.open, payer: account.address }, async () => {
      await borrowPage();
      await press("Change settings");
      await page.getByLabel("How much the price must rise", { exact: true }).selectOption({ label: "30%" });
      await page.getByLabel("How much of the gain to save", { exact: true }).selectOption({ label: "30%" });
      await page.getByLabel("How careful the robot is", { exact: true }).selectOption({ label: "balanced" }); // items 15 and 16 are about it
      await press("Save settings");
      await button("Change settings").waitFor();
      await unseal();
      const rules = oneLine(await page.locator("p.rules").first().innerText());
      return [rules.includes("rises 30%"), rules];
    });
  },
  /**
   * Items 15 and 16 on the two vaults already open (own: 9 shares, $1,000; guest: 9 shares, $1,437.65), with the
   * fewest switches. Run while the real market is closed: salesClosed, then salesOpen, then, once a pass has been
   * over both vaults (a running keeper, or "Check my loan now"), salesResult.
   */
  async salesClosed() {
    await open();
    await useOwn();
    await step(15, "Price −50%, market closed, Check my loan now: nothing is sold, status Danger", { gas: GAS.demo + GAS.tick, payer: account.address }, async () => {
      if ((await text("price")) !== "Tesla $200") await demo("−50%");
      await useOwn();
      const before = await reveal();
      const run = await keeper();
      const v = await reveal();
      const h_ = await lastHistory();
      return [v.stock === before.stock && v.debt === before.debt && v.status === "Danger" && h_ === HISTORY.danger, `${run} ${same(v)}; history: ${h_}`];
    });
  },
  async salesOpen() {
    await open();
    await useGuest();
    await step("15/16", "Force the market open, at −50%", { gas: GAS.demo, payer: await guestAddress() }, async () => {
      await demo("Open");
      return [true, "forced open"];
    });
  },
  /** Ends the switches, then reads what the passes did to both vaults (from 9 shares, $1,000 and $1,437.65). */
  async salesResult() {
    await open();
    await useGuest();
    await ui.backToNormal();
    await step("15/16", "After passes with the market forced open at −50%: a slice from one vault, an emergency sale from the other", {}, async () => {
      const { g, o } = await readBoth();
      const slice = o.stock < 9 && o.stock >= 9 * 0.95 ** 3 && o.debt < 1000;
      const emergency = g.stock < 8 && g.debt < 1437 && g.status !== "Danger";
      const all = async (use) => {
        await use();
        await nav("History", "What the robot did");
        await unseal();
        return (await allHistory()).slice(0, 6).join(" | ");
      };
      return [slice && emergency, `guest ${same(g)}; own ${same(o)}; guest history: ${await all(useGuest)}; own history: ${await all(useOwn)}`];
    });
  },
  /** Reads only: the own vault, its price line, its settings and its history. Costs nothing. */
  async ownRead() {
    await open();
    await useOwn();
    await step("7/15", "Reveal the own vault, the price line, its settings and its history", {}, async () => {
      const v = await reveal();
      const line = oneLine(await page.locator("figure.price").innerText());
      const settings = oneLine(await page.locator("p.rules").first().innerText());
      await nav("History", "What the robot did");
      await unseal();
      const lines = await allHistory();
      return [/\$\d/.test(line), `${same(v)}; price line: ${line}; ${settings}; newest first: ${lines.join(" | ")}`];
    });
  },
  async ownEnd() {
    await open();
    await useOwn();
    await step(12, "Back to normal after the own-wallet scenarios", { gas: GAS.demo, payer: account.address }, async () => {
      await ui.backToNormal();
      return [true, "back to normal"];
    });
  },
};

try {
  await open();
  for (const name of process.argv.slice(2)) {
    if (!PHASES[name]) throw new Error(`no phase ${name}; there are ${Object.keys(PHASES).join(", ")}`);
    console.log(`---- ${name}`);
    await PHASES[name]();
  }
} finally {
  for (const p of problems) console.log(p);
  console.log(`test wallet ${account.address}: ${formatEther(await balance(account.address))} tBNB`);
  await context.close();
  server.kill();
}
