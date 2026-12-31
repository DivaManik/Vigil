"use client";
import Link from "next/link";
import { useTryAsGuest } from "@/components/frame.tsx";
import { Button, Hero, Icon, type IconName } from "@/components/ui.tsx";
import { useReveal, useVigil } from "@/lib/vigil/context.tsx";
import { UseMyWallet } from "@/lib/wallet.tsx";

/** What each robot decision looks like: a colour and a sign, the same on every page. */
export const LOOK: [tone: string, icon: IconName][] = [
  ["mint", "check"], ["yellow", "up"], ["orange", "down"], ["blue", "moon"], ["orange", "down"], ["red", "bang"], ["red", "bang"], ["orange", "clock"],
];
export const DID: [string, string][] = [
  ["All safe.", "The robot changed nothing."],
  ["The price rose.", "The robot saved part of the gain."],
  ["The price fell.", "The robot paid part of your loan from your safety savings."],
  ["A long market break is coming.", "The robot made your loan safer."],
  ["The robot sold a few shares.", "It did this while the market was open."],
  ["Emergency.", "The robot sold shares to make your loan safe again. No penalty."],
  ["Danger.", "The market is closed, so no shares can be sold yet."],
  ["Not safe enough yet.", "The robot will act as soon as its rules allow."],
];

const day = (t: number) => new Date(t).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
const hour = (t: number) => new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

export function History() {
  const state = useVigil();
  const values = useReveal().values;
  const start = useTryAsGuest();
  const times = state ? [...state.tickTimes].reverse() : [];
  return (
    <>
      <Hero keyed={times.length > 0} title="What the robot did" lead="Everyone can see when it checked. Only you can read what it did.">
        {state && !state.account && (
          <div className="row">
            <Button action={start}>Try as guest</Button>
            <UseMyWallet />
          </div>
        )}
      </Hero>
      <section className="sheet" aria-label="Robot checks">
        {!state ? (
          <p className="quiet">Reading the network…</p>
        ) : !times.length ? (
          <>
            <h2>Nothing yet</h2>
            <p className="quiet">The robot has not checked your vault. Set up a loan, then ask it to check.</p>
            <div className="row">
              <Link className="btn" href="/demo">
                <Icon n="test" />
                Test the robot
              </Link>
            </div>
          </>
        ) : (
          <ol className="log">
            {times.map((t, i) => {
              const code = values?.history[i]?.code;
              const told = code === undefined ? null : DID[code];
              return (
                <li key={`${t}-${i}`}>
                  <i className={told ? `sign t-${LOOK[code!]![0]}` : "sign"}>
                    <Icon n={told ? LOOK[code!]![1] : "privacy"} />
                  </i>
                  {told ? (
                    <p className="told" style={{ "--i": i } as React.CSSProperties} data-testid="history-text">
                      <b>{told[0]}</b>
                      {told[1]}
                    </p>
                  ) : (
                    <p className="dim">Only you can read this</p>
                  )}
                  <time dateTime={new Date(t).toISOString()}>
                    {day(t)}
                    <span>{hour(t)}</span>
                  </time>
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </>
  );
}
