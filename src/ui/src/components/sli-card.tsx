import { CheckCircle2, XCircle } from "lucide-react";
import { CountUp } from "@/components/count-up";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { Assessment } from "@/lib/api";
import { count, pct } from "@/lib/format";
import { cn } from "@/lib/utils";

export function SliCard({ a }: { a: Assessment }) {
  const req = a.sli.requests.value;
  const met = a.sli.metrics.value;
  const meets = req.sli !== null && req.sli >= a.objective;
  return (
    <Card>
      <CardHeader>
        <CardDescription>User-visible SLI at {a.sli.measuredAt}</CardDescription>
        <CardTitle className="flex flex-wrap items-baseline gap-x-3 gap-y-1 pt-1">
          <CountUp
            value={req.sli}
            format={(n) => pct(n, 3)}
            duration={900}
            className="text-5xl font-semibold tracking-tighter tabular-nums"
          />
          <span className="text-muted-foreground text-sm font-normal">objective {pct(a.objective, 1)}</span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div
          className={cn(
            "inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold ring-1 ring-inset",
            meets ? "bg-ok/10 text-ok-ink ring-ok/25" : "bg-sev-1/10 text-bad-ink ring-sev-1/25",
          )}
        >
          {meets ? (
            <CheckCircle2 className="size-4" aria-hidden />
          ) : (
            <XCircle className="size-4" aria-hidden />
          )}
          <span>{meets ? "Within objective" : "Below objective"} over the observed window</span>
        </div>
        <dl className="divide-border grid grid-cols-[auto_1fr] divide-y rounded-xl border tabular-nums">
          <dt className="text-muted-foreground px-3 py-2">Request path</dt>
          <dd className="px-3 py-2 text-right font-medium">
            {count(req.errors)} / {count(req.total)} failed
          </dd>
          <dt className="text-muted-foreground px-3 py-2">Metric path</dt>
          <dd className="px-3 py-2 text-right font-medium">
            {count(met.errors)} / {count(met.total)} failed
          </dd>
          <dt className="text-muted-foreground px-3 py-2">Paths agree</dt>
          <dd className={cn("px-3 py-2 text-right font-medium", !a.sli.pathsAgree && "text-warn-ink")}>
            {a.sli.pathsAgree ? "yes" : "no — see notes"}
          </dd>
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
