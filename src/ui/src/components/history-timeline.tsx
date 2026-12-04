import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/api";
import { bst, humanTimes } from "@/lib/format";
import { cn } from "@/lib/utils";

/** `incident_detected` → "Incident detected"; the raw type stays in the tooltip. */
const human = (t: string) => t.charAt(0).toUpperCase() + t.slice(1).replace(/_/g, " ");

export function HistoryTimeline({ incidentId }: { incidentId: string }) {
  const { data } = useQuery({ queryKey: ["history", incidentId], queryFn: () => api.history(incidentId) });
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          History
          {!!data?.events.length && (
            <span className="text-muted-foreground font-mono text-xs font-normal tabular-nums">
              {data.events.length}
            </span>
          )}
        </CardTitle>
        <CardDescription>
          Append-only · <code>{incidentId}</code>
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ol className="text-sm">
          {data?.events.map((e, i) => {
            const expanded = open.has(e.id);
            return (
              <li
                key={e.id}
                className="animate-rise relative pb-5 pl-7 last:pb-0"
                style={{ animationDelay: `${Math.min(i, 8) * 35}ms` }}
              >
                {i < data.events.length - 1 && (
                  <span className="bg-border absolute top-4 bottom-0 left-[5px] w-px" aria-hidden />
                )}
                <span
                  className="border-primary bg-card absolute top-[5px] left-0 size-[11px] rounded-full border-2"
                  aria-hidden
                />
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                  <span className="font-medium" title={e.type}>
                    {human(e.type)}
                  </span>
                  <span className="text-muted-foreground text-xs tabular-nums">
                    {bst(e.timestamp)} · {e.actor.role}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => toggle(e.id)}
                  aria-expanded={expanded}
                  title={expanded ? "Show less" : "Show all"}
                  className={cn(
                    "text-muted-foreground hover:text-foreground mt-0.5 block w-full cursor-pointer text-left text-[13px] leading-relaxed [overflow-wrap:anywhere] transition-colors",
                    !expanded && "line-clamp-2",
                  )}
                >
                  {humanTimes(e.note)}
                </button>
              </li>
            );
          })}
        </ol>
      </CardContent>
    </Card>
  );
}
