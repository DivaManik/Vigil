// What the event-driven keeper costs. Tick counts come from running its own schedule (keeper/src/schedule.ts)
// over a simulated week, with the US session in UTC (January) and a price that alternates down and up.
import { formatEther } from 'viem';

import { completed, due, type Signals, type Watch } from '../keeper/src/schedule.ts';

export const RULE = { heartbeat: 21_600, followUps: 15 };
const POLL = 60;
const DAY = 86_400;
const HOUR = 3_600;

/** Monday to Friday 14:30 to 21:00; the last hour is the pre-close window, Friday's last four are strict. */
function session(t: number) {
  const weekday = Math.floor(t / DAY) % 7; // 0 = Monday
  const clock = t % DAY;
  const open = weekday < 5 && clock >= 14.5 * HOUR && clock < 21 * HOUR;
  const longClose = weekday === 4;
  const preClose = open && clock >= (longClose ? 17 : 20) * HOUR;
  const strict = weekday > 4 || (longClose && clock >= 17 * HOUR) || (weekday === 0 && clock < 14.5 * HOUR);
  return { open, preClose, strict };
}

/** Ticks of one vault per day. `priceEverySeconds` is how often the price moves while the market is open. */
export function ticksPerDay(o: { priceEverySeconds: number | null; cooldown: number }): number {
  const rule = { ...RULE, cooldown: o.cooldown };
  let watch: Watch | undefined;
  let cents = 40_000n;
  let ticks = 0;
  for (let now = 0; now < 7 * DAY; now += POLL) {
    const { open, preClose, strict } = session(now);
    if (open && o.priceEverySeconds && now % o.priceEverySeconds === 0) {
      cents += (now / o.priceEverySeconds) % 2 === 0 ? -100n : 100n;
    }
    const signals: Signals = { cents, valid: true, confirmed: true, possiblyStale: false, open, preClose, strict };
    const reason = due(watch, signals, 0, null, now, rule);
    if (!reason) continue;
    watch = completed(watch, signals, reason, now, rule);
    ticks++;
  }
  return Math.round((ticks / 7) * 10) / 10;
}

export interface KeeperGas {
  oneTickFiveTransactions: number;
  ledgerAccrual: number;
  lenderAccrual: number;
}

/** tBNB for `days`: a ledger accrual before every tick (an upper bound) and one lender per heartbeat. */
export function keeperTbnb(o: {
  gas: KeeperGas;
  gasPriceWei: bigint;
  ticksPerVaultDay: number;
  vaults: number;
  days: number;
}): number {
  const ticks = o.ticksPerVaultDay * o.vaults * o.days;
  const heartbeats = (o.days * DAY) / RULE.heartbeat;
  const gas = ticks * (o.gas.oneTickFiveTransactions + o.gas.ledgerAccrual) + heartbeats * o.gas.lenderAccrual;
  return Number(formatEther(BigInt(Math.round(gas)) * o.gasPriceWei));
}

/** The price behaviours the estimate shows. The real frequency of the testnet oracle is not known. */
export const PRICE_CASES = {
  'price unchanged': null,
  'price moves hourly in market hours': 3_600,
  'price moves every 5 minutes in market hours': 300,
} as const;

/** web/src/lib/guest (shared.ts): what one guest is sent, and the default grants a day. */
const GAS_GRANT = 6_000_000_000_000_000n;
const GUESTS_PER_DAY = 50;
const DAYS = 20;
/** Testnet gas is cheap and has moved before; the recommendation is for this many times today's price. */
const PRICE_MARGIN = 3;
/** The testnet vault runs in demo mode: 2 minutes between capped sales. */
const DEMO_COOLDOWN = 120;

export interface MeasuredGas {
  deploymentAndSeeds: number;
  evidenceRun: number;
  oneTickFiveTransactions: number;
  guestJourney: number;
  byStep: { keeper: { accrueLedger?: number; accrueLender?: number } };
}

/** The tBNB figures of docs/evidence/gas-estimate.json, from measured gas and a gas price. */
export function tbnbEstimate(gas: MeasuredGas, gasPriceWei: bigint) {
  const eth = (g: number) => Number(formatEther(BigInt(Math.round(g)) * gasPriceWei));
  const round = (v: number) => Math.round(v * 1e4) / 1e4;
  const keeperGas: KeeperGas = {
    oneTickFiveTransactions: gas.oneTickFiveTransactions,
    ledgerAccrual: gas.byStep.keeper.accrueLedger!,
    lenderAccrual: gas.byStep.keeper.accrueLender!,
  };
  const grant = Number(formatEther(GAS_GRANT));
  const once = eth(gas.deploymentAndSeeds) + eth(gas.evidenceRun);

  const cases = Object.entries(PRICE_CASES).map(([name, priceEverySeconds]) => {
    const ticksPerVaultDay = ticksPerDay({ priceEverySeconds, cooldown: DEMO_COOLDOWN });
    const keeper = (vaults: number, days: number) =>
      keeperTbnb({ gas: keeperGas, gasPriceWei, ticksPerVaultDay, vaults, days });
    return [
      name,
      {
        ticksPerVaultDay,
        evidenceRun24h1Vault: round(keeper(1, 1)),
        keeper20Days: Object.fromEntries([1, 5, 20].map((n) => [`${n} open vaults`, round(keeper(n, DAYS))])),
        total: {
          'today price, 5 open vaults, 100 guests': round(once + keeper(5, DAYS) + 100 * grant),
          '3x price for our own transactions, 5 open vaults, 100 guests': round(
            (once + keeper(5, DAYS)) * PRICE_MARGIN + 100 * grant,
          ),
        },
      },
    ] as const;
  });

  return {
    label: 'Fork and mock figures, not testnet. Intervals are final only after live gas per tick is measured.',
    deploymentAndSeeds: eth(gas.deploymentAndSeeds),
    evidenceRun: eth(gas.evidenceRun),
    perGuestGrant: grant,
    guestJourneyCost: eth(gas.guestJourney),
    guestGrants20DaysAtTheDailyLimit: round(grant * GUESTS_PER_DAY * DAYS),
    keeperRule: { heartbeatSeconds: RULE.heartbeat, followUps: RULE.followUps, cooldownSeconds: DEMO_COOLDOWN },
    keeperByPrice: Object.fromEntries(cases),
  };
}

export const CONFIDENCE = [
  'Gas was measured on forks, not on testnet: deployment as chain 97 against the real FHE host contracts and on the mock; ticks and the guest only on the mock, which also does cleartext bookkeeping.',
  'On chain 97 the five tick steps of the prototype used 0.36 of their mock gas (docs/evidence/live-gates.json), so the keeper figures are likely too high; that ratio was not measured on the vault.',
  'Tick counts come from running the keeper schedule over a simulated week, not from a run. How often the testnet oracle moves is not known, so three cases are shown.',
  'Gas price is what testnet asked when the gas was measured; it can change.',
];
