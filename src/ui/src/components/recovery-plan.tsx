import { Lock, Play, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { StoredPlan } from "@/lib/api";
import { cn } from "@/lib/utils";

const level = (l: string) => l.replace(/_/g, " ");

type PlannedAction = StoredPlan["actions"][number];

/** `onRun` is given only while the incident can execute (PLANNING / AWAITING_APPROVAL). */
export function RecoveryPlanCard({
  plan,
  onRun,
  busy = false,
}: {
  plan: StoredPlan;
  onRun?: (action: PlannedAction, approve: boolean) => void;
  busy?: boolean;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Recovery plan <code className="text-muted-foreground text-xs font-normal">{plan.id}</code>
        </CardTitle>
        <CardDescription>{plan.summary}</CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-8">#</TableHead>
              <TableHead>Ladder level</TableHead>
              <TableHead>Idempotency</TableHead>
              <TableHead>Reversible</TableHead>
              <TableHead>Blast radius</TableHead>
              <TableHead>Decision</TableHead>
              {onRun && <TableHead className="w-40">Run</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {plan.actions.map((a, i) => {
              const recommended = a.level === plan.recommended;
              return (
                <TableRow
                  key={a.id}
                  className={cn(recommended && "bg-muted/60", !a.applicable && "text-muted-foreground")}
                >
                  <TableCell>{i + 1}</TableCell>
                  <TableCell className="max-w-72 whitespace-normal">
                    <div className="font-medium">
                      {level(a.level)} {recommended && <Badge className="ml-1">recommended</Badge>}
                    </div>
                    <div className="text-xs">{a.applicable ? a.description : a.notApplicableReason}</div>
                  </TableCell>
                  <TableCell className="text-xs">{a.idempotencyClass}</TableCell>
                  <TableCell className="max-w-48 whitespace-normal text-xs">
                    {a.reversibility.reversible ? "yes" : "no"} — {a.reversibility.how}
                  </TableCell>
                  <TableCell className="max-w-48 whitespace-normal text-xs">{a.blastRadius.scope}</TableCell>
                  <TableCell className="max-w-80 whitespace-normal text-xs">
                    {!a.applicable ? (
                      "does not fit"
                    ) : a.requiresApproval ? (
                      <div className="space-y-1">
                        <span className="flex items-center gap-1 font-medium text-[#f18a59]">
                          <Lock className="size-3.5" aria-hidden /> held for {a.approverRole} approval
                        </span>
                        <ul className="list-disc pl-4">
                          {a.holds.map((h) => (
                            <li key={h.kind}>{h.detail}</li>
                          ))}
                        </ul>
                      </div>
                    ) : (
                      <span className="flex items-center gap-1 text-[#0aac23]">
                        <ShieldCheck className="size-3.5" aria-hidden /> may proceed within autonomy
                      </span>
                    )}
                  </TableCell>
                  {onRun && (
                    <TableCell>
                      {a.applicable && a.level !== "escalate" && (
                        <div className="flex flex-col gap-1">
                          {a.requiresApproval && (
                            <Button size="sm" disabled={busy} onClick={() => onRun(a, true)}>
                              <ShieldCheck aria-hidden /> Approve &amp; run
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant={a.requiresApproval ? "outline" : "default"}
                            disabled={busy}
                            onClick={() => onRun(a, false)}
                          >
                            <Play aria-hidden /> Run{a.requiresApproval ? " without approval" : ""}
                          </Button>
                        </div>
                      )}
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
