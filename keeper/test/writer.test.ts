import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { serverPool } from '../src/servers.ts';
import { readWriterConfig } from '../src/writer-config.ts';
import {
  agreed,
  BOARD_LIMITS,
  closeDue,
  closeMissed,
  decide,
  newWriterState,
  notePost,
  renewAfter,
  stepToward,
} from '../src/writer.ts';

const usd = (dollars: number) => BigInt(Math.round(dollars * 100)) * 10n ** 16n;
const DAY = 86_400;
const T = 20_000 * DAY;

describe('which price is believed', () => {
  it('needs two servers that agree within 0.5%', () => {
    assert.deepEqual(agreed([usd(384), usd(384)]), { price: usd(384) });
    assert.ok('refused' in agreed([usd(384)]));
    assert.ok('refused' in agreed([]));
    assert.ok('refused' in agreed([usd(384), usd(390)]));
  });

  it('refuses a price that cannot be Tesla in dollars', () => {
    assert.ok('refused' in agreed([usd(3), usd(3)]));
    assert.ok('refused' in agreed([usd(50_000), usd(50_000)]));
  });
});

describe('when it is posted', () => {
  const posted = (at = T) => {
    const state = newWriterState();
    notePost(state, usd(400), at);
    return state;
  };

  const limits = BOARD_LIMITS;
  const at = (state: ReturnType<typeof posted>, dollars: number, now: number, close = 0) => {
    const decision = decide(state, usd(dollars), now, 100, limits, close);
    return 'post' in decision ? { post: decision.post } : decision;
  };

  it('waits out the interval, then posts the newest price on a change of 0.5%', () => {
    const state = posted();
    assert.deepEqual(at(state, 420, T + 599), { wait: 'too soon after the last post' });
    assert.deepEqual(at(state, 401, T + 600), { wait: 'no change to post' });
    assert.deepEqual(at(state, 402, T + 600), { post: 'change' });
  });

  it('renews an unchanged price early enough for one miss, taking the age from the board', () => {
    assert.equal(renewAfter(limits), 2_400);
    assert.ok(2 * renewAfter(limits) < limits.maxAge);
    assert.deepEqual(at(posted(), 400, T + 2_279), { wait: 'no change to post' });
    assert.deepEqual(at(posted(), 400, T + 2_340), { post: 'renewal' });
    assert.equal(renewAfter({ maxAge: 10_800, minInterval: 600 }), 4_800);
  });

  it('keeps enough of the daily posts for the renewals that are left', () => {
    const state = posted();
    state.posts = { day: T / DAY, count: 64 };
    // Almost a whole day left: 36 renewals are kept back.
    assert.deepEqual(at(state, 410, T + 600), { wait: 'posts are kept for the renewals' });
    assert.deepEqual(at(state, 400, T + 2_400), { post: 'renewal' });
    state.posts.count = 100;
    assert.deepEqual(at(state, 400, T + 2_400), { wait: 'the posts of this day are used up' });
    assert.deepEqual(at(state, 400, T + DAY), { post: 'renewal' });
  });

  it('gives the board a fresh price in the closing window, and every change after it', () => {
    const close = T + 3_600;
    const before = posted(close - 1_900);
    assert.deepEqual(at(before, 400, close - 1_800, close), { wait: 'too soon after the last post' });
    assert.deepEqual(at(before, 400, close - 1_300, close), { post: 'close' });
    notePost(before, usd(400), close - 1_300);
    assert.deepEqual(at(before, 400, close - 600, close), { wait: 'no change to post' });
    assert.deepEqual(at(before, 400.01, close - 600, close), { post: 'close' });
  });
});

/**
 * The board's two rules and the jump guard's, which the writer's steps must always pass. `real` is the mainnet
 * price of each minute, null while it cannot be had. Returns the posts.
 */
function follow(real: (minute: number) => number | null, minutes: number) {
  const state = newWriterState();
  let reference = 0n;
  const posts: { minute: number; price: bigint; catchingUp: boolean }[] = [];
  for (let minute = 0; minute < minutes; minute++) {
    const dollars = real(minute);
    if (dollars === null) continue;
    const now = T + minute * 60;
    const decision = decide(state, usd(dollars), now, 100, BOARD_LIMITS);
    if (!('post' in decision)) continue;
    const old = state.posted.price;
    if (old > 0n) {
      const move = (price: bigint, from: bigint) => (price > from ? price - from : from - price) * 10_000n;
      assert.ok(now - state.posted.at >= 600, `too soon at minute ${minute}`);
      assert.ok(move(decision.price, old) <= old * 1_500n, `the board refuses minute ${minute}`);
      // The reference is the board's price before the step: the writer reads it first.
      if (decision.catchingUp) reference = old;
      assert.ok(!decision.catchingUp || move(decision.price, reference) <= reference * 1_500n);
    }
    notePost(state, decision.price, now);
    if (decision.catchingUp) reference = decision.price;
    posts.push({ minute, price: decision.price, catchingUp: decision.catchingUp });
  }
  return posts;
}

describe('a price further off than one step', () => {
  it('a fall of 40% is followed in full steps, ten minutes apart', () => {
    const posts = follow((minute) => (minute < 20 ? 400 : 240), 60);
    assert.deepEqual(
      posts.filter((p) => p.minute >= 20).map((p) => [p.minute, p.price, p.catchingUp]),
      [
        [20, usd(340), true],
        [30, usd(289), true],
        [40, usd(245.65), true],
        [50, usd(240), false],
      ],
    );
  });

  it('a rise too', () => {
    const posts = follow((minute) => (minute < 20 ? 400 : 560), 60);
    assert.deepEqual(
      posts.filter((p) => p.minute >= 20).map((p) => p.price),
      [usd(460), usd(529), usd(560)],
    );
  });

  it('and a move of 20% after an outage longer than the price lasts', () => {
    const posts = follow((minute) => (minute < 5 ? 400 : minute < 200 ? null : 320), 260);
    assert.deepEqual(
      posts.map((p) => [p.minute, p.price]),
      [
        [0, usd(400)],
        [200, usd(340)],
        [210, usd(320)],
        [249, usd(320)],
      ],
    );
  });

  it('rounds a step so that the board always takes it', () => {
    for (const old of [1n, 7n, 123_456_789_012_345_678_901n, usd(384.54) + 3n]) {
      for (const target of [old * 3n, old / 3n]) {
        const next = stepToward(old, target, 1_500n);
        assert.ok((next > old ? next - old : old - next) * 10_000n <= old * 1_500n);
      }
    }
  });
});

describe('the closing price', () => {
  const close = T + 21 * 3_600;
  const view = (now: number, recorded = 0) => ({ now, current: close, previous: close - DAY, recorded });

  it('is recorded in the last 30 minutes, again until it is there', () => {
    assert.equal(closeDue(view(close - 1_801), 0), false);
    assert.equal(closeDue(view(close - 1_800), 0), true);
    assert.equal(closeDue(view(close - 1_700), close - 1_800), false, 'not twice in two minutes');
    assert.equal(closeDue(view(close - 1_600), close - 1_800), true);
    assert.equal(closeDue(view(close - 600, close), 0), false);
    assert.equal(closeDue({ ...view(close - 600, close), differs: true }, 0), true, 'a newer price on the board');
    assert.equal(closeDue({ now: close + 60, current: 0, previous: close, recorded: 0 }, 0), false);
  });

  it('is missed when the session ended without it', () => {
    assert.equal(closeMissed({ now: close + 60, current: 0, previous: close, recorded: close - DAY }), true);
    assert.equal(closeMissed({ now: close + 60, current: 0, previous: close, recorded: close }), false);
    assert.equal(closeMissed(view(close - 60)), false);
  });
});

describe('the mainnet servers', () => {
  const answer = (value: string, status = 200, headers: Record<string, string> = {}) =>
    new Response(value, { status, headers });
  const good = () => answer(JSON.stringify({ result: `0x${usd(384).toString(16).padStart(64, '0')}` }));

  function pool(script: Record<string, () => Response>) {
    const asked: string[] = [];
    let now = 0;
    const ask = serverPool(
      Object.keys(script),
      `0x${'11'.repeat(20)}`,
      `0x${'22'.repeat(20)}`,
      (async (url: string) => {
        asked.push(url);
        return script[url]!();
      }) as typeof fetch,
      () => now,
    );
    return { ask, asked, wait: (ms: number) => (now += ms) };
  }

  it('takes no price from a revert, which the oracle answers when its price is stale', async () => {
    const { ask } = pool({ a: good, b: () => answer('{"error":{"message":"execution reverted"}}') });
    assert.deepEqual(await ask(), [usd(384)]);
  });

  it('leaves a server alone for as long as a 429 says, and asks the next one', async () => {
    const { ask, asked, wait } = pool({ a: () => answer('', 429, { 'retry-after': '300' }), b: good, c: good });
    assert.equal((await ask()).length, 2);
    wait(299_000);
    asked.length = 0;
    await ask();
    assert.deepEqual(asked, ['b', 'c']);
    wait(2_000);
    asked.length = 0;
    await ask();
    assert.deepEqual(asked, ['a', 'b', 'c']);
  });
});

describe('the writer settings', () => {
  const env = {
    PRICE_WRITER_PRIVATE_KEY: `0x${'1'.repeat(64)}`,
    RPC_URL: 'http://localhost:8545',
    BOARD_ADDRESS: `0x${'2'.repeat(40)}`,
    PRICE_SOURCE_ADDRESS: `0x${'3'.repeat(40)}`,
  };

  it('has its own key and cap, and two servers by default', () => {
    const config = readWriterConfig(env);
    assert.equal(config.mainnetRpcUrls.length, 2);
    assert.equal(config.maxPosts, 100);
    assert.equal(config.runUntil, null);
    assert.equal(readWriterConfig({ ...env, RUN_UNTIL: '2027-01-24T00:00:00Z' }).runUntil, Date.UTC(2027, 0, 24));
    assert.throws(() => readWriterConfig({ ...env, RUN_UNTIL: 'tomorrow' }), /RUN_UNTIL/);
    assert.throws(() => readWriterConfig({ ...env, PRICE_WRITER_PRIVATE_KEY: '' }), /PRICE_WRITER_PRIVATE_KEY/);
    assert.throws(() => readWriterConfig({ ...env, MAINNET_RPC_URLS: 'https://one.example' }), /two different/);
  });
});
