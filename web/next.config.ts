import type { NextConfig } from "next";
import { fileURLToPath } from "node:url";

// The repository root has its own lockfile; keep Next inside web/.
const root = fileURLToPath(new URL(".", import.meta.url));

// Cross-origin isolation lets Zama's encryption use more than one thread: hiding a value took half as long
// (10.8 s -> 5.0 s for three settings, 29 December 2026). It means a file from another site is loaded only if
// that site allows it; the site has none today. Browsers ignore it over plain http, except on localhost.
const isolation = [
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
];

const config: NextConfig = { turbopack: { root }, outputFileTracingRoot: root, headers: async () => [{ source: "/:path*", headers: isolation }] };

export default config;
