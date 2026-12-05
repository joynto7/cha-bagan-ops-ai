import { Radar } from "lucide-react";
import type { ReactNode } from "react";
import { CountUp } from "@/components/count-up";
import { Section, Stat, type Tone } from "@/components/panel";
import type { Assessment } from "@/lib/api";
import { count, pct } from "@/lib/format";

function Row({ label, value, hint, bar }: { label: string; value: string; hint?: string; bar?: number }) {
  return (
    <li className="py-2.5 first:pt-0 last:pb-0">
      <div className="flex items-baseline justify-between gap-4">
        <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{label}</span>
        <span className="shrink-0 font-medium tabular-nums">{value}</span>
      </div>
      {bar !== undefined && (
        <div className="bg-muted mt-1.5 h-1 overflow-hidden rounded-full" aria-hidden>
          <div
            className="bg-sev-1/70 h-full rounded-full"
            style={{ width: `${Math.max(2, Math.min(100, bar * 100))}%` }}
          />
        </div>
      )}
      {hint && <div className="text-muted-foreground mt-1 text-xs">{hint}</div>}
    </li>
  );
}

export function BlastRadius({ a }: { a: Assessment }) {
  const b = a.blastRadius;
  const stats: { label: string; value: ReactNode; hint: string; tone?: Tone }[] = [
    {
      label: "User-visible",
      value: <CountUp value={b.userVisible.rate} format={pct} />,
      hint: `${count(b.userVisible.count)} / ${count(b.userVisible.total)} requests`,
    },
    {
      label: "Inside the mesh",
      value: <CountUp value={b.internal.rate} format={pct} />,
      hint: `${count(b.internal.count)} / ${count(b.internal.total)} attempts`,
    },
  ];
  if (b.retry.retryAttempts > 0)
    stats.push({
      label: "Retry amplification",
      value: `${b.retry.amplificationFromCounters?.toFixed(2) ?? "n/a"}×`,
      hint: `${count(b.retry.retryAttempts)} retries · budget charged ${b.retry.budgetChargedOnce ? "once" : "per attempt"}`,
    });
  if (b.canary)
    stats.push({
      label: "Canary",
      value: b.canary.healthy ? "Healthy" : "Unhealthy",
      tone: b.canary.healthy ? "ok" : "bad",
      hint: `${count(b.canary.count)} / ${count(b.canary.total)} failing (${pct(b.canary.rate)})`,
    });
  if (b.shed)
    stats.push({ label: "Shed by mesh", value: pct(b.shed.rate), hint: `${count(b.shed.count)} rejected` });

  return (
    <Section icon={Radar} eyebrow="Impact" title="Blast radius" description="Measured failures only">
      <div className="overflow-hidden border-b">
        <div className="-mt-px -ml-px flex flex-wrap">
          {stats.map((s) => (
            <div key={s.label} className="min-w-[10rem] flex-1 border-t border-l">
              <Stat label={s.label} value={s.value} hint={s.hint} tone={s.tone} />
            </div>
          ))}
        </div>
      </div>
      <div className="@container">
        <div className="grid gap-x-10 gap-y-6 p-6 text-sm @2xl:grid-cols-2">
          <div>
            <h3 className="eyebrow mb-3">Affected services</h3>
            {b.affectedServices.length === 0 ? (
              <p className="text-muted-foreground text-xs">None measured</p>
            ) : (
              <ul className="divide-y">
                {b.affectedServices.map((s) => (
                  <Row
                    key={s.service}
                    label={s.service}
                    value={`${count(s.failedAttempts)} failed`}
                    hint={s.onEdgePath ? "On the edge path" : "Off the edge path"}
                  />
                ))}
              </ul>
            )}
          </div>
          <div>
            <h3 className="eyebrow mb-3">Top routes</h3>
            {b.affectedRoutes.length === 0 ? (
              <p className="text-muted-foreground text-xs">None measured</p>
            ) : (
              <ul className="divide-y">
                {b.affectedRoutes.slice(0, 4).map((r) => (
                  <Row
                    key={r.route}
                    label={r.route}
                    value={pct(r.errorRate)}
                    hint={`${count(r.failed)} failed`}
                    bar={r.errorRate}
                  />
                ))}
              </ul>
            )}
          </div>
          {b.crashLooping.length > 0 && (
            <div className="@2xl:col-span-2">
              <h3 className="eyebrow mb-2">CrashLoopBackOff</h3>
              <div className="flex flex-wrap gap-1.5">
                {b.crashLooping.map((pod) => (
                  <code
                    key={pod}
                    className="bg-sev-1/10 text-bad-ink rounded-md px-2 py-0.5 text-[11px] font-medium"
                  >
                    {pod}
                  </code>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
      {b.offEdgeServices.length > 0 && (
        <p className="text-muted-foreground border-t px-6 py-3 text-xs">
          Off the edge path ({b.offEdgeServices.join(", ")}): internal metrics only.
        </p>
      )}
    </Section>
  );
}
