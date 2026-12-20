import { signLegacyDecryptionPermit } from "@fhevm/sdk/actions/base";
import { bscTestnet as fhevmBscTestnet } from "@fhevm/sdk/chains";
import { createFhevmClient, initFhevmRuntime } from "@fhevm/sdk/viem";
import type { PublicClient, WalletClient } from "viem";

let runtimeReady: Promise<void> | null = null;

async function ensureRuntime(): Promise<void> {
  if (!runtimeReady) {
    runtimeReady = initFhevmRuntime();
  }
  return runtimeReady;
}

export async function getFhevmClient(publicClient: PublicClient) {
  await ensureRuntime();
  return createFhevmClient({
    publicClient,
    chain: fhevmBscTestnet,
  });
}

export async function encryptSealedBid(params: {
  publicClient: PublicClient;
  contractAddress: `0x${string}`;
  userAddress: `0x${string}`;
  bidAmountMicro: bigint;
  maxPriceMicro: bigint;
}) {
  const client = await getFhevmClient(params.publicClient);
  const { encryptedValues, inputProof } = await client.encryptValues({
    values: [
      { type: "euint64", value: params.bidAmountMicro },
      { type: "euint64", value: params.maxPriceMicro },
    ],
    contractAddress: params.contractAddress,
    userAddress: params.userAddress,
  });
  return {
    encBidAmount: encryptedValues[0] as `0x${string}`,
    encMaxPrice: encryptedValues[1] as `0x${string}`,
    inputProof: inputProof as `0x${string}`,
  };
}

export async function decryptUserHandles(params: {
  publicClient: PublicClient;
  walletClient: WalletClient;
  contractAddress: `0x${string}`;
  userAddress: `0x${string}`;
  handles: readonly `0x${string}`[];
}): Promise<bigint[]> {
  const nonZeroIndices: number[] = [];
  const nonZeroHandles: `0x${string}`[] = [];

  params.handles.forEach((h, i) => {
    if (h && !/^0x0+$/.test(h)) {
      nonZeroIndices.push(i);
      nonZeroHandles.push(h);
    }
  });

  const results = params.handles.map(() => 0n);
  if (nonZeroHandles.length === 0) return results;

  const client = await getFhevmClient(params.publicClient);
  const transportKeyPair = await client.generateTransportKeyPair();

  const startTimestamp = Math.floor(Date.now() / 1000);
  const durationSeconds = 86400;

  const signedPermit = await signLegacyDecryptionPermit(client, {
    transportKeyPair,
    contractAddresses: [params.contractAddress],
    startTimestamp,
    durationSeconds,
    signerAddress: params.userAddress,
    signer: params.walletClient,
  });

  const decrypted = await client.decryptValues({
    encryptedValues: nonZeroHandles,
    contractAddress: params.contractAddress,
    transportKeyPair,
    signedPermit,
  });

  nonZeroIndices.forEach((origIdx, k) => {
    results[origIdx] = BigInt(decrypted[k].value as bigint);
  });

  return results;
}

export async function decryptPublicTotalsWithProof(params: {
  publicClient: PublicClient;
  totalRaisedHandle: `0x${string}`;
  totalSoldHandle: `0x${string}`;
}) {
  const client = await getFhevmClient(params.publicClient);
  const res = await client.decryptPublicValuesWithSignatures({
    encryptedValues: [params.totalRaisedHandle, params.totalSoldHandle],
  });
  return {
    clearTotalRaised: BigInt(res.clearValues[0].value as bigint),
    clearTotalSold: BigInt(res.clearValues[1].value as bigint),
    decryptionProof: res.checkSignaturesArgs.decryptionProof as `0x${string}`,
  };
}
