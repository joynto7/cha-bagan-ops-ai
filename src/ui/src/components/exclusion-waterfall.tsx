import { Filter } from "lucide-react";
import { Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Section, thClass } from "@/components/panel";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Assessment } from "@/lib/api";
import { count, pct } from "@/lib/format";
import { prefersReducedMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";

const KEPT = "var(--measured)"; // sequential blue: requests that count
const REMOVED = "var(--neutral-mark)"; // neutral: requests a rule removed
const td = "first:pl-6 last:pr-6";

/** Each exclusion rule as a step from all requests down to what the SLI charges. */
export function ExclusionWaterfall({ a }: { a: Assessment }) {
  const path = a.sli.requests;
  const rows = [
    { step: "All requests", value: path.raw.total, kept: true },
    ...path.rules.map((r) => ({ step: r.ruleId, value: r.removedTotal, kept: false })),
    { step: "Counted in SLI", value: path.value.total, kept: true },
  ];
  const removed = path.rules.reduce((n, r) => n + r.removedTotal, 0);
  const animate = !prefersReducedMotion();
  return (
    <Section
      icon={Filter}
      eyebrow="SLI exclusions"
      title="Exclusions"
      description={`${count(removed)} of ${count(path.raw.total)} requests removed before the SLI is charged`}
      actions={
        <div className="text-muted-foreground flex flex-wrap gap-4 text-xs" aria-hidden>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm" style={{ background: KEPT }} /> counted
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm" style={{ background: REMOVED }} /> removed by a rule
          </span>
        </div>
      }
    >
      <div className="grid grid-cols-1 2xl:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <div
          className="text-muted-foreground h-48 px-4 py-4"
          role="img"
          aria-label="Requests removed by each exclusion rule"
        >
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows} layout="vertical" margin={{ left: 8, right: 24 }} barCategoryGap={6}>
              <XAxis
                type="number"
                tickFormatter={count}
                stroke="currentColor"
                fontSize={11}
                tickLine={false}
              />
              <YAxis
                type="category"
                dataKey="step"
                width={150}
                stroke="currentColor"
                fontSize={11}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip
                cursor={{ fill: "var(--muted)" }}
                formatter={(v) => [count(Number(v)), "requests"]}
                contentStyle={{
                  background: "var(--popover)",
                  border: "1px solid var(--border)",
                  borderRadius: 10,
                  boxShadow: "var(--shadow-lift)",
                  fontSize: 12,
                }}
              />
              <Bar
                dataKey="value"
                radius={[0, 6, 6, 0]}
                maxBarSize={18}
                isAnimationActive={animate}
                animationDuration={700}
                animationEasing="ease-out"
              >
                {rows.map((r) => (
                  <Cell key={r.step} fill={r.kept ? KEPT : REMOVED} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div className="border-t 2xl:border-t-0 2xl:border-l">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className={thClass}>Rule</TableHead>
                <TableHead className={thClass}>Removes</TableHead>
                <TableHead className={cn(thClass, "text-right")}>SLI without it</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {path.rules.map((r) => (
                <TableRow key={r.ruleId}>
                  <TableCell className={cn(td, "py-3 font-medium")}>
                    <span className="inline-flex items-center gap-2">
                      <span className="size-2 rounded-full" style={{ background: REMOVED }} aria-hidden />
                      {r.ruleId}
                    </span>
                  </TableCell>
                  <TableCell className={cn(td, "text-muted-foreground min-w-48 text-xs whitespace-normal")}>
                    {r.explanation}
                  </TableCell>
                  <TableCell className={cn(td, "text-right font-medium tabular-nums")}>
                    {pct(r.withoutRule.sli, 3)}
                    <span className="text-muted-foreground block text-[11px] font-normal">
                      {count(r.withoutRule.errors)} / {count(r.withoutRule.total)}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
              <TableRow className="bg-muted/30">
                <TableCell className={cn(td, "py-3 font-medium")}>No rules</TableCell>
                <TableCell className={cn(td, "text-muted-foreground text-xs")}>
                  Raw traffic, nothing excluded
                </TableCell>
                <TableCell className={cn(td, "text-right font-medium tabular-nums")}>
                  {pct(path.raw.sli, 3)}
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
      </div>
    </Section>
  );
}
