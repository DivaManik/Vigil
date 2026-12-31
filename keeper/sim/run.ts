// What the cheaper rule and the present one do and cost, on a model of the vault (world.ts).
//   node sim/run.ts          14 days, every price scenario, 3, 10 and 30 vaults
//   node sim/run.ts budget   from deployment (2 January 2027) to 23 January 12:00 UTC, before and after
//   node sim/run.ts today    a day like 29 December 2026 (today.ts), before and after
//   node sim/run.ts savings  the same period, each rule on top of the safe price left out in turn
import type { Saving } from '../src/safe.ts';
import { today } from './today.ts';
import { simulate, tbnb, type Options, type Result, type Scenario } from './world.ts';

const scenarios: Scenario[] = ['calm', 'falling', 'crashing', 'rising', 'long-close', 'switches'];
const money = (r: Result) => tbnb(r.gas).toFixed(3).padStart(7);

const SAVINGS: Saving[] = ['switches', 'closed', 'follow-ups'];
const cases: [string, Partial<Options>][] = [
  ['quiet: owners borrow once, calm', { scenario: 'calm', owners: false }],
  ['busy: about an action a day each, calm', { scenario: 'calm' }],
  ['busy, price falls 40%', { scenario: 'falling' }],
  ['busy, test switches 3 times a day', { scenario: 'switches' }],
];
const span = (v: number[]) => `${Math.min(...v).toFixed(2)}-${Math.max(...v).toFixed(2)}`;

/** Three seeds of one case: what it needs with no cap, what it spends and misses under 0.03 a day. */
async function budget(vaults: number, o: Partial<Options>, without: Saving[]) {
  const need: number[] = [];
  const capped: number[] = [];
  let missed = 0;
  let uncappedMisses = 0;
  for (const seed of [1, 2, 3]) {
    const base = { scenario: 'calm' as Scenario, vaults, days: 21.5, seed, schedule: 'safe' as const, without, ...o };
    const free = await simulate(base);
    need.push(tbnb(free.gas));
    uncappedMisses += free.missedDefend + free.missedLock;
    const held = await simulate({ ...base, dailyCap: 0.03 });
    capped.push(tbnb(held.gas));
    missed = Math.max(missed, held.missedDefend);
  }
  return { need, capped, missed, uncappedMisses };
}

if (process.argv[2] === 'today') {
  console.log('29 December 2026 (today.ts): 2 vaults, unchanged price; tBNB for vault checks at 0.1 gwei, no cap');
  for (const until of ['16:50:00', '23:59:00']) {
    for (const before of [true, false]) {
      const r = await today({ before, until });
      const runs = r.steps.filter((s) => s.step === 'tickFinish').length;
      console.log(
        `16:29 to ${until.slice(0, 5)}  ${before ? 'before' : 'now   '}  checks ${String(runs).padStart(3)}  tBNB ${r.tbnb.toFixed(4)}`,
      );
    }
  }
} else if (process.argv[2] === 'budget') {
  console.log('days 21.5; tBNB for vault checks, lender booking and the price writer at 0.1 gwei; three seeds');
  for (const vaults of [3, 10, 30]) {
    for (const [name, o] of cases) {
      const before = await budget(vaults, o, SAVINGS);
      const after = await budget(vaults, o, []);
      console.log(
        `${String(vaults).padStart(2)} vaults, ${name.padEnd(40)} before ${span(before.need).padStart(11)}` +
          `  now ${span(after.need).padStart(11)}  cap 0.03/day ${span(after.capped).padStart(11)}` +
          `  unguarded vault-minutes under the cap: before ${before.missed}, now ${after.missed}` +
          `  misses without a cap: ${after.uncappedMisses}`,
      );
    }
  }
} else if (process.argv[2] === 'savings') {
  // What each rule saves by itself and what is lost by leaving it out, 30 and 3 vaults, one seed.
  console.log('days 21.5, seed 1; tBNB with no cap, and unguarded vault-minutes under 0.03 a day');
  for (const vaults of [3, 10, 30]) {
    for (const [name, o] of cases.slice(1)) {
      const row = [`${String(vaults).padStart(2)} vaults, ${name.padEnd(40)}`];
      for (const [label, without] of [
        ['none', SAVINGS],
        ['all', []],
        ...SAVINGS.map((s) => [`all but ${s}`, [s]] as [string, Saving[]]),
      ] as [string, Saving[]][]) {
        const base = {
          scenario: 'calm' as Scenario,
          vaults,
          days: 21.5,
          seed: 1,
          schedule: 'safe' as const,
          without,
          ...o,
        };
        const free = await simulate(base);
        const held = await simulate({ ...base, dailyCap: 0.03 });
        row.push(`${label}: ${tbnb(free.gas).toFixed(2)} / ${held.missedDefend}`);
      }
      console.log(row.join('  |  '));
    }
  }
} else {
  for (const vaults of [3, 10, 30]) {
    for (const scenario of scenarios) {
      for (const [name, schedule, dailyCap] of [
        ['every', 'every', undefined],
        ['every, cap 0.03', 'every', 0.03],
        ['safe', 'safe', undefined],
        ['safe, cap 0.03', 'safe', 0.03],
      ] as const) {
        const r = await simulate({ scenario, vaults, days: 14, seed: 1, schedule, dailyCap });
        console.log(
          `${String(vaults).padStart(2)} ${scenario.padEnd(10)} ${name.padEnd(15)} checks ${String(r.checks).padStart(5)}` +
            `  tBNB ${money(r)}  missed defend/lock ${r.missedDefend}/${r.missedLock}  interest-only ${r.interestOnly}` +
            `  unconfirmed ${r.longestUnconfirmed}s  closes missed ${r.closesMissed}  never-borrowed locks skipped ${r.unborrowedLocks}`,
        );
      }
    }
  }
}
