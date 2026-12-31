// Tests against a running local fhevm mock chain; see chain/hardhat.config.ts. Not part of `npm test`.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: { include: ["test/chain/**/*.itest.ts"], fileParallelism: false, maxWorkers: 1, testTimeout: 120_000, hookTimeout: 180_000 },
});
