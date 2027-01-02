// The server cannot know of a connected wallet, so its HTML and the first client render must not show one.
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { UseMyWallet } from "../src/lib/wallet.tsx";

vi.mock("wagmi", async (original) => ({
  ...(await original<typeof import("wagmi")>()),
  useConnection: () => ({ address: "0x4Cf68d3eacAF286fDA74d74ddd0D7eDbcfe44b01", chainId: 97, isConnected: true }),
  useConnect: () => ({ isPending: false }),
  useConnectors: () => [],
  useDisconnect: () => ({}),
}));
vi.mock("../src/lib/vigil/context.tsx", () => ({ useClient: () => ({ preview: false }) }));

describe("Use my wallet before hydration", () => {
  it("renders the button, although a stored connection is already restored", () => {
    const html = renderToString(<UseMyWallet />);
    expect(html).toContain("Connect wallet");
    expect(html).not.toContain("wallet-address");
  });
});
