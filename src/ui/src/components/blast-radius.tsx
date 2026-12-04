import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import type { Assessment } from "@/lib/api";
import { count, pct } from "@/lib/format";

function Row({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right tabular-nums">
        {value}
        {hint && <span className="text-muted-foreground block text-xs">{hint}</span>}
      </span>
    </div>
  );
}

export function BlastRadius({ a }: { a: Assessment }) {
  const b = a.blastRadius;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Blast radius</CardTitle>
        <CardDescription>Only what was measured to fail — never the whole namespace</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        <Row
          label="User-visible"
          value={pct(b.userVisible.rate)}
          hint={`${count(b.userVisible.count)} / ${count(b.userVisible.total)} requests`}
        />
        <Row
          label="Inside the mesh"
          value={pct(b.internal.rate)}
          hint={`${count(b.internal.count)} / ${count(b.internal.total)} attempts`}
        />
        {b.retry.retryAttempts > 0 && (
          <Row
            label="Retry amplification"
            value={`${b.retry.amplificationFromCounters?.toFixed(2) ?? "n/a"}x`}
            hint={`${count(b.retry.retryAttempts)} retries · budget charged ${b.retry.budgetChargedOnce ? "once" : "per attempt"}`}
          />
        )}
        {b.canary && (
          <Row
            label="Canary health"
            value={b.canary.healthy ? "healthy" : "unhealthy"}
            hint={`${count(b.canary.count)} / ${count(b.canary.total)} failing (${pct(b.canary.rate)})`}
          />
        )}
        {b.shed && (
          <Row label="Shed by mesh" value={pct(b.shed.rate)} hint={`${count(b.shed.count)} rejected`} />
        )}
        {b.crashLooping.map((pod) => (
          <Row key={pod} label="CrashLoopBackOff" value={pod} />
        ))}
        <Separator className="my-2" />
        <div className="space-y-1">
          <span className="text-muted-foreground">Affected services</span>
          {b.affectedServices.length === 0 && <p className="text-muted-foreground text-xs">none measured</p>}
          {b.affectedServices.map((s) => (
            <Row
              key={s.service}
              label={s.service}
              value={`${count(s.failedAttempts)} failed`}
              hint={s.onEdgePath ? "on edge path" : "off edge"}
            />
          ))}
        </div>
        <div className="space-y-1">
          <span className="text-muted-foreground">Top routes</span>
          {b.affectedRoutes.slice(0, 4).map((r) => (
            <Row key={r.route} label={r.route} value={pct(r.errorRate)} hint={`${count(r.failed)} failed`} />
          ))}
        </div>
        <p className="text-muted-foreground pt-1 text-xs">
          Off-edge services ({b.offEdgeServices.join(", ")}) are reported on internal metrics only.
        </p>
      </CardContent>
    </Card>
  );
}
