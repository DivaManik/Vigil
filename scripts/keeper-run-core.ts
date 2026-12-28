// Turns the keeper's log (LOG_FILE, one JSON line per event) into the evidence of one continuous run.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { formatEther } from 'viem';

const EXPLORER = 'https://testnet.bscscan.com/tx/';
const HOURS_NEEDED = 24;

interface Entry {
  time: string;
  type: 'start' | 'poll' | 'sent' | 'stop' | 'balance-low' | 'balance-ok';
  [key: string]: unknown;
}

export type KeeperRun = ReturnType<typeof summariseRun>;

/**
 * The lines of the last run. A new `start` begins a new run, unless it carries the same `runId` as the one
 * before: that is the wrapper bringing a dead keeper back.
 */
export function lastRun(lines: string[]): string[] {
  const entries = lines.map((l) => JSON.parse(l) as Entry);
  let from = entries.findLastIndex((e) => e.type === 'start');
  if (from < 0) throw new Error('No start entry in the keeper log.');
  const id = entries[from]!.runId;
  if (id !== undefined) from = entries.findIndex((e) => e.type === 'start' && e.runId === id);
  return lines.slice(from);
}

export function summariseRun(lines: string[]) {
  const entries = lastRun(lines).map((l) => JSON.parse(l) as Entry);
  const first = entries[0]!;
  const last = entries.at(-1)!;
  const seconds = (e: Entry) => Date.parse(e.time) / 1000;
  const between = entries
    .slice(1)
    .map((e, i) => ({ from: entries[i]!.time, to: e.time, seconds: seconds(e) - seconds(entries[i]!) }));
  const longestGapSeconds = Math.max(0, ...between.map((g) => g.seconds));
  // Named whether or not it breaks the run: the silence before every restart, and any other long one.
  const gaps = between.filter(
    (g, i) => entries[i + 1]!.type === 'start' || g.seconds > Math.max(360, 5 * Number(first.pollSeconds)),
  );
  // Ten missed reads, but not under ten minutes: an RPC that is slow for a while is no restart.
  const continuous = longestGapSeconds <= Math.max(600, 10 * Number(first.pollSeconds));
  const hours = Math.floor(((seconds(last) - seconds(first)) / 3600) * 100) / 100;

  // Stretches in which something was due and the wallet could not pay; `to` is null if it never could again.
  const lowBalance: { from: string; to: string | null }[] = [];
  for (const e of entries) {
    if (e.type === 'balance-low') lowBalance.push({ from: e.time, to: null });
    if (e.type === 'balance-ok' && lowBalance.length > 0) lowBalance.at(-1)!.to ??= e.time;
  }

  const sent = entries.filter((e) => e.type === 'sent');
  const gas = sent.reduce((sum, e) => sum + BigInt(e.gasUsed as string), 0n);
  const cost = sent.reduce((sum, e) => sum + BigInt(e.gasUsed as string) * BigInt(e.gasPrice as string), 0n);
  const balances = entries.map((e) => e.balance).filter((b): b is string => typeof b === 'string');
  const tbnb = (wei: string | undefined) => (wei === undefined ? null : formatEther(BigInt(wei)));

  return {
    chainId: Number(first.chainId),
    keeper: first.keeper,
    vault: first.vault,
    startedAt: first.time,
    endedAt: last.time,
    hours,
    rule: 'A tick on a change of price or session, an owner action or an unfinished plan; up to followUps more a cooldown apart after anything that can create a need to sell; otherwise one per heartbeat.',
    pollSeconds: Number(first.pollSeconds),
    heartbeatSeconds: Number(first.heartbeatSeconds),
    followUps: Number(first.followUps),
    longestGapSeconds,
    continuous,
    note: (first.note as string | undefined) ?? null,
    lowBalance,
    restarts: entries.filter((e) => e.type === 'start').length - 1,
    gaps,
    ticks: sent.filter((e) => e.call === 'tickFinish' && e.ok).length,
    pollsWithErrors: entries.filter((e) => e.type === 'poll' && Number(e.errors) > 0).length,
    gasUsed: gas.toString(),
    /** The sum over the receipts. The balances also move if the wallet is topped up. */
    tbnbUsed: formatEther(cost),
    balanceStartTbnb: tbnb(balances[0]),
    balanceEndTbnb: tbnb(balances.at(-1)),
    transactions: sent.map((e) => ({
      link: `${EXPLORER}${e.hash as string}`,
      call: e.call,
      user: e.user,
      ok: e.ok,
      gasUsed: e.gasUsed,
    })),
    passed: Number(first.chainId) === 97 && continuous && hours >= HOURS_NEEDED,
  };
}

/** `evidence` with the keeper run already in `file`, so that writing the story again does not drop it. */
export function keepKeeperRun<T extends object>(file: string, evidence: T): T & { keeperRun?: KeeperRun } {
  if (!existsSync(file)) return evidence;
  const { keeperRun } = JSON.parse(readFileSync(file, 'utf8')) as { keeperRun?: KeeperRun };
  return keeperRun ? { ...evidence, keeperRun } : evidence;
}

export function writeRun(file: string, keeperRun: KeeperRun): void {
  const evidence = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as object) : {};
  writeFileSync(file, `${JSON.stringify({ ...evidence, keeperRun }, null, 2)}\n`);
}
