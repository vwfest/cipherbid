import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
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
  http,
  type PublicClient,
  type WalletClient,
} from "viem";
import { bscTestnet } from "viem/chains";
import {
  ADDRESSES,
  BSCSCAN_BASE,
  BSC_TESTNET_CHAIN_ID,
  BSC_TESTNET_RPC_URL,
  CUSDC_MOCK_ABI,
  SALE_TOKEN_ABI,
  SEALED_BID_SALE_ABI,
  TOKEN_UNIT,
  USDC_MOCK_ABI,
  formatMicro,
  parseMicro,
  shortAddr,
  shortHandle,
} from "./config/contracts";
import {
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
  clearingPrice: bigint;
  settledCount: bigint;
  status: number; // 0 Open, 1 Closed, 2 Settling, 3 Settled
  proceedsWithdrawn: boolean;
  publicTotalsFinalized: boolean;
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
  claimed: boolean;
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

const STATUS_LABELS = ["Open for Sealed Bids", "Bidding Closed", "Settling", "Settled"] as const;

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
  const [cUsdcBalanceClear, setCUsdcBalanceClear] = useState<bigint | null>(null);

  // Sales & active sale state
  const [sales, setSales] = useState<SaleView[]>([]);
  const [selectedSaleId, setSelectedSaleId] = useState<bigint>(0n);
  const [myBidHandles, setMyBidHandles] = useState<BidHandlesView | null>(null);
  const [myBidClear, setMyBidClear] = useState<DecryptedBidView | null>(null);

  // Form inputs
  const [bidAmountInput, setBidAmountInput] = useState("250");
  const [maxPriceInput, setMaxPriceInput] = useState("1.00");
  const [clearingPriceInput, setClearingPriceInput] = useState("0.75");

  // Feedback
  const [busyStep, setBusyStep] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: "ok" | "err" | "info"; text: string } | null>(null);

  const contractReady = Boolean(ADDRESSES.saleContract && ADDRESSES.saleContract.startsWith("0x"));

  const publicClient: PublicClient = useMemo(
    () =>
      createPublicClient({
        chain: bscTestnet,
        transport: http(BSC_TESTNET_RPC_URL),
      }),
    []
  );

  // Tick live countdown every second
  useEffect(() => {
    const id = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);

  const showToast = useCallback((kind: "ok" | "err" | "info", text: string) => {
    setToast({ kind, text });
  }, []);

  const refreshData = useCallback(async () => {
    try {
      if (address) {
        const bal = await publicClient.readContract({
          address: ADDRESSES.usdcMock,
          abi: USDC_MOCK_ABI,
          functionName: "balanceOf",
          args: [address],
        });
        setUsdcBalance(bal);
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
          claimed: handles[6],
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

  // Listen for MetaMask account/chain changes
  useEffect(() => {
    const eth = window.ethereum;
    if (!eth?.on) return;
    const onAccounts = (accs: unknown) => {
      const list = accs as `0x${string}`[];
      setAddress(list[0] ?? null);
      setCUsdcBalanceClear(null);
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

  const switchToBscTestnet = useCallback(async () => {
    if (!window.ethereum) return;
    try {
      await window.ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: "0x61" }],
      });
      setChainId(97);
    } catch {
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
      const cid = parseInt(hexChain, 16);
      setAddress(accs[0] ?? null);
      setChainId(cid);
      const wc = createWalletClient({
        chain: bscTestnet,
        transport: custom(window.ethereum),
      });
      setWalletClient(wc);
      if (cid !== BSC_TESTNET_CHAIN_ID) {
        await switchToBscTestnet();
      }
      showToast("ok", "Wallet connected to BNB Smart Chain Testnet.");
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Wallet connection cancelled.");
    } finally {
      setBusyStep(null);
    }
  }, [showToast, switchToBscTestnet]);

  const handleMintUsdc = async () => {
    if (!walletClient || !address) return;
    setBusyStep("mint");
    try {
      showToast("info", "Minting $1,000 free test USDC...");
      const hash = await walletClient.writeContract({
        account: address,
        chain: bscTestnet,
        address: ADDRESSES.usdcMock,
        abi: USDC_MOCK_ABI,
        functionName: "mint",
        args: [address, 1_000n * TOKEN_UNIT],
      });
      await publicClient.waitForTransactionReceipt({ hash });
      await refreshData();
      showToast("ok", "Minted $1,000 free test USDC! Next, shield it into private cUSDC.");
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Mint transaction failed.");
    } finally {
      setBusyStep(null);
    }
  };

  const handleShieldUsdc = async () => {
    if (!walletClient || !address) return;
    setBusyStep("shield");
    try {
      const amount = usdcBalance >= 500n * TOKEN_UNIT ? 500n * TOKEN_UNIT : usdcBalance;
      showToast("info", "Step 1/2: Approving test USDC for private wrapper...");
      const appHash = await walletClient.writeContract({
        account: address,
        chain: bscTestnet,
        address: ADDRESSES.usdcMock,
        abi: USDC_MOCK_ABI,
        functionName: "approve",
        args: [ADDRESSES.cUsdcMock, amount],
      });
      await publicClient.waitForTransactionReceipt({ hash: appHash });

      showToast("info", "Step 2/2: Shielding into encrypted cUSDC...");
      const wrapHash = await walletClient.writeContract({
        account: address,
        chain: bscTestnet,
        address: ADDRESSES.cUsdcMock,
        abi: CUSDC_MOCK_ABI,
        functionName: "wrap",
        args: [address, amount],
      });
      await publicClient.waitForTransactionReceipt({ hash: wrapHash });
      await refreshData();
      showToast("ok", `Shielded $${formatMicro(amount)} into private cUSDC! Click "Reveal" to decrypt your balance.`);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Shield transaction failed.");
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
      showToast("err", err instanceof Error ? err.message : "Could not decrypt balance.");
    } finally {
      setBusyStep(null);
    }
  };

  const activeSale: SaleView | null = useMemo(() => {
    if (sales.length === 0) return null;
    return sales.find((s) => s.id === selectedSaleId) ?? sales[0];
  }, [sales, selectedSaleId]);

  const handleSubmitSealedBid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!walletClient || !address || !contractReady || !activeSale) return;
    const bidMicro = parseMicro(bidAmountInput);
    const priceMicro = parseMicro(maxPriceInput);
    if (bidMicro <= 0n || priceMicro <= 0n) {
      showToast("err", "Please enter a positive bid amount and max price.");
      return;
    }

    const saleAddr = ADDRESSES.saleContract as `0x${string}`;
    setBusyStep("bid");
    try {
      // 1. Check operator approval on cUSDCMock
      const approved = await publicClient.readContract({
        address: ADDRESSES.cUsdcMock,
        abi: CUSDC_MOCK_ABI,
        functionName: "isOperator",
        args: [address, saleAddr],
      });
      if (!approved) {
        showToast("info", "Step 1/3: Approving CipherBid to escrow your encrypted cUSDC...");
        const until = Math.floor(Date.now() / 1000) + 86400 * 30;
        const opHash = await walletClient.writeContract({
          account: address,
          chain: bscTestnet,
          address: ADDRESSES.cUsdcMock,
          abi: CUSDC_MOCK_ABI,
          functionName: "setOperator",
          args: [saleAddr, until],
        });
        await publicClient.waitForTransactionReceipt({ hash: opHash });
      }

      // 2. Encrypt bid amount + max price locally in browser using Zama FHEVM SDK
      showToast("info", "Step 2/3: Encrypting your bid locally in your browser (Zama FHE)...");
      const encrypted = await encryptSealedBid({
        publicClient,
        contractAddress: saleAddr,
        userAddress: address,
        bidAmountMicro: bidMicro,
        maxPriceMicro: priceMicro,
      });

      // 3. Submit sealed bid on-chain
      showToast("info", "Step 3/3: Submitting encrypted bid to BNB Smart Chain Testnet...");
      const txHash = await walletClient.writeContract({
        account: address,
        chain: bscTestnet,
        address: saleAddr,
        abi: SEALED_BID_SALE_ABI,
        functionName: "submitBid",
        args: [
          activeSale.id,
          encrypted.encBidAmount,
          encrypted.encMaxPrice,
          encrypted.inputProof,
        ],
      });
      await publicClient.waitForTransactionReceipt({ hash: txHash });
      setMyBidClear(null);
      await refreshData();
      showToast("ok", "Sealed bid submitted! Your amount and max price are 100% encrypted on-chain.");
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Sealed bid submission failed.");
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
      showToast("err", err instanceof Error ? err.message : "Decryption failed.");
    } finally {
      setBusyStep(null);
    }
  };

  const handleClaim = async () => {
    if (!walletClient || !address || !contractReady || !activeSale) return;
    setBusyStep("claim");
    try {
      showToast("info", "Claiming your private tokens and cUSDC refund...");
      const hash = await walletClient.writeContract({
        account: address,
        chain: bscTestnet,
        address: ADDRESSES.saleContract as `0x${string}`,
        abi: SEALED_BID_SALE_ABI,
        functionName: "claim",
        args: [activeSale.id],
      });
      await publicClient.waitForTransactionReceipt({ hash });
      await refreshData();
      showToast("ok", "Claimed! Your launch tokens and any unused cUSDC refund arrived privately.");
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Claim failed.");
    } finally {
      setBusyStep(null);
    }
  };

  const handleCloseSale = async () => {
    if (!walletClient || !address || !contractReady || !activeSale) return;
    setBusyStep("close");
    try {
      const hash = await walletClient.writeContract({
        account: address,
        chain: bscTestnet,
        address: ADDRESSES.saleContract as `0x${string}`,
        abi: SEALED_BID_SALE_ABI,
        functionName: "closeSale",
        args: [activeSale.id],
      });
      await publicClient.waitForTransactionReceipt({ hash });
      await refreshData();
      showToast("ok", "Sale closed! Seller can now run private FHE settlement.");
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Close sale failed.");
    } finally {
      setBusyStep(null);
    }
  };

  const handleSettleSale = async () => {
    if (!walletClient || !address || !contractReady || !activeSale) return;
    setBusyStep("settle");
    try {
      const cp = parseMicro(clearingPriceInput);
      showToast("info", "Running homomorphic FHE settlement on encrypted bids...");
      const hash = await walletClient.writeContract({
        account: address,
        chain: bscTestnet,
        address: ADDRESSES.saleContract as `0x${string}`,
        abi: SEALED_BID_SALE_ABI,
        functionName: "settleSale",
        args: [activeSale.id, cp],
      });
      await publicClient.waitForTransactionReceipt({ hash });
      await refreshData();
      showToast("ok", "Sale settled privately! Bidders can now reveal and claim their results.");
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Settlement failed.");
    } finally {
      setBusyStep(null);
    }
  };

  const handleFinalizePublicTotals = async () => {
    if (!walletClient || !address || !contractReady || !activeSale) return;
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
      const hash = await walletClient.writeContract({
        account: address,
        chain: bscTestnet,
        address: saleAddr,
        abi: SEALED_BID_SALE_ABI,
        functionName: "finalizePublicTotals",
        args: [
          activeSale.id,
          proof.clearTotalRaised,
          proof.clearTotalSold,
          proof.decryptionProof,
        ],
      });
      await publicClient.waitForTransactionReceipt({ hash });
      await refreshData();
      showToast("ok", "Aggregate sale totals cryptographically verified and published on-chain!");
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Could not finalize public totals.");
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
    if (!walletClient || !address || !contractReady || !ADDRESSES.saleToken) return;
    setBusyStep("createSale");
    try {
      const saleAddr = ADDRESSES.saleContract as `0x${string}`;
      const tokenAddr = ADDRESSES.saleToken as `0x${string}`;
      const supplyMicro = BigInt(params.supplyWhole) * TOKEN_UNIT;
      const reserveMicro = BigInt(Math.round(params.reservePriceUsd * 1_000_000));
      const capMicro = BigInt(Math.round(params.maxBidUsd * 1_000_000));
      const now = BigInt(Math.floor(Date.now() / 1000));
      const end = now + BigInt(params.durationMinutes * 60);

      showToast("info", "Step 1/3: Minting confidential launch token supply...");
      const mintHash = await walletClient.writeContract({
        account: address,
        chain: bscTestnet,
        address: tokenAddr,
        abi: SALE_TOKEN_ABI,
        functionName: "mint",
        args: [address, supplyMicro],
      });
      await publicClient.waitForTransactionReceipt({ hash: mintHash });

      showToast("info", "Step 2/3: Approving CipherBid escrow...");
      const opHash = await walletClient.writeContract({
        account: address,
        chain: bscTestnet,
        address: tokenAddr,
        abi: SALE_TOKEN_ABI,
        functionName: "setOperator",
        args: [saleAddr, Number(now + 86400n * 30n)],
      });
      await publicClient.waitForTransactionReceipt({ hash: opHash });

      showToast("info", "Step 3/3: Creating sealed-bid sale on BNB Testnet...");
      const createHash = await walletClient.writeContract({
        account: address,
        chain: bscTestnet,
        address: saleAddr,
        abi: SEALED_BID_SALE_ABI,
        functionName: "createSale",
        args: [
          params.title,
          tokenAddr,
          supplyMicro,
          reserveMicro,
          capMicro,
          now,
          end,
          params.maxBidders,
        ],
      });
      await publicClient.waitForTransactionReceipt({ hash: createHash });
      await refreshData();
      setActiveTab("sale");
      showToast("ok", `Launched "${params.title}"! Bidding is now open.`);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Could not launch sale.");
    } finally {
      setBusyStep(null);
    }
  };

  const isSeller =
    Boolean(address && activeSale) &&
    address!.toLowerCase() === activeSale!.seller.toLowerCase();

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
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              BSC Testnet (97)
            </span>
            {address ? (
              <button
                onClick={refreshData}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:border-amber-400/50"
              >
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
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
              never peek at your bid. Everyone who qualifies pays the exact same fair price, and
              any unused funds come straight back to you privately.
            </p>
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
              <span>{toast.text}</span>
            </div>
            <button
              onClick={() => setToast(null)}
              className="text-slate-400 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Guided 3-Step Onboarding */}
        <OnboardingStepper
          address={address}
          chainId={chainId}
          usdcBalance={usdcBalance}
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
                      BNB Smart Chain Testnet above. Once <span className="font-mono text-slate-200">npm run deploy:bscTestnet</span> runs,
                      the active sealed-bid sales appear right here automatically. Meanwhile, try
                      the interactive FHE walkthrough below!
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
                  {/* Sale Header Card */}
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
                          rel="noreferrer"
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
                              min="1"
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
                          ? "Bidding Window Closed"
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
                          {activeSale.status === 3 && (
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
                          disabled={busyStep !== null}
                          className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-400/35 bg-emerald-500/10 px-4 py-2.5 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-50"
                        >
                          {busyStep === "revealBid" ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                          Reveal My Private Numbers
                        </button>

                        {activeSale.status === 3 && (
                          <button
                            onClick={handleClaim}
                            disabled={myBidHandles.claimed || busyStep !== null}
                            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-3 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            {busyStep === "claim" ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <Gift className="h-4 w-4" />
                            )}
                            {myBidHandles.claimed
                              ? "Tokens & Refund Claimed"
                              : "Claim My Tokens & Private Refund"}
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
                        Close the sale after the countdown ends, then run private FHE settlement.
                      </p>

                      <div className="mt-4 space-y-3">
                        {activeSale.status === 0 && (
                          <button
                            onClick={handleCloseSale}
                            disabled={busyStep !== null}
                            className="w-full rounded-xl border border-amber-400/40 bg-amber-400/10 px-4 py-2.5 text-xs font-semibold text-amber-200 hover:bg-amber-400/20"
                          >
                            Close Bidding Window
                          </button>
                        )}

                        {activeSale.status === 1 && (
                          <div className="space-y-2.5">
                            <label className="block text-xs text-slate-300">
                              Fair Clearing Price ($ per CBR)
                            </label>
                            <input
                              type="number"
                              step="0.01"
                              value={clearingPriceInput}
                              onChange={(e) => setClearingPriceInput(e.target.value)}
                              className="w-full rounded-xl border border-slate-700 bg-slate-950/75 px-3.5 py-2 font-mono text-sm text-white"
                            />
                            <button
                              onClick={handleSettleSale}
                              disabled={busyStep !== null}
                              className="w-full rounded-xl bg-amber-400 px-4 py-2.5 text-xs font-semibold text-slate-950 hover:bg-amber-300"
                            >
                              Run Private FHE Settlement
                            </button>
                          </div>
                        )}

                        {activeSale.status === 3 && !activeSale.publicTotalsFinalized && (
                          <button
                            onClick={handleFinalizePublicTotals}
                            disabled={busyStep !== null}
                            className="w-full rounded-xl border border-emerald-400/40 bg-emerald-500/10 px-4 py-2.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20"
                          >
                            Publish Verified Aggregate Totals (KMS)
                          </button>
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

            {/* Show Interactive Walkthrough directly below when contract isn't deployed yet */}
            {!contractReady && <InteractiveSandbox />}
          </div>
        )}

        {/* TAB 2: INTERACTIVE WALKTHROUGH */}
        {activeTab === "sandbox" && <InteractiveSandbox />}

        {/* TAB 3: CREATE SALE */}
        {activeTab === "create" && (
          <CreateSalePanel
            connected={Boolean(address && chainId === 97)}
            contractReady={contractReady}
            busy={busyStep === "createSale"}
            onCreateSale={handleCreateSale}
          />
        )}

        {/* TAB 4: CONFIDENTIALITY MATRIX */}
        {activeTab === "privacy" && <ConfidentialityMatrix />}
      </main>

      {/* Footer */}
      <footer className="mx-auto mt-16 max-w-6xl border-t border-slate-800/80 px-4 pt-6 text-xs text-slate-500 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Shield className="h-3.5 w-3.5 text-emerald-400" />
            <span>CipherBid — Confidential Sealed-Bid Token Sales powered by Zama FHEVM v0.14</span>
          </div>
          <span>BNB Smart Chain Testnet (Chain 97) • ERC-7984 cUSDCMock</span>
        </div>
      </footer>
    </div>
  );
}
