import { Check } from "lucide-react";
import type { IncidentStatus } from "@/lib/api";
import { cn } from "@/lib/utils";

/** The forward path of §9; side states are shown as a badge on the step they branch from. */
const FORWARD: readonly IncidentStatus[] = [
  "DETECTED",
  "ATTRIBUTING",
  "ATTRIBUTED",
  "PLANNING",
  "AWAITING_APPROVAL",
  "EXECUTING",
  "VERIFYING",
  "RESOLVED",
];
const SIDE: Partial<Record<IncidentStatus, { at: IncidentStatus; label: string }>> = {
  NEEDS_REVIEW: { at: "ATTRIBUTING", label: "Needs review" },
  ESCALATED: { at: "PLANNING", label: "Escalated to a human" },
};

const label = (s: string) => s.replace(/_/g, " ").toLowerCase();

export function LifecycleStepper({ status }: { status: IncidentStatus }) {
  const side = SIDE[status];
  const current = side ? side.at : status;
  const index = FORWARD.indexOf(current);
  return (
    <ol
      className="flex flex-wrap items-center gap-x-1 gap-y-2 text-xs"
      aria-label={`Lifecycle: ${label(status)}`}
    >
      {FORWARD.map((step, i) => {
        const done = i < index;
        const here = i === index;
        return (
          <li key={step} className="flex items-center gap-1">
            <span
              aria-current={here ? "step" : undefined}
              className={cn(
                "flex items-center gap-1 rounded-full border px-2 py-0.5",
                done && "bg-muted text-muted-foreground",
                here && !side && "border-foreground bg-foreground text-background font-medium",
                here && side && "border-[#f18a59] font-medium",
                !done && !here && "text-muted-foreground border-dashed",
              )}
            >
              {done && <Check className="size-3" aria-hidden />}
              {here && side ? side.label : label(step)}
            </span>
            {i < FORWARD.length - 1 && (
              <span className="text-muted-foreground" aria-hidden>
                →
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
