import { Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Assessment } from "@/lib/api";
import { count, pct } from "@/lib/format";

const KEPT = "#257de0"; // sequential blue: requests that count
const REMOVED = "#a3a3a3"; // neutral: requests a rule removed

/** Each exclusion rule as a step from all requests down to what the SLI charges. */
export function ExclusionWaterfall({ a }: { a: Assessment }) {
  const path = a.sli.requests;
  const rows = [
    { step: "All requests", value: path.raw.total, kept: true },
    ...path.rules.map((r) => ({ step: r.ruleId, value: r.removedTotal, kept: false })),
    { step: "Counted in SLI", value: path.value.total, kept: true },
  ];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Exclusions</CardTitle>
        <CardDescription>Which requests the SLI leaves out, and what each rule changes</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="h-44" role="img" aria-label="Requests removed by each exclusion rule">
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
                  fontSize: 12,
                }}
              />
              <Bar dataKey="value" radius={[0, 4, 4, 0]} maxBarSize={18}>
                {rows.map((r) => (
                  <Cell key={r.step} fill={r.kept ? KEPT : REMOVED} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Rule</TableHead>
              <TableHead>What it removed</TableHead>
              <TableHead className="text-right">SLI without this rule</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {path.rules.map((r) => (
              <TableRow key={r.ruleId}>
                <TableCell className="font-medium">{r.ruleId}</TableCell>
                <TableCell className="text-muted-foreground">{r.explanation}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {pct(r.withoutRule.sli, 3)}{" "}
                  <span className="text-muted-foreground text-xs">
                    ({count(r.withoutRule.errors)}/{count(r.withoutRule.total)})
                  </span>
                </TableCell>
              </TableRow>
            ))}
            <TableRow>
              <TableCell className="font-medium">none</TableCell>
              <TableCell className="text-muted-foreground">no exclusions applied</TableCell>
              <TableCell className="text-right tabular-nums">{pct(path.raw.sli, 3)}</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
