# tsla-daily.csv

TSLA daily prices, 2021-01-04 to 2025-12-31.

| | |
|---|---|
| Source | DoltHub database [`post-no-preference/stocks`](https://www.dolthub.com/repositories/post-no-preference/stocks), tables `ohlcv` and `split`, read through DoltHub's public SQL API (no login) |
| Retrieved | 2026-12-26, database commit printed by the fetch script: see `fetch-log.txt` |
| Licence | **CC BY-SA 4.0** (the database's `LICENSE.md`). This CSV is an adaptation of it, so the CSV is also under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). That licence covers this file, not the code around it |
| Changes made | Filtered to TSLA; prices before a split divided by the split ratio and rounded to cents |
| Reproduce | `node scripts/fetch-data.ts` (about 25 minutes, the API is slow) |

## Columns

`date, open, high, low, close` are split-adjusted USD. The adjustment uses the
source's `split` table: 3-for-1 on 2022-08-25 (the 2020 split is before the first
row). `raw_close` is the close as traded on that day. `volume` is as published and
is **not** split-adjusted. TSLA paid no dividends in this period.

## Limits

- The database is maintained by one DoltHub user. It does not say where the
  maintainer collects the prices, and nothing here verifies them against an
  exchange. Treat the series as good enough for an illustration, not as an
  audited record.
- Daily bars only.

Other sources considered and not used: Stooq (CSV download needs a
captcha-issued key), Tiingo (terms forbid storing and redistributing), a CC BY
dataset on Zenodo (derived from Yahoo Finance, covers 2022-2024 only).
