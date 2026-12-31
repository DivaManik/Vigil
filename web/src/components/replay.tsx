"use client";
import { useState } from "react";
import { Choose, Hero, More, Tech, usd } from "@/components/ui.tsx";
import sim from "@/data/simulation.json";

type Run = (typeof sim.featured)[number];

const TABS: [string, string][] = [["crash-2022", "2022 crash"], ["run-up-and-crash", "Run-up, then crash"], ["crash-and-recovery", "Crash, then recovery"]];
const rally = sim.scenarios.find((s) => s.id === "rally-2023" && s.startLtvPct === 30)!;

/** One line per featured period, with every number taken from the results file. */
const CAPTIONS: Record<string, (run: Run) => string> = {
  "crash-2022": (r) => `Both lost most of their value. Vigil kept ${r.vigil.finalEquityPct}% against ${r.typicalLoan.finalEquityPct}% because it paid no penalty. There was no gain to save.`,
  "run-up-and-crash": (r) =>
    `Saving gain on the way up helped (${r.vigil.finalEquityPct}% left against ${r.typicalLoan.finalEquityPct}%). But in a rally alone, such as 2023, the same habit leaves Vigil behind (${rally.vigil.finalEquityPct}% against ${rally.typicalLoan.finalEquityPct}%), because it sells shares while the price is rising.`,
  "crash-and-recovery": (r) =>
    `Vigil did worse: it sold ${r.vigil.sharesSoldToRepay.toFixed(1)} shares on the way down, while the other loan was never force-sold and kept all its shares for the recovery.`,
};

const month = (date: string) => new Date(date).toLocaleDateString("en-GB", { month: "short", year: "numeric" });

function Chart({ run }: { run: Run }) {
  const W = 1000, H = 380, s = run.series;
  const top = Math.max(...s.flatMap((p) => [p.vigil, p.typical])) * 1.06;
  const x = (i: number) => (i / (s.length - 1)) * W, y = (v: number) => H - (v / top) * H;
  const path = (k: "vigil" | "typical") => s.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p[k]).toFixed(1)}`).join("");
  const end = s.at(-1)!;
  const gap = [5000, 10000, 20000, 50000].find((g) => top / g < 4.2) ?? 50000;
  const ticks = Array.from({ length: Math.floor(top / gap) + 1 }, (_, i) => i * gap);
  const dates = [0, Math.floor(s.length / 2), s.length - 1];
  // The two end labels are pushed apart when the lines finish close together.
  let a = (y(end.vigil) / H) * 100, b = (y(end.typical) / H) * 100;
  if (Math.abs(a - b) < 17) {
    const middle = Math.min(90, (a + b) / 2), d = a <= b ? -8.5 : 8.5;
    a = middle + d;
    b = middle - d;
  }
  return (
    <figure className="chart" aria-label={`Money left over time. Vigil ended at ${usd(end.vigil)}, the ordinary loan at ${usd(end.typical)}.`}>
      <div className="plot">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
          <path d={`${path("vigil")}L${W} ${H}L0 ${H}Z`} className="fill" />
          {ticks.map((t) => <line key={t} x1="0" x2={W} y1={y(t)} y2={y(t)} />)}
          <path d={path("typical")} className="t" />
          <path d={path("vigil")} className="v" />
        </svg>
        {ticks.map((t) => <span key={t} className="tick" style={{ top: `${(y(t) / H) * 100}%` }}>{usd(t)}</span>)}
        <p className="end v" style={{ top: `${a}%` }}><b>{usd(end.vigil)}</b> Vigil</p>
        <p className="end t" style={{ top: `${b}%` }}><b>{usd(end.typical)}</b> Ordinary loan</p>
      </div>
      <div className="dates">{dates.map((i) => <span key={i}>{month(s[i]!.date)}</span>)}</div>
    </figure>
  );
}

export function Replay() {
  const [id, setId] = useState("crash-2022");
  const r = sim.featured.find((f) => f.id === id)!;
  const t = r.typicalLoan, g = r.vigil, d = g.finalEquityUsd - t.finalEquityUsd;
  const gaps = sim.scenarios.map((x) => ({ key: x.id + x.startLtvPct, name: x.name, ltv: x.startLtvPct, gap: x.vigil.finalEquityUsd - x.typicalLoan.finalEquityUsd }));
  const far = Math.max(...gaps.map((x) => Math.abs(x.gap)));
  const lost = gaps.filter((x) => x.gap < 0).length;
  const loan = sim.terms.typicalLoan;
  const rows: [string, string, string | number][] = [
    [`Money left of ${usd(r.startEquityUsd)}`, usd(g.finalEquityUsd), usd(t.finalEquityUsd)],
    [`Shares left of ${sim.terms.common.sharesAtStart}`, g.sharesLeft.toFixed(1), t.sharesLeft.toFixed(1)],
    ["Forced sales", "None", t.liquidations || "None"],
    ["Penalty paid", usd(g.penaltyUsd), usd(t.penaltyUsd)],
  ];
  return (
    <>
      <Hero market={false} title={`Vigil ended ${usd(Math.abs(d))} ${d >= 0 ? "ahead" : "behind"}`} lead={`Real daily Tesla prices, ${sim.terms.common.sharesAtStart} shares: once with Vigil, once with an ordinary loan that force-sells.`} />
      <section className="sheet" aria-label="One period">
        <Choose label="Period" value={id} onChange={setId} options={TABS} />
        <h2 className="period">{r.name}</h2>
        <p className="small">Share price ${r.startPriceUsd} → ${r.endPriceUsd}, borrowed {r.startLtvPct}% of what the shares were worth.</p>
        <Chart run={r} />
        <table className="sees">
          <thead><tr><th><span className="sr">Result</span></th><th>Vigil</th><th>Ordinary loan</th></tr></thead>
          <tbody>{rows.map(([label, a, b]) => <tr key={label}><th scope="row">{label}</th><td>{a}</td><td>{b}</td></tr>)}</tbody>
        </table>
        <p data-testid="caption">{CAPTIONS[r.id]!(r)}</p>
        <p className="quiet">A calculation of the rules, not of the program that runs on the blockchain, and not a promise. Prices: {sim.priceData.source}, {sim.priceData.license}. Fees and taxes are left out.</p>
      </section>
      <section className="sheet" aria-label="Every period">
        <h2>It does not always win</h2>
        <p className="quiet">Vigil ended behind in {lost} of {gaps.length} replays. It does not protect you from a falling price. It avoids the penalty and the forced sale, and falls behind in rallies and quick recoveries, because it has already sold some shares.</p>
        <More title={`See all ${gaps.length} replays`}>
          <p>The periods were chosen before we looked at any result.</p>
          <table className="all">
            <thead><tr><th>Period</th><th>Borrowed</th><th><span className="sr">Difference, drawn</span></th><th>Vigil against ordinary</th></tr></thead>
            <tbody>
              {gaps.map((x) => (
                <tr key={x.key}>
                  <th scope="row">{x.name}</th>
                  <td>{x.ltv}%</td>
                  <td className="diff"><i className={x.gap >= 0 ? "t-blue" : "t-red"} style={{ width: `${(Math.abs(x.gap) / far) * 50}%` }} /></td>
                  <td>{x.gap > 0 ? "+" : ""}{usd(x.gap)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </More>
        <More title="Rules used and price source">
          <p>One simple loan of each kind. Past prices do not tell the future. {sim.disclaimer}</p>
          <Tech>
            <ul className="plain">
              <li>
                Ordinary loan: up to {loan.maxBorrowPct}% of value, force-sold above {loan.liquidationThresholdPct}%, {loan.penaltyPct}% penalty,{" "}
                {loan.closeFactorPct}% of the debt closed each time. {loan.borrower}
              </li>
              <li>
                Vigil: {sim.terms.vigil.rules} Both pay {sim.terms.common.borrowAprPct}% a year; savings earn {sim.terms.vigil.savingsAprPct}%; shares sell{" "}
                {sim.terms.vigil.marketMakerSpreadPct}% below the price.
              </li>
              <li>Value left = {sim.terms.common.equity}</li>
              {sim.limits.map((limit) => <li key={limit}>{limit}</li>)}
              <li>
                Prices: <a href={sim.priceData.sourceUrl}>{sim.priceData.source}</a>, retrieved {sim.priceData.retrieved}. {sim.priceData.changes} Not checked
                against an exchange. <a href={sim.priceData.licenseUrl}>{sim.priceData.license}</a>
              </li>
            </ul>
          </Tech>
        </More>
      </section>
    </>
  );
}
