import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Eye,
  ExternalLink,
  Gift,
  KeyRound,
  Layers,
  Loader2,
  Lock,
  PlusCircle,
  RefreshCw,
  Shield,
  ShieldCheck,
  Sparkles,
  Users,
  Wallet,
} from "lucide-react";
import {
  createPublicClient,
  createWalletClient,
  custom,
  fallback,
  http,
  type Abi,
  type PublicClient,
  type WalletClient,
} from "viem";
import { bscTestnet } from "viem/chains";
import {
  ADDRESSES,
  BNB_FAUCET_URL,
  BSCSCAN_BASE,
  BSC_TESTNET_CHAIN_ID,
  BSC_TESTNET_RPC_URL,
  BSC_TESTNET_RPC_URLS,
  CUSDC_MOCK_ABI,
  MAX_DEMAND_BATCH,
  MAX_SINGLE_TX_SETTLE,
  SALE_TOKEN_ABI,
  SEALED_BID_SALE_ABI,
  SETTLEMENT_TIMEOUT_SEC,
  TOKEN_UNIT,
  USDC_MOCK_ABI,
  formatMicro,
  formatWalletError,
  isNonZeroHandle,
  parseMicroStrict,
  shortAddr,
  shortHandle,
} from "./config/contracts";
import {
  decryptPublicClearingPriceWithProof,
  decryptPublicFillRatioWithProof,
  decryptPublicTotalsWithProof,
  decryptUserHandles,
  encryptSealedBid,
} from "./lib/fhevm";
import { ConfidentialityMatrix } from "./components/ConfidentialityMatrix";
import { CreateSalePanel } from "./components/CreateSalePanel";
import { InteractiveSandbox } from "./components/InteractiveSandbox";
import { OnboardingStepper } from "./components/OnboardingStepper";
import { PrivacyBadge } from "./components/PrivacyBadge";

type TabId = "sale" | "sandbox" | "create" | "privacy";

interface SaleView {
  id: bigint;
  title: string;
  seller: `0x${string}`;
  saleToken: `0x${string}`;
  totalTokensForSale: bigint;
  reservePrice: bigint;
  maxBidPerWallet: bigint;
  startTime: bigint;
  endTime: bigint;
  maxBidders: number;
  bidBondWei: bigint;
  priceTickSize: bigint;
  clearingPrice: bigint;
  settlementOffset: number;
  demandCount: bigint;
  settledCount: bigint;
  status: number; // 0 Open, 1 Closed, 2 Discovering, 3 Settling, 4 Settled, 5 Cancelled
  paymentProceedsWithdrawn: boolean;
  unsoldTokensWithdrawn: boolean;
  publicTotalsEnabled: boolean;
  publicTotalsFinalized: boolean;
  clearingComputed: boolean;
  fillRatioFinalized: boolean;
  proRataEnabled: boolean;
  independentFills: boolean;
  clearFillDemand: bigint;
  clearFillSupply: bigint;
  clearTotalRaised: bigint;
  clearTotalSold: bigint;
  bidderCount: bigint;
}

interface BidHandlesView {
  deposit: `0x${string}`;
  maxPrice: `0x${string}`;
  allocatedTokens: `0x${string}`;
  actualCost: `0x${string}`;
  refund: `0x${string}`;
  exists: boolean;
  tokensClaimed: boolean;
  refundClaimed: boolean;
}

interface DecryptedBidView {
  deposit: bigint;
  maxPrice: bigint;
  allocatedTokens: bigint;
  actualCost: bigint;
  refund: bigint;
}

declare global {
  interface Window {
    ethereum?: {
      request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
      on?: (event: string, cb: (...args: unknown[]) => void) => void;
      removeListener?: (event: string, cb: (...args: unknown[]) => void) => void;
    };
  }
}

const STATUS_LABELS = [
  "Open for Sealed Bids",
  "Bidding Closed",
  "Discovering FHE Clearing Price",
  "Settling Batches",
  "Settled",
  "Cancelled (Refunds Open)",
] as const;

function formatCountdown(endTimeSec: bigint, nowSec: number): string {
  const diff = Number(endTimeSec) - nowSec;
  if (diff <= 0) return "Ended";
  const d = Math.floor(diff / 86400);
  const h = Math.floor((diff % 86400) / 3600);
  const m = Math.floor((diff % 3600) / 60);
  const s = diff % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  return `${m}m ${s}s`;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>("sale");
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  // Wallet state
  const [address, setAddress] = useState<`0x${string}` | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [walletClient, setWalletClient] = useState<WalletClient | null>(null);

  // Balances
  const [usdcBalance, setUsdcBalance] = useState<bigint>(0n);
  const [hasCUsdcHandle, setHasCUsdcHandle] = useState<boolean>(false);
  const [cUsdcBalanceClear, setCUsdcBalanceClear] = useState<bigint | null>(null);

  // Sales & active sale state
  const [sales, setSales] = useState<SaleView[]>([]);
  const [selectedSaleId, setSelectedSaleId] = useState<bigint>(0n);
  const [myBidHandles, setMyBidHandles] = useState<BidHandlesView | null>(null);
  const [myBidClear, setMyBidClear] = useState<DecryptedBidView | null>(null);

  // Form inputs
  const [bidAmountInput, setBidAmountInput] = useState("250");
  const [maxPriceInput, setMaxPriceInput] = useState("1.00");

  // Feedback
  const [busyStep, setBusyStep] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: "ok" | "err" | "info"; text: string } | null>(null);

  const contractReady = Boolean(ADDRESSES.saleContract && ADDRESSES.saleContract.startsWith("0x"));

  const publicClient: PublicClient = useMemo(
    () =>
      createPublicClient({
        chain: bscTestnet,
        transport: fallback(BSC_TESTNET_RPC_URLS.map((url) => http(url))),
      }),
    []
  );

  useEffect(() => {
    const id = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);

  const showToast = useCallback((kind: "ok" | "err" | "info", text: string) => {
    setToast({ kind, text });
  }, []);

  /**
   * Simulates contract call before signing, sends tx, waits for receipt, and throws
   * if receipt.status === "reverted" (never reports a reverted tx as success).
   */
  const sendAndVerifyTx = useCallback(
    async (params: {
      contractAddress: `0x${string}`;
      abi: Abi;
      functionName: string;
      args?: readonly unknown[];
      value?: bigint;
      skipSimulate?: boolean;
    }) => {
      if (!walletClient || !address) throw new Error("Wallet not connected.");
      if (!window.ethereum) throw new Error("No browser wallet found.");
      const hexChain = (await window.ethereum.request({ method: "eth_chainId" })) as string;
      const liveChainId = parseInt(hexChain, 16);
      if (liveChainId !== BSC_TESTNET_CHAIN_ID) {
        throw new Error("Switch to BNB Smart Chain Testnet (Chain 97) before sending a transaction.");
      }
      if (!params.skipSimulate) {
        await publicClient.simulateContract({
          account: address,
          address: params.contractAddress,
          abi: params.abi,
          functionName: params.functionName,
          args: params.args,
          value: params.value,
        });
      }
      const hash = await walletClient.writeContract({
        account: address,
        chain: bscTestnet,
        address: params.contractAddress,
        abi: params.abi,
        functionName: params.functionName,
        args: params.args,
        value: params.value,
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status === "reverted") {
        throw new Error(`Transaction reverted on-chain (${shortHandle(hash)}).`);
      }
      return receipt;
    },
    [walletClient, address, publicClient]
  );

  const refreshData = useCallback(async () => {
    try {
      if (address) {
        const [bal, cHandle] = await Promise.all([
          publicClient.readContract({
            address: ADDRESSES.usdcMock,
            abi: USDC_MOCK_ABI,
            functionName: "balanceOf",
            args: [address],
          }),
          publicClient.readContract({
            address: ADDRESSES.cUsdcMock,
            abi: CUSDC_MOCK_ABI,
            functionName: "confidentialBalanceOf",
            args: [address],
          }),
        ]);
        setUsdcBalance(bal);
        setHasCUsdcHandle(isNonZeroHandle(cHandle));
      } else {
        setUsdcBalance(0n);
        setHasCUsdcHandle(false);
      }

      if (!contractReady) {
        setSales([]);
        return;
      }

      const saleAddr = ADDRESSES.saleContract as `0x${string}`;
      const count = await publicClient.readContract({
        address: saleAddr,
        abi: SEALED_BID_SALE_ABI,
        functionName: "saleCount",
      });

      const list: SaleView[] = [];
      for (let i = 0n; i < count; i++) {
        const [cfg, bidderCount] = await Promise.all([
          publicClient.readContract({
            address: saleAddr,
            abi: SEALED_BID_SALE_ABI,
            functionName: "getSale",
            args: [i],
          }),
          publicClient.readContract({
            address: saleAddr,
            abi: SEALED_BID_SALE_ABI,
            functionName: "getBidderCount",
            args: [i],
          }),
        ]);
        list.push({
          id: i,
          ...cfg,
          bidderCount,
        });
      }
      setSales(list);

      if (address && count > 0n) {
        const targetId = selectedSaleId < count ? selectedSaleId : 0n;
        const handles = await publicClient.readContract({
          address: saleAddr,
          abi: SEALED_BID_SALE_ABI,
          functionName: "getMyBidHandles",
          args: [targetId, address],
        });
        setMyBidHandles({
          deposit: handles[0],
          maxPrice: handles[1],
          allocatedTokens: handles[2],
          actualCost: handles[3],
          refund: handles[4],
          exists: handles[5],
          tokensClaimed: handles[6],
          refundClaimed: handles[7],
        });
      } else {
        setMyBidHandles(null);
      }
    } catch (err) {
      console.error("Refresh failed:", err);
    }
  }, [address, contractReady, publicClient, selectedSaleId]);

  useEffect(() => {
    refreshData();
  }, [refreshData]);

  useEffect(() => {
    const eth = window.ethereum;
    if (!eth?.on) return;
    const resetWalletUi = () => {
      setAddress(null);
      setWalletClient(null);
      setUsdcBalance(0n);
      setHasCUsdcHandle(false);
      setCUsdcBalanceClear(null);
      setMyBidHandles(null);
      setMyBidClear(null);
    };
    const onAccounts = (accs: unknown) => {
      const list = accs as `0x${string}`[];
      const next = list[0] ?? null;
      if (!next) {
        resetWalletUi();
        return;
      }
      setAddress(next);
      setWalletClient(
        createWalletClient({
          chain: bscTestnet,
          transport: custom(window.ethereum!),
        })
      );
      setUsdcBalance(0n);
      setHasCUsdcHandle(false);
      setCUsdcBalanceClear(null);
      setMyBidHandles(null);
      setMyBidClear(null);
    };
    const onChain = (hexId: unknown) => {
      setChainId(parseInt(String(hexId), 16));
    };
    eth.on("accountsChanged", onAccounts);
    eth.on("chainChanged", onChain);
    return () => {
      eth.removeListener?.("accountsChanged", onAccounts);
      eth.removeListener?.("chainChanged", onChain);
    };
  }, []);

  const switchToBscTestnet = useCallback(async (): Promise<boolean> => {
    if (!window.ethereum) return false;
    try {
      await window.ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: "0x61" }],
      });
      setChainId(97);
      return true;
    } catch {
      try {
        await window.ethereum.request({
          method: "wallet_addEthereumChain",
          params: [
            {
              chainId: "0x61",
              chainName: "BNB Smart Chain Testnet",
              nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
              rpcUrls: [BSC_TESTNET_RPC_URL],
              blockExplorerUrls: [BSCSCAN_BASE],
            },
          ],
        });
        setChainId(97);
        return true;
      } catch {
        return false;
      }
    }
  }, []);

  const connectWallet = useCallback(async () => {
    if (!window.ethereum) {
      showToast("err", "No browser wallet found. Please install MetaMask or Rabby to bid live.");
      return;
    }
    setBusyStep("connect");
    try {
      const accs = (await window.ethereum.request({
        method: "eth_requestAccounts",
      })) as `0x${string}`[];
      const hexChain = (await window.ethereum.request({
        method: "eth_chainId",
      })) as string;
      let cid = parseInt(hexChain, 16);
      setAddress(accs[0] ?? null);
      setChainId(cid);
      const wc = createWalletClient({
        chain: bscTestnet,
        transport: custom(window.ethereum),
      });
      setWalletClient(wc);
      if (cid !== BSC_TESTNET_CHAIN_ID) {
        const switched = await switchToBscTestnet();
        if (switched) cid = BSC_TESTNET_CHAIN_ID;
      }
      if (cid === BSC_TESTNET_CHAIN_ID) {
        showToast("ok", "Wallet connected to BNB Smart Chain Testnet.");
      } else {
        showToast("info", "Wallet connected—please switch to BNB Smart Chain Testnet (Chain 97).");
      }
    } catch (err) {
      showToast("err", formatWalletError(err));
    } finally {
      setBusyStep(null);
    }
  }, [showToast, switchToBscTestnet]);

  const handleMintUsdc = async () => {
    if (!address) return;
    setBusyStep("mint");
    try {
      showToast("info", "Minting $1,000 free test USDC...");
      await sendAndVerifyTx({
        contractAddress: ADDRESSES.usdcMock,
        abi: USDC_MOCK_ABI as unknown as Abi,
        functionName: "mint",
        args: [address, 1_000n * TOKEN_UNIT],
      });
      await refreshData();
      showToast("ok", "Minted $1,000 free test USDC! Next, shield it into private cUSDC.");
    } catch (err) {
      showToast("err", formatWalletError(err));
    } finally {
      setBusyStep(null);
    }
  };

  const handleShieldUsdc = async () => {
    if (!address) return;
    if (usdcBalance === 0n) {
      showToast("err", "Mint free test USDC before shielding into private cUSDC.");
      return;
    }
    setBusyStep("shield");
    try {
      const amount = usdcBalance >= 500n * TOKEN_UNIT ? 500n * TOKEN_UNIT : usdcBalance;
      showToast("info", "Step 1/2: Approving test USDC for private wrapper...");
      await sendAndVerifyTx({
        contractAddress: ADDRESSES.usdcMock,
        abi: USDC_MOCK_ABI as unknown as Abi,
        functionName: "approve",
        args: [ADDRESSES.cUsdcMock, amount],
      });

      showToast("info", "Step 2/2: Shielding into encrypted cUSDC...");
      await sendAndVerifyTx({
        contractAddress: ADDRESSES.cUsdcMock,
        abi: CUSDC_MOCK_ABI as unknown as Abi,
        functionName: "wrap",
        args: [address, amount],
      });
      setCUsdcBalanceClear(null);
      await refreshData();
      showToast(
        "ok",
        `Shielded $${formatMicro(amount)} into private cUSDC! Click "Reveal" to decrypt your balance.`
      );
    } catch (err) {
      showToast("err", formatWalletError(err));
    } finally {
      setBusyStep(null);
    }
  };

  const handleRevealBalance = async () => {
    if (!walletClient || !address) return;
    setBusyStep("revealBal");
    try {
      showToast("info", "Sign the free privacy permit in your wallet to reveal your cUSDC balance...");
      const handle = await publicClient.readContract({
        address: ADDRESSES.cUsdcMock,
        abi: CUSDC_MOCK_ABI,
        functionName: "confidentialBalanceOf",
        args: [address],
      });
      const [clear] = await decryptUserHandles({
        publicClient,
        walletClient,
        contractAddress: ADDRESSES.cUsdcMock,
        userAddress: address,
        handles: [handle],
      });
      setCUsdcBalanceClear(clear);
      showToast("ok", `Your private cUSDC balance is $${formatMicro(clear)}.`);
    } catch (err) {
      showToast("err", formatWalletError(err));
    } finally {
      setBusyStep(null);
    }
  };

  const activeSale: SaleView | null = useMemo(() => {
    if (sales.length === 0) return null;
    return sales.find((s) => s.id === selectedSaleId) ?? sales[0];
  }, [sales, selectedSaleId]);

  const parsedBidMicro = parseMicroStrict(bidAmountInput);
  const exceedsWalletCap = Boolean(
    activeSale &&
      activeSale.maxBidPerWallet > 0n &&
      parsedBidMicro !== null &&
      parsedBidMicro > activeSale.maxBidPerWallet
  );

  const saleWindowEnded = Boolean(activeSale && BigInt(nowSec) >= activeSale.endTime);
  const saleNotStarted = Boolean(activeSale && BigInt(nowSec) < activeSale.startTime);
  const canCloseSale = Boolean(
    activeSale &&
      activeSale.status === 0 &&
      (saleWindowEnded ||
        (activeSale.bidderCount >= BigInt(activeSale.maxBidders) &&
          address?.toLowerCase() === activeSale.seller.toLowerCase()))
  );
  const canEmergencyCancel = Boolean(
    activeSale &&
      activeSale.status !== 4 &&
      activeSale.status !== 5 &&
      BigInt(nowSec) > activeSale.endTime + SETTLEMENT_TIMEOUT_SEC
  );

  const handleSubmitSealedBid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!address || !contractReady || !activeSale) return;
    const bidMicro = parseMicroStrict(bidAmountInput);
    const priceMicro = parseMicroStrict(maxPriceInput);
    if (bidMicro === null || bidMicro <= 0n || priceMicro === null || priceMicro <= 0n) {
      showToast("err", "Enter valid positive numbers (up to 6 decimal places) for bid amount and max price.");
      return;
    }

    const saleAddr = ADDRESSES.saleContract as `0x${string}`;
    setBusyStep("bid");
    try {
      const approved = await publicClient.readContract({
        address: ADDRESSES.cUsdcMock,
        abi: CUSDC_MOCK_ABI,
        functionName: "isOperator",
        args: [address, saleAddr],
      });
      if (!approved) {
        showToast("info", "Step 1/3: Approving CipherBid to escrow your encrypted cUSDC...");
        const block = await publicClient.getBlock();
        const until = Number(block.timestamp + 86400n * 7n);
        await sendAndVerifyTx({
          contractAddress: ADDRESSES.cUsdcMock,
          abi: CUSDC_MOCK_ABI as unknown as Abi,
          functionName: "setOperator",
          args: [saleAddr, until],
        });
      }

      showToast("info", "Step 2/3: Encrypting your bid locally in your browser (Zama FHE)...");
      const encrypted = await encryptSealedBid({
        publicClient,
        contractAddress: saleAddr,
        userAddress: address,
        bidAmountMicro: bidMicro,
        maxPriceMicro: priceMicro,
      });

      showToast("info", "Step 3/3: Submitting encrypted bid to BNB Smart Chain Testnet...");
      await sendAndVerifyTx({
        contractAddress: saleAddr,
        abi: SEALED_BID_SALE_ABI as unknown as Abi,
        functionName: "submitBid",
        args: [
          activeSale.id,
          encrypted.encBidAmount,
          encrypted.encMaxPrice,
          encrypted.inputProof,
        ],
        value: activeSale.bidBondWei,
        skipSimulate: true, // FHE inputProof verification runs live on coprocessor
      });
      setMyBidClear(null);
      await refreshData();
      showToast("ok", "Sealed bid submitted! Your amount and max price are 100% encrypted on-chain.");
    } catch (err) {
      showToast("err", formatWalletError(err));
    } finally {
      setBusyStep(null);
    }
  };

  const handleRevealMyBid = async () => {
    if (!walletClient || !address || !contractReady || !myBidHandles) return;
    setBusyStep("revealBid");
    try {
      showToast("info", "Sign the free privacy permit to decrypt your bid & settlement result...");
      const clear = await decryptUserHandles({
        publicClient,
        walletClient,
        contractAddress: ADDRESSES.saleContract as `0x${string}`,
        userAddress: address,
        handles: [
          myBidHandles.deposit,
          myBidHandles.maxPrice,
          myBidHandles.allocatedTokens,
          myBidHandles.actualCost,
          myBidHandles.refund,
        ],
      });
      setMyBidClear({
        deposit: clear[0],
        maxPrice: clear[1],
        allocatedTokens: clear[2],
        actualCost: clear[3],
        refund: clear[4],
      });
      showToast("ok", "Decrypted your private bid & allocation!");
    } catch (err) {
      showToast("err", formatWalletError(err));
    } finally {
      setBusyStep(null);
    }
  };

  const handleClaim = async () => {
    if (!contractReady || !activeSale) return;
    setBusyStep("claim");
    try {
      showToast("info", "Claiming your private tokens and cUSDC refund...");
      await sendAndVerifyTx({
        contractAddress: ADDRESSES.saleContract as `0x${string}`,
        abi: SEALED_BID_SALE_ABI as unknown as Abi,
        functionName: "claim",
        args: [activeSale.id],
      });
      await refreshData();
      showToast("ok", "Claimed! Your launch tokens and any unused cUSDC refund arrived privately.");
    } catch (err) {
      showToast("err", formatWalletError(err));
    } finally {
      setBusyStep(null);
    }
  };

  const handleClaimRefundOnly = async () => {
    if (!contractReady || !activeSale) return;
    setBusyStep("claimRefund");
    try {
      showToast("info", "Claiming your isolated private cUSDC refund...");
      await sendAndVerifyTx({
        contractAddress: ADDRESSES.saleContract as `0x${string}`,
        abi: SEALED_BID_SALE_ABI as unknown as Abi,
        functionName: "claimRefund",
        args: [activeSale.id],
      });
      await refreshData();
      showToast("ok", "Your private cUSDC refund has been returned to your wallet!");
    } catch (err) {
      showToast("err", formatWalletError(err));
    } finally {
      setBusyStep(null);
    }
  };

  const handleCloseSale = async () => {
    if (!contractReady || !activeSale) return;
    setBusyStep("close");
    try {
      await sendAndVerifyTx({
        contractAddress: ADDRESSES.saleContract as `0x${string}`,
        abi: SEALED_BID_SALE_ABI as unknown as Abi,
        functionName: "closeSale",
        args: [activeSale.id],
      });
      await refreshData();
      showToast("ok", "Sale closed! Anyone can now run trustless FHE clearing-price discovery.");
    } catch (err) {
      showToast("err", formatWalletError(err));
    } finally {
      setBusyStep(null);
    }
  };

  const handleDiscoverAndSettle = async () => {
    if (!contractReady || !activeSale) return;
    const saleAddr = ADDRESSES.saleContract as `0x${string}`;
    setBusyStep("settle");
    try {
      if (activeSale.status === 1) {
        if (activeSale.bidderCount === 0n) {
          showToast("info", "No bids submitted — settling at the reserve price...");
          await sendAndVerifyTx({
            contractAddress: saleAddr,
            abi: SEALED_BID_SALE_ABI as unknown as Abi,
            functionName: "beginClearing",
            args: [activeSale.id],
          });
          await refreshData();
          showToast("ok", "0-bidder sale settled at the reserve price.");
          return;
        }

        if (activeSale.bidderCount <= MAX_DEMAND_BATCH) {
          showToast("info", "Discovering the uniform clearing price inside Zama FHE...");
          await sendAndVerifyTx({
            contractAddress: saleAddr,
            abi: SEALED_BID_SALE_ABI as unknown as Abi,
            functionName: "discoverClearing",
            args: [activeSale.id],
          });
        } else {
          showToast("info", "Starting batched FHE demand discovery...");
          await sendAndVerifyTx({
            contractAddress: saleAddr,
            abi: SEALED_BID_SALE_ABI as unknown as Abi,
            functionName: "beginClearing",
            args: [activeSale.id],
          });
          let demand = 0n;
          while (demand < activeSale.bidderCount) {
            showToast(
              "info",
              `Accumulating encrypted demand (${String(demand)}/${String(activeSale.bidderCount)})...`
            );
            await sendAndVerifyTx({
              contractAddress: saleAddr,
              abi: SEALED_BID_SALE_ABI as unknown as Abi,
              functionName: "accumulateDemandBatch",
              args: [activeSale.id, MAX_DEMAND_BATCH],
            });
            demand += MAX_DEMAND_BATCH;
          }
          await sendAndVerifyTx({
            contractAddress: saleAddr,
            abi: SEALED_BID_SALE_ABI as unknown as Abi,
            functionName: "computeClearingPrice",
            args: [activeSale.id],
          });
        }
      }

      const latest = await publicClient.readContract({
        address: saleAddr,
        abi: SEALED_BID_SALE_ABI,
        functionName: "getSale",
        args: [activeSale.id],
      });

      if (latest.status === 2 && latest.clearingComputed && latest.clearingPrice === 0n) {
        showToast("info", "Fetching KMS proof for the FHE-discovered clearing price...");
        const clearingHandle = await publicClient.readContract({
          address: saleAddr,
          abi: SEALED_BID_SALE_ABI,
          functionName: "getEncryptedClearingPrice",
          args: [activeSale.id],
        });
        const proof = await decryptPublicClearingPriceWithProof({
          publicClient,
          clearingPriceHandle: clearingHandle,
        });
        await sendAndVerifyTx({
          contractAddress: saleAddr,
          abi: SEALED_BID_SALE_ABI as unknown as Abi,
          functionName: "finalizeClearingPrice",
          args: [activeSale.id, proof.clearClearingPrice, proof.decryptionProof],
        });
      }

      const afterLock = await publicClient.readContract({
        address: saleAddr,
        abi: SEALED_BID_SALE_ABI,
        functionName: "getSale",
        args: [activeSale.id],
      });

      if (
        afterLock.status === 2 &&
        afterLock.clearingPrice > 0n &&
        !afterLock.fillRatioFinalized &&
        activeSale.bidderCount >= 3n
      ) {
        showToast("info", "Fetching KMS proof for the aggregate fill ratio (3+ bidder k-anonymity)...");
        const [fillDemandHandle, fillSupplyHandle] = await publicClient.readContract({
          address: saleAddr,
          abi: SEALED_BID_SALE_ABI,
          functionName: "getEncryptedFillRatioInputs",
          args: [activeSale.id],
        });
        const fillProof = await decryptPublicFillRatioWithProof({
          publicClient,
          fillDemandHandle,
          fillSupplyHandle,
        });
        await sendAndVerifyTx({
          contractAddress: saleAddr,
          abi: SEALED_BID_SALE_ABI as unknown as Abi,
          functionName: "finalizeFillRatio",
          args: [
            activeSale.id,
            fillProof.clearFillDemand,
            fillProof.clearFillSupply,
            fillProof.decryptionProof,
          ],
        });
      }

      const afterFill = await publicClient.readContract({
        address: saleAddr,
        abi: SEALED_BID_SALE_ABI,
        functionName: "getSale",
        args: [activeSale.id],
      });

      if (afterFill.status === 3) {
        if (activeSale.bidderCount <= MAX_SINGLE_TX_SETTLE) {
          showToast("info", "Settling encrypted bids at the locked clearing price...");
          await sendAndVerifyTx({
            contractAddress: saleAddr,
            abi: SEALED_BID_SALE_ABI as unknown as Abi,
            functionName: "settleSale",
            args: [activeSale.id],
          });
        } else {
          let settled = afterFill.settledCount;
          while (settled < activeSale.bidderCount) {
            showToast(
              "info",
              `Settling encrypted batch (${String(settled)}/${String(activeSale.bidderCount)})...`
            );
            await sendAndVerifyTx({
              contractAddress: saleAddr,
              abi: SEALED_BID_SALE_ABI as unknown as Abi,
              functionName: "settleBatch",
              args: [activeSale.id, MAX_SINGLE_TX_SETTLE],
            });
            settled += MAX_SINGLE_TX_SETTLE;
          }
        }
      }

      await refreshData();
      showToast("ok", "Sale settled privately at the trustless FHE clearing price!");
    } catch (err) {
      showToast("err", formatWalletError(err));
    } finally {
      setBusyStep(null);
    }
  };

  const handleEmergencyCancel = async () => {
    if (!contractReady || !activeSale) return;
    setBusyStep("cancel");
    try {
      showToast("info", "Triggering emergency timeout cancellation...");
      await sendAndVerifyTx({
        contractAddress: ADDRESSES.saleContract as `0x${string}`,
        abi: SEALED_BID_SALE_ABI as unknown as Abi,
        functionName: "cancelUnsettledSale",
        args: [activeSale.id],
      });
      await refreshData();
      showToast("ok", "Sale cancelled. All bidders can now claim a 100% private cUSDC refund.");
    } catch (err) {
      showToast("err", formatWalletError(err));
    } finally {
      setBusyStep(null);
    }
  };

  const handleWithdrawPayment = async () => {
    if (!contractReady || !activeSale) return;
    setBusyStep("withdrawPay");
    try {
      showToast("info", "Withdrawing confidential cUSDC sale proceeds...");
      await sendAndVerifyTx({
        contractAddress: ADDRESSES.saleContract as `0x${string}`,
        abi: SEALED_BID_SALE_ABI as unknown as Abi,
        functionName: "withdrawPaymentProceeds",
        args: [activeSale.id],
      });
      await refreshData();
      showToast("ok", "cUSDC proceeds withdrawn to the seller wallet.");
    } catch (err) {
      showToast("err", formatWalletError(err));
    } finally {
      setBusyStep(null);
    }
  };

  const handleWithdrawUnsold = async () => {
    if (!contractReady || !activeSale) return;
    setBusyStep("withdrawUnsold");
    try {
      const fn = activeSale.status === 5 ? "withdrawCancelledTokens" : "withdrawUnsoldTokens";
      showToast("info", "Withdrawing unsold confidential launch tokens...");
      await sendAndVerifyTx({
        contractAddress: ADDRESSES.saleContract as `0x${string}`,
        abi: SEALED_BID_SALE_ABI as unknown as Abi,
        functionName: fn,
        args: [activeSale.id],
      });
      await refreshData();
      showToast("ok", "Unsold launch tokens returned to the seller wallet.");
    } catch (err) {
      showToast("err", formatWalletError(err));
    } finally {
      setBusyStep(null);
    }
  };

  const handleFinalizePublicTotals = async () => {
    if (!contractReady || !activeSale) return;
    setBusyStep("finalizeTotals");
    try {
      const saleAddr = ADDRESSES.saleContract as `0x${string}`;
      showToast("info", "Fetching KMS public decryption proof for aggregate totals...");
      const [totalRaisedHandle, totalSoldHandle] = await publicClient.readContract({
        address: saleAddr,
        abi: SEALED_BID_SALE_ABI,
        functionName: "getEncryptedSaleTotals",
        args: [activeSale.id],
      });
      const proof = await decryptPublicTotalsWithProof({
        publicClient,
        totalRaisedHandle,
        totalSoldHandle,
      });
      await sendAndVerifyTx({
        contractAddress: saleAddr,
        abi: SEALED_BID_SALE_ABI as unknown as Abi,
        functionName: "finalizePublicTotals",
        args: [
          activeSale.id,
          proof.clearTotalRaised,
          proof.clearTotalSold,
          proof.decryptionProof,
        ],
      });
      await refreshData();
      showToast("ok", "Aggregate sale totals cryptographically verified and published on-chain!");
    } catch (err) {
      showToast("err", formatWalletError(err));
    } finally {
      setBusyStep(null);
    }
  };

  const handleCreateSale = async (params: {
    title: string;
    supplyWhole: number;
    reservePriceUsd: number;
    maxBidUsd: number;
    durationMinutes: number;
    maxBidders: number;
  }) => {
    if (!address || !contractReady || !ADDRESSES.saleToken) return;
    setBusyStep("createSale");
    try {
      const saleAddr = ADDRESSES.saleContract as `0x${string}`;
      const tokenAddr = ADDRESSES.saleToken as `0x${string}`;
      const supplyMicro = BigInt(params.supplyWhole) * TOKEN_UNIT;
      const reserveMicro = BigInt(Math.round(params.reservePriceUsd * 1_000_000));
      const capMicro = BigInt(Math.round(params.maxBidUsd * 1_000_000));

      showToast("info", "Step 1/3: Minting free testnet CBR launch tokens (faucetMint)...");
      await sendAndVerifyTx({
        contractAddress: tokenAddr,
        abi: SALE_TOKEN_ABI as unknown as Abi,
        functionName: "faucetMint",
        args: [supplyMicro],
      });

      const block = await publicClient.getBlock();
      const chainNow = block.timestamp;
      const end = chainNow + BigInt(params.durationMinutes * 60);

      showToast("info", "Step 2/3: Approving CipherBid escrow...");
      await sendAndVerifyTx({
        contractAddress: tokenAddr,
        abi: SALE_TOKEN_ABI as unknown as Abi,
        functionName: "setOperator",
        args: [saleAddr, Number(chainNow + 3600n)],
      });

      showToast("info", "Step 3/3: Creating sealed-bid sale on BNB Testnet...");
      await sendAndVerifyTx({
        contractAddress: saleAddr,
        abi: SEALED_BID_SALE_ABI as unknown as Abi,
        functionName: "createSale",
        args: [
          params.title,
          tokenAddr,
          supplyMicro,
          reserveMicro,
          capMicro,
          0n, // startTime = 0 -> on-chain block.timestamp (immune to clock skew)
          end,
          params.maxBidders,
          0n, // bidBondWei = 0
          0n, // priceTickSize = 0 -> reservePrice / 4
        ],
      });
      await refreshData();
      setActiveTab("sale");
      showToast("ok", `Launched "${params.title}"! Bidding is now open.`);
    } catch (err) {
      showToast("err", formatWalletError(err));
    } finally {
      setBusyStep(null);
    }
  };

  const isSeller =
    Boolean(address && activeSale) &&
    address!.toLowerCase() === activeSale!.seller.toLowerCase();

  const networkBadge =
    !address
      ? { color: "bg-slate-400", text: "BSC Testnet (97)" }
      : chainId === 97
      ? { color: "bg-emerald-400", text: "BSC Testnet (97)" }
      : { color: "bg-rose-400", text: `Wrong Network (${chainId ?? "?"})` };

  return (
    <div className="min-h-screen pb-20">
      {/* Top Navigation */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#07090F]/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-amber-400 to-amber-500 text-slate-950 shadow-lg shadow-amber-400/20">
              <Lock className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-base font-extrabold tracking-tight text-white">
                  CipherBid
                </span>
                <span className="rounded-md border border-emerald-400/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
                  Zama FHE
                </span>
              </div>
              <p className="hidden text-[11px] text-slate-400 sm:block">
                Confidential Sealed-Bid Token Sales on BNB Chain
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <span className="hidden items-center gap-1.5 rounded-full border border-slate-700/80 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 md:inline-flex">
              <span className={`h-2 w-2 rounded-full ${networkBadge.color}`} />
              {networkBadge.text}
            </span>
            {address ? (
              <button
                onClick={refreshData}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:border-amber-400/50"
              >
                <span className={`h-2 w-2 rounded-full ${chainId === 97 ? "bg-emerald-400" : "bg-rose-400"}`} />
                <span className="font-mono">{shortAddr(address)}</span>
                <RefreshCw className="h-3.5 w-3.5 text-slate-400" />
              </button>
            ) : (
              <button
                onClick={connectWallet}
                disabled={busyStep !== null}
                className="inline-flex items-center gap-2 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 shadow-sm transition hover:bg-amber-300"
              >
                <Wallet className="h-3.5 w-3.5" />
                Connect Wallet
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-4 pt-8 sm:px-6">
        {/* Hero Section */}
        <section className="glass-card-highlight relative overflow-hidden rounded-3xl p-6 sm:p-8">
          <div className="grid items-center gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-8">
          <div className="max-w-3xl">
            <div className="inline-flex items-center gap-2 rounded-full border border-amber-400/30 bg-amber-400/10 px-3 py-1 text-xs font-medium text-amber-300">
              <Sparkles className="h-3.5 w-3.5" />
              Zero Front-Running • Zero Sniping • 100% Private Refunds
            </div>
            <h1 className="mt-4 text-3xl font-extrabold tracking-tight text-white sm:text-4xl">
              Bid in Secret. Settle Fairly on BNB Chain.
            </h1>
            <p className="mt-3 text-sm leading-relaxed text-slate-300 sm:text-base">
              Place your token sale bid with complete privacy. Your dollar amount and maximum price
              are encrypted right inside your browser—so bots, whales, and even the seller can
              never peek at your bid. CipherBid v3 discovers the uniform clearing price inside
              Zama FHE, so the seller cannot pick or override it. Everyone who qualifies pays the
              same fair price, and unused funds come straight back privately.
            </p>
            {contractReady && (
              <div className="mt-4 flex flex-wrap gap-2 text-[11px]">
                <a
                  href={`${BSCSCAN_BASE}/address/${ADDRESSES.saleContract}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-950/60 px-2.5 py-1 font-mono text-slate-300 hover:border-amber-400/50 hover:text-amber-200"
                >
                  Sale: {shortAddr(ADDRESSES.saleContract)} <ExternalLink className="h-3 w-3" />
                </a>
                {ADDRESSES.saleToken && (
                  <a
                    href={`${BSCSCAN_BASE}/address/${ADDRESSES.saleToken}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-950/60 px-2.5 py-1 font-mono text-slate-300 hover:border-amber-400/50 hover:text-amber-200"
                  >
                    CBR: {shortAddr(ADDRESSES.saleToken)} <ExternalLink className="h-3 w-3" />
                  </a>
                )}
                <a
                  href={`${BSCSCAN_BASE}/address/${ADDRESSES.cUsdcMock}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-950/60 px-2.5 py-1 font-mono text-slate-300 hover:border-emerald-400/50 hover:text-emerald-200"
                >
                  cUSDC: {shortAddr(ADDRESSES.cUsdcMock)} <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            )}
          </div>
            <figure className="mx-auto w-full max-w-4xl overflow-hidden rounded-2xl border border-amber-400/25 bg-[#07090F] shadow-xl shadow-amber-500/10 ring-1 ring-white/5 lg:max-w-none">
              <img
                src="/cipherbid-hero.jpg"
                alt="CipherBid — Bid in Secret. Settle Fairly. Confidential sealed-bid token sales on BNB Chain, powered by Zama FHE, with 8-tick FHE clearing, encrypted pro-rata fills, and Sourcify verification."
                width={1280}
                height={720}
                decoding="async"
                className="aspect-[16/9] h-auto w-full object-cover"
              />
            </figure>
          </div>
        </section>

        {/* Status Toast */}
        {toast && (
          <div
            className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs font-medium ${
              toast.kind === "ok"
                ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-200"
                : toast.kind === "err"
                ? "border-rose-500/35 bg-rose-500/10 text-rose-200"
                : "border-amber-400/35 bg-amber-400/10 text-amber-200"
            }`}
          >
            <div className="flex items-center gap-2.5">
              {toast.kind === "ok" ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              ) : toast.kind === "err" ? (
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
              ) : (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-amber-300" />
              )}
              <span>
                {toast.text}
                {toast.text.includes("bnbchain.org/en/testnet-faucet") && (
                  <>
                    {" "}
                    <a
                      href={BNB_FAUCET_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline hover:text-white"
                    >
                      Open BNB Faucet
                    </a>
                  </>
                )}
              </span>
            </div>
            <button onClick={() => setToast(null)} className="text-slate-400 hover:text-white">
              Dismiss
            </button>
          </div>
        )}

        {/* Guided 3-Step Onboarding */}
        <OnboardingStepper
          address={address}
          chainId={chainId}
          usdcBalance={usdcBalance}
          hasCUsdcHandle={hasCUsdcHandle}
          cUsdcBalanceClear={cUsdcBalanceClear}
          busyStep={busyStep}
          onConnect={connectWallet}
          onSwitchNetwork={switchToBscTestnet}
          onMintUsdc={handleMintUsdc}
          onShieldUsdc={handleShieldUsdc}
          onRevealBalance={handleRevealBalance}
        />

        {/* Main Navigation Tabs */}
        <nav className="flex flex-wrap gap-2 border-b border-slate-800 pb-3">
          {[
            { id: "sale" as const, label: "Live Sealed-Bid Sale", icon: Lock },
            { id: "sandbox" as const, label: "Interactive Walkthrough", icon: Layers },
            { id: "create" as const, label: "Launch Test Sale", icon: PlusCircle },
            { id: "privacy" as const, label: "What's Private vs. Public", icon: ShieldCheck },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold transition ${
                  active
                    ? "bg-amber-400 text-slate-950 shadow-sm"
                    : "border border-slate-800 bg-slate-900/70 text-slate-300 hover:border-slate-700 hover:text-white"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </button>
            );
          })}
        </nav>

        {/* TAB 1: LIVE SEALED-BID SALE */}
        {activeTab === "sale" && (
          <div className="space-y-6">
            {!contractReady ? (
              <div className="glass-card rounded-2xl p-6">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="max-w-2xl">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/30 bg-amber-400/10 px-3 py-1 text-xs font-medium text-amber-300">
                      Ready for BSC Testnet Deployment
                    </span>
                    <h2 className="mt-3 text-xl font-bold text-white">
                      Testnet Wallet Onboarding Is Live — Deploy Sale Contract to Open Live Bidding
                    </h2>
                    <p className="mt-2 text-sm text-slate-400">
                      You can already mint free <span className="font-mono text-slate-200">USDCMock</span> and
                      shield into live <span className="font-mono text-emerald-300">cUSDCMock</span> on
                      BNB Smart Chain Testnet above. Meanwhile, try the interactive FHE walkthrough!
                    </p>
                  </div>
                  <button
                    onClick={() => setActiveTab("sandbox")}
                    className="rounded-xl bg-amber-400 px-4 py-2.5 text-xs font-semibold text-slate-950 hover:bg-amber-300"
                  >
                    Open Interactive Walkthrough
                  </button>
                </div>
              </div>
            ) : activeSale ? (
              <div className="grid gap-6 lg:grid-cols-12">
                {/* Left Column: Sale Overview + Submit Sealed Bid */}
                <div className="space-y-6 lg:col-span-7">
                  <div className="glass-card rounded-2xl p-6">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                            {STATUS_LABELS[activeSale.status] ?? "Active"}
                          </span>
                          <PrivacyBadge mode="public" label="Sale Rules Public" />
                        </div>
                        <h2 className="mt-2 text-xl font-bold text-white">{activeSale.title}</h2>
                        <a
                          href={`${BSCSCAN_BASE}/address/${ADDRESSES.saleContract}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-1 inline-flex items-center gap-1 font-mono text-xs text-slate-400 hover:text-amber-300"
                        >
                          Contract {shortAddr(ADDRESSES.saleContract)}
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>

                      {sales.length > 1 && (
                        <select
                          value={String(activeSale.id)}
                          onChange={(e) => {
                            setSelectedSaleId(BigInt(e.target.value));
                            setMyBidClear(null);
                          }}
                          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                        >
                          {sales.map((s) => (
                            <option key={String(s.id)} value={String(s.id)}>
                              Sale #{String(s.id)} — {s.title}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
                      <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                        <div className="text-[11px] text-slate-400">Tokens For Sale</div>
                        <div className="mt-1 font-mono text-sm font-bold text-white">
                          {formatMicro(activeSale.totalTokensForSale, 0)} CBR
                        </div>
                      </div>
                      <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                        <div className="text-[11px] text-slate-400">Minimum Price</div>
                        <div className="mt-1 font-mono text-sm font-bold text-amber-300">
                          ${formatMicro(activeSale.reservePrice)}
                        </div>
                      </div>
                      <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                        <div className="flex items-center gap-1 text-[11px] text-slate-400">
                          <Users className="h-3 w-3" /> Sealed Bids
                        </div>
                        <div className="mt-1 font-mono text-sm font-bold text-white">
                          {String(activeSale.bidderCount)} / {activeSale.maxBidders}
                        </div>
                      </div>
                      <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                        <div className="flex items-center gap-1 text-[11px] text-slate-400">
                          <Clock className="h-3 w-3" /> Time Left
                        </div>
                        <div className="mt-1 font-mono text-sm font-bold text-emerald-300">
                          {formatCountdown(activeSale.endTime, nowSec)}
                        </div>
                      </div>
                    </div>

                    {activeSale.publicTotalsFinalized && (
                      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-xs">
                        <span className="font-semibold text-amber-200">
                          Verified Final Summary (Clearing Price: ${formatMicro(activeSale.clearingPrice)})
                        </span>
                        <span className="font-mono font-bold text-white">
                          {formatMicro(activeSale.clearTotalSold, 0)} CBR Sold • ${formatMicro(activeSale.clearTotalRaised)} Raised
                        </span>
                      </div>
                    )}

                    {activeSale.status >= 3 && activeSale.clearingPrice > 0n && (
                      <div className="mt-4 rounded-xl border border-amber-400/25 bg-amber-400/10 px-4 py-2.5 text-xs text-amber-100">
                        Trustless FHE clearing price locked at ${formatMicro(activeSale.clearingPrice)} per CBR. The seller cannot override this tick.
                        {activeSale.proRataEnabled
                          ? ` Oversubscribed: qualifying bids fill pro-rata at ${String(activeSale.clearFillSupply)}/${String(activeSale.clearFillDemand)} of each order.`
                          : activeSale.independentFills
                          ? " Undersubscribed or exact fill: every qualifying bid receives 100%."
                          : " Fewer than 3 bidders: demand stays private and fills use the encrypted fallback."}
                      </div>
                    )}

                    {activeSale.status === 4 && !activeSale.publicTotalsEnabled && (
                      <div className="mt-4 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-200">
                        Aggregate totals kept private (k-anonymity protection requires ≥ 3 bidders so individual fills cannot be deduced).
                      </div>
                    )}

                    {/* Permissionless Close / Continue Settlement / Emergency Cancel actions */}
                    {address && chainId === 97 && (canCloseSale || activeSale.status === 1 || activeSale.status === 2 || activeSale.status === 3 || canEmergencyCancel) && (
                      <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-800 pt-4">
                        {canCloseSale && (
                          <button
                            onClick={handleCloseSale}
                            disabled={busyStep !== null}
                            className="rounded-xl border border-amber-400/40 bg-amber-400/10 px-4 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-400/20 disabled:opacity-50"
                          >
                            {busyStep === "close" ? "Closing..." : "Close Bidding Window"}
                          </button>
                        )}
                        {(activeSale.status === 1 || activeSale.status === 2 || activeSale.status === 3) && (
                          <button
                            onClick={handleDiscoverAndSettle}
                            disabled={busyStep !== null}
                            className="rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
                          >
                            {busyStep === "settle"
                              ? "Running FHE clearing..."
                              : activeSale.status === 3
                              ? `Continue Settlement (${String(activeSale.settledCount)}/${String(activeSale.bidderCount)})`
                              : "Discover Clearing Price & Settle"}
                          </button>
                        )}
                        {canEmergencyCancel && (
                          <button
                            onClick={handleEmergencyCancel}
                            disabled={busyStep !== null}
                            className="rounded-xl border border-rose-400/40 bg-rose-500/10 px-4 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-50"
                          >
                            Emergency Cancel &amp; Unlock Refunds
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Submit Sealed Bid Form */}
                  <div className="glass-card rounded-2xl p-6">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-base font-bold text-white">Place Your Sealed Bid</h3>
                      <PrivacyBadge mode="encrypted" label="Encrypted Before Leaving Device" />
                    </div>
                    <p className="mt-1 text-xs text-slate-400">
                      Enter how much private cUSDC you want to commit and the highest price per
                      token you are willing to pay. Both numbers are encrypted with Zama FHE.
                    </p>

                    <form onSubmit={handleSubmitSealedBid} className="mt-4 space-y-4">
                      <div className="grid gap-4 sm:grid-cols-2">
                        <div>
                          <label className="flex items-center justify-between text-xs font-medium text-slate-300">
                            <span>Amount to Spend (cUSDC)</span>
                            <Lock className="h-3.5 w-3.5 text-emerald-400" />
                          </label>
                          <div className="relative mt-1.5">
                            <span className="pointer-events-none absolute left-3.5 top-2.5 text-sm text-slate-400">
                              $
                            </span>
                            <input
                              type="number"
                              step="0.01"
                              min="0.01"
                              value={bidAmountInput}
                              onChange={(e) => setBidAmountInput(e.target.value)}
                              className="w-full rounded-xl border border-slate-700 bg-slate-950/75 py-2.5 pl-7 pr-3.5 font-mono text-sm text-white outline-none focus:border-emerald-400"
                              required
                            />
                          </div>
                          {activeSale.maxBidPerWallet > 0n && (
                            <p className="mt-1 text-[11px] text-slate-500">
                              Anti-whale cap: ${formatMicro(activeSale.maxBidPerWallet)} per wallet
                            </p>
                          )}
                          {exceedsWalletCap && (
                            <p className="mt-1 flex items-center gap-1 text-[11px] text-amber-300">
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                              Will be confidentially capped at ${formatMicro(activeSale.maxBidPerWallet)} on-chain.
                            </p>
                          )}
                        </div>

                        <div>
                          <label className="flex items-center justify-between text-xs font-medium text-slate-300">
                            <span>Max Price per Token ($)</span>
                            <Lock className="h-3.5 w-3.5 text-emerald-400" />
                          </label>
                          <div className="relative mt-1.5">
                            <span className="pointer-events-none absolute left-3.5 top-2.5 text-sm text-slate-400">
                              $
                            </span>
                            <input
                              type="number"
                              step="0.01"
                              min="0.01"
                              value={maxPriceInput}
                              onChange={(e) => setMaxPriceInput(e.target.value)}
                              className="w-full rounded-xl border border-slate-700 bg-slate-950/75 py-2.5 pl-7 pr-3.5 font-mono text-sm text-white outline-none focus:border-emerald-400"
                              required
                            />
                          </div>
                          <p className="mt-1 text-[11px] text-slate-500">
                            Must be at least ${formatMicro(activeSale.reservePrice)} to qualify
                          </p>
                        </div>
                      </div>

                      <button
                        type="submit"
                        disabled={
                          !address ||
                          chainId !== 97 ||
                          activeSale.status !== 0 ||
                          saleWindowEnded ||
                          saleNotStarted ||
                          Boolean(myBidHandles?.exists) ||
                          busyStep !== null
                        }
                        className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-amber-400 px-4 py-3 text-sm font-semibold text-slate-950 transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        {busyStep === "bid" ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Lock className="h-4 w-4" />
                        )}
                        {myBidHandles?.exists
                          ? "Sealed Bid Already Submitted"
                          : activeSale.status !== 0
                          ? STATUS_LABELS[activeSale.status] ?? "Bidding Closed"
                          : saleWindowEnded
                          ? "Bidding Ended — Awaiting Close"
                          : saleNotStarted
                          ? "Sale Not Open Yet"
                          : "Encrypt & Submit Sealed Bid"}
                      </button>
                    </form>
                  </div>
                </div>

                {/* Right Column: My Private Bid & Claim + Seller Controls */}
                <div className="space-y-6 lg:col-span-5">
                  <div className="glass-card rounded-2xl p-6">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-base font-bold text-white">My Private Bid &amp; Results</h3>
                      <PrivacyBadge mode="encrypted" />
                    </div>

                    {!myBidHandles?.exists ? (
                      <div className="mt-4 rounded-xl border border-dashed border-slate-700 p-5 text-center text-xs text-slate-400">
                        You haven&apos;t submitted a sealed bid in this sale yet. Once you do, your
                        encrypted handles will appear here—and only your wallet can decrypt them.
                      </div>
                    ) : (
                      <div className="mt-4 space-y-3">
                        <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/65 p-3.5 text-xs">
                          <div className="flex items-center justify-between">
                            <span className="text-slate-400">Sealed Deposit</span>
                            <span className="font-mono font-semibold text-white">
                              {myBidClear
                                ? `$${formatMicro(myBidClear.deposit)} cUSDC`
                                : shortHandle(myBidHandles.deposit)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="text-slate-400">Sealed Max Price</span>
                            <span className="font-mono font-semibold text-white">
                              {myBidClear
                                ? `$${formatMicro(myBidClear.maxPrice)} / CBR`
                                : shortHandle(myBidHandles.maxPrice)}
                            </span>
                          </div>
                          {activeSale.status === 4 && (
                            <>
                              <div className="my-2 border-t border-slate-800" />
                              <div className="flex items-center justify-between">
                                <span className="text-slate-400">Tokens Won</span>
                                <span className="font-mono font-bold text-amber-300">
                                  {myBidClear
                                    ? `${formatMicro(myBidClear.allocatedTokens, 0)} CBR`
                                    : shortHandle(myBidHandles.allocatedTokens)}
                                </span>
                              </div>
                              <div className="flex items-center justify-between">
                                <span className="text-slate-400">Private Refund</span>
                                <span className="font-mono font-bold text-emerald-300">
                                  {myBidClear
                                    ? `$${formatMicro(myBidClear.refund)} cUSDC`
                                    : shortHandle(myBidHandles.refund)}
                                </span>
                              </div>
                            </>
                          )}
                        </div>

                        <button
                          onClick={handleRevealMyBid}
                          disabled={busyStep !== null || chainId !== 97}
                          className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-400/35 bg-emerald-500/10 px-4 py-2.5 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-50"
                        >
                          {busyStep === "revealBid" ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                          Reveal My Private Numbers
                        </button>

                        {activeSale.status === 4 && (
                          <div className="space-y-2">
                            <button
                              onClick={handleClaim}
                              disabled={
                                (myBidHandles.tokensClaimed && myBidHandles.refundClaimed) ||
                                busyStep !== null ||
                                chainId !== 97
                              }
                              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-3 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-45"
                            >
                              {busyStep === "claim" ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <Gift className="h-4 w-4" />
                              )}
                              {myBidHandles.tokensClaimed && myBidHandles.refundClaimed
                                ? "Tokens & Refund Claimed"
                                : "Claim My Tokens & Private Refund"}
                            </button>
                            {!myBidHandles.refundClaimed && (
                              <button
                                onClick={handleClaimRefundOnly}
                                disabled={busyStep !== null || chainId !== 97}
                                className="w-full rounded-xl border border-slate-700 bg-slate-900/70 px-3 py-2 text-[11px] font-medium text-slate-300 hover:border-emerald-400/40 hover:text-emerald-200 disabled:opacity-45"
                              >
                                Claim cUSDC Refund Only (Isolated)
                              </button>
                            )}
                          </div>
                        )}

                        {activeSale.status === 5 && (
                          <button
                            onClick={handleClaimRefundOnly}
                            disabled={myBidHandles.refundClaimed || busyStep !== null || chainId !== 97}
                            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-3 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            {myBidHandles.refundClaimed
                              ? "100% Refund Claimed"
                              : "Claim 100% Private cUSDC Refund"}
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Seller Settlement Controls */}
                  {isSeller && (
                    <div className="glass-card rounded-2xl border-amber-400/25 p-5">
                      <div className="flex items-center gap-2 text-sm font-semibold text-amber-300">
                        <KeyRound className="h-4 w-4" />
                        Seller Settlement Controls
                      </div>
                      <p className="mt-1 text-xs text-slate-400">
                        Clearing is discovered inside FHE. You cannot pick or override the uniform price.
                      </p>

                      <div className="mt-4 space-y-3">
                        {(activeSale.status === 1 || activeSale.status === 2 || activeSale.status === 3) && (
                          <button
                            onClick={handleDiscoverAndSettle}
                            disabled={busyStep !== null || chainId !== 97}
                            className="w-full rounded-xl bg-amber-400 px-4 py-2.5 text-xs font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
                          >
                            {busyStep === "settle"
                              ? "Running FHE clearing..."
                              : "Discover Clearing Price & Settle"}
                          </button>
                        )}

                        {activeSale.status === 4 &&
                          activeSale.publicTotalsEnabled &&
                          !activeSale.publicTotalsFinalized && (
                            <button
                              onClick={handleFinalizePublicTotals}
                              disabled={busyStep !== null || chainId !== 97}
                              className="w-full rounded-xl border border-emerald-400/40 bg-emerald-500/10 px-4 py-2.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                            >
                              Publish Verified Aggregate Totals (KMS)
                            </button>
                          )}

                        {activeSale.status === 4 && !activeSale.paymentProceedsWithdrawn && (
                          <button
                            onClick={handleWithdrawPayment}
                            disabled={busyStep !== null || chainId !== 97}
                            className="w-full rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                          >
                            Withdraw Private cUSDC Proceeds
                          </button>
                        )}

                        {((activeSale.status === 4 && !activeSale.unsoldTokensWithdrawn) ||
                          (activeSale.status === 5 && !activeSale.unsoldTokensWithdrawn)) && (
                          <button
                            onClick={handleWithdrawUnsold}
                            disabled={busyStep !== null || chainId !== 97}
                            className="w-full rounded-xl border border-emerald-400/40 bg-emerald-500/10 px-4 py-2.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                          >
                            {activeSale.status === 5
                              ? "Withdraw Escrowed CBR Tokens"
                              : "Withdraw Unsold CBR Tokens"}
                          </button>
                        )}

                        {activeSale.status === 4 &&
                          activeSale.paymentProceedsWithdrawn &&
                          activeSale.unsoldTokensWithdrawn && (
                          <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-center text-xs text-emerald-300">
                            Seller cUSDC proceeds and unsold tokens withdrawn.
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="glass-card rounded-2xl p-6 text-center text-sm text-slate-400">
                No sales created yet. Click &ldquo;Launch Test Sale&rdquo; to create Sale #0!
              </div>
            )}

            {!contractReady && <InteractiveSandbox />}
          </div>
        )}

        {activeTab === "sandbox" && <InteractiveSandbox />}

        {activeTab === "create" && (
          <CreateSalePanel
            connected={Boolean(address && chainId === 97)}
            contractReady={contractReady}
            busy={busyStep === "createSale"}
            onCreateSale={handleCreateSale}
          />
        )}

        {activeTab === "privacy" && <ConfidentialityMatrix />}
      </main>

      <footer className="mx-auto mt-16 max-w-6xl border-t border-slate-800/80 px-4 pt-6 text-xs text-slate-500 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Shield className="h-3.5 w-3.5 text-emerald-400" />
            <span>CipherBid v3 — Trustless FHE sealed-bid sales powered by Zama FHEVM v0.14</span>
          </div>
          <span>BNB Smart Chain Testnet (Chain 97) • ERC-7984 cUSDCMock</span>
        </div>
      </footer>
    </div>
  );
}
