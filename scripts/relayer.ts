// deploy/lib/fhe.ts plus public decryption, which only the live checks need.
import { bytesToHex, type Hex, type PublicClient } from 'viem';

import { relayerFhe, testnetOptions } from '../deploy/lib/fhe.ts';
import type { Relayer } from './live-gates-core.ts';

const hex = (v: string | Uint8Array) => (typeof v === 'string' ? (v as Hex) : bytesToHex(v));

export async function relayerWithPublic(publicClient: PublicClient): Promise<Relayer> {
  const { bscTestnet } = await import('@fhevm/sdk/chains');
  const { createFhevmClient } = await import('@fhevm/sdk/viem');
  const base = await relayerFhe(publicClient);
  const fhevm = createFhevmClient({ chain: bscTestnet, publicClient, options: await testnetOptions() });
  await fhevm.ready;
  return {
    ...base,
    async publicDecrypt(handle) {
      const result = await fhevm.decryptPublicValuesWithSignatures({ encryptedValues: [handle] });
      return {
        value: BigInt(result.clearValues[0].value as bigint),
        proof: hex(result.checkSignaturesArgs.decryptionProof),
      };
    },
  };
}
