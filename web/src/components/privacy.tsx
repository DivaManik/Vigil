"use client";
import { useState } from "react";
import { Hero, Mask, money, count, More, Secret, Tech, usd, useKey } from "@/components/ui.tsx";
import { NOT_EXPLORED, POOL_CLAIM, STRANGER_DENIED } from "@/content/copy.ts";
import { DEPLOYED } from "@/lib/chain/deployment.ts";
import { useClient, useReveal, useVigil } from "@/lib/vigil/context.tsx";

const CAUTION = ["Balanced", "Careful", "Very careful"];

/** A brand-new wallet asks to read the debt. The network answers, not this page. */
function useStranger() {
  const client = useClient();
  const k = useKey();
  const [tried, setTried] = useState(0);
  const ask = () =>
    k.go(async () => {
      const { denied, message } = await client.readDebtAsStranger();
      if (denied) setTried((n) => n + 1);
      return { status: "refused", reason: client.preview && denied ? STRANGER_DENIED : message };
    });
  return { ask, tried, busy: k.phase === "busy", answer: k.out?.text };
}

function StrangerKey({ stranger }: { stranger: ReturnType<typeof useStranger> }) {
  const client = useClient();
  return (
    <div className="send">
      <button type="button" className="btn" disabled={stranger.busy} onClick={stranger.ask}>
        {stranger.busy ? "Asking…" : "Let a stranger try to read my loan"}
      </button>
      <p className="says" role="status">{stranger.answer}</p>
      <p className="small">
        {client.preview
          ? "In this practice preview the refusal is simulated. On the blockchain, the encryption system (Zama) enforces it."
          : "A brand-new wallet, made only for this test, really asks to read the amount. The encryption system (Zama) decides."}
      </p>
    </div>
  );
}

export function Stranger() {
  return <StrangerKey stranger={useStranger()} />;
}

const GROUPS: [string, string[]][] = [
  ["What only you can see", ["Your locked shares, your loan and your savings", "The prices where your robot steps in, and the price it measures gains from", "Your robot's settings, how safe your loan is, and what the robot did", "How much you lent to the pool"]],
  ["What nobody can see", ["The totals in the pool. " + POOL_CLAIM, "The emergency fund and the robot's fee fund. Not even the site's admin can open them"]],
  ["What everyone can see", ["That your address has a vault or lends", "When the robot checked it, and its flat fee", "The share price, market hours, how fast savings grow and all the rules"]],
];
const LEAKS: [string, string][] = [
  ["The interest level", "Opening an empty vault is enough to read it. It shows roughly how much of the pool is lent out: up to half, half to 80%, or more. Guessing the exact totals would take many visible, paid transactions."],
  ["What you make private", "Turning shares or test dollars private, or back, is an ordinary transfer. Everyone sees that number."],
  ["Unused money in the pool", "A lender who gets back less than they asked for learns how much was free at that moment. So can a borrower with enough shares."],
  ["The robot's fee fund", "Someone running the robot who was owed a fee and got none learns that the fund is nearly empty."],
  ["Zama's encryption service", "It passes on your requests to hide and open numbers, so it can see which address asks for which hidden number, and when. By its design it does not see the number; we have not checked that."],
];

export function Privacy() {
  const state = useVigil();
  const v = useReveal().values?.vault ?? null;
  const stranger = useStranger();
  const last = state?.tickTimes.at(-1);
  const price = state && state.market.priceCents > 0n ? usd(Number(state.market.priceCents) / 100) : "Not read yet";
  const rows: [string, () => React.ReactNode][] = [
    ["What you owe", () => v && money(v.debt)],
    ["Shares locked", () => v && count(v.stock)],
    ["Safety savings", () => v && money(v.savings)],
    ["Robot settings", () => v && CAUTION[v.choices.caution]],
  ];
  const open: [string, string][] = [
    ["Last robot check", last ? new Date(last).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "None yet"],
    ["Share price", price],
  ];
  return (
    <>
      <Hero keyed title="Only you can see your numbers" lead="That you use Vigil, and when, is public. Your amounts are not." />
      <section className="sheet" aria-label="You against a stranger">
        <table className="sees">
          <thead>
            <tr><th><span className="sr">Number</span></th><th>You</th><th>A stranger</th></tr>
          </thead>
          <tbody>
            {rows.map(([label, value], i) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                <td><Secret i={i}>{value}</Secret></td>
                <td><span key={stranger.tried} className={stranger.tried ? "shake" : ""}><Mask /></span></td>
              </tr>
            ))}
            {open.map(([label, value]) => (
              <tr key={label}><th scope="row">{label}</th><td>{value}</td><td>{value}</td></tr>
            ))}
          </tbody>
        </table>
        {!state ? <p className="quiet">Reading the network…</p> : state.hasVault ? <StrangerKey stranger={stranger} /> : <p className="quiet">Open a vault on the Borrow page to let a stranger try to read it.</p>}
        <p className="small">
          {DEPLOYED ? "This explains the design. " : "This explains the design. It is not on the blockchain yet. "}
          {NOT_EXPLORED}
        </p>
      </section>
      <section className="sheet slim">
        {GROUPS.map(([title, list]) => (
          <More key={title} title={title}>
            <ul className="plain">{list.map((x) => <li key={x}>{x}</li>)}</ul>
          </More>
        ))}
        <More title="What others can still work out">
          <dl className="leaks">
            {LEAKS.map(([title, text]) => (
              <div key={title}><dt>{title}</dt><dd>{text}</dd></div>
            ))}
          </dl>
          <Tech>
            <p>
              Private values are encrypted with Zama&apos;s FHE, which lets a contract calculate on numbers it cannot read. The vault
              stores references (handles) to the encrypted numbers, and an access list on chain says who may decrypt each one.
              Making private and turning back are wrapping and unwrapping of TSLAB to cTSLAB.
            </p>
          </Tech>
        </More>
      </section>
    </>
  );
}
