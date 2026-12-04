import { Bell, BellOff, Clock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Assessment } from "@/lib/api";
import { seconds } from "@/lib/format";

export function BurnLadder({ a }: { a: Assessment }) {
  const l = a.ladder;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Burn-rate ladder</CardTitle>
        <CardDescription>
          Single-window burn over the observed {seconds(l.observedSeconds)}:{" "}
          <span className="text-foreground font-semibold tabular-nums">{l.singleWindow.burnRate}x</span> ·
          budget {(l.errorBudget * 100).toFixed(2)}% · missing history assumed{" "}
          <span className="text-foreground">{l.assumption.replace("_", " ")}</span>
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
              <TableRow key={t.tier}>
                <TableCell className="font-medium">
                  {t.tier} <span className="text-muted-foreground text-xs">{t.action}</span>
                </TableCell>
                <TableCell className="text-right tabular-nums">{t.threshold}x</TableCell>
                <TableCell className="text-right tabular-nums" title={t.long.assumption ?? "fully observed"}>
                  {seconds(t.long.windowSeconds)} · {t.long.burnRate}x
                  {t.long.coverage < 1 && <span className="text-muted-foreground"> *</span>}
                </TableCell>
                <TableCell className="text-right tabular-nums" title={t.short.assumption ?? "fully observed"}>
                  {seconds(t.short.windowSeconds)} · {t.short.burnRate}x
                  {t.short.coverage < 1 && <span className="text-muted-foreground"> *</span>}
                </TableCell>
                <TableCell>
                  {t.fires ? (
                    <Badge variant="destructive">
                      <Bell aria-hidden /> fires
                    </Badge>
                  ) : t.projectedFireSeconds !== null ? (
                    <Badge variant="outline">
                      <Clock aria-hidden /> in {seconds(t.projectedFireSeconds)} if sustained
                    </Badge>
                  ) : (
                    <Badge variant="secondary">
                      <BellOff aria-hidden /> quiet
                    </Badge>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <p className="text-muted-foreground mt-2 text-xs">
          * window longer than the data; hover for the stated assumption. A tier fires only when both windows
          exceed its threshold.
        </p>
      </CardContent>
    </Card>
  );
}
