"use client";
// The approved design's parts: keys that go down, hidden values, numbers that roll.
import { useEffect, useId, useRef, useState } from "react";
import { PRICE_OLD, PRICE_UNSURE, QUIET_REFUSAL, STAGE_WAIT, WAIT_NOTE } from "@/content/copy.ts";
import { useClient, useReveal, useVigil } from "@/lib/vigil/context.tsx";
import type { ActionResult } from "@/lib/vigil/types";
import { formatUnits6, parseAmount } from "@/lib/vigil/units.ts";

export const money = (v: bigint) => `$${formatUnits6(v, v > 0n && v < 100_000_000n ? 2 : 0)}`;
export const count = (v: bigint) => formatUnits6(v, 2);
export const usd = (n: number) => `${n < 0 ? "−$" : "$"}${Math.abs(n).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
export const calmMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

const ICONS = {
  borrow: "M12 3v11m-5-5 5 5 5-5M4 20h16",
  lend: "M7 7h.01M17 17h.01M19 5 5 19M7 9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Zm10 10a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
  history: "M12 7v5l3.5 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z",
  test: "M4 8h9m5 0h2M4 16h2m5 0h9M15.5 10.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Zm-7 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
  privacy: "M5 11h14v9H5zM8 11V8a4 4 0 0 1 8 0v3",
  unlock: "M5 11h14v9H5zM8 11V7a4 4 0 0 1 7.6-1.7",
  replay: "M4 4v16h16M7.5 15l4-5 3 3 5-7",
  ready: "M4 6.5 6 8.5l3.5-4M4 16.5l2 2 3.5-4M13 7h7M13 17h7",
  eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12ZM12 14.8a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6Z",
  shut: "M3 9c2 3 5.2 5 9 5s7-2 9-5M6 13l-2 3M12 14.5V18M18 13l2 3",
  repay: "M12 14V3M7 8l5-5 5 5M4 20h16",
  savings: "M4 15h16v5H4zM6.5 9.5h11V15h-11zM9 4h6v5.5H9z",
  up: "M12 20V5M5.5 11.5 12 5l6.5 6.5",
  down: "M12 4v15M5.5 12.5 12 19l6.5-6.5",
  check: "M4.5 12.5 10 18 19.5 7",
  bang: "M12 4v10M12 19v.5",
  moon: "M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z",
  clock: "M12 7v5l3.5 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z",
  sun: "M12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9ZM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.4 1.4M17.6 17.6 19 19M5 19l1.4-1.4M17.6 6.4 19 5",
  slide: "M8 7l-5 5 5 5M16 7l5 5-5 5",
  go: "M4 12h15M12.5 5.5 19 12l-6.5 6.5",
} as const;
export type IconName = keyof typeof ICONS;

export const Icon = ({ n }: { n: IconName }) => (
  <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
    <path d={ICONS[n]} />
  </svg>
);

/** Things you do not need every day, behind one clear line. */
export const More = ({ title, children, open }: { title: React.ReactNode; children: React.ReactNode; open?: boolean }) => (
  <details className="more" open={open}>
    <summary>{title}</summary>
    <div>{children}</div>
  </details>
);

/** Detail for reviewers, closed until asked for. */
export const Tech = ({ children, label = "Technical details" }: { children: React.ReactNode; label?: string }) => (
  <details className="tech">
    <summary>{label}</summary>
    <div>{children}</div>
  </details>
);

export const Mask = () => (
  <span className="mask">
    <i />
    <Icon n="privacy" />
    <span className="sr">Hidden</span>
  </span>
);

/** A private value: dots and a small lock until its owner opens it. The value is not in the page until then. */
export function Secret({ children, i = 0, testid }: { children: () => React.ReactNode; i?: number; testid?: string }) {
  const { values, pending } = useReveal();
  // A read made before there was anything to show returns nothing: that stays masked too.
  const content = values ? children() : null;
  const open = content !== null && content !== undefined && content !== false;
  return (
    <span className={`secret${open ? " open" : ""}${pending ? " opening" : ""}`} style={{ "--i": i } as React.CSSProperties} data-testid={testid}>
      {open ? <span>{content}</span> : <Mask />}
    </span>
  );
}

/** A number that rolls to its new value and says how much it moved. */
export function Roll({ value, f }: { value: bigint; f: (v: bigint) => string }) {
  const [n, setN] = useState(value);
  const [by, setBy] = useState<{ d: bigint; k: number } | null>(null);
  const last = useRef(value);
  useEffect(() => {
    const from = last.current;
    const d = value - from;
    last.current = value;
    if (d === 0n) return;
    if ((d < 0n ? -d : d) < 10_000n || calmMotion()) {
      setN(value);
      return;
    }
    setBy({ d, k: Math.random() });
    let id = 0;
    const start = performance.now();
    const step = (t: number) => {
      const q = Math.min(1, (t - start) / 700);
      setN(q < 1 ? from + BigInt(Math.round(Number(d) * (1 - (1 - q) ** 4))) : value);
      if (q < 1) id = requestAnimationFrame(step);
    };
    id = requestAnimationFrame(step);
    const hide = setTimeout(() => setBy(null), 2400);
    return () => {
      cancelAnimationFrame(id);
      clearTimeout(hide);
      setN(value);
    };
  }, [value]);
  return (
    <span className="roll">
      {f(n)}
      {by && (
        <em key={by.k} aria-hidden="true">
          {by.d < 0n ? "−" : "+"}
          {f(by.d < 0n ? -by.d : by.d)}
        </em>
      )}
    </span>
  );
}

export type Outcome = { kind: "done" | "nothing" | "refused" | "error"; text: string } | null;
type Phase = "" | "busy" | "good" | "no";

const buzz = (pattern: number | number[]) => (navigator as { vibrate?: (p: number | number[]) => void }).vibrate?.(pattern);

/** Runs an action and moves a key through its phases: working, then done, or a shake when refused. */
export function useKey() {
  const [phase, setPhase] = useState<Phase>("");
  const [out, setOut] = useState<Outcome>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // An old timer never hides newer work.
  const calm = () => alive.current && setPhase((p) => (p === "busy" ? p : ""));
  async function go(action: () => Promise<ActionResult>, done = "Done.", then?: () => void) {
    setOut(null);
    setPhase("busy");
    let next: NonNullable<Outcome>;
    try {
      const r = await action();
      next =
        r.status === "done"
          ? { kind: "done", text: done }
          : r.status === "nothing-moved"
            ? { kind: "nothing", text: `${QUIET_REFUSAL}. Nobody else can see why.` }
            : { kind: "refused", text: r.reason };
    } catch (e) {
      next = { kind: "error", text: e instanceof Error ? e.message.replace(/^Test error: /, "") : "Something went wrong. Try again." };
    }
    if (alive.current) {
      setOut(next);
      setPhase(next.kind === "done" ? "good" : "no");
    }
    if (next.kind !== "done") buzz([12, 40, 12]);
    setTimeout(
      () => {
        if (next.kind === "done") then?.();
        calm();
      },
      then ? 620 : 1300,
    );
    return next;
  }
  function refuse(text: string) {
    setOut({ kind: "error", text });
    setPhase("no");
    setTimeout(calm, 500);
  }
  return { phase, out, setOut, go, refuse };
}

/** A plain "Done." is already on the key itself, so it is only read aloud here. */
export function Says({ out, busy }: { out: Outcome; busy?: boolean }) {
  const { preview } = useClient();
  const working = useVigil()?.working;
  const line = useRef<HTMLParagraphElement>(null);
  // A key pressed with Enter can sit below the fold: the line is brought into view as the work starts, and again
  // for a failure, which is longer than the line it replaces.
  const bad = !busy && !!out && out.kind !== "done" && out.kind !== "nothing";
  useEffect(() => {
    if ((busy || bad) && !preview) line.current?.scrollIntoView?.({ block: "nearest", behavior: calmMotion() ? "auto" : "smooth" });
  }, [busy, bad, preview]);
  return (
    <p ref={line} className={`says ${out && out.kind !== "done" && out.kind !== "nothing" ? "bad" : ""}`} role="status" data-outcome={busy ? "pending" : out?.kind}>
      {busy ? (preview ? "" : `${working ? STAGE_WAIT[working] : "Working"}… ${WAIT_NOTE}`) : out?.text === "Done." ? <span className="sr">Done.</span> : out?.text}
    </p>
  );
}

const Tick = () => (
  <svg className="tickmark" viewBox="0 0 20 20" aria-hidden="true">
    <path d="M4 10.5 8.3 15 16 5.5" />
  </svg>
);

/** What a key shows: its name, work under way, or that it worked. */
const Face = ({ phase, children }: { phase: Phase; children: React.ReactNode }) => (
  <>
    <span className="name">{children}</span>
    {phase === "busy" && (
      <span className="over">
        Working
        <i className="dots" />
      </span>
    )}
    {phase === "good" && (
      <span className="over pop">
        <Tick />
        Done
      </span>
    )}
  </>
);

export function Button({ children, icon, line, action, done, onDone, disabled }: {
  children: React.ReactNode;
  icon?: IconName;
  line?: boolean;
  action: () => Promise<ActionResult>;
  done?: string;
  onDone?: () => void;
  disabled?: boolean;
}) {
  const k = useKey();
  return (
    <div className="act">
      <button
        type="button"
        className={`btn ${line ? "line " : ""}${k.phase}`}
        disabled={disabled}
        aria-busy={k.phase === "busy"}
        onClick={() => k.phase !== "busy" && void k.go(action, done, onDone)}
      >
        <Face phase={k.phase}>
          {icon && <Icon n={icon} />}
          {children}
        </Face>
      </button>
      <Says out={onDone && k.out?.kind === "done" ? null : k.out} busy={k.phase === "busy"} />
    </div>
  );
}

export interface AmountProps {
  unit: "$" | "shares";
  button: string;
  action: (amount: bigint) => Promise<ActionResult>;
  hint?: React.ReactNode;
  /** The most that can be typed, offered as one press. Only ever passed while the numbers are open. */
  all?: string | null;
  start?: string;
  onDone?: () => void;
  done?: string;
  warn?: boolean;
  /** The line under the key saying what will follow. */
  after?: (amount: bigint) => string | false | null | undefined;
  say?: (shown: string) => string;
  /** After a quiet refusal: why that amount did not move, or how to find out. Worked out on this device. */
  why?: (amount: bigint) => string;
}

/** One big amount field with one key that says exactly what it will do. */
export function Amount({ unit, button, action, hint, all, start = "", onDone, done, warn, after, say, why }: AmountProps) {
  // `start` may move with the market; it stops counting once something is typed.
  const [own, setText] = useState<string | null>(null);
  const text = own ?? start;
  const k = useKey();
  const id = useId();
  const { preview } = useClient();
  const typed = parseAmount(text);
  // What was last sent: the reason for a quiet refusal is about that amount.
  const [asked, setAsked] = useState<bigint | null>(null);
  // A new amount brings back what will happen with it, in place of what happened to the last one.
  const enter = (next: string) => {
    if (why && k.out?.kind === "nothing") k.setOut(null);
    setText(next);
  };
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (k.phase === "busy") return;
    if (!typed) return k.refuse("Type an amount above zero, for example 10 or 2.5.");
    setAsked(typed);
    const r = await k.go(() => action(typed), done, onDone);
    if (r.kind === "done" && !onDone) setText("");
  }
  const next = typed ? after?.(typed) : null;
  const shown = typed ? `${unit === "$" ? "$" : ""}${formatUnits6(typed, 6)}` : "";
  return (
    <form className="amount" onSubmit={submit} noValidate>
      <label htmlFor={id}>How {unit === "$" ? "much" : "many"}?</label>
      <div className="field">
        {unit === "$" && <b aria-hidden="true">$</b>}
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          value={text}
          // A decimal comma ("2,5") becomes a point; anything like "1,600" is left for the check above to refuse.
          onChange={(e) => enter(e.target.value.replace(/^(\d+),(\d{0,2})$/, "$1.$2"))}
        />
        {unit !== "$" && <b>shares</b>}
        {all && (
          <button type="button" className="most" onClick={() => enter(all)}>
            Most: {unit === "$" ? "$" : ""}
            {Number(all).toLocaleString("en-US")}
          </button>
        )}
      </div>
      <button className={`btn wide ${k.phase}`} aria-busy={k.phase === "busy"}>
        <Face phase={k.phase}>{typed ? (say ? say(shown) : `${button} ${shown}`) : button}</Face>
      </button>
      {k.out || (k.phase === "busy" && !preview) ? (
        <>
          <Says out={k.out} busy={k.phase === "busy"} />
          {why && k.out?.kind === "nothing" && asked !== null && <p data-testid="why">{why(asked)}</p>}
        </>
      ) : next ? (
        <p className="next">
          <Icon n="go" />
          {next}
        </p>
      ) : (
        hint && <p className={warn ? "warn" : ""}>{hint}</p>
      )}
    </form>
  );
}

/** One choice at a time. */
export function Choose<T extends string | number>({ label, value, onChange, options, disabled }: {
  label: string;
  value: T | "";
  onChange: (next: T) => void;
  options: readonly (readonly [T, string, IconName?])[];
  disabled?: boolean;
}) {
  return (
    <div className="choose" role="group" aria-label={label}>
      {options.map(([k, name, icon]) => (
        <button type="button" key={k} aria-pressed={k === value} disabled={disabled} onClick={() => onChange(k)}>
          {icon && <Icon n={icon} />}
          {name}
        </button>
      ))}
    </div>
  );
}

export function ShowKey() {
  const state = useVigil();
  const reveal = useReveal();
  if (!state?.account || !(state.hasVault || state.isLender)) return null;
  const open = !!reveal.values;
  return (
    <div className="showbox">
      <button
        type="button"
        className={`btn show${open ? " line" : ""}`}
        aria-pressed={open}
        disabled={reveal.pending}
        onClick={open ? reveal.hide : reveal.reveal}
      >
        <Icon n={open ? "shut" : "eye"} />
        {reveal.pending ? "Opening…" : open ? "Hide my numbers" : "Show my numbers"}
      </button>
      {!open && state.account.id === "own" && <p className="small">Your wallet asks you to sign once. No money is sent.</p>}
      {reveal.error && (
        <p role="alert" className="says bad">
          {reveal.error}
        </p>
      )}
    </div>
  );
}

/** The top of a page, straight on the sky: what is true now, the numbers that matter, and one key. */
export function Hero({ title, lead, nums, children, big, keyed, market = true }: {
  title?: React.ReactNode;
  lead?: React.ReactNode;
  nums?: false | null | [label: string, tone: string, value: React.ReactNode][];
  children?: React.ReactNode;
  big?: boolean;
  keyed?: boolean;
  market?: boolean;
}) {
  return (
    <section className={`hero${big ? " big" : ""}`}>
      {market && <Market />}
      {title && <h1>{title}</h1>}
      {lead && <p className="lead">{lead}</p>}
      {(nums || keyed) && (
        <div className="now-row">
          {nums && (
            <dl className="nums">
              {nums.map(([label, tone, value]) => (
                <div key={label}>
                  <dt>
                    <i className={`t-${tone}`} />
                    {label}
                  </dt>
                  <dd className="num">{value}</dd>
                </div>
              ))}
            </dl>
          )}
          {keyed && <ShowKey />}
        </div>
      )}
      {children}
    </section>
  );
}

/** The public price and what the US market is doing. */
export function Market() {
  const state = useVigil();
  if (!state) return <p className="market">Reading the share price…</p>;
  const { open, inPreCloseWindow, strictTarget, priceCents, forcedSession, priceMultiplierBps } = state.market;
  const { priceProblem } = state.market;
  if (priceCents === 0n) return <p className="market">{priceProblem === "old" ? PRICE_OLD : "The share price has not been read yet."}</p>;
  const [icon, text]: [IconName, string] = !open
    ? ["moon", "US market closed, smaller loans"]
    : inPreCloseWindow
      ? ["clock", "US market closing soon, smaller loans"]
      : ["sun", "US market open"];
  const testing = priceMultiplierBps !== null || forcedSession;
  return (
    <p className="market">
      <Icon n={icon} />
      <b data-testid="price">Tesla {usd(Number(priceCents) / 100)}</b>
      <span data-testid="market-title">{text}</span>
      {strictTarget && <span>· Long break: the robot wants loans safer</span>}
      {priceProblem && <span>· {priceProblem === "old" ? PRICE_OLD : PRICE_UNSURE}</span>}
      {testing && <span className="chip">set for testing</span>}
    </p>
  );
}

export function Loading() {
  return (
    <p role="status" className="hero">
      Loading…
    </p>
  );
}
