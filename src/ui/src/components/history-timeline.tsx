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
        <ol className="border-border space-y-3 border-l pl-4 text-sm">
          {data?.events.map((e) => (
            <li key={e.id} className="relative">
              <span className="bg-foreground absolute top-1.5 -left-[21px] size-2 rounded-full" aria-hidden />
              <div className="flex flex-wrap items-baseline gap-x-2">
                <code className="font-semibold">{e.type}</code>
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
