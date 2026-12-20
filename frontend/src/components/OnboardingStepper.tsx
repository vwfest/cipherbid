import {
  CheckCircle2,
  Coins,
  Eye,
  Loader2,
  Lock,
  Shield,
  Wallet,
} from "lucide-react";
import { TOKEN_UNIT, formatMicro } from "../config/contracts";

interface OnboardingStepperProps {
  address: `0x${string}` | null;
  chainId: number | null;
  usdcBalance: bigint;
  hasCUsdcHandle: boolean;
  cUsdcBalanceClear: bigint | null;
  busyStep: string | null;
  onConnect: () => void;
  onSwitchNetwork: () => void;
  onMintUsdc: () => void;
  onShieldUsdc: () => void;
  onRevealBalance: () => void;
}

export function OnboardingStepper({
  address,
  chainId,
  usdcBalance,
  hasCUsdcHandle,
  cUsdcBalanceClear,
  busyStep,
  onConnect,
  onSwitchNetwork,
  onMintUsdc,
  onShieldUsdc,
  onRevealBalance,
}: OnboardingStepperProps) {
  const isConnected = Boolean(address);
  const isBscTestnet = chainId === 97;
  const hasUsdc = usdcBalance > 0n;
  const hasShielded = hasCUsdcHandle || (cUsdcBalanceClear !== null && cUsdcBalanceClear > 0n);
  const shieldAmount = usdcBalance >= 500n * TOKEN_UNIT ? 500n * TOKEN_UNIT : usdcBalance;

  return (
    <section className="glass-card rounded-2xl p-5 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-white">
            Quick Start — Ready to Bid in 3 Simple Steps
          </h2>
          <p className="text-xs text-slate-400">
            100% free test funds on BNB Smart Chain Testnet. No real money is used.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/25 bg-amber-400/10 px-3 py-1 text-xs font-medium text-amber-300">
          <Shield className="h-3.5 w-3.5" />
          Zama FHEVM v0.14 • Chain 97
        </span>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        {/* Step 1: Connect */}
        <div
          className={`rounded-xl border p-4 transition ${
            isConnected && isBscTestnet
              ? "border-emerald-500/35 bg-emerald-500/[0.06]"
              : "border-slate-700/70 bg-slate-900/55"
          }`}
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Step 1
            </span>
            {isConnected && isBscTestnet ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
            ) : (
              <Wallet className="h-4 w-4 text-amber-400" />
            )}
          </div>
          <h3 className="text-sm font-semibold text-white">Connect Your Wallet</h3>
          <p className="mt-1 text-xs text-slate-400">
            {isConnected && isBscTestnet
              ? "Connected to BNB Smart Chain Testnet."
              : isConnected
              ? `Currently on Chain ${chainId ?? "?"} — switch to BNB Testnet (97).`
              : "Connect MetaMask or any browser wallet to begin."}
          </p>
          <div className="mt-3">
            {!isConnected ? (
              <button
                onClick={onConnect}
                disabled={busyStep !== null}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-amber-400 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-amber-300 disabled:opacity-50"
              >
                {busyStep === "connect" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Connect Wallet
              </button>
            ) : !isBscTestnet ? (
              <button
                onClick={onSwitchNetwork}
                disabled={busyStep !== null}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-amber-400 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-amber-300 disabled:opacity-50"
              >
                Switch to BNB Testnet
              </button>
            ) : (
              <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-1.5 text-center text-xs font-medium text-emerald-300">
                Ready on Chain 97
              </div>
            )}
          </div>
        </div>

        {/* Step 2: Free Test USDC */}
        <div
          className={`rounded-xl border p-4 transition ${
            hasUsdc
              ? "border-emerald-500/35 bg-emerald-500/[0.06]"
              : "border-slate-700/70 bg-slate-900/55"
          }`}
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Step 2
            </span>
            {hasUsdc ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
            ) : (
              <Coins className="h-4 w-4 text-amber-400" />
            )}
          </div>
          <h3 className="text-sm font-semibold text-white">Get Free Test Dollars</h3>
          <p className="mt-1 text-xs text-slate-400">
            Mint $1,000 in free test USDC. Wallet balance:{" "}
            <span className="font-mono font-medium text-slate-200">
              ${formatMicro(usdcBalance)}
            </span>
          </p>
          <div className="mt-3">
            <button
              onClick={onMintUsdc}
              disabled={!isConnected || !isBscTestnet || busyStep !== null}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-600/80 bg-slate-800/90 px-3.5 py-2 text-xs font-semibold text-white transition hover:border-amber-400/50 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {busyStep === "mint" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Mint $1,000 Test USDC
            </button>
          </div>
        </div>

        {/* Step 3: Shield into Private cUSDC */}
        <div
          className={`rounded-xl border p-4 transition ${
            hasShielded
              ? "border-emerald-500/35 bg-emerald-500/[0.06]"
              : "border-slate-700/70 bg-slate-900/55"
          }`}
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Step 3
            </span>
            {hasShielded ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
            ) : (
              <Lock className="h-4 w-4 text-emerald-400" />
            )}
          </div>
          <h3 className="text-sm font-semibold text-white">
            Shield Into Private Dollars
          </h3>
          <p className="mt-1 text-xs text-slate-400">
            Private balance:{" "}
            {cUsdcBalanceClear !== null ? (
              <span className="font-mono font-semibold text-emerald-300">
                ${formatMicro(cUsdcBalanceClear)} cUSDC
              </span>
            ) : hasCUsdcHandle ? (
              <span className="inline-flex items-center gap-1 text-emerald-300">
                <Lock className="h-3 w-3" /> Shielded (encrypted)
              </span>
            ) : (
              <span className="text-slate-500">Not shielded yet</span>
            )}
          </p>
          <div className="mt-3 flex gap-2">
            <button
              onClick={onShieldUsdc}
              disabled={!isConnected || !isBscTestnet || usdcBalance === 0n || busyStep !== null}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {busyStep === "shield" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {shieldAmount > 0n ? `Shield $${formatMicro(shieldAmount, 0)}` : "Shield cUSDC"}
            </button>
            <button
              onClick={onRevealBalance}
              disabled={!isConnected || !isBscTestnet || !hasCUsdcHandle || busyStep !== null}
              title="Decrypt your private cUSDC balance using a wallet signature"
              className="inline-flex items-center justify-center gap-1 rounded-lg border border-emerald-400/35 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-300 transition hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {busyStep === "revealBal" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Eye className="h-3.5 w-3.5" />
              )}
              Reveal
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
