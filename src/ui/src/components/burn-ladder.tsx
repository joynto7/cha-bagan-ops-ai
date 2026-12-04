import { Bell, BellOff, Clock } from "lucide-react";
import { CountUp, plain } from "@/components/count-up";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Assessment } from "@/lib/api";
import { seconds } from "@/lib/format";
import { cn } from "@/lib/utils";

export function BurnLadder({ a }: { a: Assessment }) {
  const l = a.ladder;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Burn-rate ladder</CardTitle>
        <CardDescription className="flex flex-wrap gap-1.5 pt-1">
          <span className="bg-surface rounded-md border px-2 py-0.5 text-xs">
            Single window ({seconds(l.observedSeconds)}){" "}
            <b className="text-foreground tabular-nums">
              <CountUp value={l.singleWindow.burnRate} format={plain(l.singleWindow.burnRate)} />x
            </b>
          </span>
          <span className="bg-surface rounded-md border px-2 py-0.5 text-xs">
            Budget <b className="text-foreground tabular-nums">{(l.errorBudget * 100).toFixed(2)}%</b>
          </span>
          <span className="bg-surface rounded-md border px-2 py-0.5 text-xs">
            Missing history <b className="text-foreground">{l.assumption.replace("_", " ")}</b>
          </span>
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Tier</TableHead>
              <TableHead className="text-right">Threshold</TableHead>
              <TableHead className="text-right">Long window</TableHead>
              <TableHead className="text-right">Short window</TableHead>
              <TableHead>Decision</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {l.tiers.map((t) => (
              <TableRow
                key={t.tier}
                className={cn(
                  t.fires && "bg-sev-1/[0.05] hover:bg-sev-1/[0.08]",
                  !t.fires && t.projectedFireSeconds !== null && "bg-sev-2/[0.06] hover:bg-sev-2/[0.1]",
                )}
              >
                <TableCell className="font-medium">
                  <span className="inline-flex items-center gap-2">
                    <span
                      aria-hidden
                      className={cn(
                        "h-5 w-1 rounded-full",
                        t.fires ? "bg-sev-1" : t.projectedFireSeconds !== null ? "bg-sev-2" : "bg-border",
                      )}
                    />
                    {t.tier} <span className="text-muted-foreground text-xs font-normal">{t.action}</span>
                  </span>
                </TableCell>
                <TableCell className="text-right font-semibold tabular-nums">{t.threshold}x</TableCell>
                <TableCell className="text-right tabular-nums" title={t.long.assumption ?? "fully observed"}>
                  <span className="text-muted-foreground">{seconds(t.long.windowSeconds)} · </span>
                  <span className="font-medium">{t.long.burnRate}x</span>
                  {t.long.coverage < 1 && <span className="text-muted-foreground"> *</span>}
                </TableCell>
                <TableCell className="text-right tabular-nums" title={t.short.assumption ?? "fully observed"}>
                  <span className="text-muted-foreground">{seconds(t.short.windowSeconds)} · </span>
                  <span className="font-medium">{t.short.burnRate}x</span>
                  {t.short.coverage < 1 && <span className="text-muted-foreground"> *</span>}
                </TableCell>
                <TableCell>
                  {t.fires ? (
                    <Badge className="bg-sev-1 h-6 px-2.5 font-semibold text-white">
                      <Bell aria-hidden /> fires
                    </Badge>
                  ) : t.projectedFireSeconds !== null ? (
                    <Badge variant="outline" className="border-sev-2/50 text-warn-ink h-6 px-2.5">
                      <Clock aria-hidden /> in {seconds(t.projectedFireSeconds)} if sustained
                    </Badge>
                  ) : (
                    <Badge variant="secondary" className="text-muted-foreground h-6 px-2.5">
                      <BellOff aria-hidden /> quiet
                    </Badge>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <p className="text-muted-foreground mt-3 text-xs">
          * Window longer than the data — hover for the assumption. A tier fires only when both windows exceed
          it.
        </p>
      </CardContent>
    </Card>
  );
}
