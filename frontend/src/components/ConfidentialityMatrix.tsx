import { CheckCircle2, ExternalLink, Lock, ShieldAlert } from "lucide-react";
import { ADDRESSES, BSCSCAN_BASE, ZAMA_BSC_PROTOCOL, shortAddr } from "../config/contracts";
import { PrivacyBadge } from "./PrivacyBadge";

const MATRIX_ROWS = [
  {
    field: "Your Bid Amount (cUSDC)",
    type: "euint64",
    mode: "encrypted" as const,
    who: "Only you (wallet signature)",
    why: "Prevents whales & bots from seeing how much capital is entering.",
  },
  {
    field: "Your Max Price per Token",
    type: "euint64",
    mode: "encrypted" as const,
    who: "Only you (wallet signature)",
    why: "Eliminates price-sniping and last-second outbidding by 1 cent.",
  },
  {
    field: "Your Token Allocation",
    type: "euint64 (ERC-7984)",
    mode: "encrypted" as const,
    who: "Only you (wallet signature)",
    why: "Delivered confidentially via ERC-7984—never exposed on BscScan.",
  },
  {
    field: "Your Actual Cost & Refund",
    type: "euint64 (ERC-7984)",
    mode: "encrypted" as const,
    who: "Only you (wallet signature)",
    why: "Isolated claimRefund() ensures losing/partial bids always get private cUSDC back.",
  },
  {
    field: "Uniform Clearing Price",
    type: "euint64 → KMS proof",
    mode: "public" as const,
    who: "Everyone after FHE discovery",
    why: "Discovered on an 8-tick ladder inside FHE. The seller cannot pick or override it. FHE.div needs the plaintext tick for settlement.",
  },
  {
    field: "Encrypted Demand at Each Tick",
    type: "euint64[8]",
    mode: "encrypted" as const,
    who: "Nobody (contract-only ACL)",
    why: "Per-tick demand stays encrypted so individual bids cannot be reverse-engineered from the curve.",
  },
  {
    field: "Aggregate Fill Ratio (supply / demand)",
    type: "euint64 → KMS proof",
    mode: "aggregate" as const,
    who: "Everyone (only if ≥ 3 bidders)",
    why: "Needed because FHE.div requires a plaintext divisor. Never published for 1–2 bidder sales, so a small sale cannot leak an individual's exact order size.",
  },
  {
    field: "Pro-Rata Token Allocation",
    type: "euint64 (ERC-7984)",
    mode: "encrypted" as const,
    who: "Only you (wallet signature)",
    why: "When a ≥ 3 bidder sale is oversubscribed, every qualifying bidder gets the same floor(desired × supply / demand) share. Rounding dust stays unsold.",
  },
  {
    field: "Total Raised & Total Sold",
    type: "euint64 → KMS proof",
    mode: "aggregate" as const,
    who: "Everyone (only if ≥ 3 bidders)",
    why: "3-bidder k-anonymity gate prevents deducing individual fills by subtraction.",
  },
  {
    field: "Sale Rules, Supply, Ladder & Timer",
    type: "Plaintext",
    mode: "public" as const,
    who: "Everyone",
    why: "Everyone can verify the reserve, tick size, and 7-day emergency timeout upfront.",
  },
];

export function ConfidentialityMatrix() {
  const contracts = [
    ...(ADDRESSES.saleContract
      ? [{ name: "CipherBid Sealed-Bid Sale (Live Contract)", addr: ADDRESSES.saleContract }]
      : []),
    ...(ADDRESSES.saleToken
      ? [{ name: "ConfidentialSaleToken (CBR — ERC-7984)", addr: ADDRESSES.saleToken }]
      : []),
    { name: "cUSDCMock (Live ERC-7984 Payment Token)", addr: ADDRESSES.cUsdcMock },
    { name: "USDCMock (Free Testnet Faucet Token)", addr: ADDRESSES.usdcMock },
    { name: "Zama FHEVM Executor (BSC Testnet)", addr: ZAMA_BSC_PROTOCOL.executor },
    { name: "Zama ACL Host (BSC Testnet)", addr: ZAMA_BSC_PROTOCOL.acl },
    { name: "Zama KMS Verifier (BSC Testnet)", addr: ZAMA_BSC_PROTOCOL.kmsVerifier },
  ];

  return (
    <div className="space-y-6">
      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-2xl border border-rose-500/25 bg-rose-500/[0.04] p-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-rose-300">
            <ShieldAlert className="h-4 w-4" />
            Standard Public Token Sales (Broken)
          </div>
          <ul className="mt-3 space-y-2 text-xs text-slate-300">
            <li>• Every bid amount and price is visible in the public mempool.</li>
            <li>• MEV bots and whales copy smart buyers and outbid by $0.01 at the last block.</li>
            <li>• Everyone sees your exact wallet allocation and refund forever.</li>
          </ul>
        </div>

        <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/[0.05] p-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-emerald-300">
            <CheckCircle2 className="h-4 w-4" />
            CipherBid Sealed-Bid Sales (Fair by Math)
          </div>
          <ul className="mt-3 space-y-2 text-xs text-slate-300">
            <li>• Bids are encrypted in your browser before touching BNB Chain.</li>
            <li>• Uniform clearing price is discovered inside FHE—the seller cannot override it.</li>
            <li>• Isolated refunds, isolated seller withdrawals, and 7-day emergency cancel protection.</li>
            <li>• 3-bidder k-anonymity gate keeps small-sale aggregate totals and fill ratios private.</li>
            <li>• Oversubscribed 3+ bidder sales fill pro-rata; rounding dust stays in unsold tokens.</li>
          </ul>
        </div>
      </div>

      <div className="glass-card overflow-hidden rounded-2xl">
        <div className="border-b border-slate-800 px-6 py-4">
          <div className="flex items-center gap-2">
            <Lock className="h-4 w-4 text-emerald-400" />
            <h3 className="text-base font-semibold text-white">
              On-Chain Confidentiality Matrix
            </h3>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Exact breakdown of every piece of data stored on BNB Smart Chain Testnet.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-950/60 text-[11px] uppercase tracking-wider text-slate-400">
              <tr>
                <th className="px-6 py-3">Data Field</th>
                <th className="px-4 py-3">Visibility</th>
                <th className="px-4 py-3">On-Chain Type</th>
                <th className="px-4 py-3">Who Can Read It</th>
                <th className="px-6 py-3">Why It Matters</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {MATRIX_ROWS.map((row) => (
                <tr key={row.field} className="hover:bg-slate-800/25">
                  <td className="px-6 py-3.5 font-medium text-white">{row.field}</td>
                  <td className="px-4 py-3.5">
                    <PrivacyBadge mode={row.mode} />
                  </td>
                  <td className="px-4 py-3.5 font-mono text-slate-300">{row.type}</td>
                  <td className="px-4 py-3.5 text-slate-300">{row.who}</td>
                  <td className="px-6 py-3.5 text-slate-400">{row.why}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="glass-card rounded-2xl p-6">
        <h3 className="text-sm font-semibold text-white">
          Verified BNB Smart Chain Testnet Contracts (Chain 97)
        </h3>
        <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
          {contracts.map((c) => (
            <a
              key={c.name}
              href={`${BSCSCAN_BASE}/address/${c.addr}`}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/55 px-4 py-3 text-xs transition hover:border-amber-400/40"
            >
              <div>
                <div className="font-medium text-slate-200">{c.name}</div>
                <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                  {shortAddr(c.addr)}
                </div>
              </div>
              <ExternalLink className="h-3.5 w-3.5 text-slate-500" />
            </a>
          ))}
        </div>
      </div>
    </div>
  );
}
