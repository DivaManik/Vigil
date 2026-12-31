import { Hero, More, Tech } from "@/components/ui.tsx";
import { CLOSED_RISK } from "@/content/copy.ts";
import evidence from "@/data/mainnet.json";

type Status = "Not done yet" | "Partly done" | "Done";

// Checked against the files in the repository; a status changes only when the file behind it does.
// id, what it means in plain words, status, what exists.
const ROWS: [string, string, Status, string][] = [
  ["M-01", "Moving to the real network. The encryption service (Zama) is not live there yet", "Not done yet", "The deploy script targets testnet (chain 97) only. The mainnet dry run reads Venus and token addresses; it does not deploy the vault."],
  ["M-07", "Tests pass on a local copy and reach nearly every line of the contracts", "Done", "README.md records 931 tests passing at commit 2662736 on a local mock or in plaintext (1 skipped, 2 todo), with fuzzing and invariants, and 98.7% line coverage of the contracts in a local run."],
  ["M-08", "Automatic checks run in public on every change, and they passed", "Done", ".github/workflows/ci.yml runs tests, lint, coverage, Slither and a secret scan in github.com/DivaManik/Vigil. Run 52895978086 passed on 2026-12-31 at commit c3c7cbe."],
  ["M-09", "The code scan's open findings are each explained. There is no outside audit", "Done", "docs/slither.md: 36 High and Medium findings remain, each accepted with a reason."],
  ["M-13", "Runs on the test network are recorded, and the contracts' source is verified", "Done", "The vault in use was deployed to BSC testnet on 2026-12-29: 0xCA4B26ad908250B41BBE97e96d3ecaAFef58DA93. Its source and that of its ten companion contracts is verified on BscScan testnet and Sourcify. Its records are docs/evidence/testnet-d38-*.json; the run of 45 transactions in docs/evidence/testnet-run.json was on the earlier vault of 2026-12-27."],
  ["M-03", "Real price feed read on the real network, without money", "Done", `Block ${evidence.block}, TSLAB read at $${evidence.priceUsd.toFixed(2)}.`],
  ["M-02", "Address list for the real network", "Done", "contracts/config/bsc-mainnet.json. The Zama addresses in it are placeholders: Zama is not live on BNB mainnet."],
  ["M-04", "The price and token addresses checked on the network", "Done", `Part of the same run: ${evidence.checksPassed} of ${evidence.checksTotal} checks passed.`],
  ["M-05", "Test switches off outside the test network", "Done", "Without demo mode, price, session and seed switches revert (test/plain and test/vault/admin.test.ts, T-23). Nothing is deployed on mainnet."],
  ["M-06", "Guards against a missing, old or jumping price", "Done", "test/plain/VenusPriceSource.t.sol (T-15 to T-17), test/vault/positions.test.ts and tick.test.ts."],
  ["M-10", "Cost listed for each function", "Done", "docs/hcu-costs.md lists HCU and gas for each function of the vault. Those are local mock numbers; real testnet gas for the steps of one run, on the earlier vault, is in docs/evidence/testnet-run.json."],
  ["M-11", "Threat list written", "Done", "docs/threat-model.md, including the uncalibrated stale-price limit. docs/security-review.md is an internal review, not an audit."],
  ["M-12", "The admin can pause new loans and deposits, and take nothing", "Done", "Two-step ownership, a pause that stops only borrow and supply, no upgradeability and no changeable constant, so there is no timelock. Tested in test/vault/admin.test.ts."],
  ["M-14", "Plan for the real network", "Done", "docs/mainnet-plan.md and docs/runbook.md."],
  ["T-29", "Losses come out of the emergency fund first", "Done", "test/vault/tick.test.ts, on a local mock. A debt larger than the reserve stays owed."],
];

const GROUPS: [Status, string][] = [["Not done yet", "red"], ["Partly done", "yellow"], ["Done", "mint"]];

export function Ready() {
  const of = (status: Status) => ROWS.filter((r) => r[2] === status);
  const day = evidence.blockTime.slice(0, 10);
  return (
    <>
      <Hero market={false} title="Not ready for real money" lead="Vigil runs on a test network and has not been audited. This is our own list. Nobody outside has checked it." />
      <section className="sheet" aria-label="Where it stands">
        <div className="tally" role="img" aria-label={`${of("Done").length} done, ${of("Partly done").length} partly done, ${of("Not done yet").length} not done yet`}>
          {[...GROUPS].reverse().flatMap(([status, tone]) => of(status).map(([id]) => <i key={id} className={`t-${tone}`} />))}
        </div>
        {GROUPS.map(([status, tone], i) => (
          <More key={status} open={i === 0} title={<><i className={`dot t-${tone}`} />{status}<b className="sum">{of(status).length}</b></>}>
            <ul className="plain">{of(status).map(([id, plain]) => <li key={id}>{plain}</li>)}</ul>
          </More>
        ))}
        <More title={<>The robot&apos;s fee fund <span className="chip">demo seed</span></>}>
          <p>On the test network we put the fee money in ourselves (pretend test dollars). It was not earned from borrowers.</p>
          <Tech>
            <p>
              On testnet the keeper fund is a labelled demo seed of 100 mock cUSDC that we put in ourselves, at deployment. The planned fee is
              0.02 cUSDC per completed run, at most 5 per address and 50 in total a day. Once the fund is empty the robot keeps running, with a
              fee of 0. Nobody can decrypt the fund, so this site shows no balance for it. On mainnet the fund would fill only from the 5% share of
              interest.
            </p>
          </Tech>
        </More>
        <More title="Who runs the robot">
          <p>
            With real money, anyone would be able to run it, and at least two independent people or services should. On the test network we ran
            our own robot program for 24 hours; the button on the Test page sends one check from your own wallet.
          </p>
          <Tech>
            <p>
              The keeper ran on a small Linux server from 2026-12-29 17:10 to 2026-12-30 17:10 UTC without a restart, against the vault in use.
              Its daily gas limit held back ordinary checks for the last two hours (docs/evidence/testnet-keeper-run-d38.json). The mainnet plan
              is a permissionless keeper with at least two independent operators; whether the fee covers gas there is not calibrated.
            </p>
          </Tech>
        </More>
        <More title="A price gap while the market is closed">
          <p>{CLOSED_RISK}</p>
        </More>
        <More title="One limit we have not measured">
          <p>After 2 hours without change while the market is open, a price counts as possibly out of date. We have not checked yet that 2 hours is the right number.</p>
          <Tech>
            <p>
              That number is uncalibrated. Calibrating means measuring over several weeks how long the mainnet price normally stays unchanged in open
              sessions, then setting the limit comfortably above the longest normal gap. The flag is a heuristic and never proof that a price is fresh.
            </p>
          </Tech>
        </More>
      </section>
      <section className="sheet slim">
        <More title="For reviewers: the evidence">
          <p>&ldquo;Done&rdquo; means the file is in our repository, not that someone outside has audited it.</p>
          <Tech label="Show technical details">
            <p>
              <b>Mainnet dry run, {day}:</b> BSC mainnet block {evidence.block}, TSLAB from Venus&apos;s oracle ${evidence.priceUsd.toFixed(2)},{" "}
              {evidence.checksPassed}/{evidence.checksTotal} checks passed. Read-only: no transaction was sent.{" "}
              <a href="/evidence/mainnet-dryrun.json">Open the evidence file</a>
            </p>
            <p>
              That run had the US market closed. A second run during market hours on 28 December 2026 passed its 32 price and contract checks: block
              142007612, TSLAB at $384.82. Its 3 session checks were skipped, because the NYSE page no longer lists 2026. Each run checks one
              moment. <a href="/evidence/mainnet-dryrun-open-market.json">Open the market-hours evidence file</a>
            </p>
            <p>
              <b>Feasibility gates:</b> the cost tables in that report come from a local mock. Since then, live checks and one run of the deployed
              vault have measured real gas on testnet: one tick used 10.3 million gas. The chain does not report the FHE cost used.{" "}
              <a href="/evidence/gates.md">Open the gate report (docs/gates.md)</a>
            </p>
            <dl className="evidence">
              {ROWS.map(([id, plain, status, detail]) => (
                <div key={id}>
                  <dt>{id} · {status} · {plain}</dt>
                  <dd>{detail}</dd>
                </div>
              ))}
            </dl>
          </Tech>
        </More>
      </section>
    </>
  );
}
