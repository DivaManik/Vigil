import { guestWallets } from "../src/lib/guest/client.ts";
import { PreviewVigilClient } from "../src/lib/vigil/preview.ts";
import type { Choices } from "../src/lib/vigil/types";
import { UNIT } from "../src/lib/vigil/units.ts";

/** Wednesday 6 January 2027, 10:00 in New York: an ordinary open session. */
export const WEDNESDAY = Date.parse("2027-01-06T15:00:00Z");
export const usd = (n: number) => BigInt(Math.round(n * 1e6));
export const BALANCED: Choices = { trigger: 1, share: 1, caution: 0 };

/** A browser with no guest wallets yet. */
export function setup() {
  guestWallets.forgetAll();
  let now = WEDNESDAY;
  const client = new PreviewVigilClient({ now: () => now, delayMs: 0 });
  return { client, pass: (seconds: number) => void ((now += seconds * 1000), client.refresh()) };
}

/** Guest with 10 shares in a vault and `borrow` test dollars of debt. */
export async function funded(borrow: number, choices: Choices = BALANCED, t = setup()) {
  const { client } = t;
  if (!client.getState().account) await client.tryAsGuest();
  await client.takeTestShares();
  await client.wrap(10n * UNIT);
  await client.openVault(choices);
  await client.deposit(10n * UNIT);
  if (borrow) await client.borrow(usd(borrow));
  return t;
}

export async function run(client: PreviewVigilClient, pricePercent?: number) {
  if (pricePercent) await client.setPriceMultiplier(pricePercent * 100);
  await client.runKeeper();
  const revealed = await client.reveal();
  return { vault: revealed.vault!, code: revealed.history[0]!.code };
}
