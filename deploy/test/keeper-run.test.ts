// What goes into the evidence of the continuous keeper run, from the keeper's own log. Offline.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { keepKeeperRun, summariseRun, writeRun } from '../../scripts/keeper-run-core.ts';

const START = Date.parse('2027-01-05T00:00:00Z');
const at = (seconds: number) => new Date(START + seconds * 1000).toISOString();
const line = (seconds: number, entry: object) => JSON.stringify({ time: at(seconds), ...entry });
const start = (seconds: number, chainId = 97) =>
  line(seconds, {
    type: 'start',
    chainId,
    keeper: '0xk',
    vault: '0xv',
    pollSeconds: 60,
    heartbeatSeconds: 21_600,
    followUps: 15,
    balance: '1000000000000000000',
  });
const poll = (seconds: number, balance = '999000000000000000') =>
  line(seconds, { type: 'poll', reasons: [], errors: 0, balance });
const sent = (seconds: number, call = 'tickFinish') =>
  line(seconds, {
    type: 'sent',
    hash: `0x${seconds}`,
    call,
    user: '0xu',
    ok: true,
    gasUsed: '5000000',
    gasPrice: '100000000',
    block: '1',
  });

/** A poll every five minutes for `hours`, with one tick in the first hour. */
function day(hours = 24) {
  const lines = [start(0), sent(30, 'tickAccrue'), sent(40)];
  for (let s = 300; s <= hours * 3600; s += 300) lines.push(poll(s));
  return lines;
}

describe('the keeper run evidence', () => {
  it('counts the hours, the ticks and what they cost, with a link each', () => {
    const run = summariseRun(day());
    assert.equal(run.hours, 24);
    assert.equal(run.ticks, 1);
    assert.equal(run.gasUsed, '10000000');
    assert.equal(run.tbnbUsed, '0.001');
    assert.equal(run.balanceStartTbnb, '1');
    assert.equal(run.balanceEndTbnb, '0.999');
    assert.equal(run.transactions[0]!.link, 'https://testnet.bscscan.com/tx/0x30');
    assert.equal(run.heartbeatSeconds, 21_600);
    assert.equal(run.passed, true);
  });

  it('does not pass under 24 hours', () => {
    assert.equal(summariseRun(day(23)).passed, false);
  });

  it('does not pass with a hole in it', () => {
    const run = summariseRun(day().filter((_, i) => i < 50 || i > 60));
    assert.equal(run.continuous, false);
    assert.equal(run.passed, false);
    assert.ok(run.longestGapSeconds > 3_000);
  });

  it('takes only what follows the last start: a restart begins a new run', () => {
    const run = summariseRun([...day(), start(90_000), poll(90_300)]);
    assert.equal(run.ticks, 0);
    assert.equal(run.passed, false);
  });

  it('keeps the restarts of one run together, and says where nothing was running', () => {
    const run = (s: number) => start(s).replace('"type":"start"', '"type":"start","runId":"a"');
    const lines = [run(0), ...day().slice(1)];
    // The process died after the poll at 40 200 s and was back 400 s later.
    const died = lines.findIndex((l) => l.includes(at(40_200)));
    lines.splice(died + 1, 1, run(40_600));
    const summary = summariseRun([start(0), poll(5), ...lines]);
    assert.equal(summary.hours, 24);
    assert.equal(summary.restarts, 1);
    assert.deepEqual(summary.gaps, [{ from: at(40_200), to: at(40_600), seconds: 400 }]);
    assert.equal(summary.passed, true);
  });

  it('carries the note of the run, and says when the wallet could not pay', () => {
    const lines = day();
    lines[0] = start(0).replace('"type":"start"', '"type":"start","note":"followUps 3, not the default"');
    lines.splice(10, 0, line(2400, { type: 'balance-low', balance: '1' }));
    lines.splice(20, 0, line(5100, { type: 'balance-ok', balance: '2' }));
    const summary = summariseRun(lines);
    assert.equal(summary.note, 'followUps 3, not the default');
    assert.deepEqual(summary.lowBalance, [{ from: at(2400), to: at(5100) }]);
    assert.deepEqual(summariseRun(day()).lowBalance, []);
  });

  it('does not pass for another chain', () => {
    const lines = day();
    lines[0] = start(0, 31_337);
    assert.equal(summariseRun(lines).passed, false);
  });

  it('refuses a log without a start', () => {
    assert.throws(() => summariseRun([poll(0)]), /start/);
  });

  it('goes into testnet-run.json beside the story, which a later story run keeps', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'keeper-run-'));
    const out = path.join(dir, 'testnet-run.json');
    writeFileSync(out, JSON.stringify({ ids: ['M-13'], steps: [1] }));
    writeRun(out, summariseRun(day()));
    const written = JSON.parse(readFileSync(out, 'utf8'));
    assert.deepEqual(written.steps, [1]);
    assert.equal(written.keeperRun.ticks, 1);
    assert.equal(keepKeeperRun(out, { steps: [2] }).keeperRun!.ticks, 1);
    assert.deepEqual(keepKeeperRun(path.join(dir, 'none.json'), { steps: [2] }), { steps: [2] });
    rmSync(dir, { recursive: true });
  });
});
