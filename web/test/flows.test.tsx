// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Arrive } from "../src/components/arrive.tsx";
import { Borrow } from "../src/components/borrow.tsx";
import { Demo } from "../src/components/demo.tsx";
import { Header, Page } from "../src/components/frame.tsx";
import { History } from "../src/components/history.tsx";
import { Lend } from "../src/components/lend.tsx";
import { Privacy } from "../src/components/privacy.tsx";
import { VigilProvider } from "../src/lib/vigil/context.tsx";
import { WalletProvider } from "../src/lib/wallet.tsx";
import type { PreviewVigilClient } from "../src/lib/vigil/preview.ts";
import { BALANCED, funded, setup } from "./helpers.ts";

const nav = vi.hoisted(() => ({ path: "/app", skies: [] as unknown[][] }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.path, useRouter: () => ({ push: () => {} }) }));
vi.mock("../src/lib/sky.js", () => ({ sky: (...args: unknown[]) => nav.skies.push(args), startSky: async () => {} }));

// No server in these tests: the guest faucet answers that it is switched off.
beforeEach(() => {
  nav.path = "/app";
  nav.skies.length = 0;
  sessionStorage.clear();
  vi.stubGlobal("fetch", async () => Response.json({ ok: false, reason: "not-set-up" }, { status: 503 }));
  vi.stubGlobal("scrollTo", () => {});
});
afterEach(cleanup);

const mount = (client: PreviewVigilClient, ui: React.ReactNode) =>
  render(
    <WalletProvider>
      <VigilProvider client={client}>{ui}</VigilProvider>
    </WalletProvider>,
  );
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
/** The page's key that opens the menu; left open after a start that failed, the menu is already there. */
const openMenu = () => screen.queryByRole("dialog") ?? click("Start borrowing");
const verb = (name: string) => fireEvent.click(within(screen.getByRole("group", { name: "What do you want to do" })).getByRole("button", { name }));
const type = (label: "How much?" | "How many?", value: string) => {
  const input = screen.getByLabelText(label);
  fireEvent.change(input, { target: { value } });
  fireEvent.submit(input.closest("form")!);
};
const heading = (name: string | RegExp) => screen.findByRole("heading", { name }, { timeout: 3000 });
const text = (id: string) => screen.getByTestId(id).textContent;

describe("main flows", () => {
  it("guest start, and an honest message when the faucet is empty", async () => {
    const { client } = setup();
    client.setFaucetEmpty(true);
    mount(client, <Borrow />);
    openMenu();
    click("Try as guest");
    await screen.findByText(/test money has run out.*MetaMask/);
    expect(screen.getByRole("button", { name: "Connect wallet" })).toBeTruthy();
    client.setFaucetEmpty(false);
    await act(() => new Promise((r) => setTimeout(r, 1400)));
    openMenu();
    click("Try as guest");
    await heading("Get free test shares");
  });

  it("arriving from the front page starts the guest wallet without a second press", async () => {
    const { client } = setup();
    sessionStorage.setItem("vigil.start", "guest");
    mount(client, <><Arrive /><Borrow /></>);
    await heading("Get free test shares");
    expect(sessionStorage.getItem("vigil.start")).toBeNull();
  });

  it("guest faucet problem: an honest message with Connect wallet (T-26)", async () => {
    const { client } = setup();
    vi.stubGlobal("fetch", async () => Response.json({ ok: false, reason: "limit" }, { status: 429 }));
    mount(client, <Page><Borrow /></Page>);
    openMenu();
    click("Try as guest");
    const notice = await screen.findByRole("region", { name: "Guest wallet" });
    await waitFor(() => expect(notice.textContent).toContain("limit is reached"));
    expect(within(notice).getByRole("button", { name: "Connect wallet" })).toBeTruthy();
  });

  it("set up, then borrow: hidden until Show, quiet refusal, stranger refused", async () => {
    const { client } = setup();
    await client.tryAsGuest();
    mount(client, <Borrow />);
    click("Get 10 test shares");
    await heading("Make them private");
    type("How many?", "10");
    await heading("Set up your robot");
    click("Open my vault");
    await heading("Lock your shares");
    type("How many?", "10");
    await heading("Borrow test dollars");
    type("How much?", "5000");
    await screen.findByText(/Nothing moved \(refused privately\)/);
    type("How much?", "1200");
    await heading("Your loan is private");
    expect(text("collateral")).toBe("Hidden");
    expect(text("debt")).toBe("Hidden");

    click("Show my numbers");
    await waitFor(() => expect(text("collateral")).toBe("10"));
    expect(text("debt")).toBe("$1,200");
    const meanings = screen.getByRole("list", { name: "What the safety levels mean" });
    expect(meanings.textContent).toContain("Safe: your loan can get through a weekend.");
    expect(meanings.textContent).toContain("Watch: fine for now, but the robot would make it safer before a long market break.");
    expect(meanings.textContent).toContain("Danger: the robot acts as soon as its rules allow.");

    verb("Take savings");
    expect(screen.getByText(/Your safety savings protect your shares/)).toBeTruthy();
    type("How much?", "1");
    await screen.findByText(/Nothing moved \(refused privately\)/);
    click("Let a stranger try to read my loan");
    await screen.findByText(/Refused\. Only the vault owner/);
    verb("Pay back");
    type("How much?", "x");
    await screen.findByText(/Type an amount above zero/);
  });

  it("after setup, more shares can still be made private and locked", async () => {
    const { client } = await funded(1000);
    mount(client, <Borrow />);
    verb("Lock shares");
    const more = screen.getByText("Need more private shares?").closest("details")!;
    fireEvent.click(within(more).getByRole("button", { name: "Get 10 test shares" }));
    await within(more).findByText("10 test shares are in your wallet.");
    const input = within(more).getByLabelText("How many?");
    fireEvent.change(input, { target: { value: "10" } });
    fireEvent.submit(input.closest("form")!);
    await within(more).findByText("Done. Your shares are now private.");
    expect((await client.reveal()).balances.wrappedShares).toBe(10_000_000n);
  });

  it("hidden numbers leave no trace: two very different loans draw the same page", async () => {
    const drawn = async (borrow: number, choices: typeof BALANCED, price: number, ui: React.ReactNode) => {
      const { client } = await funded(borrow, choices);
      await client.setPriceMultiplier(price * 25);
      nav.skies.length = 0;
      const { container } = mount(client, ui);
      const html = container.innerHTML.replace(/0x[0-9a-fA-F…]+/g, "0x").replace(/(id|for)="[^"]*"/g, "").replace(/\d\d:\d\d/g, "");
      const skies = JSON.stringify(nav.skies);
      cleanup();
      return { html, skies };
    };
    for (const ui of [<Borrow key="b" />, <Demo key="d" />, <Privacy key="p" />]) {
      const light = await drawn(100, BALANCED, 280, ui);
      const heavy = await drawn(1600, { trigger: 2, share: 2, caution: 2 }, 280, ui);
      expect(heavy).toEqual(light);
    }
  });

  it("demo to history: banner, keeper run, sentence only after Show", async () => {
    const { client } = await funded(1600);
    nav.path = "/demo";
    mount(client, <><Header /><Page><Demo /></Page></>);
    click("−50%");
    const banner = await screen.findByRole("region", { name: "Test mode" });
    expect(banner.textContent).toMatch(/Test mode\. The price was changed\. Real values come back in \d\d:\d\d\./);
    click("Check my loan now");
    await heading("The robot checked your loan");
    cleanup();

    mount(client, <History />);
    expect(screen.getByText("Only you can read this")).toBeTruthy();
    expect(screen.queryByText(/Emergency/)).toBeNull();
    click("Show my numbers");
    await waitFor(() => expect(text("history-text")).toBe("Emergency.The robot sold shares to make your loan safe again. No penalty."));
    await act(async () => void (await client.newGuestWallet()));
    await heading("Nothing yet");
    cleanup();

    mount(client, <><Header /><Page><Demo /></Page></>);
    click("Back to normal");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Test mode" })).toBeNull());
  });

  it("after the robot pays at $280, the headline does not say it has nothing to do", async () => {
    const { client } = await funded(1600);
    nav.path = "/demo";
    mount(client, <Demo />);
    click("−30%");
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("$280"));
    click("Show my numbers");
    const t0 = Date.now();
    // This vault has no safety savings, so the line under the headline must not promise a payment from them.
    await screen.findByText("You have no safety savings, so the robot may sell a few shares.");
    expect(screen.queryByText("The robot pays part of your loan from your savings.")).toBeNull();
    click("Check my loan now");
    await screen.findByText("The robot has just checked your loan. What it did is below.", {}, { timeout: 3000 });
    expect(screen.queryByText("All safe. The robot has nothing to do.")).toBeNull();
  });

  it("keeper run: shows where it stopped and continues", async () => {
    const { client } = await funded(1600);
    mount(client, <Demo />);
    click("Stop the next check halfway");
    click("Check my loan now");
    await screen.findByText("The robot stopped after step 2 of 5. Press Continue.");
    expect(screen.getByText(/Stopped before step 3 of 5/)).toBeTruthy();
    click("Continue the check");
    await heading("The robot checked your loan");
    expect(screen.queryByRole("button", { name: "Continue the check" })).toBeNull();
  });

  it("does not speak of savings to a vault that had none, after the robot sold shares", async () => {
    const { client } = await funded(1600);
    await client.setPriceMultiplier(7_000);
    await client.runKeeper();
    expect((await client.reveal()).history[0]!.code).toBe(4);
    nav.path = "/history";
    mount(client, <History />);
    click("Show my numbers");
    await waitFor(() => expect(text("history-text")).toBe("The robot sold a few shares.It did this while the market was open."));
  });

  it("says the robot pays from savings only when there are savings", async () => {
    const { client } = await funded(1600);
    await client.setPriceMultiplier(13_000);
    await client.runKeeper();
    await client.setPriceMultiplier(7_000);
    expect((await client.reveal()).vault!.savings).toBeGreaterThan(0n);
    nav.path = "/demo";
    mount(client, <Demo />);
    click("Show my numbers");
    await screen.findByText("The robot pays part of your loan from your savings.");
  });

  it("lend: says plainly that a rate cannot be shown after somebody else used the pool", async () => {
    const { client } = await funded(1000);
    const reveal = client.reveal.bind(client);
    client.reveal = async () => {
      const seen = await reveal();
      return { ...seen, balances: { ...seen.balances, borrowAprBps: null, lenderAprBps: null, lenderAprPausedBps: null } };
    };
    nav.path = "/lend";
    mount(client, <Page><Lend /></Page>);
    fireEvent.click(document.querySelector("button.show")!);
    await waitFor(() => expect(text("borrow-rate")).toBe("Hidden until your next action"), { timeout: 3000 });
    expect(text("lender-rate")).toBe("Hidden until your next action");
    expect(document.body.textContent).toContain("The level in use now is not shown: the pool was used since your last action.");
  });

  it("lend: notes a paused savings yield, and shows both lender rates (D34)", async () => {
    const { client } = setup();
    await client.tryAsGuest();
    nav.path = "/lend";
    mount(client, <Page><Lend /></Page>);
    const note = "Savings interest is paused, so lenders earn only from what borrowers pay.";
    const rates = () => [...document.querySelectorAll(".levels li")].map((li) => [li.querySelector("small")!.textContent, li.querySelector("b")!.textContent]);
    expect(screen.queryByText(note)).toBeNull();
    expect(rates()).toEqual([["Borrowers pay 5%", "3.25%"], ["Borrowers pay 7%", "4.5%"], ["Borrowers pay 12%", "7%"]]);
    expect(document.body.textContent).toContain("If savings interest is paused, lenders earn 0%, 2.75%, 7% instead.");
    act(() => client.setYieldPaused(true));
    expect(screen.getByText(note)).toBeTruthy();
    expect(rates()).toEqual([["Borrowers pay 5%", "0%"], ["Borrowers pay 7%", "2.75%"], ["Borrowers pay 12%", "7%"]]);
    expect(document.body.textContent).toContain("Normally lenders earn 3.25%, 4.5%, 7% instead.");
    act(() => client.setYieldPaused(false));
    expect(screen.queryByText(note)).toBeNull();
  });

  it("app: notes paused savings and paused loans, only while they are paused (D34)", async () => {
    const { client } = setup();
    await client.tryAsGuest();
    mount(client, <Page><Borrow /></Page>);
    const note = "Savings interest is paused; your safety savings are safe but not growing.";
    expect(screen.queryByText(note)).toBeNull();
    act(() => client.setYieldPaused(true));
    expect(screen.getByText(note)).toBeTruthy();
    act(() => client.setYieldPaused(false));
    expect(screen.queryByText(note)).toBeNull();
    act(() => client.setPaused(true));
    expect(screen.getByText(/paused new loans and deposits/)).toBeTruthy();
  });

  it("new guest wallet: a second vault side by side, and a way to switch", async () => {
    const { client } = await funded(1600);
    mount(client, <><Header /><Borrow /></>);
    expect(screen.getByText("Guest wallets live only in this browser. Clearing site data loses them.")).toBeTruthy();
    click("New guest wallet");
    await screen.findByText("New guest wallet ready.");
    await heading("Get free test shares");
    expect(screen.getByRole("button", { name: /^Guest wallet 2 · 0x/ }).getAttribute("aria-current")).toBe("true");
    click(/^Guest wallet 1 · 0x/);
    await heading("Your loan is private");
  });

  it("lend: supply, then show the balance and the rate in force", async () => {
    const { client } = setup();
    await client.tryAsGuest();
    mount(client, <Lend />);
    click("Get 1,000 free test dollars");
    await screen.findByText("1,000 test dollars are in your wallet.");
    type("How much?", "400");
    await screen.findByRole("button", { name: "Show my numbers" });
    click("Show my numbers");
    await waitFor(() => expect(text("supplied")).toBe("$400"));
    expect(text("lender-rate")).toBe("3.25% a year, applies now");
    expect(text("lender-rate-paused")).toBe("0% a year");
    act(() => client.setYieldPaused(true));
    await waitFor(() => expect(text("lender-rate-paused")).toBe("0% a year, applies now"));
    expect(text("lender-rate")).toBe("3.25% a year");
  });
});
