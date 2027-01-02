// Drives the chain screens in the installed Edge against the real contracts on the local mock chain, at phone and
// desktop width: the guest wallet end to end, then an injected test wallet standing in for MetaMask.
// Needs the local node of chain/hardhat.config.ts running. It deploys, builds, serves on 3117 and stops again.
// Env: BROWSER_CHANNEL (msedge or chrome), SKIP_BUILD=1 with VAULT=0x… to reuse a build.
import { mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { deployAll, fundGas, publicClient, RPC, unlocked } from "../test/chain/deploy.ts";
import { BASE as base, helpers, openAround, QUIET, serve } from "./chain-browser.mjs";

const out = fileURLToPath(new URL("../.screenshots/chain/", import.meta.url));
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const vault = process.env.SKIP_BUILD ? process.env.VAULT : (await deployAll()).vault;
const server = await serve(vault);

/** window.ethereum for the test: the local node signs for one of its unlocked accounts. */
function injectedWallet({ rpc, address }) {
  const listeners = {};
  const emit = (event, value) => (listeners[event] ?? []).forEach((l) => l(value));
  // Like MetaMask, it remembers across a reload that this site may see the account.
  const remember = (value) => (sessionStorage.setItem("test-wallet", value ? "yes" : ""), value);
  let connected = !!sessionStorage.getItem("test-wallet");
  let id = 0;
  const wallet = (window.testWallet = {
    chainId: 31337,
    asked: [],
    /** method -> how many more calls go through before one is rejected */
    reject: {},
    setChain(next) {
      wallet.chainId = next;
      emit("chainChanged", `0x${next.toString(16)}`);
    },
  });
  const refuse = () => Object.assign(new Error("User rejected the request."), { code: 4001 });
  window.ethereum = {
    isMetaMask: true,
    on: (event, l) => void (listeners[event] ??= []).push(l),
    removeListener: (event, l) => void (listeners[event] = (listeners[event] ?? []).filter((x) => x !== l)),
    async request({ method, params }) {
      wallet.asked.push(method);
      if (method in wallet.reject && wallet.reject[method]-- <= 0) {
        delete wallet.reject[method];
        throw refuse();
      }
      if (method === "eth_chainId") return `0x${wallet.chainId.toString(16)}`;
      if (method === "eth_requestAccounts") return ((connected = remember(true)), [address]);
      if (method === "eth_accounts") return connected ? [address] : [];
      if (method === "wallet_requestPermissions") return ((connected = remember(true)), [{ parentCapability: "eth_accounts" }]);
      if (method === "wallet_revokePermissions") return ((connected = remember(false)), null);
      if (method === "wallet_switchEthereumChain") return (wallet.setChain(Number(params[0].chainId)), null);
      if (method === "wallet_addEthereumChain") return null;
      const res = await fetch(rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params: params ?? [] }),
      });
      const body = await res.json();
      if (body.error) throw Object.assign(new Error(body.error.message), body.error);
      return body.result;
    },
  };
}

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "msedge" });
const problems = [];
const accounts = await unlocked();

async function run(size, viewport, account) {
  const context = await browser.newContext({ viewport, reducedMotion: "reduce" });
  await context.addInitScript(injectedWallet, { rpc: RPC, address: account });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  // The guest faucet is a server route with a testnet key; here it is always "not set up" and nothing is sent.
  await page.route("**/api/guest", (route) => route.fulfill({ status: 503, json: { ok: false, reason: "not-set-up" } }));
  page.on("console", (m) => m.type() === "error" && !m.location().url.endsWith("/api/guest") && problems.push(`${size} console: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`${size} page error: ${e.message}`));

  const shot = async (name, labelled = true) => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (overflow > 0) problems.push(`${size} ${name}: ${overflow}px horizontal overflow`);
    const text = await page.locator("body").innerText();
    if (/preview|simulated/i.test(text)) problems.push(`${size} ${name}: preview wording on a chain screen`);
    if (labelled && !text.includes("Local test chain, mock encryption")) problems.push(`${size} ${name}: no chain label`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: `${out}${size}-${name}.png`, fullPage: true });
  };
  const h = helpers(page);
  const { button, press, said, nav, heading } = h;
  const expectText = (what, got, want) => got.includes(want) || problems.push(`${size} ${what}: "${got}", expected "${want}"`);
  /** Presses a button, or sends an amount, and checks what it says afterwards. */
  const act = async (name, want) => expectText(name, await h.act(name), want);
  const amount = async (value, want = "Done.") => expectText(value, await h.amount(value), want);
  const shows = (testid, value) => page.getByTestId(testid).getByText(value, { exact: true }).waitFor();
  const wallet = (run, arg) => page.evaluate(run, arg);
  const stranger = async () => {
    await openAround(page, page.locator("button", { hasText: "Let a stranger try to read my loan" }));
    await press("Let a stranger try to read my loan");
    await said("Refused. A brand-new wallet");
  };
  const borrowPage = () => nav("Borrow", /./);
  const session = async (name) => {
    await h.session(name);
    await borrowPage();
  };
  const history = async () => {
    await nav("History", "What the robot did");
    await h.unseal();
    await page.getByTestId("history-text").first().waitFor();
  };

  await page.goto(base);
  await page.locator("body.ready").waitFor();
  await shot("01-home", false);

  // ---- the guest wallet, end to end: one press on the front page starts it
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await page.getByRole("button", { name: "Try as guest" }).click();
  await heading("Get free test shares");
  const address = await h.guestAddress();
  await act("Get 10 test shares", "enough test BNB"); // the faucet is off, so the wallet is still empty
  await shot("02-guest-no-gas");
  await fundGas(address);
  await press("Get 10 test shares");
  await heading("Make them private");
  await h.step("10", "Set up your robot");
  await press("Open my vault");
  await heading("Lock your shares");
  await h.step("10", "Borrow test dollars");

  await session("Closed");
  await amount("100", "closing price was not recorded");
  await shot("03-guest-borrow-refused-closed");
  await session("Open");
  await amount("100000", QUIET);
  await shot("04-guest-borrow-nothing-moved");
  await h.step("1600", "Your loan is private");
  await press("Show my numbers");
  await shows("debt", "$1,600");
  await shot("05-guest-revealed");
  await stranger();
  await shot("06-guest-stranger-refused");

  await h.setPrice(280);
  await h.check();
  await shot("07-guest-keeper-done");
  await history();
  await shot("08-guest-history");

  await nav("Lend", /Lend and earn|You earn/);
  await act("Get 1,000 free test dollars", "1,000 test dollars are in your wallet.");
  await amount("400");
  await h.unseal();
  await shows("supplied", "$400");
  await shot("09-guest-lend");
  await h.backToNormal();

  // ---- the injected wallet, asked for in the front page menu while a guest wallet already exists
  await fundGas(account);
  await page.goto(base);
  await page.locator("header.top button").click();
  await page.getByRole("dialog").getByRole("button", { name: "Connect wallet" }).click();
  await page.locator(".wallet-menu > summary").filter({ hasText: "Your wallet" }).waitFor();
  await wallet(() => window.testWallet.setChain(1));
  await page.locator(".note").getByRole("button", { name: "Switch to the local test chain" }).waitFor();
  await shot("10-wallet-wrong-network");
  await borrowPage();
  await heading("Get free test shares");
  await wallet(() => (window.testWallet.reject.wallet_switchEthereumChain = 0));
  // Rejecting the switch also rejects adding the chain.
  await wallet(() => (window.testWallet.reject.wallet_addEthereumChain = 0));
  await act("Get 10 test shares", "on another network");
  await shot("11-wallet-switch-rejected");
  await wallet(() => (window.testWallet.asked = []));
  await press("Get 10 test shares");
  await heading("Make them private");
  const asked = await wallet(() => window.testWallet.asked);
  if (!asked.includes("wallet_switchEthereumChain")) problems.push(`${size}: the wallet was not asked to switch`);
  if ((await wallet(() => window.testWallet.chainId)) !== 31337) problems.push(`${size}: the wallet stayed on the wrong chain`);

  await h.step("10", "Set up your robot");
  await wallet(() => (window.testWallet.reject.eth_sendTransaction = 0));
  await act("Open my vault", "You rejected the request");
  await shot("12-wallet-transaction-rejected");
  await press("Open my vault");
  await heading("Lock your shares");
  // The first reading signature is asked before the deposit is sent; rejecting it stops the deposit.
  await wallet(() => (window.testWallet.reject.eth_signTypedData_v4 = 0));
  await amount("10", "You rejected the request");
  await shot("13-wallet-signature-rejected");
  await h.step("10", "Borrow test dollars");
  await session("Open");
  await h.step("1600", "Your loan is private");

  // After a reload the wallet is still connected and the signed reading permit is still held.
  await page.reload();
  await page.locator(".wallet-menu > summary").filter({ hasText: "Your wallet" }).waitFor();
  await wallet(() => (window.testWallet.asked = []));
  await press("Show my numbers");
  await shows("debt", "$1,600");
  if ((await wallet(() => window.testWallet.asked)).some((m) => m.startsWith("eth_signTypedData"))) {
    problems.push(`${size}: a second reading signature was asked after the reload`);
  }
  await shot("14-wallet-revealed");
  await stranger();

  // A keeper pass interrupted at step 3: the user rejects the third transaction.
  await h.setPrice(280);
  await wallet(() => (window.testWallet.reject.eth_sendTransaction = 2));
  await press("Check my loan now");
  await said("You rejected the request");
  await button("Continue the check").waitFor();
  const third = await page.locator(".five .walk i").nth(2).getAttribute("class");
  if (third !== "halt") problems.push(`${size}: step 3 is "${third}", expected "halt"`);
  await shot("15-wallet-keeper-stopped-at-step-3");
  await press("Continue the check");
  await page.locator(".outcome h2").waitFor();
  await shot("16-wallet-keeper-continued");
  await h.backToNormal();
  await nav("Privacy", "Only you can see your numbers");
  await shot("17-privacy");
  await context.close();
}

try {
  await run("phone", { width: 390, height: 844 }, accounts[3]);
  await run("desktop", { width: 1280, height: 850 }, accounts[4]);
} catch (error) {
  problems.push(`stopped: ${error.message}`);
  for (const context of browser.contexts()) {
    await context.pages()[0]?.screenshot({ path: `${out}failure.png`, fullPage: true });
  }
} finally {
  await browser.close();
  server.kill();
}
console.log(`block ${await publicClient.getBlockNumber()}`);
console.log(problems.length ? problems.join("\n") : "Every step behaved; no console errors, overflow or preview wording.");
console.log(`Screenshots in ${out}`);
process.exitCode = problems.length ? 1 : 0;
