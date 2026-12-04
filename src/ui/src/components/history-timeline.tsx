import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/api";
import { bst } from "@/lib/format";

export function HistoryTimeline({ incidentId }: { incidentId: string }) {
  const { data } = useQuery({ queryKey: ["history", incidentId], queryFn: () => api.history(incidentId) });
  return (
    <Card>
      <CardHeader>
        <CardTitle>History</CardTitle>
        <CardDescription>Append-only record for {incidentId}</CardDescription>
      </CardHeader>
      <CardContent>
        <ol className="scroll-thin max-h-[32rem] space-y-4 overflow-y-auto pr-1 text-sm">
          {data?.events.map((e, i) => (
            <li
              key={e.id}
              className="animate-rise relative pl-6"
              style={{ animationDelay: `${Math.min(i, 8) * 35}ms` }}
            >
              {i < data.events.length - 1 && (
                <span className="bg-border absolute top-4 bottom-[-1.25rem] left-[5px] w-px" aria-hidden />
              )}
              <span
                className="border-primary bg-card absolute top-1 left-0 size-[11px] rounded-full border-2"
                aria-hidden
              />
              <div className="flex flex-wrap items-baseline gap-x-2">
                <code className="text-foreground font-semibold">{e.type}</code>
                <span className="text-muted-foreground text-xs">
                  {bst(e.timestamp)} · {e.actor.role}
                </span>
              </div>
              <p className="text-muted-foreground">{e.note}</p>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}
