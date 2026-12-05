import { Gauge } from "lucide-react";
import { CountUp } from "@/components/count-up";
import { Pill, Section } from "@/components/panel";
import type { Assessment } from "@/lib/api";
import { count, pct } from "@/lib/format";
import { cn } from "@/lib/utils";

/** The SLI computed twice, from raw requests and from metrics, so the two paths can be compared. */
export function SliCard({ a }: { a: Assessment }) {
  const req = a.sli.requests.value;
  const met = a.sli.metrics.value;
  const meets = req.sli !== null && req.sli >= a.objective;
  return (
    <Section
      icon={Gauge}
      eyebrow="User-visible SLI"
      title={
        <>
          Two-path SLI
          <Pill tone={meets ? "ok" : "bad"}>{meets ? "within objective" : "below objective"}</Pill>
        </>
      }
      description={a.sli.measuredAt}
    >
      <div className="space-y-5 p-6">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <CountUp
            value={req.sli}
            format={(n) => pct(n, 3)}
            duration={900}
            className={cn(
              "text-[40px] leading-none font-semibold tracking-[-0.03em] tabular-nums",
              !meets && "text-bad-ink",
            )}
          />
          <span className="text-muted-foreground text-xs">objective {pct(a.objective, 1)}</span>
        </div>
        <dl className="divide-y rounded-xl border text-[13px] tabular-nums">
          <div className="flex items-baseline justify-between gap-4 px-3.5 py-2.5">
            <dt className="text-muted-foreground">Request path</dt>
            <dd className="font-medium">
              {count(req.errors)} / {count(req.total)} failed
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-4 px-3.5 py-2.5">
            <dt className="text-muted-foreground">Metric path</dt>
            <dd className="font-medium">
              {count(met.errors)} / {count(met.total)} failed
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-4 px-3.5 py-2.5">
            <dt className="text-muted-foreground">Paths agree</dt>
            <dd className={cn("font-medium", a.sli.pathsAgree ? "text-ok-ink" : "text-warn-ink")}>
              {a.sli.pathsAgree ? "Yes" : "No · see notes"}
            </dd>
          </div>
        </dl>
        {a.sli.metrics.notes.length > 0 && (
          <ul className="text-muted-foreground space-y-1 text-xs">
            {a.sli.metrics.notes.map((n) => (
              <li key={n} className="[overflow-wrap:anywhere]">
                {n}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}
