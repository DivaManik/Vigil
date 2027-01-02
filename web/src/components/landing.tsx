"use client";
import { type ComponentType, useEffect, useRef, useState } from "react";
import data from "@/data/simulation.json";
import { LaunchDialog } from "@/components/launch.tsx";

const rally = data.scenarios.find((s) => s.id === "rally-2023" && s.startLtvPct === 30)!;
const featured = (id: string) => data.featured.find((f) => f.id === id)!;
const RESULTS = [["2022 crash", featured("crash-2022")], ["Crash, then recovery", featured("crash-and-recovery")], ["2023 rally", rally]] as const;
const WIDEST = Math.max(...RESULTS.flatMap(([, r]) => [r.vigil.finalEquityPct, r.typicalLoan.finalEquityPct]));

/** Example numbers for the story, one set per step of it. Nothing here comes from a wallet. */
const EXAMPLE = [["10", "$1,200", "$0"], ["9.5", "$1,200", "$240"], ["9.5", "$960", "$0"]];
const FIGURES = ["Your shares", "You owe", "Safety savings"];

/** Goes to the app, which starts the guest wallet on arrival: the same one, if this browser has it. */
function guest() {
  sessionStorage.setItem("vigil.start", "guest");
  location.assign("/app");
}

/** The wallet code stays off this page until the menu is opened. */
function OwnChoice() {
  const [Own, setOwn] = useState<ComponentType<{ autoStart: boolean }> | null>(null);
  const [pressed, setPressed] = useState(false);
  useEffect(() => {
    let current = true;
    void import("@/components/front-own.tsx").then((m) => current && setOwn(() => m.default));
    return () => {
      current = false;
    };
  }, []);
  if (Own) return <Own autoStart={pressed} />;
  return (
    <button type="button" className="btn line" onClick={() => setPressed(true)}>
      {pressed ? "Waiting for wallet…" : "Connect wallet"}
    </button>
  );
}

let started = false;

export function Landing() {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(1);
  const main = useRef<HTMLElement>(null);
  const [asking, setAsking] = useState(false);
  const launch = () => setAsking(true);

  useEffect(() => {
    const io = new IntersectionObserver((entries) => entries.forEach((e) => e.isIntersecting && e.target.classList.add("in")), { threshold: 0.25 });
    main.current!.querySelectorAll(".rise").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (started) return;
    started = true;
    // The 3D parts are loaded here and nowhere else.
    import("@/components/world/main.js")
      .then((world) => world.startWorld({ onStep: setStep }))
      .then(() => document.body.classList.add("ready"))
      .catch(() => document.body.classList.add("ready", "still"));
  }, []);

  const buttons = (
    <>
      <button type="button" className="btn" onClick={launch}>Launch the app</button>
    </>
  );

  return (
    <>
      <canvas id="world" aria-hidden="true" />
      <div className="load" aria-hidden="true">
        <img src="/brand/favicon.svg" alt="" width={72} height={72} />
      </div>
      <a href="#story" className="skip">Skip to content</a>

      <header className="top">
        <a className="brand" href="#story" aria-label="Vigil">
          <img className="l-day" src="/brand/logo-light.svg" alt="" height={36} />
          <img className="l-night" src="/brand/logo-dark.svg" alt="" height={36} />
        </a>
        <nav aria-label="On this page">
          <a href="#privacy">Who sees what</a>
          <a href="#compare">Compare</a>
          <a href="#results">Results</a>
        </nav>
        <button type="button" className="btn small" onClick={launch}>Launch the app</button>
      </header>

      <main ref={main}>
        <section className="story" id="story">
          <div className="stage">
            <article className="chapter hero">
              <h1 className="sr">Borrow against your shares. A robot watches the loan.</h1>
              <p>Lock test Tesla shares, borrow test dollars, and keep your amounts private. No liquidation penalty.</p>
              <div className="actions">{buttons}</div>
              <p className="note-line">
                Test money only. <a href="#privacy">See who sees what</a>.
              </p>
            </article>
            <article className="chapter one">
              <h2>Lock your shares</h2>
              <p>They go into your own vault and you borrow from a shared pool. How much you lock and owe is encrypted.</p>
            </article>
            <article className="chapter two">
              <h2 className="sr">The price rises</h2>
              <p>The robot moves part of the gain into your safety savings, while it is still there.</p>
            </article>
            <article className="chapter three">
              <h2 className="sr">The price falls</h2>
              <p>The robot pays part of the loan from those savings first. It sells shares only if that is not enough. No penalty.</p>
            </article>
            <article className="chapter four">
              <h2 className="sr">It watches without seeing</h2>
              <p>The robot works on encrypted numbers. It keeps your loan safe and never learns what you own or owe.</p>
            </article>
            <aside className="hud" aria-label="Example vault">
              <div className="price">
                <span>Tesla price</span>
                <b id="price">$400</b>
              </div>
              <dl>
                {FIGURES.map((name, i) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd className={`secret${open ? " open" : ""}`} aria-label={open ? undefined : "hidden"}>{open ? EXAMPLE[step - 1]![i] : ""}</dd>
                  </div>
                ))}
              </dl>
              <button type="button" className="link" aria-pressed={open} onClick={() => setOpen(!open)}>
                {open ? "Hide my numbers" : "Show my numbers"}
              </button>
              <small>Example numbers</small>
            </aside>
          </div>
        </section>

        <section className="band privacy" id="privacy">
          <h2 className="rise">Who can see what</h2>
          <div className="pair">
            <div>
              <div className="spot" data-spot="shut" />
              <h3 className="rise">Anyone can see</h3>
              <ul className="rise">
                <li>That your wallet has a vault</li>
                <li>When you and the robot act</li>
                <li>The share price</li>
                <li>Roughly how much of the pool is lent out</li>
              </ul>
            </div>
            <div>
              <div className="spot" data-spot="open" />
              <h3 className="rise">Only you can see</h3>
              <ul className="rise">
                <li>How many shares you locked</li>
                <li>How much you owe</li>
                <li>Your safety savings</li>
                <li>The price where you get in trouble</li>
              </ul>
            </div>
          </div>
        </section>

        <section className="band compare" id="compare">
          <h2 className="rise">What changes when the price drops</h2>
          <table className="rise">
            <thead>
              <tr><th><span className="sr">Topic</span></th><th>Usual public lending</th><th>Vigil</th></tr>
            </thead>
            <tbody>
              <tr><th>Your shares and debt</th><td>Anyone can read them</td><td>Encrypted</td></tr>
              <tr><th>When the price falls</th><td>Forced sale with a penalty</td><td>Savings first, then only as many shares as needed</td></tr>
              <tr><th>Who watches the loan</th><td>Someone who earns when you fail</td><td>A robot paid from part of borrowers&apos; interest</td></tr>
            </tbody>
          </table>
          <p className="fine">The Vigil column describes how it is designed to work.</p>
        </section>

        <section className="band resultsec" id="results">
          <h2 className="rise">Where Vigil helps, and where it does not</h2>
          <p className="lead rise">Share of your starting money left, replayed on past Tesla prices. A simulation of the rules, not of the contracts.</p>
          <div className="results">
            {RESULTS.map(([name, r]) => (
              <figure className="rise" key={name}>
                <figcaption>{name}</figcaption>
                <p className="v"><span>Vigil</span><b>{r.vigil.finalEquityPct}%</b></p>
                <i style={{ "--w": r.vigil.finalEquityPct, width: `${Math.max(1, (r.vigil.finalEquityPct / WIDEST) * 98)}%` } as React.CSSProperties} />
                <p><span>Usual loan</span><b>{r.typicalLoan.finalEquityPct}%</b></p>
                <i style={{ "--w": r.typicalLoan.finalEquityPct, width: `${Math.max(1, (r.typicalLoan.finalEquityPct / WIDEST) * 98)}%` } as React.CSSProperties} />
              </figure>
            ))}
          </div>
          <p className="truth rise">
            Vigil does not protect you from a falling price. It avoids the penalty and the forced sale, and it does worse when prices bounce back or rally.
          </p>
        </section>

        <section className="end">
          <div>
            <h2 className="rise">Put a watch<br />on your loan</h2>
            <button type="button" className="btn rise" onClick={launch}>Launch the app</button>
          </div>
          <footer>
            <span>Prototype on BSC Testnet. Test money only.</span>
            <span>Not a licensed product and not audited. You can lose money.</span>
            <span><a href="/simulate">Replay on past prices</a> · <a href="/mainnet">Before real money</a></span>
          </footer>
        </section>
      </main>
      {asking && (
        <LaunchDialog
          onClose={() => setAsking(false)}
          guest={<button type="button" className="btn" onClick={guest}>Try as guest</button>}
          own={<OwnChoice />}
        />
      )}
    </>
  );
}
