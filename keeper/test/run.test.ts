import { getAddress } from 'viem';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readConfig } from '../src/config.ts';
import { loop } from '../src/loop.ts';
import { writeStatus } from '../src/status.ts';

const KEY = `0x${'11'.repeat(32)}`;
const VAULT = `0x${'22'.repeat(20)}`;
const ENV = { KEEPER_PRIVATE_KEY: KEY, RPC_URL: 'http://127.0.0.1:8545', VAULT_ADDRESS: VAULT, FROM_BLOCK: '12' };

describe('configuration', () => {
  it('comes from the environment: public data read every minute, a heartbeat every six hours', () => {
    const config = readConfig(ENV);
    assert.equal(config.intervalMs, 60_000);
    assert.equal(config.heartbeat, 21_600);
    assert.equal(config.followUps, 15);
    assert.equal(config.logFile, 'keeper-log.jsonl');
    assert.equal(config.fromBlock, 12n);
    assert.equal(config.statusFile, 'status.json');
    assert.equal(config.stateFile, 'keeper-state.json');
    assert.deepEqual(config.knownVaults, []);
    const known = `0x${'aa'.repeat(20)}`;
    // Spelled as the events spell it, however it was typed.
    const spelled = getAddress(known);
    assert.deepEqual(readConfig({ ...ENV, KNOWN_VAULTS: `${known}, ${spelled}` }).knownVaults, [spelled, spelled]);
    assert.throws(() => readConfig({ ...ENV, KNOWN_VAULTS: 'me' }), /KNOWN_VAULTS/);
  });

  for (const name of Object.keys(ENV)) {
    it(`refuses to start without ${name}`, () => {
      assert.throws(() => readConfig({ ...ENV, [name]: undefined }), new RegExp(name));
    });
  }

  it('never repeats a bad key in the error', () => {
    assert.throws(
      () => readConfig({ ...ENV, KEEPER_PRIVATE_KEY: '0xnotakey-SECRET' }),
      (e: Error) => !e.message.includes('SECRET'),
    );
  });
});

describe('the deployment file', () => {
  const file = { chainId: 97, rpcUrl: 'https://rpc.example', vault: VAULT, deployBlock: 44 };
  const key = { KEEPER_PRIVATE_KEY: KEY };

  it('supplies the vault, its block and the RPC that the environment leaves out', () => {
    const config = readConfig(key, file);
    assert.equal(config.vault, VAULT);
    assert.equal(config.fromBlock, 44n);
    assert.equal(config.rpcUrl, file.rpcUrl);
  });

  it('is overruled by the environment', () => {
    assert.equal(readConfig(ENV, file).fromBlock, 12n);
    assert.equal(readConfig(ENV, file).rpcUrl, ENV.RPC_URL);
  });

  it('is not used for another vault than its own: that vault needs FROM_BLOCK', () => {
    assert.throws(() => readConfig({ ...key, VAULT_ADDRESS: `0x${'33'.repeat(20)}` }, file), /FROM_BLOCK/);
  });

  it('with no vault in it yet, leaves the settings required', () => {
    assert.throws(() => readConfig(key, { chainId: 97, rpcUrl: file.rpcUrl, vault: '' }), /VAULT_ADDRESS/);
  });
});

describe('the loop', () => {
  it('runs, waits the interval, and ends during the wait when stopped', async () => {
    const stop = new AbortController();
    let runs = 0;
    const done = loop(async () => void runs++, 20, stop.signal);
    await new Promise((r) => setTimeout(r, 70));
    stop.abort();
    await done;
    assert.ok(runs >= 2, `${runs}`);
    const started = Date.now();
    const long = new AbortController();
    const second = loop(async () => {}, 60_000, long.signal);
    setTimeout(() => long.abort(), 20);
    await second;
    assert.ok(Date.now() - started < 5_000);
  });

  it('lets the run in progress finish', async () => {
    const stop = new AbortController();
    let finished = false;
    const done = loop(
      async () => {
        stop.abort();
        await new Promise((r) => setTimeout(r, 30));
        finished = true;
      },
      10,
      stop.signal,
    );
    await done;
    assert.ok(finished);
  });
});

describe('the status file', () => {
  it('is replaced in one move and reads back', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'keeper-'));
    const file = path.join(dir, 'status.json');
    writeStatus(file, { positions: 1 });
    writeStatus(file, { positions: 2 });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { positions: 2 });
    assert.deepEqual(readdirSync(dir), ['status.json']);
    rmSync(dir, { recursive: true });
  });
});
