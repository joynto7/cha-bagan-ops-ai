import { AlertOctagon, AlertTriangle, CheckCircle2, CircleHelp, Info } from "lucide-react";
import { cn } from "@/lib/utils";

// Status colours are reserved for state and always ship with an icon and a label.
const STYLES: Record<string, { className: string; Icon: typeof Info; label: string }> = {
  "SEV-1": {
    className: "bg-sev-1 text-white ring-sev-1/30",
    Icon: AlertOctagon,
    label: "SEV-1",
  },
  "SEV-2": { className: "bg-sev-2 text-[#1d0d04] ring-sev-2/30", Icon: AlertTriangle, label: "SEV-2" },
  "SEV-3": { className: "bg-sev-3 text-[#1d1402] ring-sev-3/30", Icon: Info, label: "SEV-3" },
  UNATTRIBUTED: {
    className: "bg-card text-foreground ring-transparent border border-dashed border-foreground/40",
    Icon: CircleHelp,
    label: "Unattributed",
  },
  none: { className: "bg-ok/12 text-ok-ink ring-ok/25", Icon: CheckCircle2, label: "No impact" },
};

export function SeverityBadge({
  level,
  size = "default",
  muted = false,
  className,
}: {
  level: string | null;
  size?: "default" | "lg";
  /** Closed incidents keep their severity label but drop the alarm fill, so open work owns the colour. */
  muted?: boolean;
  className?: string;
}) {
  const s = STYLES[level ?? "none"] ?? STYLES.none!;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full font-semibold tracking-wide whitespace-nowrap ring-1 ring-inset",
        size === "lg" ? "h-7 px-3 text-sm" : "h-5.5 px-2 text-[11px]",
        muted ? "text-muted-foreground bg-transparent ring-border-strong" : s.className,
        className,
      )}
    >
      <s.Icon className={size === "lg" ? "size-4" : "size-3.5"} aria-hidden />
      {s.label}
    </span>
  );
}
