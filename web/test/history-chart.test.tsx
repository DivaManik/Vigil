// @vitest-environment jsdom
// The price chart: steps only where a price was read, its figures, and what it says with little or no data.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chart, hourly, PriceHistory, type Series } from "../src/components/price-history.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Wednesday 6 January 2027, 15:00 UTC: the US market is open. */
const NOW = Date.parse("2027-01-06T15:00:00Z") / 1000;
const flat = (t: number, price: number) => ({ t, o: price, h: price, l: price, c: price });
const series = (points: Series["points"], more: Partial<Series> = {}): Series => ({
  label: "Venus price on BNB Chain mainnet",
  bucketSeconds: 300,
  updatedAt: [...points].reverse().find((p) => !("gap" in p))?.t ?? null,
  points,
  closes: [],
  ...more,
});

describe("what is drawn", () => {
  it("breaks the line at a gap and never slopes", () => {
    const c = chart(series([flat(NOW - 900, 380), { t: NOW - 600, gap: true }, flat(NOW - 300, 382)]), "24h", NOW)!;
    expect(c.path.match(/M/g)).toHaveLength(2);
    expect(c.path).not.toMatch(/L/);
    expect([c.high, c.low, c.last, c.change]).toEqual([382, 380, 382, 2]);
    expect(c.short).toBe(true);
  });

  it("fits the axis to the prices, so a real move of under a dollar shows", () => {
    const c = chart(series([flat(NOW - 900, 383.12), flat(NOW - 600, 383.9), flat(NOW - 300, 384.59)]), "24h", NOW)!;
    expect(c.y(383.12) - c.y(384.59)).toBeGreaterThan(40);
    expect(c.y(384.59)).toBeGreaterThan(5);
    expect(c.y(383.12)).toBeLessThan(95);
    expect(c.ticks).toEqual([383, 384, 385]);
  });

  it("keeps tiny noise small: the axis never spans less than 0.8% of the price", () => {
    const c = chart(series([flat(NOW - 600, 400), flat(NOW - 300, 400.03)]), "24h", NOW)!;
    expect(c.y(400) - c.y(400.03)).toBeLessThan(2);
    expect(new Set(c.ticks).size).toBe(c.ticks.length);
    expect(c.ticks.length).toBeGreaterThanOrEqual(2);
  });

  it("keeps the closing line on the axis when it is away from the prices", () => {
    const c = chart(series([flat(NOW - 3_600, 390), flat(NOW - 300, 390)], { closes: [{ session: NOW - 1_800, price: 380, recorded: 380 }] }), "24h", NOW)!;
    expect(c.y(380)).toBeGreaterThan(0);
    expect(c.y(380)).toBeLessThan(100);
  });

  it("says the source changes about once an hour only when the record shows it", () => {
    const every = (step: number) => [0, 1, 2, 3, 4].map((i) => flat(NOW - 5 * step + i * step, 380 + i));
    expect(hourly(every(3_600))).toBe(true);
    expect(hourly(every(300))).toBe(false);
    expect(hourly(every(3_600).slice(0, 3))).toBe(false);
    expect(hourly([flat(NOW - 7_200, 380), { t: NOW - 3_600, gap: true }, flat(NOW, 381)])).toBe(false);
  });

  it("shades the closed market and draws the closing price until it opens", () => {
    const closeAt = Date.parse("2027-01-05T21:00:00Z") / 1000;
    const points = Array.from({ length: 288 }, (_, i) => flat(NOW - 86_400 + i * 300, 390));
    const c = chart(series(points, { closes: [{ session: closeAt, price: 389, recorded: 390 }] }), "24h", NOW)!;
    const reopens = Date.parse("2027-01-06T14:30:00Z") / 1000;
    expect(c.bands).toEqual([[closeAt, reopens]]);
    expect(c.close).toEqual([{ from: closeAt, price: 390, to: reopens }]);
  });

  it("fills under each stretch of the line and no further", () => {
    const c = chart(series([flat(NOW - 900, 380), { t: NOW - 600, gap: true }, flat(NOW - 300, 382)]), "24h", NOW)!;
    expect(c.area.match(/M/g)).toHaveLength(2);
    expect(c.area.match(/V100H[\d.]+Z/g)).toHaveLength(2);
    expect(c.items.map((i) => i.c)).toEqual([380, null, 382]);
  });

  it("has nothing to draw without a price in the window", () => {
    expect(chart(series([]), "24h", NOW)).toBeNull();
    expect(chart(series([flat(NOW - 3 * 86_400, 390)]), "24h", NOW)).toBeNull();
  });
});

describe("on the page", () => {
  const answer = (body: Series) => vi.stubGlobal("fetch", async () => Response.json(body));

  it("is one quiet line without data or on an error", async () => {
    answer(series([]));
    render(<PriceHistory />);
    expect(await screen.findByTestId("history-none")).toBeTruthy();
    cleanup();
    vi.stubGlobal("fetch", async () => Promise.reject(new Error("offline")));
    render(<PriceHistory />);
    expect(await screen.findByTestId("history-none")).toBeTruthy();
  });

  it("draws the closing price over the price line, so it shows when the two are equal", async () => {
    const now = Math.floor(Date.now() / 1000);
    answer(series([flat(now - 600, 385), flat(now - 300, 385)], { closes: [{ session: now - 450, price: 385, recorded: 385 }] }));
    render(<PriceHistory />);
    const figure = await screen.findByTestId("price-history");
    const order = [...figure.querySelectorAll("svg .price-path, svg .closing")].map((e) => e.getAttribute("class"));
    expect(order).toEqual(["price-path", "closing"]);
  });

  it("reads out a time by keyboard, says since when, and warns of a test price", async () => {
    const now = Math.floor(Date.now() / 1000);
    answer(series([flat(now - 600, 380), flat(now - 300, 382)]));
    render(<PriceHistory testPrice={268} />);
    const slider = await screen.findByRole("slider");
    fireEvent.keyDown(slider, { key: "Home" });
    expect(slider.getAttribute("aria-valuetext")).toContain("$380.00");
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(slider.getAttribute("aria-valuetext")).toContain("$382.00");
    const quote = () => screen.getByTestId("price-history").querySelector(".quote-price")!.textContent;
    fireEvent.keyDown(slider, { key: "Home" });
    expect(quote()).toContain("$380.00$0.00 (0.00%)");
    fireEvent.keyDown(slider, { key: "Escape" });
    expect(quote()).toContain("$382.00+$2.00 (+0.53%)since first reading");
    const text = screen.getByTestId("price-history").textContent!;
    expect(text).toContain("Venus price on BNB Chain mainnet");
    expect(text).toContain("Recorded since");
    expect(text).toContain("counted at $268.00");
    expect(text).not.toContain("once an hour");
    expect(screen.getByRole("button", { name: "1D" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "1W" })).toBeNull();
  });

  it("names the share, keeps a readable heading, and offers a week only when one is recorded", async () => {
    const now = Math.floor(Date.now() / 1000);
    answer(series([flat(now - 2 * 86_400, 380), flat(now - 300, 382)]));
    render(<PriceHistory heading="The share price over time" />);
    const figure = await screen.findByTestId("price-history");
    expect(screen.getByRole("heading", { name: "The share price over time" }).className).toBe("sr");
    expect(figure.textContent).toContain("TSLAB Tesla, tokenized share");
    expect(figure.querySelector(".share-mark i")).toBeTruthy();
    expect(screen.getByRole("button", { name: "1W" })).toBeTruthy();
    expect(figure.querySelector(".now-tag")!.textContent).toBe("$382.00");
  });

  it("says there is no reading in a gap, and returns to now when a finger lifts", async () => {
    const now = Math.floor(Date.now() / 1000);
    answer(series([flat(now - 900, 380), { t: now - 600, gap: true }, flat(now - 300, 382)]));
    render(<PriceHistory />);
    const slider = await screen.findByRole("slider");
    const figure = screen.getByTestId("price-history");
    fireEvent.keyDown(slider, { key: "Home" });
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(slider.getAttribute("aria-valuetext")).toContain("no reading");
    expect(figure.querySelector(".quote-price")!.textContent).toContain("No reading");
    expect(figure.querySelector(".at-tag, .dot-on")).toBeNull();
    expect(figure.querySelector(".cross")).toBeTruthy();
    expect(figure.querySelector(".time-tag")).toBeTruthy();
    // jsdom has no PointerEvent, so the kind of pointer is set by hand.
    const lifted = new Event("pointerup", { bubbles: true });
    Object.assign(lifted, { pointerType: "touch" });
    fireEvent(slider, lifted);
    expect(figure.querySelector(".cross")).toBeNull();
    expect(figure.querySelector(".quote-price")!.textContent).toContain("$382.00");
  });
});
