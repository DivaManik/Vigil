// G1 live run. NOT RUN YET: the owner deferred deployment. Sends real BSC testnet transactions.
//   DEPLOYER_PRIVATE_KEY=... npx hardhat run scripts/g1-testnet.ts --network bscTestnet
import assert from 'node:assert/strict';

import { bscTestnet } from '@fhevm/sdk/chains';
import { createFhevmClient, setFhevmRuntimeConfig } from '@fhevm/sdk/viem';
import { network } from 'hardhat';
import { bytesToHex } from 'viem';

const { viem } = await network.create();
const publicClient = await viem.getPublicClient();
assert.equal(await publicClient.getChainId(), 97);
const [wallet] = await viem.getWalletClients();
const userAddress = wallet!.account.address;

setFhevmRuntimeConfig({});
const fhevm = createFhevmClient({ chain: bscTestnet, publicClient });
await fhevm.ready;

const counter = await viem.deployContract('GateCounter');
console.log('GateCounter', counter.address);

const input = await fhevm.encryptValue({
  value: { type: 'uint32', value: 7 },
  contractAddress: counter.address,
  userAddress,
});
const hex = (v: string | Uint8Array) => (typeof v === 'string' ? (v as `0x${string}`) : bytesToHex(v));
const hash = await counter.write.increment([hex(input.encryptedValue), hex(input.inputProof)]);
await publicClient.waitForTransactionReceipt({ hash });
console.log('increment tx', hash);

const transportKeyPair = await fhevm.generateTransportKeyPair();
const signedPermit = await fhevm.signLegacyDecryptionPermit({
  contractAddresses: [counter.address],
  startTimestamp: Math.floor(Date.now() / 1000) - 60,
  durationSeconds: 86_400,
  signerAddress: userAddress,
  signer: { signTypedData: (data: any) => wallet!.signTypedData(data) },
  transportKeyPair,
});
const [value] = await fhevm.decryptValues({
  encryptedValues: [await counter.read.getCount()],
  contractAddress: counter.address,
  transportKeyPair,
  signedPermit,
});
console.log('user-decrypted', value);
