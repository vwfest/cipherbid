import { useState } from "react";
import { Loader2, PlusCircle, Shield } from "lucide-react";

interface CreateSalePanelProps {
  connected: boolean;
  contractReady: boolean;
  busy: boolean;
  onCreateSale: (params: {
    title: string;
    supplyWhole: number;
    reservePriceUsd: number;
    maxBidUsd: number;
    durationMinutes: number;
    maxBidders: number;
  }) => Promise<void>;
}

export function CreateSalePanel({
  connected,
  contractReady,
  busy,
  onCreateSale,
}: CreateSalePanelProps) {
  const [title, setTitle] = useState("5-Minute Judge Test Sale");
  const [supplyWhole, setSupplyWhole] = useState("10000");
  const [reservePriceUsd, setReservePriceUsd] = useState("0.50");
  const [maxBidUsd, setMaxBidUsd] = useState("2500");
  const [durationMinutes, setDurationMinutes] = useState("5");
  const [maxBidders, setMaxBidders] = useState("32");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const reserve = Math.max(0.01, Number(reservePriceUsd) || 0.5);
    const rawCap = Math.max(0, Number(maxBidUsd) || 0);
    const safeCap = rawCap > 0 && rawCap < reserve ? reserve : rawCap;
    const clampedDuration = Math.min(43200, Math.max(2, Math.floor(Number(durationMinutes) || 5)));

    await onCreateSale({
      title: (title.trim() || "Sealed-Bid Token Sale").slice(0, 128),
      supplyWhole: Math.min(1_000_000, Math.max(1, Math.floor(Number(supplyWhole) || 1000))),
      reservePriceUsd: reserve,
      maxBidUsd: safeCap,
      durationMinutes: clampedDuration,
      maxBidders: Math.min(64, Math.max(1, Math.floor(Number(maxBidders) || 16))),
    });
  };

  return (
    <div className="glass-card rounded-2xl p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-white">Launch a Fresh Sealed-Bid Sale</h2>
          <p className="mt-1 text-xs text-slate-400">
            Open to any connected wallet on BNB Testnet: mints free testnet CBR via{" "}
            <span className="font-mono text-slate-300">faucetMint</span>, approves escrow, and
            opens sealed-bid bidding immediately. After close, CipherBid discovers the uniform
            clearing price on an 8-tick FHE ladder starting at your reserve.
          </p>
        </div>
        <Shield className="h-5 w-5 shrink-0 text-amber-400" />
      </div>

      <form onSubmit={handleSubmit} className="mt-5 grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className="block text-xs font-medium text-slate-300">
            Sale Name (max 128 chars)
          </label>
          <input
            type="text"
            maxLength={128}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3.5 py-2.5 text-sm text-white outline-none focus:border-amber-400"
            placeholder="e.g., CipherBid Genesis Round"
            required
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-300">
            Tokens Available (CBR, max 1,000,000)
          </label>
          <input
            type="number"
            min={1}
            max={1000000}
            value={supplyWhole}
            onChange={(e) => setSupplyWhole(e.target.value)}
            className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3.5 py-2.5 font-mono text-sm text-white outline-none focus:border-amber-400"
            required
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-300">
            Minimum Price per Token ($)
          </label>
          <input
            type="number"
            step="0.01"
            min={0.01}
            value={reservePriceUsd}
            onChange={(e) => setReservePriceUsd(e.target.value)}
            className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3.5 py-2.5 font-mono text-sm text-white outline-none focus:border-amber-400"
            required
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-300">
            Max Bid per Wallet ($ — 0 for no cap)
          </label>
          <input
            type="number"
            min={0}
            value={maxBidUsd}
            onChange={(e) => setMaxBidUsd(e.target.value)}
            className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3.5 py-2.5 font-mono text-sm text-white outline-none focus:border-amber-400"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-300">Duration (Min)</label>
            <input
              type="number"
              min={2}
              max={43200}
              value={durationMinutes}
              onChange={(e) => setDurationMinutes(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3.5 py-2.5 font-mono text-sm text-white outline-none focus:border-amber-400"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-300">Max Bidders</label>
            <input
              type="number"
              min={1}
              max={64}
              value={maxBidders}
              onChange={(e) => setMaxBidders(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3.5 py-2.5 font-mono text-sm text-white outline-none focus:border-amber-400"
              required
            />
          </div>
        </div>

        <div className="sm:col-span-2">
          <button
            type="submit"
            disabled={!connected || !contractReady || busy}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-amber-400 px-4 py-3 text-sm font-semibold text-slate-950 transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <PlusCircle className="h-4 w-4" />
            )}
            {!contractReady
              ? "Deploy Sale Contract to BSC Testnet First"
              : !connected
              ? "Connect Wallet on BSC Testnet to Launch"
              : "Mint Free Test Supply & Launch Confidential Sale"}
          </button>
        </div>
      </form>
    </div>
  );
}
