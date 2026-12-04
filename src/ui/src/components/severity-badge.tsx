import { AlertOctagon, AlertTriangle, CheckCircle2, Info } from "lucide-react";
import { cn } from "@/lib/utils";

// Status colours are reserved for state and always ship with an icon and a label.
const STYLES: Record<string, { className: string; Icon: typeof Info; label: string }> = {
  "SEV-1": { className: "bg-[#dc3c3d] text-white", Icon: AlertOctagon, label: "SEV-1" },
  "SEV-2": { className: "bg-[#f18a59] text-[#0b0b0b]", Icon: AlertTriangle, label: "SEV-2" },
  "SEV-3": { className: "bg-[#fbb315] text-[#0b0b0b]", Icon: Info, label: "SEV-3" },
  none: { className: "bg-[#0aac23] text-white", Icon: CheckCircle2, label: "No impact" },
};

export function SeverityBadge({ level, className }: { level: string | null; className?: string }) {
  const s = STYLES[level ?? "none"] ?? STYLES.none!;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold whitespace-nowrap",
        s.className,
        className,
      )}
    >
      <s.Icon className="size-3.5" aria-hidden />
      {s.label}
    </span>
  );
}
