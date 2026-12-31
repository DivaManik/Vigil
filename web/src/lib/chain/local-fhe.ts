// Encryption against the local fhevm mock: the SDK's cleartext transport, no real FHE.
import { cleartext } from "@zama-fhe/sdk";
import { hardhat as preset } from "@zama-fhe/sdk/chains";
import { parseAbi, type PublicClient } from "viem";
import { type FheFactory, sdkFactory } from "./fhe.ts";

const DOMAIN = parseAbi(["function eip712Domain() view returns (bytes1,string,string,uint256,address,bytes32,uint256[])"]);

/** The SDK's local preset names the verifying contracts of another mock, so this chain is asked for its own. */
export async function localFheFactory(publicClient: PublicClient): Promise<FheFactory> {
  const domain = (address: `0x${string}`) => publicClient.readContract({ address, abi: DOMAIN, functionName: "eip712Domain" });
  const [kms, input] = await Promise.all([domain(preset.kmsContractAddress), domain(preset.inputVerifierContractAddress)]);
  const chain = {
    ...preset,
    gatewayChainId: Number(kms[3]),
    verifyingContractAddressDecryption: kms[4],
    verifyingContractAddressInputVerification: input[4],
  };
  return sdkFactory({ chain, publicClient, relayer: cleartext() });
}
