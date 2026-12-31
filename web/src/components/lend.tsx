"use client";
import { useState } from "react";
import { useTryAsGuest } from "@/components/frame.tsx";
import { Amount, Button, Choose, Hero, money, More, Roll, Secret, Tech } from "@/components/ui.tsx";
import {
  BORROW_APR_BPS, INTEREST_SPLIT, KEEPER_LEAK, LENDER_APR_BPS, LENDER_APR_PAUSED_BPS, LOW_TIER_NOTE, MOCK_SAVINGS,
  POOL_CASH_LEAK, POOL_CLAIM, POOL_LEAK, PRETEND_NOTE, RATE_IN_FORCE, RATE_UNREAD,
} from "@/content/copy.ts";
import { useClient, useReveal, useVigil } from "@/lib/vigil/context.tsx";
import { formatUnits6, percent } from "@/lib/vigil/units.ts";
import { UseMyWallet } from "@/lib/wallet.tsx";

const LEVELS = ["Up to half lent out", "Half to 80% lent out", "More than 80% lent out"];
const whole = (b: bigint) => (b > 0n ? String(Math.floor(Number(b) / 1e4) / 100) : null);

export function Lend() {
  const client = useClient();
  const state = useVigil();
  const values = useReveal().values;
  const start = useTryAsGuest();
  const [verb, setVerb] = useState<"in" | "out">("in");
  const account = !!state?.account;
  const b = values?.balances ?? null;
  const paused = !!state?.yieldPaused;
  // The level in use is encrypted, so it is marked only while the numbers are open.
  const level = b?.borrowAprBps == null ? -1 : BORROW_APR_BPS.indexOf(b.borrowAprBps as (typeof BORROW_APR_BPS)[number]);
  const earn = paused ? LENDER_APR_PAUSED_BPS : LENDER_APR_BPS;
  const other = paused ? LENDER_APR_BPS : LENDER_APR_PAUSED_BPS;
  const mine = b && (paused ? b.lenderAprPausedBps : b.lenderAprBps);
  const rate = (bps: number | null, inForce = false) => (bps === null ? RATE_UNREAD : `${percent(bps)} a year${inForce ? `, ${RATE_IN_FORCE}` : ""}`);

  return (
    <>
      <Hero
        keyed
        title={b && state?.isLender && mine != null ? `You earn ${percent(mine)} a year` : "Lend and earn interest"}
        lead="Your test dollars go into one shared pool. Borrowers pay interest on it."
        nums={account && [
          ["Your money in the pool", "yellow", <Secret key="s" testid="supplied">{() => b && <Roll value={b.supplied} f={money} />}</Secret>],
          ["In your wallet", "blue", <Secret key="d" i={1} testid="dollars">{() => b && <Roll value={b.dollars} f={money} />}</Secret>],
        ]}
      >
        {state && !account && (
          <div className="row">
            <Button action={start}>Try as guest</Button>
            <UseMyWallet />
          </div>
        )}
      </Hero>
      <section className="sheet" aria-label="Lend and take back">
        <div className={account ? "two even" : ""}>
          {account && (
            <div>
              {!state!.isLender && <p className="quiet first">You have not lent anything yet. Anyone can, without asking permission.</p>}
              <Choose label="What do you want to do" value={verb} onChange={setVerb} options={[["in", "Put in", "borrow"], ["out", "Take back", "repay"]]} />
              {verb === "in" ? (
                <Amount key="in" unit="$" button="Put in" action={(a) => client.supply(a)} all={b && whole(b.dollars)} after={(a) => b && `You will have ${money(b.supplied + a)} in the pool.`} hint="It starts to earn right away." />
              ) : (
                <Amount key="out" unit="$" button="Take back" action={(a) => client.withdrawSupply(a)} all={b && whole(b.supplied)} after={(a) => b && `You will have $${formatUnits6(b.supplied > a ? b.supplied - a : 0n)} in the pool.`} hint="If most of the pool is lent out, you get part now. The rest stays yours." />
              )}
              <Button line action={() => client.takeTestDollars()} done="1,000 test dollars are in your wallet.">Get 1,000 free test dollars</Button>
            </div>
          )}
          <div>
            <h2>The more is lent out, the more you earn</h2>
            <ul className="levels">
              {LEVELS.map((name, i) => (
                <li key={name} className={level === i ? "here" : ""} style={{ "--f": `${(earn[i]! / LENDER_APR_BPS[2]) * 100}%` } as React.CSSProperties}>
                  <p>
                    {name}
                    {level === i && <em>Now</em>}
                    <small>Borrowers pay {percent(BORROW_APR_BPS[i]!)}</small>
                  </p>
                  <b>{percent(earn[i]!)}</b>
                  <i />
                </li>
              ))}
            </ul>
            <p className="small">
              {paused ? "Normally lenders earn " : "If savings interest is paused, lenders earn "}
              {other.map(percent).join(", ")} instead.
            </p>
            {level < 0 && (
              <p className="quiet">These rules are public. {b ? `The level in use now is not shown: the pool was used since your last action.` : "The level in use is encrypted, so only you can open it."}</p>
            )}
            {!paused && <p className="small">{LOW_TIER_NOTE}</p>}
            <p className="small">{PRETEND_NOTE}</p>
          </div>
        </div>
      </section>
      <section className="sheet slim">
        {account && (
          <More title="My interest rates">
            <dl className="rows">
              <div><dt>You earn</dt><dd><Secret testid="lender-rate">{() => b && rate(b.lenderAprBps, !paused)}</Secret></dd></div>
              <div><dt>You earn if savings interest is paused</dt><dd><Secret testid="lender-rate-paused">{() => b && rate(b.lenderAprPausedBps, paused)}</Secret></dd></div>
              <div><dt>Borrowers pay now</dt><dd><Secret testid="borrow-rate">{() => b && rate(b.borrowAprBps)}</Secret></dd></div>
            </dl>
          </More>
        )}
        <More title="Where the interest goes">
          <dl className="rows">
            <div><dt>Lenders</dt><dd>85%</dd></div>
            <div><dt>Emergency fund</dt><dd>10%</dd></div>
            <div><dt>Robot</dt><dd>5%</dd></div>
          </dl>
          <p>{INTEREST_SPLIT} If a borrower&apos;s shares cannot cover a loss, the emergency fund pays first, before any lender.</p>
          <p>Unused pool money earns in the same pretend savings account as safety savings. {MOCK_SAVINGS}</p>
        </More>
        <More title="What others can see about the pool">
          <p><b>{POOL_CLAIM}</b></p>
          <p>{POOL_LEAK}</p>
          <Tech>
            <p>{POOL_CASH_LEAK}</p>
            <p>{KEEPER_LEAK}</p>
          </Tech>
        </More>
      </section>
    </>
  );
}
