import deployment from "./deployment.json";

export const BSC_TESTNET_CHAIN_ID = 97;
export const BSC_TESTNET_RPC_URL = "https://bsc-testnet-dataseed.bnbchain.org";
export const BSCSCAN_BASE = "https://testnet.bscscan.com";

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
          { name: "clearingPrice", type: "uint64" },
          { name: "settledCount", type: "uint256" },
          { name: "status", type: "uint8" },
          { name: "proceedsWithdrawn", type: "bool" },
          { name: "publicTotalsFinalized", type: "bool" },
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
      { name: "claimed", type: "bool" },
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
    ],
    outputs: [{ name: "saleId", type: "uint256" }],
  },
  {
    name: "submitBid",
    type: "function",
    stateMutability: "nonpayable",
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
    name: "settleSale",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "saleId", type: "uint256" },
      { name: "clearingPrice", type: "uint64" },
    ],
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
    name: "withdrawProceeds",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "saleId", type: "uint256" }],
    outputs: [],
  },
] as const;

export function formatMicro(val: bigint, decimals = 2): string {
  const whole = val / TOKEN_UNIT;
  const frac = val % TOKEN_UNIT;
  const fracStr = frac.toString().padStart(6, "0").slice(0, decimals);
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return decimals > 0 ? `${wholeStr}.${fracStr}` : wholeStr;
}

export function parseMicro(input: string): bigint {
  const cleaned = input.replace(/[^0-9.]/g, "");
  if (!cleaned) return 0n;
  const [wholePart, fracPart = ""] = cleaned.split(".");
  const paddedFrac = (fracPart + "000000").slice(0, 6);
  return BigInt(wholePart || "0") * TOKEN_UNIT + BigInt(paddedFrac);
}

export function shortAddr(addr: string): string {
  if (!addr || addr.length < 10) return addr;
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

export function shortHandle(handle: string): string {
  if (!handle || /^0x0+$/.test(handle)) return "Unset";
  return `${handle.slice(0, 10)}...${handle.slice(-6)}`;
}
