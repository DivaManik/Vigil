// @vitest-environment jsdom
// Creating, switching and reloading the browser's guest wallets. A "reload" is a new adapter over the same storage.
import { beforeEach, describe, expect, it } from "vitest";
import { ACTIVE_STORAGE, fundGuest, guestStore, guestWallets, WALLETS_STORAGE } from "../src/lib/guest/client.ts";
import { PreviewVigilClient } from "../src/lib/vigil/preview.ts";
import { funded, setup } from "./helpers.ts";

const fresh = () => new PreviewVigilClient({ delayMs: 0 });
const server = (reply: unknown) => {
  const asked: string[] = [];
  const request = (async (_: string, init: RequestInit) => (asked.push(JSON.parse(init.body as string).address), Response.json(reply))) as typeof fetch;
  return { asked, request };
};
const stored = () => JSON.parse(localStorage.getItem(WALLETS_STORAGE)!) as { key: string; funded?: boolean }[];

beforeEach(() => {
  localStorage.clear();
  guestWallets.forgetAll();
});

describe("guest wallets", () => {
  it("keeps every wallet it made, each with its own vault", async () => {
    const { client } = await funded(1600);
    await client.newGuestWallet();
    expect(client.getState().account!.id).toBe("guest-2");
    expect((await client.reveal()).vault).toBeNull();
    await client.newGuestWallet();
    expect(client.getState().accounts.map((a) => a.id)).toEqual(["guest", "guest-2", "guest-3"]);
    expect(new Set(stored().map((w) => w.key)).size).toBe(3);
    client.switchAccount("guest");
    expect((await client.reveal()).vault!.debt).toBe(1_600_000_000n);
  });

  it("switching selects the wallet whose address is shown and remembered", async () => {
    const { client } = setup();
    await client.tryAsGuest();
    await client.newGuestWallet();
    const second = guestStore.get().address;
    client.switchAccount("guest");
    expect(guestStore.get().address).toBe(guestWallets.address(0));
    expect(guestStore.get().address).not.toBe(second);
    expect(localStorage.getItem(ACTIVE_STORAGE)).toBe("0");
  });

  it("after a reload, Try as guest brings back all wallets and the selected one", async () => {
    const before = fresh();
    await before.tryAsGuest();
    await before.newGuestWallet();
    await before.newGuestWallet();
    before.switchAccount("guest-2");
    const labels = before.getState().accounts.map((a) => a.label);

    const after = fresh();
    expect(after.getState().account).toBeNull();
    await after.tryAsGuest();
    expect(after.getState().accounts.map((a) => a.label)).toEqual(labels);
    expect(after.getState().account!.id).toBe("guest-2");
    expect(stored()).toHaveLength(3);
  });

  it("sends each new wallet through the server, and does not ask again for a funded one", async () => {
    const { client } = setup();
    const ok = server({ ok: true, gasHash: "0x01", stock: "sent" });
    await client.tryAsGuest();
    await fundGuest({ request: ok.request });
    await client.newGuestWallet();
    expect(guestStore.get().state).toBe("idle");
    await fundGuest({ request: server({ ok: false, reason: "limit" }).request });
    expect(guestStore.get()).toMatchObject({ state: "problem", reason: "limit" });
    client.switchAccount("guest");
    expect(guestStore.get().state).toBe("funded");
    await fundGuest({ request: ok.request });
    expect(ok.asked).toEqual([guestWallets.address(0)]);
    expect(stored().map((w) => !!w.funded)).toEqual([true, false]);
    // The one the limit refused is asked for again when selected and requested.
    client.switchAccount("guest-2");
    await fundGuest({ request: ok.request });
    expect(ok.asked).toEqual([guestWallets.address(0), guestWallets.address(1)]);
  });

  it("takes over the single key an earlier version stored", async () => {
    const key = `0x${"11".repeat(32)}`;
    localStorage.setItem("vigil.guest.key", key);
    await fresh().tryAsGuest();
    expect(stored()).toEqual([{ key }]);
    expect(localStorage.getItem("vigil.guest.key")).toBeNull();
  });
});
