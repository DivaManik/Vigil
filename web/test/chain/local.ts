// What the adapter tests need on top of the deployment: a client over the local chain.
import { hardhat } from "viem/chains";
import { ChainVigilClient, type ChainOptions } from "../../src/lib/chain/client.ts";
import { publicClient, RPC, transport } from "./deploy.ts";

export * from "./deploy.ts";

export function client(vault: `0x${string}`, fhe: ChainOptions["fhe"]) {
  return new ChainVigilClient({ vault, chain: hardhat, rpcUrl: RPC, publicClient, fhe, transport: transport() });
}
