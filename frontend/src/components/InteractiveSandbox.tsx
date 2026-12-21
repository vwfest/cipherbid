import { useMemo, useState } from "react";
import { ArrowRight, EyeOff, Lock, Play, RotateCcw, ShieldCheck } from "lucide-react";
import { PrivacyBadge } from "./PrivacyBadge";

interface SimBidder {
  name: string;
  deposit: number;
  maxPrice: number;
  handle: string;
}

const DEFAULT_BIDDERS: SimBidder[] = [
  { name: "Alice", deposit: 1000, maxPrice: 2.0, handle: "0x8a4f...9c21" },
  { name: "Bob", deposit: 600, maxPrice: 1.0, handle: "0x3e1b...7d04" },
  { name: "Carol", deposit: 500, maxPrice: 0.75, handle: "0x91c2...4a88" },
];

const RESERVE = 0.5;
const TICK = 0.25;
const TICKS = Array.from({ length: 8 }, (_, i) => RESERVE + i * TICK);

function demandAt(price: number, bidders: SimBidder[]): number {
  return bidders.reduce((sum, b) => {
    if (b.maxPrice < price) return sum;
    return sum + Math.floor(b.deposit / price);
  }, 0);
}

function discoverClearing(supply: number, bidders: SimBidder[]): number {
  let clearing = RESERVE;
  for (const tick of TICKS) {
    if (demandAt(tick, bidders) >= supply) clearing = tick;
  }
  return clearing;
}

export function InteractiveSandbox() {
  const [supply, setSupply] = useState(1200);
  const [bidders, setBidders] = useState<SimBidder[]>(DEFAULT_BIDDERS);
  const [settled, setSettled] = useState(false);
  const [revealedBidders, setRevealedBidders] = useState<Set<string>>(() => new Set());

  const toggleReveal = (name: string) => {
    setRevealedBidders((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const clearingPrice = useMemo(() => discoverClearing(supply, bidders), [supply, bidders]);
  const clearingDemand = demandAt(clearingPrice, bidders);
  const oversubscribed = clearingDemand > supply;

  const results = bidders.map((b) => {
    const qualifies = b.maxPrice >= clearingPrice;
    const qualifiedDeposit = qualifies ? b.deposit : 0;
    const desired = Math.floor(qualifiedDeposit / clearingPrice);
    const allocated = oversubscribed
      ? Math.floor((desired * supply) / clearingDemand)
      : desired;
    const actualCost = allocated * clearingPrice;
    const refund = b.deposit - actualCost;
    return { ...b, qualifies, desired, allocated, actualCost, refund };
  });

  const totalSold = results.reduce((s, r) => s + r.allocated, 0);
  const totalRaised = results.reduce((s, r) => s + r.actualCost, 0);

  return (
    <div className="glass-card rounded-2xl p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-amber-400/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300">
              Interactive Walkthrough
            </span>
            <span className="text-xs text-slate-400">No wallet needed</span>
          </div>
          <h2 className="mt-2 text-xl font-bold text-white">
            See How Trustless FHE Clearing and Pro-Rata Fills Work
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-slate-400">
            Adjust token supply. CipherBid walks an 8-tick ladder from the $0.50 reserve and
            picks the highest price whose encrypted demand still fills the sale. If that
            3-bidder sale is oversubscribed, every qualifying bidder receives the same
            proportional share of their order. The seller cannot override the clearing price.
            Each bidder&apos;s secret deposit and max price stay masked until you sign as that bidder.
          </p>
        </div>

        <button
          onClick={() => {
            setSupply(1200);
            setBidders(DEFAULT_BIDDERS);
            setSettled(false);
            setRevealedBidders(new Set());
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Reset Example
        </button>
      </div>

      <div className="mt-5 grid gap-4 rounded-xl border border-slate-800 bg-slate-950/60 p-4 sm:grid-cols-3">
        <div>
          <label className="flex items-center justify-between text-xs font-medium text-slate-300">
            <span>Tokens For Sale</span>
            <span className="font-mono text-amber-300">{supply.toLocaleString()} CBR</span>
          </label>
          <input
            type="range"
            min={400}
            max={5000}
            step={100}
            value={supply}
            onChange={(e) => {
              setSupply(Number(e.target.value));
              setSettled(false);
              setRevealedBidders(new Set());
            }}
            className="mt-2 w-full accent-amber-400"
          />
          <p className="mt-1 text-[11px] text-slate-500">
            Lower supply to raise the clearing price and trigger pro-rata fills.
          </p>
        </div>

        <div>
          <div className="text-xs font-medium text-slate-300">Discovered Clearing Price</div>
          <div className="mt-2 font-mono text-2xl font-bold text-amber-300">
            ${clearingPrice.toFixed(2)}
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            Highest of 8 ticks (${TICKS[0].toFixed(2)}–${TICKS[7].toFixed(2)}) where demand still
            covers supply. {oversubscribed
              ? `Oversubscribed: each qualifying order fills ${supply.toLocaleString()}/${clearingDemand.toLocaleString()}.`
              : "Undersubscribed or exact fill: qualifying orders fill 100%."}
          </p>
        </div>

        <div className="flex flex-col justify-center">
          <button
            onClick={() => setSettled(true)}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-amber-400 px-4 py-3 text-sm font-semibold text-slate-950 transition hover:bg-amber-300"
          >
            <Play className="h-4 w-4" />
            {settled ? "Re-Run Private Settlement" : "Run Trustless FHE Settlement"}
          </button>
        </div>
      </div>

      <div className="mt-4 overflow-x-auto rounded-xl border border-slate-800">
        <table className="w-full text-left text-[11px]">
          <thead className="bg-slate-950/70 text-slate-400">
            <tr>
              <th className="px-3 py-2">Ladder tick</th>
              {TICKS.map((tick) => (
                <th key={tick} className="px-3 py-2 font-mono">
                  ${tick.toFixed(2)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr className="border-t border-slate-800 text-slate-200">
              <td className="px-3 py-2 text-slate-400">Demand (CBR)</td>
              {TICKS.map((tick) => {
                const demand = demandAt(tick, bidders);
                const fills = demand >= supply;
                return (
                  <td
                    key={tick}
                    className={`px-3 py-2 font-mono ${
                      tick === clearingPrice ? "text-amber-300" : fills ? "text-emerald-300" : "text-slate-500"
                    }`}
                  >
                    {demand.toLocaleString()}
                  </td>
                );
              })}
            </tr>
          </tbody>
        </table>
      </div>

      <div className="mt-5 grid gap-4 md:grid-cols-3">
        {results.map((r) => {
          const isRevealed = revealedBidders.has(r.name);
          return (
            <div
              key={r.name}
              className="rounded-xl border border-slate-800 bg-slate-900/65 p-4"
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-white">{r.name}&apos;s Sealed Bid</span>
                <PrivacyBadge mode="encrypted" label="Encrypted" />
              </div>

              <div className="mt-3 space-y-2 text-xs">
                <div className="flex items-center justify-between rounded-lg bg-slate-950/70 px-3 py-2">
                  <span className="text-slate-400">On-Chain View</span>
                  <span className="font-mono text-emerald-300/90">{r.handle}</span>
                </div>
                <div className="flex items-center justify-between px-1">
                  <span className="text-slate-400">Secret Deposit</span>
                  <span className="font-mono text-slate-200">
                    {isRevealed ? `$${r.deposit.toLocaleString()}` : "••••••"}
                  </span>
                </div>
                <div className="flex items-center justify-between px-1">
                  <span className="text-slate-400">Secret Max Price</span>
                  <span className="font-mono text-slate-200">
                    {isRevealed ? `$${r.maxPrice.toFixed(2)} / token` : "••••"}
                  </span>
                </div>
              </div>

              <div className="mt-4 border-t border-slate-800 pt-3">
                <button
                  onClick={() => toggleReveal(r.name)}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
                >
                  <Lock className="h-3.5 w-3.5" />
                  {isRevealed ? `Hide ${r.name}'s View` : `Sign as ${r.name} to Reveal`}
                </button>

                {settled && isRevealed && (
                  <div className="mt-3 space-y-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/[0.07] p-3 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-300">Tokens Won</span>
                      <span className="font-mono font-bold text-white">
                        {r.allocated.toLocaleString()} CBR
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-300">Amount Spent</span>
                      <span className="font-mono text-slate-200">
                        ${r.actualCost.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-300">Private Refund</span>
                      <span className="font-mono font-semibold text-emerald-300">
                        ${r.refund.toLocaleString(undefined, { minimumFractionDigits: 2 })} cUSDC
                      </span>
                    </div>
                    <p className="pt-1 text-[11px] text-slate-400">
                      {!r.qualifies
                        ? "Max price was below the FHE clearing price → 100% refunded privately."
                        : r.allocated < r.desired
                        ? `Pro-rata fill: ${r.allocated.toLocaleString()} of ${r.desired.toLocaleString()} requested CBR. Unfilled cUSDC refunded privately.`
                        : "Full fill at the trustless clearing price!"}
                    </p>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {settled && (
        <div className="mt-5 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-amber-400/25 bg-amber-400/[0.06] px-4 py-3.5">
          <div className="flex items-center gap-3">
            <ShieldCheck className="h-5 w-5 text-amber-300" />
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-white">
                  Public Sale Summary (Verified by Zama KMS — 3+ Bidders k-Anonymity)
                </span>
                <PrivacyBadge mode="aggregate" />
              </div>
              <p className="text-xs text-slate-400">
                Clearing price is locked from FHE demand. Aggregate totals publish only when at
                least 3 bidders participated.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-6 text-right">
            <div>
              <div className="text-[11px] uppercase tracking-wider text-slate-400">Clearing</div>
              <div className="font-mono text-base font-bold text-amber-300">
                ${clearingPrice.toFixed(2)}
              </div>
            </div>
            <div>
              <div className="text-[11px] uppercase tracking-wider text-slate-400">Total Sold</div>
              <div className="font-mono text-base font-bold text-white">
                {totalSold.toLocaleString()} / {supply.toLocaleString()} CBR
              </div>
            </div>
            <ArrowRight className="h-4 w-4 text-slate-600" />
            <div>
              <div className="text-[11px] uppercase tracking-wider text-slate-400">Total Raised</div>
              <div className="font-mono text-base font-bold text-amber-300">
                ${totalRaised.toLocaleString(undefined, { minimumFractionDigits: 2 })} cUSDC
              </div>
            </div>
          </div>
        </div>
      )}

      {!settled && (
        <div className="mt-4 flex items-center gap-2 text-xs text-slate-500">
          <EyeOff className="h-3.5 w-3.5" />
          While the sale is open, the blockchain only sees encrypted handles—zero dollar amounts or prices.
        </div>
      )}
    </div>
  );
}
