import { Flame } from "lucide-react";
import type { ReactNode } from "react";
import { CountUp, plain } from "@/components/count-up";
import { Pill, Section, thClass } from "@/components/panel";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Assessment } from "@/lib/api";
import { seconds } from "@/lib/format";
import { cn } from "@/lib/utils";

const td = "first:pl-6 last:pr-6";

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="bg-muted/60 rounded-md px-2 py-0.5">
      {label} <b className="text-foreground font-semibold tabular-nums">{children}</b>
    </span>
  );
}

export function BurnLadder({ a }: { a: Assessment }) {
  const l = a.ladder;
  const firing = l.tiers.filter((t) => t.fires).length;
  return (
    <Section
      icon={Flame}
      eyebrow="Multi-window burn"
      title={
        <>
          Burn-rate ladder
          <Pill tone={firing > 0 ? "bad" : "idle"} pulse={firing > 0}>
            {firing} of {l.tiers.length} firing
          </Pill>
        </>
      }
      description={
        <span className="flex flex-wrap gap-1.5 pt-1">
          <Fact label={`Single window (${seconds(l.observedSeconds)})`}>
            <CountUp value={l.singleWindow.burnRate} format={plain(l.singleWindow.burnRate)} />×
          </Fact>
          <Fact label="Budget">{(l.errorBudget * 100).toFixed(2)}%</Fact>
          <Fact label="Missing history">{l.assumption.replace(/_/g, " ")}</Fact>
        </span>
      }
    >
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className={thClass}>Tier</TableHead>
            <TableHead className={cn(thClass, "text-right")}>Threshold</TableHead>
            <TableHead className={cn(thClass, "text-right")}>Long window</TableHead>
            <TableHead className={cn(thClass, "text-right")}>Short window</TableHead>
            <TableHead className={thClass}>Decision</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {l.tiers.map((t) => {
            const projected = !t.fires && t.projectedFireSeconds !== null;
            return (
              <TableRow
                key={t.tier}
                className={cn(
                  t.fires && "bg-sev-1/[0.05] hover:bg-sev-1/[0.08]",
                  projected && "bg-sev-2/[0.06] hover:bg-sev-2/[0.1]",
                )}
              >
                <TableCell className={cn(td, "py-3 font-medium")}>
                  <span className="inline-flex items-center gap-2.5">
                    <span
                      aria-hidden
                      className={cn(
                        "h-5 w-1 rounded-full",
                        t.fires ? "bg-sev-1" : projected ? "bg-sev-2" : "bg-border",
                      )}
                    />
                    {t.tier}
                    <span className="text-muted-foreground text-xs font-normal">{t.action}</span>
                  </span>
                </TableCell>
                <TableCell className={cn(td, "text-right font-semibold tabular-nums")}>
                  {t.threshold}×
                </TableCell>
                <TableCell
                  className={cn(td, "text-right tabular-nums")}
                  title={t.long.assumption ?? "fully observed"}
                >
                  <span className="text-muted-foreground">{seconds(t.long.windowSeconds)} · </span>
                  <span className="font-medium">{t.long.burnRate}×</span>
                  {t.long.coverage < 1 && <span className="text-muted-foreground"> *</span>}
                </TableCell>
                <TableCell
                  className={cn(td, "text-right tabular-nums")}
                  title={t.short.assumption ?? "fully observed"}
                >
                  <span className="text-muted-foreground">{seconds(t.short.windowSeconds)} · </span>
                  <span className="font-medium">{t.short.burnRate}×</span>
                  {t.short.coverage < 1 && <span className="text-muted-foreground"> *</span>}
                </TableCell>
                <TableCell className={td}>
                  {t.fires ? (
                    <Pill tone="bad" pulse>
                      fires
                    </Pill>
                  ) : projected ? (
                    <Pill tone="warn">in {seconds(t.projectedFireSeconds!)} if sustained</Pill>
                  ) : (
                    <Pill tone="idle">quiet</Pill>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <p className="text-muted-foreground border-t px-6 py-3 text-xs">
        * Window longer than the data; hover for the assumption. A tier fires only when both windows exceed
        it.
      </p>
    </Section>
  );
}
