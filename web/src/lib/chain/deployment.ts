// The one deployment file. While `vault` is empty the site runs on the preview adapter. Every other
// contract address is read from the vault itself.
import file from "./deployment.json";

export const LOCAL_CHAIN_ID = 31337;

export interface Deployment {
  chainId: number;
  rpcUrl: string;
  vault: `0x${string}` | "";
  /** Written by the deployment tooling for the keeper; the site does not read them. */
  deployBlock?: number;
  contracts?: Record<string, string>;
}

/**
 * For browser tests only: NEXT_PUBLIC_LOCAL_VAULT points a build at a local mock chain. It can select nothing
 * but chain 31337, so it cannot redirect a real deployment.
 */
const localVault = process.env.NEXT_PUBLIC_LOCAL_VAULT as `0x${string}` | undefined;

export const DEPLOYMENT: Deployment = localVault
  ? { chainId: LOCAL_CHAIN_ID, rpcUrl: process.env.NEXT_PUBLIC_LOCAL_RPC ?? "http://127.0.0.1:8545", vault: localVault }
  : (file as Deployment);
export const DEPLOYED = DEPLOYMENT.vault !== "";
export const LOCAL = DEPLOYMENT.chainId === LOCAL_CHAIN_ID;
