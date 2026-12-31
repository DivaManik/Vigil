"use client";
// The mainnet price the loan's price is copied from, as it was recorded: steps, because the source changes about
// once an hour, and holes where nothing was read. Data comes from this site's /api/price-history only.
import { useEffect, useId, useMemo, useState } from "react";
import { Choose } from "@/components/ui.tsx";
import { sessionAt } from "@/lib/vigil/calendar.ts";

type Point = { t: number; gap: true } | { t: number; o: number; h: number; l: number; c: number };
export interface Series {
  label: string;
  bucketSeconds: number;
  updatedAt: number | null;
  points: Point[];
  closes: { session: number; price: number | null; recorded: number | null }[];
}
type Range = "24h" | "7d";
/** One period of the record: a price, or none. `mid` is where the drawn line stands for it. */
export type Item = { t: number; mid: number; c: number | null };

const SPAN: Record<Range, number> = { "24h": 86_400, "7d": 7 * 86_400 };
const QUARTER = 900;
/** After this long without a reading the last one is no longer "now". */
const STALE = 900;
/** The least the axis spans, as a part of the price: about three dollars for Tesla, so that noise stays small. */
const LEAST_SPAN = 0.008;

/** The chart's figures carry cents: the price often moves by less than a dollar. */
const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Round figures inside the axis, at most four or so, a little away from its ends. */
function axisTicks(bottom: number, top: number) {
  const room = top - bottom;
  const unit = 10 ** Math.floor(Math.log10(room / 4));
  const step = Math.max(0.01, [1, 2, 2.5, 5, 10].map((m) => m * unit).find((s) => s >= room / 4)!);
  const ticks: number[] = [];
  for (let k = Math.ceil((bottom + room * 0.06) / step); k * step <= top - room * 0.06; k++) ticks.push(k * step);
  return ticks;
}

/** Whether the recorded price mostly changed about an hour after its last change. Said on the page only if so. */
export function hourly(points: Point[]) {
  const waits: number[] = [];
  let price: number | null = null;
  let since: number | null = null;
  for (const p of points) {
    if ("gap" in p) {
      price = since = null;
      continue;
    }
    for (const next of [p.o, p.c]) {
      if (price !== null && next !== price) {
        if (since !== null) waits.push(p.t - since);
        since = p.t;
      }
      price = next;
    }
  }
  return waits.length >= 3 && waits.filter((w) => w >= 2_700 && w <= 4_500).length * 3 >= waits.length * 2;
}

const when = (t: number, options: Intl.DateTimeFormatOptions) => new Date(t * 1000).toLocaleString("en-GB", options);
const clock = (t: number) => when(t, { hour: "2-digit", minute: "2-digit" });
const dayClock = (t: number) => when(t, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Stretches of the window in which the US market was closed, to the quarter hour every session starts and ends on. */
function closedBands(from: number, to: number) {
  const bands: [number, number][] = [];
  for (let t = Math.floor(from / QUARTER) * QUARTER; t < to; t += QUARTER) {
    if (sessionAt(t * 1000).open) continue;
    const last = bands.at(-1);
    const a = Math.max(from, t);
    const b = Math.min(to, t + QUARTER);
    if (last && last[1] >= a) last[1] = b;
    else bands.push([a, b]);
  }
  return bands;
}

/** Everything drawn and said, from the series alone. null when there is no price in the window. */
export function chart(series: Series, range: Range, now: number) {
  const since = now - SPAN[range];
  const read = series.points.filter((p): p is Extract<Point, { o: number }> => !("gap" in p) && p.t + series.bucketSeconds > since);
  if (!read.length) return null;
  const updated = series.updatedAt ?? read.at(-1)!.t;
  const from = Math.max(read[0]!.t, since);
  // A quarter of an hour at least, so that a first reading has a width.
  const to = Math.max(now, updated, from + QUARTER);
  const high = Math.max(...read.map((p) => p.h));
  const low = Math.min(...read.map((p) => p.l));
  const last = read.at(-1)!.c;
  const bands = closedBands(from, to);
  // The closing price holds from its session's end until the market opens again.
  const close = series.closes
    .map((c) => ({ from: c.session, price: c.recorded ?? c.price }))
    .filter((c): c is { from: number; price: number } => c.price !== null && c.from >= from && c.from < to)
    .map((c) => ({ ...c, to: bands.find(([a, b]) => c.from >= a - QUARTER && c.from < b)?.[1] ?? to }));

  // The axis fits what is drawn, with a little room. It does not start at zero, so the change is always said.
  const floor = Math.min(low, ...close.map((c) => c.price));
  const ceiling = Math.max(high, ...close.map((c) => c.price));
  const room = Math.max((ceiling - floor) * 1.3, last * LEAST_SPAN);
  const bottom = (ceiling + floor - room) / 2;
  const top = bottom + room;
  const x = (t: number) => ((Math.min(to, Math.max(from, t)) - from) / (to - from)) * 100;
  const y = (price: number) => ((top - price) / room) * 100;

  // One path per unbroken stretch: across, then up or down. A gap ends the stretch. The area is the same
  // stretch closed to the floor of the chart. Nothing is smoothed or filled in.
  let path = "";
  let area = "";
  let joined = false;
  let end: number;
  const items: Item[] = [];
  const shut = () => joined && (area += `V100H${area.slice(area.lastIndexOf("M") + 1).split(" ")[0]}Z`);
  for (const p of series.points) {
    if (p.t + series.bucketSeconds <= since) continue;
    if ("gap" in p) {
      shut();
      joined = false;
      if (p.t >= from && p.t < to) items.push({ t: p.t, mid: (p.t + Math.min(to, p.t + series.bucketSeconds)) / 2, c: null });
      continue;
    }
    end = Math.min(p.t + series.bucketSeconds, Math.max(updated + 60, from + QUARTER));
    const half = (Math.max(from, p.t) + end) / 2;
    const step = p.c === p.o ? `H${x(end)}` : `H${x(half)}V${y(p.c)}H${x(end)}`;
    path += `${joined ? "V" : `M${x(p.t)} `}${y(p.o)}${step}`;
    area += `${joined ? "V" : `M${x(p.t)} `}${y(p.o)}${step}`;
    joined = true;
    items.push({ t: p.t, mid: p.c === p.o ? half : (half + end) / 2, c: p.c });
  }
  shut();

  return {
    read, items, from, to, updated, last, high, low, path, area, bands, close, x, y,
    change: last - read[0]!.o,
    ratio: (last - read[0]!.o) / read[0]!.o,
    ticks: axisTicks(bottom, top),
    short: read[0]!.t > since + series.bucketSeconds * 2,
  };
}

/** Reads both windows from this site, and again each minute while the page is open. */
function useSeries(stock: string) {
  const [data, setData] = useState<{ "24h": Series; "7d": Series; at: number } | null | "none">(null);
  useEffect(() => {
    let off = false;
    const get = async (range: Range) => {
      const answer = await fetch(`/api/price-history?stock=${stock}&range=${range}`);
      if (!answer.ok) throw new Error(`price history answered ${answer.status}`);
      return (await answer.json()) as Series;
    };
    const load = () =>
      Promise.all([get("24h"), get("7d")]).then(
        ([day, week]) => !off && setData({ "24h": day, "7d": week, at: Math.floor(Date.now() / 1000) }),
        // What is already drawn stays; it says when it was last read.
        () => !off && setData((old) => (old && old !== "none" ? { ...old, at: Math.floor(Date.now() / 1000) } : "none")),
      );
    void load();
    const timer = setInterval(load, 60_000);
    return () => {
      off = true;
      clearInterval(timer);
    };
  }, [stock]);
  return data;
}

/** Two labels on the price axis closer than this many pixels would cover each other. */
const LABEL = 21;
/** A height on the chart that keeps a label inside it. */
const level = (y: number) => `clamp(.7rem, ${y}%, calc(100% - .7rem))`;

/** `testPrice` is the price the loan counts with while a test switch is on, in dollars. */
export function PriceHistory({ stock = "TSLAB", name = "Tesla", testPrice, heading }: { stock?: string; name?: string; testPrice?: number | null; heading?: string }) {
  const data = useSeries(stock);
  const [range, setRange] = useState<Range>("24h");
  const [at, setAt] = useState<number | null>(null);
  // The chart's height in pixels, lower on a phone: it says how far apart two labels must be.
  const [height, setHeight] = useState(112);
  const hint = useId();
  // Seven days are offered once there is more than one day to show.
  const week = !!data && data !== "none" && data["7d"].points.some((p) => !("gap" in p) && p.t < data.at - SPAN["24h"]);
  const shown: Range = week ? range : "24h";
  const series = data && data !== "none" ? data[shown] : null;
  const c = useMemo(() => (series && data && data !== "none" ? chart(series, shown, data.at) : null), [series, shown, data]);

  const title = heading ? <h2 className="sr">{heading}</h2> : null;
  if (data === null) return <div className="history-wait">{title}<p className="small">Reading the price history…</p></div>;
  if (!c || !series || data === "none") return <>{title}<p className="small" data-testid="history-none">No price history to show right now.</p></>;

  const picked = at === null ? null : Math.min(at, c.items.length - 1);
  const point = picked === null ? null : c.items[picked]!;
  const price = point ? point.c : c.last;
  const says = point ? `${dayClock(point.t)}: ${point.c === null ? "no reading" : money(point.c)}` : "";
  const nearest = (share: number) => {
    const t = c.from + Math.min(1, Math.max(0, share)) * (c.to - c.from);
    let best = 0;
    c.items.forEach((p, i) => {
      if (Math.abs(p.mid - t) < Math.abs(c.items[best]!.mid - t)) best = i;
    });
    setAt(best);
  };
  const point_ = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    nearest((e.clientX - box.left) / box.width);
  };
  // A finger lifted, or taken over by the page to scroll, returns to now. A mouse does when it leaves.
  const lift = (e: React.PointerEvent) => e.pointerType !== "mouse" && setAt(null);
  const key = (e: React.KeyboardEvent) => {
    const i = picked ?? c.items.length - 1;
    const to = { ArrowLeft: i - 1, ArrowDown: i - 1, ArrowRight: i + 1, ArrowUp: i + 1, Home: 0, End: c.items.length - 1 }[e.key];
    if (e.key === "Escape") return setAt(null);
    if (to === undefined) return;
    e.preventDefault();
    setAt(Math.min(c.items.length - 1, Math.max(0, to)));
  };
  const change = price === null ? 0 : price - c.read[0]!.o;
  const sign = change > 0.004 ? "+" : change < -0.004 ? "−" : "";
  // Under three days, a date alone would stand twice under the line.
  const axis = shown === "24h" ? clock : c.to - c.from < 3 * 86_400 ? dayClock : (t: number) => when(t, { day: "numeric", month: "short" });
  const over = c.short ? "since first reading" : shown === "24h" ? "in 24 hours" : "in 7 days";
  const zone = new Intl.DateTimeFormat("en-GB", { timeZoneName: "short" }).formatToParts(data.at * 1000).find((p) => p.type === "timeZoneName")?.value;
  const closing = c.close.at(-1);
  const nowY = c.y(c.last);
  const atY = point && point.c !== null ? c.y(point.c) : null;
  const atX = point ? `${c.x(point.mid)}%` : "";
  const clear = (LABEL * 100) / height;
  const nowShown = atY === null || Math.abs(atY - nowY) >= clear;

  return (
    <figure className="history" aria-label={`${name} price over time`} data-testid="price-history">
      {title}
      <div className="quote">
        <span className="share-mark" aria-hidden="true">{stock === "TSLAB" ? <i /> : name[0]}</span>
        <div>
          <p className="ticker"><b>{stock}</b> <span>{name}, tokenized share</span></p>
          <p className="quote-price">
            <b>{price === null ? "No reading" : money(price)}</b>
            {price !== null && <span className={sign === "+" ? "up" : sign ? "down" : ""}>{sign}{money(Math.abs(change))} ({sign}{Math.abs((change / c.read[0]!.o) * 100).toFixed(2)}%)</span>}
            <small>{point ? dayClock(point.t) : data.at - c.updated > STALE ? "last read" : over}</small>
          </p>
        </div>
      </div>
      {testPrice ? <p className="small chart-note"><span className="chip">set for testing</span> Your loan is counted at {money(testPrice)}, not at the price in this chart.</p> : null}
      <div
        className="graph"
        ref={(e) => {
          if (e?.clientHeight && e.clientHeight !== height) setHeight(e.clientHeight);
        }}
        role="slider"
        tabIndex={0}
        aria-label={`${name} price by time`}
        aria-describedby={hint}
        aria-valuemin={0}
        aria-valuemax={c.items.length - 1}
        aria-valuenow={picked ?? c.items.length - 1}
        aria-valuetext={says || `${dayClock(c.read.at(-1)!.t)}: ${money(c.last)}`}
        onPointerMove={point_}
        onPointerDown={point_}
        onPointerUp={lift}
        onPointerCancel={lift}
        onPointerLeave={() => setAt(null)}
        onKeyDown={key}
        onBlur={() => setAt(null)}
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {c.bands.map(([a, b]) => <rect key={a} className="shut" x={c.x(a)} width={c.x(b) - c.x(a)} y="0" height="100" />)}
          {c.ticks.map((t) => <line key={t} className="grid" x1="0" x2="100" y1={c.y(t)} y2={c.y(t)} />)}
          <path className="price-area" d={c.area} />
          <line className="now-line" x1="0" x2="100" y1={nowY} y2={nowY} />
          <path className="price-path" d={c.path} />
          {/* Over the price: the two are often the same figure, and the dashes must still show. */}
          {c.close.map((s) => <line key={s.from} className="closing" x1={c.x(s.from)} x2={c.x(s.to)} y1={c.y(s.price)} y2={c.y(s.price)} />)}
        </svg>
        {c.ticks
          .filter((t) => (!nowShown || Math.abs(c.y(t) - nowY) >= clear) && (atY === null || Math.abs(c.y(t) - atY) >= clear))
          .map((t) => <span key={t} className="mark" style={{ top: `${c.y(t)}%` }}>{money(t)}</span>)}
        {nowShown && <span className="tag now-tag" style={{ top: level(nowY) }}>{money(c.last)}</span>}
        {point && <i className="cross" style={{ left: atX }} />}
        {atY !== null && <i className="dot-on" style={{ left: atX, top: `${atY}%` }} />}
        {atY !== null && <span className="tag at-tag" style={{ top: level(atY) }}>{money(point!.c!)}</span>}
        {point && <span className="tag time-tag" style={{ left: `clamp(3.6rem, ${atX}, calc(100% - 3.6rem))` }}>{dayClock(point.t)}</span>}
      </div>
      {/* The times make room for the pointed one. */}
      <div className="when" aria-hidden="true" style={point ? { visibility: "hidden" } : undefined}><span>{axis(c.from)}</span><span>{axis((c.from + c.to) / 2)}</span><span>{axis(c.to)}</span></div>
      <div className="ranges">
        <Choose label="Period" value={shown} onChange={(r: Range) => (setRange(r), setAt(null))} options={week ? [["24h", "1D"], ["7d", "1W"]] : [["24h", "1D"]]} />
      </div>
      <figcaption className="small" id={hint}>
        {series.label}.{c.bands.length > 0 && " Shaded: US market closed."}
        {closing && ` Dashed: closing price ${money(closing.price)}.`}
        {hourly(data["24h"].points) && " Changes about once an hour."}
        {c.short && ` Recorded since ${dayClock(c.read[0]!.t)}.`}
        {data.at - c.updated > STALE && ` Last reading ${dayClock(c.updated)}.`}
        {` Your time${zone ? ` (${zone})` : ""}.`}
      </figcaption>
    </figure>
  );
}
