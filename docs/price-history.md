# Price history

Material for a chart. The price writer keeps the **Venus price on BNB Chain mainnet** of each stock once a minute
and makes thinned series from it. Show that label with any chart made from these numbers.

## What is stored

One SQLite file on the server, `~/vigil/data/price-history.db`, table `readings`, one row per stock and minute:

| Field | Meaning |
| --- | --- |
| `stock` | Venus token symbol: `TSLAB`, `NVDAB`, `SPCXB` |
| `t` | when mainnet was read, Unix seconds, UTC |
| `price` | the mainnet price in US dollars; empty when the read failed (a gap, never a made-up price) |
| `board` | the price on the testnet price board after that minute, `TSLAB` only |
| `post` | the hash of the testnet post made in that minute, `TSLAB` only |
| `held` | 1 when the alarm held the reading for a minute |
| `session` | the close of the US session under way, Unix seconds; 0 outside one |

Table `closes` holds what the vault recorded as each session's closing price (`stock`, `session`, `price`).

The stocks beside `TSLAB` are listed in the setting `WRITER_STOCKS` (`SYMBOL=address` and `:us` for a stock of a
US exchange, separated by commas), so another stock needs no change to the database. They are only stored: never
posted, never part of the vault or of the alarm.

**Session closing prices** are given for stocks marked `:us`. The three stocks are taken to follow the US
calendar, the same sessions and holidays as the vault's: Tesla and Nvidia trade on Nasdaq, and SpaceX has been
listed on Nasdaq (ticker SPCX) since 12 June 2026. That the Venus token `SPCXB` follows that listing's hours is an
assumption; it has not been measured.

## The series

`GET /api/price-history?stock=TSLAB&range=24h` with `range` one of `24h`, `7d`, `all`; `stock` is `TSLAB` when
left out. Without data the answer has `"status": "no data yet"` and empty lists.

| Range | One point covers | Points |
| --- | --- | --- |
| `24h` | 5 minutes | about 288 at most |
| `7d` | 30 minutes | about 336 at most |
| `all` | 1 hour or more, the smallest step that keeps it under 400 | under 400 |

```json
{
  "label": "Venus price on BNB Chain mainnet",
  "stock": "TSLAB",
  "range": "24h",
  "bucketSeconds": 300,
  "updatedAt": 1798578000,
  "points": [
    { "t": 1798577400, "o": 383.9, "h": 383.9, "l": 383.9, "c": 383.9, "n": 5 },
    { "t": 1798577700, "gap": true },
    { "t": 1798578000, "o": 383.9, "h": 385.1, "l": 383.9, "c": 385.1, "n": 1 }
  ],
  "closes": [{ "session": 1798578000, "price": 385.1, "recorded": 385.1 }]
}
```

- `t`: the start of the point's period, Unix seconds, UTC. Periods are aligned to whole multiples of
  `bucketSeconds`.
- `o`, `h`, `l`, `c`: first, highest, lowest and last reading in the period, US dollars. `n`: readings in it.
- `gap`: no successful reading in the whole period. Do not draw a line across it as if it were known.
- `updatedAt`: the newest reading.
- `closes`: one per session in the range. `price` is the last mainnet reading in the session's last half hour,
  `null` if there was none; `recorded` is what the vault holds (`TSLAB` only, else `null`).

**The price often stays the same for an hour.** The Venus mainnet price of these stocks changes mostly once an
hour, so a line of it looks like steps. That is the source, not missing data.

## The alarm

A `TSLAB` reading more than **3%** from the last stored one is read again from both public servers at once, and
if it is still there it is stored as held and read once more a minute later, then posted. In 1,500 hourly moves
from 1 November to 29 December 2026 one was over 3% (6.1%) and 99.9% were under 1.7%. It delays a real move by
one minute, never holds two readings in a row, and holds none within 5 minutes of the board price's expiry or 3
minutes of a session's close. The board's own limit of 15% a post stands whatever the alarm does. Without a
working database there is no alarm.

## When the database fails

The writer goes on reading and posting. A missing file is made anew; a locked one is waited for 0.1 seconds; a
corrupt or unwritable one is left as it is. `writer-status.json` then has `historyWarning`. A corrupt file is put
right by moving it aside.

## To the website

The server opens no port. With `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in `price-writer.env`, the
writer sends all series every 5 minutes to Upstash Redis in one `MSET` (keys
`vigil:price-history:<stock>:<range>`), and the web route reads one key. **Both are off until those settings
exist.** The website needs the same two settings (they are the ones of the guest limits).

Upstash's [pricing page](https://upstash.com/docs/redis/overall/pricing) gives the free plan 500,000 commands a
month, 256 MB and 10 GB of bandwidth (read 29 December 2026). Sending is 8,640 commands and, estimated, under
2 GB a month. A visitor costs one command, and the route lets the host answer from its cache for a minute; three
ranges of three stocks read every minute without pause would be about 390,000 commands. That leaves less room for
the guest limits than it seems if every stock and range is in constant use.

Locally, without a store: `node keeper/src/history-export.ts price-history.db series.json`, then start the site
with `PRICE_HISTORY_FILE` naming that file.

## Size and copies

About 1,440 rows a stock a day; three stocks to 23 January 2027 are about 110,000 rows, estimated under 10 MB.
Everything is kept until then. Once a UTC day the writer makes a copy beside the file
(`price-history.db.copy-YYYY-MM-DD`) and keeps the last 7.
