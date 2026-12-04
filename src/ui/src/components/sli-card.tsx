import { CheckCircle2, XCircle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { Assessment } from "@/lib/api";
import { count, pct } from "@/lib/format";

export function SliCard({ a }: { a: Assessment }) {
  const req = a.sli.requests.value;
  const met = a.sli.metrics.value;
  const meets = req.sli !== null && req.sli >= a.objective;
  return (
    <Card>
      <CardHeader>
        <CardDescription>User-visible SLI at {a.sli.measuredAt}</CardDescription>
        <CardTitle className="flex items-baseline gap-3 text-4xl tabular-nums">
          {pct(req.sli, 3)}
          <span className="text-muted-foreground text-sm font-normal">objective {pct(a.objective, 1)}</span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="flex items-center gap-2">
          {meets ? (
            <CheckCircle2 className="size-4 text-[#0aac23]" aria-hidden />
          ) : (
            <XCircle className="size-4 text-[#dc3c3d]" aria-hidden />
          )}
          <span>{meets ? "Within objective" : "Below objective"} over the observed window</span>
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 tabular-nums">
          <dt className="text-muted-foreground">Request path</dt>
          <dd>
            {count(req.errors)} / {count(req.total)} failed
          </dd>
          <dt className="text-muted-foreground">Metric path</dt>
          <dd>
            {count(met.errors)} / {count(met.total)} failed
          </dd>
          <dt className="text-muted-foreground">Paths agree</dt>
          <dd>{a.sli.pathsAgree ? "yes" : "no — see notes"}</dd>
        </dl>
        {a.sli.metrics.notes.map((n) => (
          <p key={n} className="text-muted-foreground text-xs">
            {n}
          </p>
        ))}
      </CardContent>
    </Card>
  );
}
