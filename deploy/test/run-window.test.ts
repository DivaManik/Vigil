// The end of a run that has to stay the same across restarts of the process and of the server.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { endedEarly, runWindow } from '../../scripts/run-window.mjs';

const NOW = Date.parse('2027-01-05T00:00:00Z');
const until = '2027-01-06T00:00:00Z';

describe('how long the keeper is to run', () => {
  it('takes the seconds given when no end is set', () => {
    assert.deepEqual(runWindow({}, '90', NOW), { seconds: 90, end: null });
    assert.throws(() => runWindow({}, 'x', NOW), /seconds/);
  });

  it('runs to RUN_UNTIL, however often it is started, and not at all after it', () => {
    assert.equal(runWindow({ RUN_UNTIL: until }, undefined, NOW).seconds, 86_400);
    assert.equal(runWindow({ RUN_UNTIL: until }, undefined, NOW + 3_600_000).seconds, 82_800);
    assert.equal(runWindow({ RUN_UNTIL: until }, undefined, NOW + 90_000_000).seconds, 0);
    assert.throws(() => runWindow({ RUN_UNTIL: 'tomorrow' }, undefined, NOW), /RUN_UNTIL/);
  });

  it('counts a stop before the end as a failure, so that the service starts it again', () => {
    const { end } = runWindow({ RUN_UNTIL: until }, undefined, NOW);
    assert.equal(endedEarly(end, NOW + 1_000), true);
    assert.equal(endedEarly(end, NOW + 86_400_000), false);
    assert.equal(endedEarly(null, NOW), false);
  });
});
