// Encryption and user decryption through @zama-fhe/sdk, behind the little the adapter needs.
import type { FheChain } from "@zama-fhe/sdk/chains";
import type { Address, Hex, PublicClient, WalletClient } from "viem";
import { siteKey } from "../fhe-key/browser.ts";

export interface Handle {
  handle: Hex;
  contract: Address;
}

export interface Fhe {
  encrypt(type: "euint8" | "euint64", values: bigint[], contract: Address, user: Address): Promise<{ handles: Hex[]; proof: Hex }>;
  /** Signs once for these contracts; later decryptions of their values need no further signature. */
  permit(contracts: Address[]): Promise<void>;
  /** Clear values by handle. An untouched (zero) handle is 0 without asking. */
  decrypt(items: Handle[]): Promise<bigint[]>;
  /** Lets go of the encrypt worker when this one is being replaced. */
  dispose?(): void;
}

export type FheFactory = (wallet: WalletClient, options: { remember: boolean }) => Promise<Fhe>;

const ZERO = `0x${"0".repeat(64)}`;

export interface SdkSetup {
  chain?: FheChain;
  publicClient: PublicClient;
  /** Tests pass the cleartext transport of the local mock; the browser uses Zama's relayer. */
  relayer?: unknown;
}

export function sdkFactory({ chain, publicClient, relayer }: SdkSetup): FheFactory {
  return async (walletClient, { remember }) => {
    const [{ ZamaSDK, MemoryStorage, indexedDBStorage }, { createConfig }, chains, web] = await Promise.all([
      import("@zama-fhe/sdk"),
      import("@zama-fhe/sdk/viem"),
      import("@zama-fhe/sdk/chains"),
      relayer ? null : import("@zama-fhe/sdk/web"),
    ]);
    const fheChain = chain ?? chains.bscTestnet;
    // Never the SDK's own download, which can wait for ever (lib/fhe-key). Without the key this wallet can
    // still read; hiding a value says so instead.
    const key = relayer
      ? undefined
      : await siteKey(fheChain.relayerUrl, fheChain.id).catch((error: unknown) => {
          console.warn("Vigil: encryption key:", error);
          return null;
        });
    const sdk = new ZamaSDK(
      createConfig({
        chains: [fheChain],
        publicClient,
        walletClient,
        storage: remember && typeof indexedDB !== "undefined" ? indexedDBStorage : new MemoryStorage(),
        relayers: { [fheChain.id]: (relayer ?? web!.web(key ? { fheEncryptionKey: key as never } : {})) as never },
      }),
    );
    return {
      async encrypt(type, values, contractAddress, userAddress) {
        if (key === null) throw new Error("The encryption key could not be downloaded.");
        const result = await sdk.encrypt({ values: values.map((value) => ({ type, value })), contractAddress, userAddress });
        return { handles: [...result.encryptedValues] as Hex[], proof: result.inputProof };
      },
      async permit(contracts) {
        await sdk.permits.grantPermit(contracts);
      },
      async decrypt(items) {
        const wanted = items.filter((i) => i.handle !== ZERO);
        const clear = wanted.length
          ? await sdk.decryption.decryptValues(wanted.map((i) => ({ encryptedValue: i.handle, contractAddress: i.contract })))
          : {};
        return items.map((i) => BigInt((clear as Record<string, bigint | boolean>)[i.handle] ?? 0));
      },
      dispose() {
        sdk.dispose();
      },
    };
  };
}
