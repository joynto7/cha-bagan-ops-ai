import type { ReactNode } from "react";
import { CountUp } from "@/components/count-up";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { Assessment } from "@/lib/api";
import { count, pct } from "@/lib/format";

function Stat({ label, value, hint }: { label: string; value: ReactNode; hint: string }) {
  return (
    <div className="bg-surface/70 rounded-xl border px-4 py-3">
      <div className="text-muted-foreground text-[11px] font-semibold tracking-wide uppercase">{label}</div>
      <div className="mt-0.5 text-2xl font-semibold tracking-tight tabular-nums">{value}</div>
      <div className="text-muted-foreground text-xs tabular-nums">{hint}</div>
    </div>
  );
}

function Row({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-0.5">
      <span className="text-muted-foreground min-w-0 break-words">{label}</span>
      <span className="text-right font-medium tabular-nums">
        {value}
        {hint && <span className="text-muted-foreground block text-xs font-normal">{hint}</span>}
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
        <CardDescription>Measured failures only — not the whole namespace</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-x-10 gap-y-6 text-sm lg:grid-cols-2">
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-3 pb-2">
            <Stat
              label="User-visible"
              value={<CountUp value={b.userVisible.rate} format={pct} />}
              hint={`${count(b.userVisible.count)} / ${count(b.userVisible.total)} requests`}
            />
            <Stat
              label="Inside the mesh"
              value={<CountUp value={b.internal.rate} format={pct} />}
              hint={`${count(b.internal.count)} / ${count(b.internal.total)} attempts`}
            />
          </div>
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
        </div>
        <div className="space-y-4">
          <div className="space-y-1">
            <h3 className="eyebrow pb-1">Affected services</h3>
            {b.affectedServices.length === 0 && (
              <p className="text-muted-foreground text-xs">none measured</p>
            )}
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
            <h3 className="eyebrow pb-1">Top routes</h3>
            {b.affectedRoutes.slice(0, 4).map((r) => (
              <Row
                key={r.route}
                label={r.route}
                value={pct(r.errorRate)}
                hint={`${count(r.failed)} failed`}
              />
            ))}
          </div>
          <p className="text-muted-foreground pt-1 text-xs">
            Off-edge ({b.offEdgeServices.join(", ")}): internal metrics only.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
