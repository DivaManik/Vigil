import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RESULTS_PATH, buildReport } from '../src/report.ts';

const report = buildReport();

describe('web export (D19, F-20)', () => {
  it('names the price data source and its licence', () => {
    assert.match(report.priceData.source, /post-no-preference\/stocks/);
    assert.equal(report.priceData.license, 'CC BY-SA 4.0');
    assert.equal(report.license, 'CC BY-SA 4.0');
    assert.match(report.disclaimer, /not a guarantee/i);
  });

  it('features the 2022 crash and one case where Vigil ends behind', () => {
    assert.deepEqual(
      report.featured.map((f) => [f.id, f.outcome]),
      [
        ['crash-2022', 'vigil-ahead'],
        ['crash-and-recovery', 'vigil-behind'],
      ],
    );
    for (const f of report.featured) {
      assert.ok(f.caption.length > 0);
      assert.ok(f.series.length > 200);
      assert.equal(f.outcome === 'vigil-ahead', f.vigil.finalEquityUsd > f.typicalLoan.finalEquityUsd);
    }
  });

  it('never claims that Vigil protects against a falling price', () => {
    assert.doesNotMatch(JSON.stringify(report), /protect/i);
  });

  it('lists every scenario at both start levels', () => {
    assert.equal(report.scenarios.length, 14);
  });

  it('matches the committed file (run: npm run export)', () => {
    assert.deepEqual(JSON.parse(readFileSync(RESULTS_PATH, 'utf8')), report);
  });
});
