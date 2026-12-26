// The two things a script needs from FHE: an encrypted input, and reading back one's own value.
// The fork tests use the local mock instead. The relayer path below has not run yet: it needs
// contracts on testnet (scripts/g1-testnet.ts is the same code path).
import { bytesToHex, type Hex, type LocalAccount, type PublicClient } from 'viem';

export type FheType = 'uint8' | 'uint32' | 'uint64';

export interface Fhe {
  encrypt(
    values: { type: FheType; value: bigint }[],
    contract: Hex,
    user: Hex,
  ): Promise<{ handles: Hex[]; proof: Hex }>;
  /** `signer` must be allowed to read every handle. A zero handle is 0 without asking. */
  decrypt(handles: Hex[], contract: Hex, signer: LocalAccount): Promise<bigint[]>;
}

const ZERO = `0x${'0'.repeat(64)}`;
const hex = (v: string | Uint8Array) => (typeof v === 'string' ? (v as Hex) : bytesToHex(v));

export async function relayerFhe(publicClient: PublicClient): Promise<Fhe> {
  const { bscTestnet } = await import('@fhevm/sdk/chains');
  const { createFhevmClient, setFhevmRuntimeConfig } = await import('@fhevm/sdk/viem');
  setFhevmRuntimeConfig({});
  const fhevm = createFhevmClient({ chain: bscTestnet, publicClient });
  await fhevm.ready;
  return {
    async encrypt(values, contractAddress, userAddress) {
      const input = await fhevm.encryptValues({
        values: values.map((v) => ({ type: v.type, value: v.value })) as never,
        contractAddress,
        userAddress,
      });
      return {
        handles: (input.encryptedValues as readonly (string | Uint8Array)[]).map(hex),
        proof: hex(input.inputProof),
      };
    },
    async decrypt(handles, contractAddress, signer) {
      const wanted = handles.filter((h) => h !== ZERO);
      if (wanted.length === 0) return handles.map(() => 0n);
      const transportKeyPair = await fhevm.generateTransportKeyPair();
      const signedPermit = await fhevm.signLegacyDecryptionPermit({
        contractAddresses: [contractAddress],
        startTimestamp: Math.floor(Date.now() / 1000) - 60,
        durationSeconds: 86_400,
        signerAddress: signer.address,
        signer: { signTypedData: (data: never) => signer.signTypedData(data) },
        transportKeyPair,
      });
      const clear = await fhevm.decryptValues({
        encryptedValues: wanted,
        contractAddress,
        transportKeyPair,
        signedPermit,
      });
      const byHandle = new Map(wanted.map((h, i) => [h, BigInt((clear as never[])[i] as bigint)]));
      return handles.map((h) => byHandle.get(h) ?? 0n);
    },
  };
}
