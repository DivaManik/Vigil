// The browser's chain client, built from the one deployment file.
import { createPublicClient, http, type PublicClient } from "viem";
import { CHAIN } from "./chain.ts";
import { ChainVigilClient } from "./client.ts";
import { DEPLOYMENT, LOCAL } from "./deployment.ts";
import { type FheFactory, sdkFactory } from "./fhe.ts";

export function createChainClient() {
  const publicClient = createPublicClient({ chain: CHAIN, transport: http(DEPLOYMENT.rpcUrl) }) as PublicClient;
  const fhe: FheFactory = LOCAL
    ? async (wallet, options) => (await (await import("./local-fhe.ts")).localFheFactory(publicClient))(wallet, options)
    : sdkFactory({ publicClient });
  return new ChainVigilClient({ vault: DEPLOYMENT.vault as `0x${string}`, chain: CHAIN, rpcUrl: DEPLOYMENT.rpcUrl, publicClient, fhe });
}
