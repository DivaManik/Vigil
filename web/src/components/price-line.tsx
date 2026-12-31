"use client";
// Every price has a colour; the marker is today's price. The coloured parts depend on private numbers,
// so they are drawn only while the owner has them open.
import { useEffect, useRef } from "react";
import { Icon, usd } from "@/components/ui.tsx";
import { useReveal, useVigil } from "@/lib/vigil/context.tsx";
import type { MarketState, VaultView } from "@/lib/vigil/types";
import { CAUTION, LOCK_TRIGGER_BPS } from "@/lib/vigil/rules/vigil.ts";

export const SHARE = ["20%", "30%", "50%"];
/** The price without a test change, in dollars. The line and the pictures are drawn around it. */
export function realPrice(market: MarketState | undefined): number {
  return market && market.priceCents > 0n ? Number(market.priceCents) / (market.priceMultiplierBps ?? 10_000) * 100 : 400;
}

/** The share prices, in dollars, where the robot does something. Worked out on the owner's side only. */
export function lines(vault: VaultView | null | undefined, strict: boolean) {
  if (!vault) return null;
  const c = CAUTION[vault.choices.caution];
  const stock = Number(vault.stock) / 1e6, debt = Number(vault.debt) / 1e6;
  const at = (hf: number) => ((hf / 1e4) * debt) / (0.7 * stock);
  const owes = debt > 0.005 && stock > 0;
  return {
    lock: stock > 0 && vault.anchorPriceCents > 0n ? (Number(vault.anchorPriceCents) / 100) * (1 + Number(LOCK_TRIGGER_BPS[vault.choices.trigger]) / 1e4) : null,
    guard: owes ? at(Number(strict ? c.weekend : c.defend)) : null,
    urgent: owes ? at(10500) : null,
  };
}

export type Scene = "night" | "rise" | "crash" | "fall" | "safe";

/** Which picture fits the price. With the numbers hidden (`m` null) only the public price is used. */
export function scene(price: number, open: boolean, m: ReturnType<typeof lines>, real: number): Scene {
  if (!open) return "night";
  if (price >= (m?.lock || real * 1.2)) return "rise";
  if (price < (m ? m.urgent || 0 : real * 0.5025)) return "crash";
  return price < (m ? m.guard || 0 : real * 0.7525) ? "fall" : "safe";
}

export function Line({ price, onDrag, onDrop, disabled }: {
  price: number;
  onDrag?: (p: number) => void;
  onDrop?: (p: number) => void;
  disabled?: boolean;
}) {
  const vault = useReveal().values?.vault;
  const state = useVigil();
  const m = lines(vault, !!state?.market.strictTarget);
  // The price is sent once, on the browser's own "change": when the knob is let go or a key moves it.
  const knob = useRef<HTMLInputElement>(null);
  const drop = useRef(onDrop);
  useEffect(() => {
    drop.current = onDrop;
  });
  const live = !!onDrag;
  useEffect(() => {
    const el = knob.current;
    if (!el) return;
    const send = () => drop.current?.(Number(el.value));
    el.addEventListener("change", send);
    return () => el.removeEventListener("change", send);
  }, [live]);
  const real = realPrice(state?.market);
  const LO = real * 0.375, HI = real * 1.625;
  const X = (p: number) => ((Math.min(HI, Math.max(LO, p)) - LO) / (HI - LO)) * 100;
  const g = m?.guard || LO, u = m?.urgent || LO, l = m?.lock || HI;
  const zones: [string, number, number][] | null = m && [["red", u - LO, LO], ["orange", g - u, u], ["mint", l - g, g], ["yellow", HI - l, l]];
  return (
    <figure className={`price${onDrag ? " live" : ""}`} aria-label="Share price, and where the robot steps in">
      <div className="rail">
        <div className={`track${zones ? "" : " fog"}`}>
          {zones?.map(([tone, w, from]) => w > 0 && <i key={tone} className={`t-${tone}`} style={{ left: `${X(from)}%`, width: `${X(from + w) - X(from)}%` }} />)}
        </div>
        <div className="now" style={{ transform: `translateX(${X(price)}cqw)` }}>
          <p>
            <b>{usd(price)}</b>
            {onDrag ? "" : " now"}
          </p>
          {onDrag && (
            <span className="knob">
              <Icon n="slide" />
            </span>
          )}
        </div>
        {onDrag && (
          <input
            ref={knob}
            type="range"
            min={real / 2}
            max={real * 1.5}
            step={real / 100}
            value={price}
            disabled={disabled}
            aria-label="Test share price"
            onChange={(e) => onDrag(Number(e.target.value))}
          />
        )}
      </div>
      {m && vault ? (
        <ul className="keys">
          {m.urgent && (
            <li>
              <i className="t-red" />
              <p><b>Below {usd(m.urgent)}</b> sells what is needed, no penalty</p>
            </li>
          )}
          {m.guard ? (
            <li>
              <i className="t-orange" />
              <p><b>Below {usd(m.guard)}</b> uses your savings first</p>
            </li>
          ) : (
            <li>
              <i className="t-mint" />
              <p><b>You owe nothing</b> so there is nothing to guard</p>
            </li>
          )}
          {m.lock && (
            <li>
              <i className="t-yellow" />
              <p><b>Above {usd(m.lock)}</b> saves {SHARE[vault.choices.share]} of the gain</p>
            </li>
          )}
        </ul>
      ) : (
        <p className="hush">
          <Icon n="privacy" />
          The prices where your robot acts are private. Show your numbers to see them.
        </p>
      )}
    </figure>
  );
}
