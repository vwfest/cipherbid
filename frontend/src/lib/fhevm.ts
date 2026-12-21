import { signLegacyDecryptionPermit } from "@fhevm/sdk/actions/base";
import { bscTestnet as fhevmBscTestnet, sepolia as fhevmSepolia } from "@fhevm/sdk/chains";
import {
  createFhevmClient,
  initFhevmRuntime,
  setFhevmRuntimeConfig,
} from "@fhevm/sdk/viem";
import {
  createPublicClient,
  http,
  type PublicClient,
  type WalletClient,
} from "viem";
import { sepolia } from "viem/chains";

// BSC Testnet (chain 97) has no on-chain KMSGeneration contract, so @fhevm/sdk 0.14.9
// requires the FHE public key + CRS served by the Zama testnet relayer to be verified
// against Sepolia's KMSGeneration contract (same Zama testnet gateway/relayer).
const SEPOLIA_KEY_VERIFICATION_RPC =
  (import.meta.env.VITE_SEPOLIA_RPC_URL as string | undefined) ??
  "https://ethereum-sepolia-rpc.publicnode.com";

let sepoliaKeyVerificationClient: PublicClient | null = null;
function getSepoliaKeyVerificationClient(): PublicClient {
  if (!sepoliaKeyVerificationClient) {
    sepoliaKeyVerificationClient = createPublicClient({
      chain: sepolia,
      transport: http(SEPOLIA_KEY_VERIFICATION_RPC),
    }) as PublicClient;
  }
  return sepoliaKeyVerificationClient;
}

let runtimeReady: Promise<void> | null = null;

async function ensureRuntime(): Promise<void> {
  if (!runtimeReady) {
    // Must run before initFhevmRuntime()/createFhevmClient(); idempotent for identical config.
    setFhevmRuntimeConfig({});
    runtimeReady = initFhevmRuntime().catch((err) => {
      runtimeReady = null;
      throw err;
    });
  }
  return runtimeReady;
}

export async function getFhevmClient(publicClient: PublicClient) {
  await ensureRuntime();
  return createFhevmClient({
    publicClient,
    chain: fhevmBscTestnet,
    options: {
      keyVerification: {
        chain: fhevmSepolia,
        client: getSepoliaKeyVerificationClient(),
      },
    },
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

export async function decryptPublicClearingPriceWithProof(params: {
  publicClient: PublicClient;
  clearingPriceHandle: `0x${string}`;
}) {
  const client = await getFhevmClient(params.publicClient);
  const res = await client.decryptPublicValuesWithSignatures({
    encryptedValues: [params.clearingPriceHandle],
  });
  return {
    clearClearingPrice: BigInt(res.clearValues[0].value as bigint),
    decryptionProof: res.checkSignaturesArgs.decryptionProof as `0x${string}`,
  };
}

export async function decryptPublicFillRatioWithProof(params: {
  publicClient: PublicClient;
  fillDemandHandle: `0x${string}`;
  fillSupplyHandle: `0x${string}`;
}) {
  const client = await getFhevmClient(params.publicClient);
  const res = await client.decryptPublicValuesWithSignatures({
    encryptedValues: [params.fillDemandHandle, params.fillSupplyHandle],
  });
  return {
    clearFillDemand: BigInt(res.clearValues[0].value as bigint),
    clearFillSupply: BigInt(res.clearValues[1].value as bigint),
    decryptionProof: res.checkSignaturesArgs.decryptionProof as `0x${string}`,
  };
}
