// The owner's checklist items 3 to 16, 18, 19 and 22 through the website, on the real contracts on the local
// mock chain. Needs the node of chain/hardhat.config.ts running. Env: BROWSER_CHANNEL; SKIP_BUILD=1 VAULT=0x….
// What only a block explorer of a real network can show is listed as not checked.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { deployAll, fundGas, node, publicClient, send, supply } from "../test/chain/deploy.ts";
import { BASE, helpers, openAround, QUIET, serve } from "./chain-browser.mjs";

const out = fileURLToPath(new URL("../.screenshots/checklist/", import.meta.url));
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// The pool starts empty, so item 10 can show a withdrawal that the cash cannot cover.
const deployed = await deployAll({ lend: 0n });
const server = await serve(deployed.vault);
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "msedge" });
const page = await browser.newPage({ viewport: { width: 1280, height: 850 }, reducedMotion: "reduce" });
page.setDefaultTimeout(60_000);
await page.route("**/api/guest", (route) => route.fulfill({ status: 503, json: { ok: false, reason: "not-set-up" } }));
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const ui = helpers(page);
const { press, said, nav, act, amount, button, heading, verb, unseal, session, check: keeperPass } = ui;
const borrowPage = () => nav("Borrow", /./);
const lendPage = () => nav("Lend", /Lend and earn|You earn/);
/** Opens every closed section of the page, to read all of it. */
async function openAll() {
  const closed = page.locator("main details:not([open]) > summary");
  while (await closed.count()) await closed.first().click();
}
/** An amount sent with one of the keys of the loan or the pool. */
async function send_(where, key, value) {
  await where();
  await verb(key);
  return amount(value);
}
const loan = (key, value) => send_(borrowPage, key, value);
const pool_ = (key, value) => send_(lendPage, key, value);

const results = [];
function check(item, what, ok, seen = "") {
  results.push({ item, what, result: ok === null ? "NOT CHECKED" : ok ? "PASS" : "FAIL", seen: String(seen) });
  console.log(`${String(item).padStart(2)} ${ok === null ? "----" : ok ? "PASS" : "FAIL"}  ${what}${seen === "" ? "" : `  [${seen}]`}`);
}
const shot = (name) => page.screenshot({ path: `${out}${name}.png`, fullPage: true });
const number = (text) => Number(text.replace(/[^0-9.]/g, ""));

const wallets = {};
const use = (name) => ui.useWallet(wallets[name]);
/** A new guest wallet with test gas, called `name`. */
async function newWallet(name) {
  await borrowPage();
  if (await page.getByRole("button", { name: "Connect", exact: true }).count()) {
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await press("Try as guest");
    await heading("Get free test shares");
  } else await ui.newGuestWallet();
  wallets[name] = await ui.accountName();
  const address = await ui.guestAddress();
  await fundGas(address);
  return address;
}

const setPrice = (percent) => ui.setPrice(percent * 4);
/** Real price, open market: how every scenario starts. */
async function fresh() {
  await ui.backToNormal();
  await session("Open");
}
async function keeper() {
  await borrowPage();
  await ui.test();
  await keeperPass();
}
/** Picks the three settings in the sentence "When the price rises …". */
async function choose({ trigger = "20%", share = "30%", caution = "balanced" }) {
  await page.getByLabel("How much the price must rise", { exact: true }).selectOption({ label: trigger });
  await page.getByLabel("How much of the gain to save", { exact: true }).selectOption({ label: share });
  await page.getByLabel("How careful the robot is", { exact: true }).selectOption({ label: caution });
}
/** Steps 1 to 4 of the setup; step 5 (borrow) is left to the caller. */
async function openVault(choices = {}) {
  await borrowPage();
  await press("Get 10 test shares");
  await heading("Make them private");
  await ui.step("10", "Set up your robot");
  await choose(choices);
  await press("Open my vault");
  await heading("Lock your shares");
  await ui.step("10", "Borrow test dollars");
}
/** Step 5: borrows, or leaves it for later. */
async function finish(borrow) {
  if (!borrow) await press("Not now");
  else {
    await ui.step(String(borrow), "Your loan is private");
    return;
  }
  await heading(/You owe nothing|Your loan is private/);
}
/** A fresh wallet with 10 shares at $400 and, optionally, a loan. */
async function position(name, { borrow, ...choices } = {}) {
  await fresh();
  await newWallet(name);
  await openVault(choices);
  await finish(borrow);
}
async function reveal() {
  await borrowPage();
  await unseal();
  await page.getByTestId("debt").getByText("$").waitFor();
  await openAround(page, page.getByTestId("max-borrow"));
  const read = (id) => page.getByTestId(id).innerText();
  return {
    stock: number(await read("collateral")),
    debt: number(await read("debt")),
    savings: number(await read("savings")),
    status: await read("health"),
    rate: await read("rate"),
    dollars: number(await read("dollars")),
    max: number(await read("max-borrow")),
  };
}
const oneLine = (text) => text.replace(/\s+/g, " ").trim();
async function lastHistory() {
  await nav("History", "What the robot did");
  await unseal();
  return oneLine(await page.getByTestId("history-text").first().innerText());
}
async function lending() {
  await lendPage();
  await unseal();
  await page.getByTestId("supplied").getByText("$").waitFor();
  return { supplied: number(await page.getByTestId("supplied").innerText()), dollars: number(await page.getByTestId("dollars").innerText()) };
}
const HISTORY = {
  0: "All safe. The robot changed nothing.",
  1: "The price rose. The robot saved part of the gain.",
  2: "The price fell. The robot paid part of your loan from your safety savings.",
  3: "A long market break is coming. The robot made your loan safer.",
  4: "The robot sold a few shares. It did this while the market was open.",
  5: "Emergency. The robot sold shares to make your loan safe again. No penalty.",
  6: "Danger. The market is closed, so no shares can be sold yet.",
};
const view = (address) =>
  publicClient.readContract({
    address: deployed.vault,
    abi: [{ type: "function", name: "positionOf", stateMutability: "view", inputs: [{ type: "address", name: "u" }], outputs: [{ type: "tuple", name: "p", components: ["open:bool", "lastTick:uint64", "stock:bytes32", "debt:bytes32", "savingsShares:bytes32", "anchorPrice:bytes32", "trigger:bytes32", "share:bytes32", "caution:bytes32", "lastSellAt:bytes32", "lastAction:bytes32"].map((c) => ({ name: c.split(":")[0], type: c.split(":")[1] })) }] }],
    functionName: "positionOf",
    args: [address],
  });

async function items() {
  await page.goto(`${BASE}/app`);
  await page.getByTestId("price").waitFor();

  // ---- 8, 9 (part), 10: the pool, while it holds nothing but what these wallets put in
  await newWallet("lender");
  await lendPage();
  await openAll();
  const lendText = await page.locator("main").innerText();
  check(9, "Lend page states the public rate rules", ["5%", "7%", "12%"].every((r) => lendText.includes(r)), "5% / 7% / 12%");
  check(9, "Lend page explains the 85 / 10 / 5 split", ["85%", "10%", "5%"].every((r) => lendText.includes(r)));
  check(9, "No pool utilisation figure is shown", !/\$\s?[\d,]+ (lent|borrowed|supplied)|\d+(\.\d+)?% (of the pool is|utilised|in use now)/i.test(lendText));
  check(9, "The rate in force is sealed until revealed", (await page.getByTestId("borrow-rate").innerText()).includes("Hidden"));
  await act("Get 1,000 free test dollars");
  await act("Get 1,000 free test dollars");
  const supplied = await pool_("Put in", "2000");
  check(8, "A second wallet lends without any permission", supplied === "Done.", supplied);
  let pool = await lending();
  check(8, "Its balance shows after Reveal", pool.supplied === 2000, `$${pool.supplied}`);
  check(8, "The balance is not visible in an explorer", null, "no explorer for a local chain, and the mock keeps cleartext");

  await position("big-borrower", { borrow: 1600 });
  await use("lender");
  const out_ = await pool_("Take back", "2000");
  pool = await lending();
  check(10, "A lender can withdraw", out_ === "Done.", out_);
  check(10, "With the pool lent out, part is paid and the rest stays", pool.dollars > 0 && pool.dollars < 2000 && pool.supplied > 0, `received $${pool.dollars}, still lent $${pool.supplied}`);
  await shot("10-partial-withdrawal");
  await supply(deployed, 200_000n * 1_000_000n); // from here on the pool has plenty

  // ---- 3, 4, 5, 6, 7
  await fresh();
  const alice = await newWallet("alice");
  await borrowPage();
  await press("Get 10 test shares");
  await heading("Make them private");
  await ui.step("10", "Set up your robot");
  await press("Open my vault");
  await heading("Lock your shares");
  check(3, "A private vault opens with one click", true);
  await ui.step("10", "Borrow test dollars");
  await finish();
  let v = await reveal();
  check(4, "After Reveal the collateral is 10 shares", v.stock === 10, `${v.stock} shares`);
  const handles = await view(alice);
  check(4, "The vault's public view returns handles, not the amount", BigInt(handles.stock) > 1n << 64n, "positionOf returns 32-byte handles");
  check(4, "A block explorer shows no amount", null, "needs testnet");

  const borrowed = await loan("Borrow", "1200");
  v = await reveal();
  check(5, "Borrowing about 30% adds digital dollars", borrowed === "Done." && v.dollars === 1200, `$${v.dollars}`);
  const over = await loan("Borrow", "3000");
  const block = await publicClient.getBlock({ includeTransactions: true });
  const receipt = await publicClient.getTransactionReceipt({ hash: block.transactions.at(-1).hash });
  v = await reveal();
  check(5, "Too much: the transaction succeeds, nothing moves, and the site says so", over === QUIET && receipt.status === "success" && v.dollars === 1200, `${over}; tx ${receipt.status}`);
  await shot("05-nothing-moved");
  // The debt is at 30% already, and this chain has no recorded close.
  for (const [label, reason] of [["Closed", "closing price was not recorded"], ["Closing soon", QUIET]]) {
    await session(label);
    const said_ = await loan("Borrow", "100");
    check(5, `${label}: a loan past what may be owed then waits with the reason, or moves nothing`, said_.includes(reason), said_);
  }
  await session("Open");

  v = await reveal();
  check(6, "Reveal shows collateral, debt, savings, status and the rate", v.stock === 10 && v.debt > 1199 && v.savings === 0 && v.status === "Safe" && v.rate === "5%", `${v.stock} / $${v.debt} / $${v.savings} / ${v.status} / ${v.rate}`);
  await openAround(page, page.locator("button", { hasText: "Let a stranger try to read my loan" }));
  await press("Let a stranger try to read my loan");
  await said("Refused. A brand-new wallet");
  check(6, "Reading the debt as a stranger is refused", true, "a real decryption request by a new key");
  await shot("06-revealed-and-stranger");

  await press("Change settings");
  let present = 0;
  for (const label of ["How much the price must rise", "How much of the gain to save", "How careful the robot is"]) {
    present += await page.getByLabel(label, { exact: true }).locator("option").count();
  }
  check(7, "Three settings with three choices each", present === 9, `${present} options`);
  await choose({ trigger: "30%", share: "50%", caution: "very careful" });
  await press("Save settings");
  await button("Change settings").waitFor();
  await unseal();
  const rules = oneLine(await page.locator("p.rules").first().innerText());
  check(7, "Changed settings are saved and only readable by the owner", rules === "When the price rises 30%, it saves 50% of the gain. It is very careful.", rules);
  check(7, "The choice is not visible in an explorer", null, "needs testnet");

  // Another wallet cannot touch alice's vault: it has none, and alice's values do not change under it.
  const before = await reveal();
  await newWallet("intruder");
  const none = (await page.getByRole("heading", { name: "Get free test shares" }).count()) === 1 && (await page.getByTestId("debt").count()) === 0;
  await use("alice");
  const after = await reveal();
  check(3, "Another wallet sees and changes nothing of this vault", none && after.stock === before.stock && after.debt >= before.debt, "the other wallet has no vault; every owner call of the contract acts on the caller only");

  // ---- 13 to 16
  await position("lock", {});
  await setPrice(125);
  await keeper();
  v = await reveal();
  let h = await lastHistory();
  check(13, "Up 25%: a few shares go, savings grow", v.stock < 10 && v.stock > 9 && v.savings > 0, `${v.stock} shares, $${v.savings}`);
  check(13, "History says the gain was saved", h === HISTORY[1], h);
  await position("small-rise", {});
  await setPrice(110);
  await keeper();
  v = await reveal();
  h = await lastHistory();
  check(13, "Up 10% only: nothing happens", v.stock === 10 && v.savings === 0 && h === HISTORY[0], `${v.stock} shares, $${v.savings}, ${h}`);

  await position("layer1", { share: "50%", borrow: 1500 });
  await setPrice(125);
  await keeper();
  const filled = await reveal();
  await setPrice(70);
  await keeper();
  v = await reveal();
  h = await lastHistory();
  check(14, "Down 30%: debt and savings fall, shares stay", filled.savings > 0 && v.debt < filled.debt && v.savings < filled.savings && v.stock === filled.stock, `debt $${filled.debt} -> $${v.debt}, savings $${filled.savings} -> $${v.savings}, ${v.stock} shares`);
  check(14, "History says debt was reduced from savings", h === HISTORY[2], h);
  await shot("14-layer1");

  await position("layer2", { borrow: 1600 });
  await setPrice(70);
  await keeper();
  v = await reveal();
  h = await lastHistory();
  check(15, "Down 30%, open: at most 5% of the shares are sold", v.stock < 10 && v.stock >= 9.5 && v.debt < 1600, `${v.stock} shares, debt $${v.debt}`);
  check(15, "History says a small slice was sold", h === HISTORY[4], h);
  await position("layer2-closed", { borrow: 1600 });
  await setPrice(70);
  await session("Closed");
  await keeper();
  v = await reveal();
  h = await lastHistory();
  check(15, "Market closed: nothing is sold and the status is Danger", v.stock === 10 && v.status === "Danger" && h === HISTORY[6], `${v.stock} shares, ${v.status}, ${h}`);

  await position("layer3", { borrow: 1600 });
  await setPrice(50);
  await keeper();
  v = await reveal();
  h = await lastHistory();
  const sold = 10 - v.stock;
  const repaid = 1600 - v.debt;
  check(16, "Down 50%: more than 5% is sold, enough to be safe again", sold > 0.5 && v.stock > 0 && v.status !== "Danger", `sold ${sold.toFixed(3)}, ${v.status}`);
  check(16, "No penalty: the debt falls by what the sale paid", Math.abs(repaid - sold * 200 * 0.995) < 1, `repaid $${repaid.toFixed(2)}, sale $${(sold * 200 * 0.995).toFixed(2)} after the 0.5% spread`);
  check(16, "History says emergency, no penalty", h === HISTORY[5], h);
  await shot("16-emergency-history");

  // ---- 18
  await fresh();
  await newWallet("balanced");
  await openVault({});
  await finish(1150);
  await newWallet("very-careful");
  await openVault({ caution: "very careful" });
  await finish(1150);
  await setPrice(70);
  await keeper();
  const careful = await lastHistory();
  await use("balanced");
  await keeper();
  const balanced = await lastHistory();
  check(18, "Very careful acts earlier", careful === HISTORY[4], careful);
  check(18, "Balanced does not act yet", balanced === HISTORY[0], balanced);

  // ---- 19
  await position("weekend", { share: "50%", borrow: 1500 });
  await setPrice(125);
  await keeper();
  await setPrice(85);
  await keeper();
  const watch = await reveal();
  h = await lastHistory();
  check(19, "Down 15%: no action yet, status Watch", h === HISTORY[0] && watch.status === "Watch", `${watch.status}, ${h}`);
  await session("Before a weekend");
  await keeper();
  v = await reveal();
  h = await lastHistory();
  check(19, "Before a long close: debt is reduced from savings", v.debt < watch.debt && v.savings < watch.savings && v.stock === watch.stock, `debt $${watch.debt} -> $${v.debt}, savings $${watch.savings} -> $${v.savings}`);
  check(19, "History says the vault was made safer", h === HISTORY[3], h);
  await shot("19-pre-close");

  // ---- 12
  await fresh();
  await setPrice(70);
  const banner = page.getByRole("region", { name: "Test mode" });
  const text = await banner.innerText();
  check(12, "A banner shows while the price is overridden, with the time left", /Test mode.*price was changed.*come back in \d/s.test(text), oneLine(text));
  await shot("12-demo-banner");
  await ui.backToNormal();
  await borrowPage();
  await page.getByTestId("price").getByText("Tesla $400", { exact: true }).waitFor();
  check(12, "Back to normal restores the price at once", (await banner.count()) === 0, "$400");
  await setPrice(70);
  await node.increaseTime({ seconds: 3700 });
  await node.mine({ blocks: 1 });
  await page.getByTestId("price").getByText("Tesla $400", { exact: true }).waitFor();
  await banner.waitFor({ state: "detached" });
  check(12, "The override ends by itself after 1 hour", true, "chain time moved on 3,700 s");

  // ---- 22
  await position("closer", { borrow: 1200 });
  await loan("Pay back", "200");
  v = await reveal();
  check(22, "Debt can be repaid", v.debt > 999 && v.debt < 1001, `$${v.debt}`);
  await loan("Unlock shares", "1");
  v = await reveal();
  check(22, "Shares can be taken back", v.stock === 9, `${v.stock} shares`);
  const unsafe = await loan("Unlock shares", "8");
  check(22, "A withdrawal that would leave the vault unsafe moves nothing, quietly", unsafe === QUIET, unsafe);
  await send(deployed.vault, "function pause()");
  const paused = await loan("Borrow", "10");
  const repaidPaused = await loan("Pay back", "100");
  const tookPaused = await loan("Unlock shares", "1");
  v = await reveal();
  check(22, "With the admin's pause on, borrowing is refused", paused.includes("paused"), paused);
  check(22, "With the pause on, repaying and withdrawing still work", repaidPaused === "Done." && tookPaused === "Done." && v.stock === 8, `${repaidPaused} ${tookPaused} ${v.stock} shares, debt $${v.debt}`);
  await send(deployed.vault, "function unpause()");

  // ---- 11, and the growth of item 8
  await use("lock");
  const savings = await reveal();
  await use("lender");
  const lent = await lending();
  // Long enough for the interest to show in the whole dollars the screens print, and short of the 30 days a
  // reading permit lasts.
  await node.increaseTime({ seconds: 25 * 86_400 });
  await node.mine({ blocks: 1 });
  await ui.test();
  await keeperPass(); // a wallet without a vault: books the ledger's yield and its interest
  const lentAfter = await lending();
  check(8, "The lender's balance grows with time (after a keeper pass books it)", lentAfter.supplied > lent.supplied, `$${lent.supplied} -> $${lentAfter.supplied} after 25 days`);
  await use("lock");
  const grown = await reveal();
  check(11, "Savings in the vault grow by themselves", grown.savings > savings.savings, `$${savings.savings} -> $${grown.savings} after 25 days`);
  await borrowPage();
  await verb("Take savings"); // the warning stands with the action
  await openAll();
  const vaultText = await page.locator("main").innerText();
  check(11, "The mock savings ledger is named, 3.5% a year", vaultText.includes("Pretend savings account") && vaultText.includes("3.5% a year"));
  check(11, "The warning stands by Take out savings", vaultText.includes("Your safety savings protect your shares"));
  await lendPage();
  await openAll();
  check(11, "The site says idle pool money earns in the same ledger", (await page.locator("main").innerText()).includes("Unused pool money earns in the same pretend savings account"));
  await use("lender");
  await use("lock");
  await borrowPage();
  check(11, "The savings amount is sealed to others until the owner reveals", (await page.getByTestId("savings").innerText()).includes("Hidden"));
  await reveal();
  const took = await loan("Take savings", "10");
  const left = await reveal();
  check(11, "Take out savings pays out of a safe vault", took === "Done." && left.savings < grown.savings, `${took} $${grown.savings} -> $${left.savings}`);
  await position("unsafe-saver", { borrow: 1600 });
  await setPrice(125);
  await keeper();
  await setPrice(50);
  const has = await reveal();
  const held = await loan("Take savings", "10");
  const still = await reveal();
  check(11, "From an unsafe vault nothing comes out", has.savings > 0 && held === QUIET && still.savings >= has.savings, `${held}; savings $${still.savings}, ${still.status}`);
  await ui.backToNormal();

  // ---- 9: the rate in force
  await use("lender");
  await lendPage();
  await act("Get 1,000 free test dollars");
  await pool_("Put in", "100");
  await lending();
  await openAround(page, page.getByTestId("lender-rate"));
  const rate = await page.getByTestId("lender-rate").innerText();
  check(9, "A lender can reveal the rate in force", /% a year/.test(rate), rate.replace(/\s+/g, " "));
}

try {
  await items();
} catch (error) {
  check(0, "the run stopped", false, error.message.split("\n").slice(0, 3).join(" "));
  await shot("failure");
} finally {
  await browser.close();
  server.kill();
}
for (const e of errors) check(0, "page error", false, e);
results.sort((a, b) => a.item - b.item);
writeFileSync(`${out}results.json`, JSON.stringify(results, null, 2));
const failed = results.filter((r) => r.result === "FAIL");
console.log(`\n${results.filter((r) => r.result === "PASS").length} pass, ${failed.length} fail, ${results.filter((r) => r.result === "NOT CHECKED").length} not checked`);
process.exitCode = failed.length ? 1 : 0;
