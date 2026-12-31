// A local fhevm mock chain for the website's chain adapter tests. Run from WSL with the root packages:
//   cd web/chain && node prepare.mjs && npx hardhat build && npx hardhat node
import hardhatToolboxViemPlugin from "@nomicfoundation/hardhat-toolbox-viem";
import fhevmPlugin from "@fhevm/hardhat-plugin-v3";
import { defineConfig } from "hardhat/config";

export default defineConfig({
  plugins: [hardhatToolboxViemPlugin, fhevmPlugin],
  solidity: { version: "0.8.27", settings: { evmVersion: "cancun", optimizer: { enabled: true, runs: 200 } } },
});
