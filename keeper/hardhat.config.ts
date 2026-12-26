// Only for test/chain: compiles the stub contracts and runs a local chain. No network is configured.
import hardhatToolboxViemPlugin from "@nomicfoundation/hardhat-toolbox-viem";
import { defineConfig } from "hardhat/config";

export default defineConfig({
  plugins: [hardhatToolboxViemPlugin],
  solidity: { version: "0.8.27", settings: { evmVersion: "cancun" } },
  paths: {
    sources: "test/contracts",
    tests: { nodejs: "test/chain" },
    artifacts: "../.cache/keeper/artifacts",
    cache: "../.cache/keeper/cache",
  },
});
