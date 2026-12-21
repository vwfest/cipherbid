import deployment from "./deployment.json";

export const BSC_TESTNET_CHAIN_ID = 97;
export const BSC_TESTNET_RPC_URLS = [
  "https://bsc-testnet-dataseed.bnbchain.org",
  "https://bsc-testnet.publicnode.com",
  "https://bsc-testnet-rpc.publicnode.com",
  "https://data-seed-prebsc-1-s1.bnbchain.org:8545",
] as const;
export const BSC_TESTNET_RPC_URL = BSC_TESTNET_RPC_URLS[0];
export const BSCSCAN_BASE = "https://testnet.bscscan.com";
export const BNB_FAUCET_URL = "https://www.bnbchain.org/en/testnet-faucet";

export const MAX_UINT64 = 18_446_744_073_709_551_615n;
export const SETTLEMENT_TIMEOUT_SEC = 7n * 86400n;
export const MAX_SINGLE_TX_SETTLE = 4n;
export const MAX_DEMAND_BATCH = 2n;
export const PRICE_TICK_COUNT = 8;

export const ADDRESSES = {
  usdcMock: (deployment.usdcMock || "0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC") as `0x${string}`,
  cUsdcMock: (deployment.cUsdcMock || "0xbD875FBC6048461f703691793049Da082CeF9e78") as `0x${string}`,
  saleToken: (import.meta.env.VITE_SALE_TOKEN_ADDRESS || deployment.saleToken || "") as `0x${string}` | "",
  saleContract: (import.meta.env.VITE_SALE_CONTRACT_ADDRESS || deployment.saleContract || "") as `0x${string}` | "",
};

export const ZAMA_BSC_PROTOCOL = {
  acl: "0x9Adac873Ae2f737AF011f0778305Cff0B220ac36",
  executor: "0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08",
  kmsVerifier: "0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB",
  wrapperRegistry: "0x84c5B9669b1BA109D31096c64AFEF1473Ac4Db43",
} as const;

export const TOKEN_DECIMALS = 6;
export const TOKEN_UNIT = 1_000_000n;

export const USDC_MOCK_ABI = [
  {
    name: "mint",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    name: "approve",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    name: "balanceOf",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    name: "allowance",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

export const CUSDC_MOCK_ABI = [
  {
    name: "wrap",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bytes32" }],
  },
  {
    name: "setOperator",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "operator", type: "address" },
      { name: "until", type: "uint48" },
    ],
    outputs: [],
  },
  {
    name: "isOperator",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "holder", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    name: "confidentialBalanceOf",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "bytes32" }],
  },
] as const;

export const SALE_TOKEN_ABI = [
  {
    name: "faucetMint",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "amount", type: "uint64" }],
    outputs: [{ name: "", type: "bytes32" }],
  },
  {
    name: "mint",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint64" },
    ],
    outputs: [{ name: "", type: "bytes32" }],
  },
  {
    name: "setOperator",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "operator", type: "address" },
      { name: "until", type: "uint48" },
    ],
    outputs: [],
  },
  {
    name: "confidentialBalanceOf",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "bytes32" }],
  },
  { type: "error", name: "InvalidMintAmount", inputs: [{ name: "amount", type: "uint64" }] },
  { type: "error", name: "SupplyCapExceeded", inputs: [{ name: "currentSupply", type: "uint64" }, { name: "requested", type: "uint64" }] },
  { type: "error", name: "FaucetCapExceeded", inputs: [{ name: "requested", type: "uint64" }, { name: "maxPerCall", type: "uint64" }] },
  { type: "error", name: "UnauthorizedMinter", inputs: [{ name: "caller", type: "address" }] },
] as const;

export const SEALED_BID_SALE_ABI = [
  {
    name: "saleCount",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    name: "getSale",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "saleId", type: "uint256" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "title", type: "string" },
          { name: "seller", type: "address" },
          { name: "saleToken", type: "address" },
          { name: "totalTokensForSale", type: "uint64" },
          { name: "reservePrice", type: "uint64" },
          { name: "maxBidPerWallet", type: "uint64" },
          { name: "startTime", type: "uint64" },
          { name: "endTime", type: "uint64" },
          { name: "maxBidders", type: "uint16" },
          { name: "bidBondWei", type: "uint256" },
          { name: "priceTickSize", type: "uint64" },
          { name: "clearingPrice", type: "uint64" },
          { name: "settlementOffset", type: "uint32" },
          { name: "demandCount", type: "uint256" },
          { name: "settledCount", type: "uint256" },
          { name: "status", type: "uint8" },
          { name: "paymentProceedsWithdrawn", type: "bool" },
          { name: "unsoldTokensWithdrawn", type: "bool" },
          { name: "publicTotalsEnabled", type: "bool" },
          { name: "publicTotalsFinalized", type: "bool" },
          { name: "clearingComputed", type: "bool" },
          { name: "fillRatioFinalized", type: "bool" },
          { name: "proRataEnabled", type: "bool" },
          { name: "independentFills", type: "bool" },
          { name: "clearFillDemand", type: "uint64" },
          { name: "clearFillSupply", type: "uint64" },
          { name: "clearTotalRaised", type: "uint64" },
          { name: "clearTotalSold", type: "uint64" },
        ],
      },
    ],
  },
  {
    name: "getBidderCount",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "saleId", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    name: "getMyBidHandles",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "saleId", type: "uint256" },
      { name: "bidder", type: "address" },
    ],
    outputs: [
      { name: "deposit", type: "bytes32" },
      { name: "maxPrice", type: "bytes32" },
      { name: "allocatedTokens", type: "bytes32" },
      { name: "actualCost", type: "bytes32" },
      { name: "refund", type: "bytes32" },
      { name: "exists", type: "bool" },
      { name: "tokensClaimed", type: "bool" },
      { name: "refundClaimed", type: "bool" },
    ],
  },
  {
    name: "getEncryptedSaleTotals",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "saleId", type: "uint256" }],
    outputs: [
      { name: "totalRaised", type: "bytes32" },
      { name: "totalSold", type: "bytes32" },
      { name: "unsoldTokens", type: "bytes32" },
    ],
  },
  {
    name: "createSale",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "title", type: "string" },
      { name: "saleToken", type: "address" },
      { name: "totalTokensForSale", type: "uint64" },
      { name: "reservePrice", type: "uint64" },
      { name: "maxBidPerWallet", type: "uint64" },
      { name: "startTime", type: "uint64" },
      { name: "endTime", type: "uint64" },
      { name: "maxBidders", type: "uint16" },
      { name: "bidBondWei", type: "uint256" },
      { name: "priceTickSize", type: "uint64" },
    ],
    outputs: [{ name: "saleId", type: "uint256" }],
  },
  {
    name: "submitBid",
    type: "function",
    stateMutability: "payable",
    inputs: [
      { name: "saleId", type: "uint256" },
      { name: "encBidAmount", type: "bytes32" },
      { name: "encMaxPrice", type: "bytes32" },
      { name: "inputProof", type: "bytes" },
    ],
    outputs: [],
  },
  {
    name: "closeSale",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "saleId", type: "uint256" }],
    outputs: [],
  },
  {
    name: "beginClearing",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "saleId", type: "uint256" }],
    outputs: [],
  },
  {
    name: "discoverClearing",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "saleId", type: "uint256" }],
    outputs: [],
  },
  {
    name: "accumulateDemandBatch",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "saleId", type: "uint256" },
      { name: "batchSize", type: "uint256" },
    ],
    outputs: [],
  },
  {
    name: "computeClearingPrice",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "saleId", type: "uint256" }],
    outputs: [],
  },
  {
    name: "finalizeClearingPrice",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "saleId", type: "uint256" },
      { name: "clearClearingPrice", type: "uint64" },
      { name: "decryptionProof", type: "bytes" },
    ],
    outputs: [],
  },
  {
    name: "getEncryptedClearingPrice",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "saleId", type: "uint256" }],
    outputs: [{ name: "", type: "bytes32" }],
  },
  {
    name: "getEncryptedFillRatioInputs",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "saleId", type: "uint256" }],
    outputs: [
      { name: "fillDemand", type: "bytes32" },
      { name: "fillSupply", type: "bytes32" },
    ],
  },
  {
    name: "finalizeFillRatio",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "saleId", type: "uint256" },
      { name: "clearFillDemand", type: "uint64" },
      { name: "clearFillSupply", type: "uint64" },
      { name: "decryptionProof", type: "bytes" },
    ],
    outputs: [],
  },
  {
    name: "getPriceLadder",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "saleId", type: "uint256" }],
    outputs: [{ name: "ticks", type: "uint64[8]" }],
  },
  {
    name: "settleSale",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "saleId", type: "uint256" }],
    outputs: [],
  },
  {
    name: "settleBatch",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "saleId", type: "uint256" },
      { name: "batchSize", type: "uint256" },
    ],
    outputs: [],
  },
  {
    name: "cancelUnsettledSale",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "saleId", type: "uint256" }],
    outputs: [],
  },
  {
    name: "finalizePublicTotals",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "saleId", type: "uint256" },
      { name: "clearTotalRaised", type: "uint64" },
      { name: "clearTotalSold", type: "uint64" },
      { name: "decryptionProof", type: "bytes" },
    ],
    outputs: [],
  },
  {
    name: "claim",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "saleId", type: "uint256" }],
    outputs: [],
  },
  {
    name: "claimRefund",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "saleId", type: "uint256" }],
    outputs: [],
  },
  {
    name: "claimTokens",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "saleId", type: "uint256" }],
    outputs: [],
  },
  {
    name: "withdrawPaymentProceeds",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "saleId", type: "uint256" }],
    outputs: [],
  },
  {
    name: "withdrawUnsoldTokens",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "saleId", type: "uint256" }],
    outputs: [],
  },
  {
    name: "withdrawCancelledTokens",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "saleId", type: "uint256" }],
    outputs: [],
  },
  // Custom errors for crisp human-readable decoding
  { type: "error", name: "InvalidSaleParams", inputs: [] },
  { type: "error", name: "InvalidBidBond", inputs: [{ name: "sent", type: "uint256" }, { name: "required", type: "uint256" }] },
  { type: "error", name: "SaleNotOpen", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "SaleNotStarted", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "SaleAlreadyEnded", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "SaleStillActive", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "SaleNotClosed", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "SaleNotDiscovering", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "SaleNotSettling", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "SaleNotSettled", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "SaleNotCancelled", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "SaleNotClaimableForRefund", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "SettlementTimeoutNotReached", inputs: [{ name: "saleId", type: "uint256" }, { name: "unlockTime", type: "uint64" }] },
  { type: "error", name: "CannotCancelSale", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "UsePaginatedSettlement", inputs: [{ name: "bidderCount", type: "uint256" }, { name: "maxSingleTx", type: "uint16" }] },
  { type: "error", name: "UsePaginatedDemand", inputs: [{ name: "bidderCount", type: "uint256" }, { name: "maxDemandBatch", type: "uint16" }] },
  { type: "error", name: "DemandIncomplete", inputs: [{ name: "saleId", type: "uint256" }, { name: "demandCount", type: "uint256" }, { name: "bidderCount", type: "uint256" }] },
  { type: "error", name: "ClearingNotComputed", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "ClearingAlreadyComputed", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "ClearingAlreadyFinalized", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "InvalidClearingTick", inputs: [{ name: "clearingPrice", type: "uint64" }] },
  { type: "error", name: "FillRatioNotReady", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "FillRatioAlreadyFinalized", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "PublicFillRatioDisabled", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "InvalidFillRatio", inputs: [{ name: "clearFillDemand", type: "uint64" }, { name: "clearFillSupply", type: "uint64" }] },
  { type: "error", name: "NotSeller", inputs: [{ name: "caller", type: "address" }] },
  { type: "error", name: "MaxBiddersReached", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "BidAlreadySubmitted", inputs: [{ name: "saleId", type: "uint256" }, { name: "bidder", type: "address" }] },
  { type: "error", name: "NoBidFound", inputs: [{ name: "saleId", type: "uint256" }, { name: "bidder", type: "address" }] },
  { type: "error", name: "RefundAlreadyClaimed", inputs: [{ name: "saleId", type: "uint256" }, { name: "bidder", type: "address" }] },
  { type: "error", name: "TokensAlreadyClaimed", inputs: [{ name: "saleId", type: "uint256" }, { name: "bidder", type: "address" }] },
  { type: "error", name: "AlreadyClaimed", inputs: [{ name: "saleId", type: "uint256" }, { name: "bidder", type: "address" }] },
  { type: "error", name: "PaymentAlreadyWithdrawn", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "UnsoldAlreadyWithdrawn", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "PublicTotalsDisabled", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "PublicTotalsAlreadyFinalized", inputs: [{ name: "saleId", type: "uint256" }] },
  { type: "error", name: "OperatorNotApproved", inputs: [{ name: "holder", type: "address" }, { name: "operator", type: "address" }] },
] as const;

export function formatMicro(val: bigint, decimals = 2): string {
  const whole = val / TOKEN_UNIT;
  const frac = val % TOKEN_UNIT;
  const fracStr = frac.toString().padStart(6, "0").slice(0, decimals);
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return decimals > 0 ? `${wholeStr}.${fracStr}` : wholeStr;
}

/**
 * Strict decimal parser: rejects malformed strings like "1.2.3" or negative numbers.
 * Returns null if invalid or exceeds uint64.
 */
export function parseMicroStrict(input: string): bigint | null {
  const trimmed = input.trim();
  if (!/^\d+(?:\.\d{1,6})?$/.test(trimmed)) return null;
  const [wholePart, fracPart = ""] = trimmed.split(".");
  const paddedFrac = (fracPart + "000000").slice(0, 6);
  const val = BigInt(wholePart) * TOKEN_UNIT + BigInt(paddedFrac);
  if (val > MAX_UINT64) return null;
  return val;
}

export function shortAddr(addr: string): string {
  if (!addr || addr.length < 10) return addr;
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

export function shortHandle(handle: string): string {
  if (!handle || /^0x0+$/.test(handle)) return "Unset";
  return `${handle.slice(0, 10)}...${handle.slice(-6)}`;
}

export function isNonZeroHandle(handle: string | null | undefined): boolean {
  return Boolean(handle && !/^0x0+$/.test(handle));
}

export function formatWalletError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "Unknown error");
  if (/User rejected|User denied|ACTION_REJECTED|4001/i.test(raw)) {
    return "Transaction cancelled in your wallet.";
  }
  if (/insufficient funds|gas required exceeds allowance/i.test(raw)) {
    return "You need a little free tBNB for gas on BNB Testnet. Claim free tBNB at bnbchain.org/en/testnet-faucet.";
  }
  if (/BidAlreadySubmitted/i.test(raw)) return "You already submitted a sealed bid for this sale.";
  if (/SaleAlreadyEnded/i.test(raw)) return "Bidding has ended for this sale.";
  if (/SaleNotStarted/i.test(raw)) return "This sale has not opened yet.";
  if (/SaleStillActive/i.test(raw)) return "This sale is still open—wait for the countdown to finish.";
  if (/InvalidClearingTick/i.test(raw)) return "The KMS-verified clearing price must match a published ladder tick.";
  if (/UsePaginatedSettlement/i.test(raw)) return "This sale has more than 4 bidders—use batch settlement.";
  if (/FillRatioNotReady/i.test(raw)) return "Lock the KMS-verified fill ratio before settling a 3+ bidder sale.";
  if (/PublicFillRatioDisabled/i.test(raw)) return "Fill-ratio publication stays disabled for sales with fewer than 3 bidders.";
  if (/UsePaginatedDemand/i.test(raw)) return "This sale has more than 2 bidders—use batched FHE demand discovery.";
  if (/DemandIncomplete/i.test(raw)) return "Finish accumulating encrypted demand before computing the clearing price.";
  if (/ClearingNotComputed/i.test(raw)) return "Compute the encrypted clearing price before locking it with a KMS proof.";
  if (/PublicTotalsDisabled/i.test(raw)) return "Aggregate totals stay private when fewer than 3 bidders participated (k-anonymity protection).";
  if (/SettlementTimeoutNotReached/i.test(raw)) return "Emergency cancel unlocks 7 days after the sale ends if left unsettled.";
  if (/OperatorNotApproved/i.test(raw)) return "Please approve the private token operator step in your wallet first.";
  if (/FaucetCapExceeded/i.test(raw)) return "Testnet token supply is capped at 1,000,000 CBR per mint.";
  if (/InvalidSaleParams/i.test(raw)) return "Please check your sale parameters (duration 2–43200 min, max bid >= min price, title <= 128 chars).";
  const firstLine = raw.split("\n")[0];
  return firstLine.length > 180 ? firstLine.slice(0, 177) + "..." : firstLine;
}
