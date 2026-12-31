"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useTryAsGuest } from "@/components/frame.tsx";
import { DID, LOOK } from "@/components/history.tsx";
import { Line, lines, realPrice, type Scene, scene } from "@/components/price-line.tsx";
import { Button, calmMotion, Choose, count, Hero, Icon, money, More, type Outcome, Says, Secret, usd, useKey } from "@/components/ui.tsx";
import { KEEPER_SIGNING, KEEPER_STEPS, PRICE_SOURCE_NOTE, SHARED_PRICE_NOTE } from "@/content/copy.ts";
import { sky } from "@/lib/sky.js";
import { useClient, usePreviewControls, useReveal, useVigil } from "@/lib/vigil/context.tsx";
import type { ActionResult, ForcedSession, VaultView } from "@/lib/vigil/types";
import { countdown } from "@/lib/vigil/units.ts";

/** Test changes as parts of the real price, in basis points. */
const CHANGES = [[5000, "−50%"], [7000, "−30%"], [8500, "−15%"], [10000, "Real price"], [12500, "+25%"]] as const;
const SESSIONS = [["open", "Open"], ["closing-soon-daily", "Closing soon"], ["closing-soon-long", "Before a weekend"], ["closed", "Closed"]] as const;
const TELLS: Record<Scene, string> = {
  rise: "The robot saves part of the gain for you.",
  safe: "All safe. The robot has nothing to do.",
  fall: "The robot pays part of your loan from your savings.",
  crash: "Emergency. The robot sells what is needed, with no penalty.",
  night: "The market is closed, so the robot can only use your savings.",
};

export function Demo() {
  const client = useClient();
  const state = useVigil();
  const controls = usePreviewControls();
  const values = useReveal().values;
  const start = useTryAsGuest();
  const [drag, setDrag] = useState<number | null>(null);
  const [out, setOut] = useState<Outcome>(null);
  const [changing, setChanging] = useState(false);
  const [checked, setChecked] = useState<{ before: VaultView | null; done: boolean } | null>(null);
  const check = useKey();
  const seen = useRef<HTMLDivElement>(null);

  const market = state?.market;
  const read = !!market && market.priceCents > 0n;
  const real = realPrice(market);
  const price = drag ?? (read ? Number(market.priceCents) / 100 : real);
  const vault = values?.vault ?? null;
  const look = scene(price, market?.open ?? true, lines(vault, !!market?.strictTarget), real);
  const ready = !!state?.hasVault;
  const account = !!state?.account;
  const k = state?.keeper ?? null;
  const busy = check.phase === "busy" || !!k?.running;
  const halted = !!k && !busy && k.done < k.total;

  // The report is read with the same Show as everything else. It may lag the check by one read.
  const last = state?.tickTimes.at(-1);
  const fresh = !!values?.history[0] && values.history[0].at === last;
  const code = fresh ? values!.history[0]!.code : null;
  const done = !!checked?.done;

  useEffect(() => {
    if (read) sky(look, (price * 400) / real);
  }, [look, price, real, read]);
  useEffect(() => {
    if (done) seen.current?.scrollIntoView?.({ block: "nearest", behavior: calmMotion() ? "auto" : "smooth" });
  }, [done]);

  /** A change of price or hours: one transaction, with its outcome said under the switches. */
  async function change(action: () => Promise<ActionResult>, success?: string) {
    setChecked(null);
    setChanging(true);
    setOut(null);
    try {
      const r = await action();
      setOut(r.status === "refused" ? { kind: "refused", text: r.reason } : success ? { kind: "done", text: success } : null);
    } catch (e) {
      setOut({ kind: "error", text: e instanceof Error ? e.message.replace(/^Test error: /, "") : "Something went wrong. Try again." });
    }
    setChanging(false);
  }
  const setPrice = async (p: number) => {
    setDrag(p);
    await change(() => client.setPriceMultiplier(Math.min(15_000, Math.max(5_000, Math.round((p / real) * 10_000)))));
    setDrag(null);
  };
  function run(action: () => Promise<ActionResult>) {
    // A check that is being continued keeps what was on the page before it began.
    const before = halted && checked ? checked.before : vault;
    setChecked({ before, done: false });
    setOut(null);
    void check.go(action, "The robot checked your vault.").then((r) => {
      setChecked(r.kind === "done" ? { before, done: true } : { before, done: false });
    });
  }

  const lead = !ready
    ? null
    : done
      ? code === null
        ? "The robot has just checked your loan."
        : code === 0
          ? "The robot checked your loan and changed nothing."
          : "The robot has just checked your loan. What it did is below."
      : values
        ? look === "fall" && vault && vault.savings === 0n
          ? "You have no safety savings, so the robot may sell a few shares."
          : TELLS[look]
        : "Move the price, then send the robot to check your loan.";

  const row = (label: string, tone: string, f: (v: bigint) => string, key: "debt" | "savings" | "stock") => (
    <div key={label}>
      <dt>
        <i className={`t-${tone}`} />
        {label}
      </dt>
      <dd>
        <Secret>
          {() => {
            if (!vault) return null;
            // Until the numbers from after the check are read, the old ones are not shown as its result.
            if (!fresh) return "…";
            const was = checked?.before?.[key];
            return was === undefined || f(was) === f(vault[key]) ? f(vault[key]) : (
              <>
                <s>{f(was)}</s> {f(vault[key])}
              </>
            );
          }}
        </Secret>
      </dd>
    </div>
  );

  return (
    <>
      <Hero
        keyed
        title={
          <>
            What if Tesla is at <span className="live-price" aria-live="polite">{usd(price)}</span>?
          </>
        }
        lead={lead}
      />
      <p className="note" data-testid="shared-price">
        <Icon n="bang" />
        {client.preview ? `This practice preview stays in this tab. On the test network, a price change counts for every visitor and ends after 1 hour.` : `${PRICE_SOURCE_NOTE} ${SHARED_PRICE_NOTE}`}
      </p>
      {state && !ready && !state.problem && (
        <div className="note">
          <span>
            Set up a loan on the <Link href="/app">Borrow page</Link> first, so the robot has something to guard.
            {!account && " Changing the price also needs a wallet."}
          </span>
          {!account && <Button action={start}>Try as guest</Button>}
        </div>
      )}
      <section className="sheet" aria-label="Test the price">
        <Line price={price} onDrag={(p) => { setDrag(p); setChecked(null); }} onDrop={setPrice} disabled={!account || changing} />
        <div className="two hours part">
          <div>
            <h3>Change the price by</h3>
            <Choose
              label="Test price"
              value={drag === null ? (market?.priceMultiplierBps ?? 10_000) : Math.round((drag / real) * 10_000)}
              onChange={(bps: number) => setPrice((real * bps) / 10_000)}
              options={CHANGES}
              disabled={!account || changing}
            />
          </div>
          <div>
            <h3>US stock market</h3>
            <Choose
              label="US stock market"
              value={market?.forcedSession ?? (market?.open && !market.inPreCloseWindow ? "open" : "")}
              onChange={(s: ForcedSession) => change(() => client.forceSession(s))}
              options={SESSIONS}
              disabled={!account || changing}
            />
          </div>
        </div>
        {changing && !client.preview && <Says out={null} busy />}
        <Says out={out} />
        <div className="send">
          <div className="row">
            {halted ? (
              <button type="button" className="btn" onClick={() => run(() => client.continueKeeper())}>Continue the check</button>
            ) : (
              <button type="button" className={`btn ${busy ? "busy" : check.phase}`} disabled={!account} aria-busy={busy} onClick={() => !busy && run(() => client.runKeeper())}>
                <span className="name">Check my loan now</span>
                {busy && (
                  <span className="over">
                    Checking
                    <i className="dots" />
                  </span>
                )}
              </button>
            )}
            {market?.demoEndsAt && (
              <button type="button" className="btn line" disabled={busy || changing || !account} onClick={() => change(() => client.endScenario(), "Normal price and market hours are back.")}>
                Back to normal
              </button>
            )}
          </div>
          <Says out={check.out?.kind === "done" ? null : check.out} />
          {(busy || halted) && k ? (
            <div className="five" role="status">
              <div className="walk" aria-hidden="true">
                {KEEPER_STEPS.map((s, i) => (
                  <i key={s.phase} className={i < k.done ? "on" : i === k.done ? (halted ? "halt" : "at") : ""} />
                ))}
              </div>
              <p>
                {halted ? "Stopped before step" : "Step"} {Math.min(k.done + 1, KEEPER_STEPS.length)} of {KEEPER_STEPS.length}:{" "}
                {KEEPER_STEPS[Math.min(k.done, KEEPER_STEPS.length - 1)]!.label}
              </p>
            </div>
          ) : (
            !done && (
              <p className="quiet">
                It checks your loan in {KEEPER_STEPS.length} short steps and does only what its rules say.{" "}
                {client.preview ? "Here it runs in this tab." : `This button sends the check from your own wallet. ${KEEPER_SIGNING}`}
              </p>
            )
          )}
          <p className="small" data-testid="demo-countdown">
            {market?.demoEndsAt ? `Your test change ends in ${countdown(market.demoEndsAt - state!.now)}.` : "Nothing is changed right now."}
          </p>
        </div>
        {done && (
          <div className="outcome enter" role="status" ref={seen}>
            <i className={code === null ? "sign" : `sign t-${LOOK[code]![0]}`}>
              <Icon n={code === null ? "privacy" : LOOK[code]![1]} />
            </i>
            <div>
              <h2>{!ready ? "The robot made its check" : code === null ? "The robot checked your loan" : DID[code]![0]}</h2>
              <p>
                {!ready ? (
                  "You have no vault, so there was no loan of yours to guard. The interest on the pool is now up to date."
                ) : (
                  <>
                    {code === null ? (values ? "Opening what it did…" : "What it did is private. Show your numbers to read it.") : DID[code]![1]}{" "}
                    <Link href="/history">See History</Link>.
                  </>
                )}
              </p>
            </div>
            {ready && <dl className="nums">
              {row("You owe", "red", money, "debt")}
              {row("Safety savings", "yellow", money, "savings")}
              {row("Shares locked", "blue", count, "stock")}
            </dl>}
          </div>
        )}
      </section>
      {controls && (
        <section className="sheet slim" aria-label="Preview-only tools">
          <More title="More practice switches">
            <p>These exist only in the practice version, to reach rare situations.</p>
            <div className="checks">
              <label><input type="checkbox" checked={!!state?.paused} onChange={(e) => controls.setPaused(e.target.checked)} /> New loans and deposits are paused</label>
              <label><input type="checkbox" checked={!!state?.yieldPaused} onChange={(e) => controls.setYieldPaused(e.target.checked)} /> Savings interest is paused</label>
              <label><input type="checkbox" checked={!!state?.faucetEmpty} onChange={(e) => controls.setFaucetEmpty(e.target.checked)} /> Free test money has run out</label>
            </div>
            <div className="row">
              <button type="button" className="btn line" onClick={() => controls.interruptKeeperAfter(2)}>Stop the next check halfway</button>
              <button type="button" className="btn line" onClick={() => controls.failNextAction()}>Fail the next action</button>
              <button type="button" className="btn line" onClick={() => controls.advanceClock(30 * 86_400)}>Skip 30 days</button>
              <button type="button" className="btn line" onClick={() => controls.advanceClock(3600)}>Skip 1 hour</button>
              <button type="button" className="btn line" onClick={() => controls.reset()}>Reset preview</button>
            </div>
          </More>
        </section>
      )}
    </>
  );
}
