"use client";
// The floating menu, the wallet, the notes above a page, the footer and the sky behind everything.
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useConnection } from "wagmi";
import { lines, realPrice, scene } from "@/components/price-line.tsx";
import { Icon, type IconName, Tech, useKey, Says } from "@/components/ui.tsx";
import { CHAIN_LABEL, CHAIN_WALLETS_WARNING, CHAIN_GUEST_FUNDED, CHAIN_GUEST_NOT_SET_UP, GUEST_ASKING, GUEST_FUNDED, GUEST_KEY_NOTE, GUEST_PROBLEMS, GUEST_WALLETS_WARNING, LOCAL_LABEL, PAUSED_NOTE, PREVIEW_LABEL, TESTNET_LABEL, YIELD_PAUSED_APP, YIELD_PAUSED_LEND } from "@/content/copy.ts";
import { CHAIN } from "@/lib/chain/chain.ts";
import { LOCAL } from "@/lib/chain/deployment.ts";
import { fundGuest, type GuestStatus, guestStore } from "@/lib/guest/client.ts";
import { sky, startSky } from "@/lib/sky.js";
import { useClient, useReveal, useVigil } from "@/lib/vigil/context.tsx";
import { countdown } from "@/lib/vigil/units.ts";
import { UseMyWallet } from "@/lib/wallet.tsx";

export const NAV: [string, IconName, string, string?][] = [
  ["/app", "borrow", "Borrow"],
  ["/lend", "lend", "Lend"],
  ["/history", "history", "History"],
  ["/demo", "test", "Test the robot", "Test"],
  ["/privacy", "privacy", "Privacy"],
];
/** For the curious: behind "More". */
export const MORE: [string, IconName, string, string?][] = [
  ["/simulate", "replay", "Replay on past prices"],
  ["/mainnet", "ready", "Before real money"],
];
const LOOK: Record<string, string> = { "/lend": "lend", "/history": "history", "/privacy": "privacy", "/simulate": "replay", "/mainnet": "ready" };

/** What the front page asked for before it came here. */
export const START_KEY = "vigil.start";

export function useGuest() {
  return useSyncExternalStore(guestStore.subscribe, guestStore.get, () => SERVER);
}
/** The server has no browser storage, so it knows of no wallet. */
const SERVER: GuestStatus = { state: "idle", address: null };

/** Starts the guest wallet and, without waiting, asks for its free test money. */
export function useTryAsGuest() {
  const client = useClient();
  return async () => {
    const result = await client.tryAsGuest();
    if (result.status === "done") void fundGuest();
    return result;
  };
}

export function Header() {
  const path = usePathname();
  const item = ([href, icon, name, short]: (typeof NAV)[number]) => (
    <Link key={href} href={href} aria-current={path === href ? "page" : undefined}>
      <Icon n={icon} />
      <span>{short || name}</span>
    </Link>
  );
  return (
    <>
      <a href="#main" className="skip">Skip to content</a>
      <header>
        <a className="brand" href="/" aria-label="Vigil, home">
          <img className="l-day" src="/brand/logo-light.svg" alt="" height={32} />
          <img className="l-night" src="/brand/logo-dark.svg" alt="" height={32} />
        </a>
        <nav aria-label="Main">{NAV.map(item)}</nav>
        <details className="menu more-menu">
          <summary className={MORE.some(([href]) => href === path) ? "at" : ""}>More</summary>
          <div>{MORE.map(item)}</div>
        </details>
        <WalletMenu />
      </header>
    </>
  );
}

function WalletMenu() {
  const client = useClient();
  const state = useVigil();
  const reveal = useReveal();
  const guest = useGuest();
  const router = useRouter();
  const make = useKey();
  const menu = useRef<HTMLDetailsElement>(null);
  const [ask, setAsk] = useState(false);
  const has = !!state?.account;
  // "Use my wallet" on the front page, for a browser that already has a wallet: open this menu and ask at once.
  useEffect(() => {
    if (!has || sessionStorage.getItem(START_KEY) !== "wallet") return;
    sessionStorage.removeItem(START_KEY);
    menu.current!.open = true;
    setAsk(true);
  }, [has]);
  if (!state?.account) return null;
  return (
    <details className="menu wallet-menu" ref={menu}>
      <summary>{state.account.label.split(" · ")[0]}</summary>
      <div>
        {state.accounts.map((a) => (
          <button type="button" key={a.id} aria-current={a.id === state.account!.id} onClick={() => { reveal.hide(); client.switchAccount(a.id); }}>
            {a.label}
          </button>
        ))}
        <button
          type="button"
          disabled={make.phase === "busy"}
          onClick={() =>
            make.go(async () => {
              reveal.hide();
              const result = await client.newGuestWallet();
              if (result.status === "done") {
                void fundGuest();
                // At once: a later jump would pull back someone who has already moved on.
                router.push("/app");
              }
              return result;
            }, "New guest wallet ready.")
          }
        >
          New guest wallet
        </button>
        <Says out={make.out} />
        <UseMyWallet autoStart={ask} />
        <p>Guest wallets live only in this browser. Clearing site data loses them.</p>
        <Tech label="About guest wallets">
          <p>{client.preview ? GUEST_WALLETS_WARNING : CHAIN_WALLETS_WARNING}</p>
          <p>
            Balance for network fees: {(Number(state.gasWei) / 1e18).toFixed(3)} tBNB (test BNB)
            {client.preview && ", a practice figure"}
          </p>
          {guest.address && (
            <p>
              Guest address <span className="breakall">{guest.address}</span>. {GUEST_KEY_NOTE}
            </p>
          )}
        </Tech>
      </div>
    </details>
  );
}

/** What happened to the real testnet guest wallet. */
export function GuestNotice() {
  const guest = useGuest();
  const { preview } = useClient();
  const [closed, setClosed] = useState("");
  const key = `${guest.address}|${guest.state}`;
  return (
    <div role="region" aria-label="Guest wallet" aria-live="polite">
      {guest.address && guest.state !== "idle" && closed !== key && (
        <div className="note">
          {guest.state === "asking" && <p>{GUEST_ASKING}</p>}
          {guest.state === "funded" && <p>{preview ? GUEST_FUNDED : CHAIN_GUEST_FUNDED}</p>}
          {guest.state === "problem" && (
            <>
              <p>{!preview && guest.reason === "not-set-up" ? CHAIN_GUEST_NOT_SET_UP : GUEST_PROBLEMS[guest.reason]}</p>
              <UseMyWallet />
            </>
          )}
          {guest.state !== "asking" && (
            <button type="button" className="close" aria-label="Close this message" onClick={() => setClosed(key)}>×</button>
          )}
        </div>
      )}
    </div>
  );
}

/** Messages that belong above every page. */
function Notes() {
  const client = useClient();
  const state = useVigil();
  const path = usePathname();
  const end = useKey();
  const wallet = useConnection();
  const market = state?.market;
  // Said on the page itself: the wallet menu is usually closed.
  const elsewhere = !client.preview && state?.account?.id === "own" && wallet.isConnected && wallet.chainId !== CHAIN.id;
  return (
    <>
      {state?.problem && <p role="alert" className="note bad">{state.problem}</p>}
      {market?.demoEndsAt ? (
        <div className="note mode" role="region" aria-label="Test mode">
          <Icon n="test" />
          <span>
            <b>Test mode.</b> {market.priceMultiplierBps !== null ? "The price was changed" : "The market hours were changed"}. Real values come back in{" "}
            {countdown(market.demoEndsAt - state!.now)}.
            {end.out && end.out.kind !== "done" && <> {end.out.text}</>}
          </span>
          {state!.account ? (
            <button type="button" className="btn line" disabled={end.phase === "busy"} onClick={() => end.go(() => client.endScenario())}>
              {end.phase === "busy" ? "Working…" : "Change it back"}
            </button>
          ) : (
            path !== "/demo" && <Link className="btn line" href="/demo">Change it back</Link>
          )}
        </div>
      ) : null}
      <GuestNotice />
      {elsewhere && <div className="note"><UseMyWallet /></div>}
      {state?.paused && <p className="note" role="status"><Icon n="bang" />{PAUSED_NOTE}</p>}
      {state?.yieldPaused && <p className="note" role="status"><Icon n="bang" />{path === "/lend" ? YIELD_PAUSED_LEND : YIELD_PAUSED_APP}</p>}
    </>
  );
}

/** One page: it slides in, under whatever has to be said first. */
export function Page({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  return (
    <div className="page" key={path}>
      <Notes />
      {children}
    </div>
  );
}

/** Which network, and that the money is pretend: the first thing on every page. */
export function Strip() {
  const { preview } = useClient();
  return (
    <p className="strip">
      {preview ? PREVIEW_LABEL : LOCAL ? LOCAL_LABEL : CHAIN_LABEL} · {TESTNET_LABEL}
    </p>
  );
}

export function Footer() {
  const { preview } = useClient();
  return (
    <footer>
      Prototype on a test network. Test money only. Not a licensed product and not audited. With real money you could
      lose: if the share price falls, your shares can be sold. Vigil is not affiliated with or endorsed by Tesla.
      {preview && " This practice preview keeps everything in this tab; reloading the page starts over."}
    </footer>
  );
}

/** The sunset behind the app: its light follows the page and the loan, and it is night while the market is closed. */
export function Sky() {
  const path = usePathname();
  const state = useVigil();
  const vault = useReveal().values?.vault;
  const market = state?.market;
  const read = !!market && market.priceCents > 0n;
  const real = realPrice(market);
  const price = read ? Number(market.priceCents) / 100 : real;
  const night = read && !market.open;
  const look = !read || path === "/demo" ? null : night ? "night" : path === "/app" ? scene(price, true, lines(vault, market.strictTarget), real) : (LOOK[path] ?? "safe");

  useEffect(() => {
    void startSky();
  }, []);
  useEffect(() => {
    document.body.dataset.night = String(night);
  }, [night]);
  useEffect(() => {
    // The painted sun's height is drawn for a price around 400.
    if (look) sky(look, (price * 400) / real);
  }, [look, price, real]);
  return null;
}

/** Pressed keys stay down long enough to be seen; open menus close. */
export function Manners() {
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const key = (e.target as Element).closest?.<HTMLButtonElement>(".btn,.choose button,.most,header a,header summary,header button,.more summary");
      if (!key || key.disabled) return;
      key.classList.add("down");
      (navigator as { vibrate?: (n: number) => void }).vibrate?.(8);
      const start = performance.now();
      const up = () => {
        setTimeout(() => key.classList.remove("down"), Math.max(0, 130 - (performance.now() - start)));
        removeEventListener("pointerup", up);
        removeEventListener("pointercancel", up);
      };
      addEventListener("pointerup", up);
      addEventListener("pointercancel", up);
    };
    const menus = () => document.querySelectorAll<HTMLDetailsElement>(".menu[open]");
    const click = (e: MouseEvent) =>
      menus().forEach((d) => {
        const at = e.target as Element;
        // A choice in a menu closes it; "Use my wallet" and the details inside stay, so their answer can be read.
        if (!d.contains(at) || (at.closest("a,button") && !at.closest(".ownwallet,.tech"))) d.open = false;
      });
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") menus().forEach((d) => { d.open = false; d.querySelector("summary")?.focus(); });
    };
    addEventListener("pointerdown", down);
    addEventListener("click", click);
    addEventListener("keydown", key);
    return () => {
      removeEventListener("pointerdown", down);
      removeEventListener("click", click);
      removeEventListener("keydown", key);
    };
  }, []);
  return null;
}
