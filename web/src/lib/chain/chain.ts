// The network the wallets are asked to be on: BSC Testnet, or the local mock chain in browser tests.
import { bscTestnet, hardhat } from "viem/chains";
import { DEPLOYMENT, LOCAL } from "./deployment.ts";

export const CHAIN = LOCAL ? { ...hardhat, name: "Local test chain", rpcUrls: { default: { http: [DEPLOYMENT.rpcUrl] } } } : bscTestnet;
