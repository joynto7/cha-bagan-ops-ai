import { AlertTriangle } from "lucide-react";
import { useState } from "react";
import { CheckMark } from "@/components/check-mark";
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
  // Where the incident stood when this view opened: steps done by then draw in as one quick sweep,
  // steps completed later draw in sequence from there, so only the change is animated.
  const [openedAt] = useState(index);
  const [doneAtOpen] = useState(status === "RESOLVED" ? index + 1 : index);
  const sweep = (i: number) => i * 130;
  const later = (i: number) => Math.max(0, i - openedAt) * 220;
  const tickDelay = (i: number) => (i < doneAtOpen ? sweep(i) : later(i));
  const popDelay = (i: number) => (i <= openedAt ? sweep(i) : later(i));
  return (
    <div className="scroll-thin -mx-2 overflow-x-auto px-2 pt-1.5 pb-2">
      <ol className="grid min-w-[40rem] grid-cols-8" aria-label={`Lifecycle: ${label(status)}`}>
        {FORWARD.map((step, i) => {
          const done = i < index || (i === index && step === "RESOLVED");
          const here = i === index;
          return (
            <li
              key={step}
              aria-current={here ? "step" : undefined}
              className="relative flex flex-col items-center gap-1.5 text-center"
            >
              {i < FORWARD.length - 1 && (
                <span
                  aria-hidden
                  className="bg-border absolute top-3 left-1/2 h-0.5 w-full overflow-hidden rounded-full"
                >
                  <span
                    className={cn(
                      "bg-primary block h-full origin-left",
                      i < index ? "animate-fill-x scale-x-100" : "scale-x-0",
                    )}
                    style={{ animationDelay: `${tickDelay(i) + 140}ms` }}
                  />
                </span>
              )}
              <span
                style={{ animationDelay: `${popDelay(i)}ms` }}
                className={cn(
                  "relative z-10 grid size-6 place-items-center rounded-full border text-[10px] font-semibold transition-[background-color,border-color,box-shadow,color] duration-300 ease-(--ease-out-soft)",
                  done && "border-primary bg-primary text-primary-foreground",
                  here &&
                    !done &&
                    !side &&
                    "border-primary bg-card text-primary ring-primary/15 animate-pop ring-4",
                  here && side && "border-sev-2 bg-sev-2 text-[#1d0d04] ring-sev-2/25 animate-pop ring-4",
                  !done && !here && "bg-card text-muted-foreground border-dashed",
                )}
              >
                {done ? (
                  <CheckMark className="size-3.5" strokeWidth={3} delay={tickDelay(i)} aria-hidden />
                ) : here && side ? (
                  <AlertTriangle className="size-3.5" aria-hidden />
                ) : here ? (
                  <span className="bg-primary size-2 rounded-full" aria-hidden />
                ) : (
                  i + 1
                )}
              </span>
              <span
                className={cn(
                  "px-0.5 text-[11px] leading-tight capitalize",
                  here
                    ? "text-foreground font-semibold"
                    : done
                      ? "text-foreground/80"
                      : "text-muted-foreground",
                  here && side && "text-warn-ink",
                )}
              >
                {here && side ? side.label : label(step)}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
