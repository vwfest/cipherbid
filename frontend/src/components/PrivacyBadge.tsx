import { Eye, Lock, ShieldCheck } from "lucide-react";

export function PrivacyBadge({
  mode,
  label,
}: {
  mode: "encrypted" | "public" | "aggregate";
  label?: string;
}) {
  if (mode === "encrypted") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
        <Lock className="h-3 w-3 shrink-0" />
        {label ?? "Encrypted (Only You)"}
      </span>
    );
  }
  if (mode === "aggregate") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/30 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-300">
        <ShieldCheck className="h-3 w-3 shrink-0" />
        {label ?? "Totals Only (After Close)"}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-500/30 bg-slate-500/10 px-2.5 py-0.5 text-[11px] font-medium text-slate-300">
      <Eye className="h-3 w-3 shrink-0" />
      {label ?? "Public on Chain"}
    </span>
  );
}
