import { useQuery } from "@tanstack/react-query";
import { History } from "lucide-react";
import { useState } from "react";
import { EmptyState, Section } from "@/components/panel";
import { api } from "@/lib/api";
import { bst, humanTimes } from "@/lib/format";
import { cn } from "@/lib/utils";

/** `incident_detected` → "Incident detected"; the raw type stays in the tooltip. */
const human = (t: string) => t.charAt(0).toUpperCase() + t.slice(1).replace(/_/g, " ");

/** Refusals and failures stand out on the rail; resolution closes it in green. */
function dot(type: string) {
  if (/refus|reject|fail|escalat|injection/i.test(type)) return "border-sev-1 bg-sev-1/20";
  if (/resolv|recovered/i.test(type)) return "border-ok bg-ok";
  return "border-primary bg-card";
}

export function HistoryTimeline({ incidentId }: { incidentId: string }) {
  const { data, isPending } = useQuery({
    queryKey: ["history", incidentId],
    queryFn: () => api.history(incidentId),
  });
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const events = data?.events ?? [];
  return (
    <Section
      icon={History}
      eyebrow="Audit trail"
      title={
        <>
          History
          {events.length > 0 && (
            <span className="bg-muted text-muted-foreground rounded-full px-2 py-px text-[11px] font-semibold tabular-nums">
              {events.length}
            </span>
          )}
        </>
      }
      description={
        <>
          Append-only event log · <code>{incidentId}</code>
        </>
      }
    >
      {isPending ? (
        <div className="space-y-4 p-6" aria-busy>
          {[0, 1, 2].map((k) => (
            <div key={k} className="space-y-2">
              <div className="bg-muted h-3.5 w-48 animate-pulse rounded" />
              <div className="bg-muted/70 h-3 w-full max-w-lg animate-pulse rounded" />
            </div>
          ))}
        </div>
      ) : events.length === 0 ? (
        <EmptyState icon={History} title="No events yet" />
      ) : (
        <ol className="p-6 text-sm">
          {events.map((e, i) => {
            const expanded = open.has(e.id);
            return (
              <li
                key={e.id}
                className="animate-rise relative pb-5 pl-7 last:pb-0"
                style={{ animationDelay: `${Math.min(i, 8) * 35}ms` }}
              >
                {i < events.length - 1 && (
                  <span className="bg-border absolute top-4 bottom-0 left-[5px] w-px" aria-hidden />
                )}
                <span
                  className={cn("absolute top-[5px] left-0 size-[11px] rounded-full border-2", dot(e.type))}
                  aria-hidden
                />
                <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                  <span className="font-medium" title={e.type}>
                    {human(e.type)}
                  </span>
                  <span className="text-muted-foreground text-xs tabular-nums">{bst(e.timestamp)}</span>
                  <span className="bg-muted/70 text-muted-foreground rounded px-1.5 py-px text-[10.5px] font-medium">
                    {e.actor.role}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => toggle(e.id)}
                  aria-expanded={expanded}
                  title={expanded ? "Show less" : "Show all"}
                  className={cn(
                    "text-muted-foreground hover:text-foreground mt-1 block w-full cursor-pointer text-left text-[13px] leading-relaxed [overflow-wrap:anywhere] transition-colors",
                    !expanded && "line-clamp-2",
                  )}
                >
                  {humanTimes(e.note)}
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </Section>
  );
}
