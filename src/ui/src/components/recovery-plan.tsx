import { Lock, Pencil, Play, ShieldCheck } from "lucide-react";
import { useState } from "react";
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
  onEdit,
  busy = false,
}: {
  plan: StoredPlan;
  onRun?: (action: PlannedAction, approve: boolean) => void;
  /** Approve an edited value; the edit is stored on the action as a correction. */
  onEdit?: (action: PlannedAction, value: string, reason: string) => void;
  busy?: boolean;
}) {
  const [editing, setEditing] = useState<{ id: string; value: string; reason: string } | null>(null);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Recovery plan{" "}
          <code className="bg-secondary text-muted-foreground rounded-md px-1.5 py-0.5 text-xs font-normal">
            {plan.id}
          </code>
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
                  className={cn(
                    recommended &&
                      "bg-primary/[0.05] shadow-[inset_3px_0_0_var(--primary)] hover:bg-primary/[0.08]",
                    !a.applicable && "text-muted-foreground",
                  )}
                >
                  <TableCell className="text-muted-foreground tabular-nums">{i + 1}</TableCell>
                  <TableCell className="max-w-72 min-w-40 whitespace-normal [overflow-wrap:anywhere]">
                    <div className="font-medium">
                      {level(a.level)}{" "}
                      {recommended && <Badge className="ml-1 align-middle">recommended</Badge>}
                    </div>
                    <div className="text-xs">{a.applicable ? a.description : a.notApplicableReason}</div>
                  </TableCell>
                  <TableCell className="text-xs">{a.idempotencyClass}</TableCell>
                  <TableCell className="max-w-48 min-w-28 text-xs whitespace-normal [overflow-wrap:anywhere]">
                    {a.reversibility.reversible ? "yes" : "no"} — {a.reversibility.how}
                  </TableCell>
                  <TableCell className="max-w-48 min-w-28 text-xs whitespace-normal [overflow-wrap:anywhere]">
                    {a.blastRadius.scope}
                  </TableCell>
                  <TableCell className="max-w-72 min-w-36 text-xs whitespace-normal [overflow-wrap:anywhere]">
                    {!a.applicable ? (
                      "does not fit"
                    ) : a.requiresApproval ? (
                      <div className="space-y-1">
                        <span className="text-warn-ink flex items-center gap-1 font-semibold">
                          <Lock className="size-3.5" aria-hidden /> held for {a.approverRole} approval
                        </span>
                        <ul className="list-disc pl-4">
                          {a.holds.map((h) => (
                            <li key={h.kind}>{h.detail}</li>
                          ))}
                        </ul>
                      </div>
                    ) : (
                      <span className="text-ok-ink flex items-center gap-1 font-medium">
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
                          {onEdit && a.desiredValue !== null && editing?.id !== a.id && (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              onClick={() =>
                                setEditing({ id: a.id, value: a.desiredValue ?? "", reason: "" })
                              }
                            >
                              <Pencil aria-hidden /> Edit value
                            </Button>
                          )}
                          {onEdit && editing?.id === a.id && (
                            <form
                              className="animate-rise bg-secondary/50 flex flex-col gap-1.5 rounded-lg border p-2"
                              onSubmit={(e) => {
                                e.preventDefault();
                                onEdit(a, editing.value, editing.reason);
                                setEditing(null);
                              }}
                            >
                              <label className="text-xs">
                                {a.field ?? "value"} ({a.desiredValue} planned)
                                <input
                                  className="border-input bg-card focus-visible:border-ring focus-visible:ring-ring/40 mt-0.5 w-full rounded-md border px-2 py-1 transition-shadow duration-200 outline-none focus-visible:ring-3"
                                  value={editing.value}
                                  onChange={(e) => setEditing({ ...editing, value: e.target.value })}
                                  required
                                />
                              </label>
                              <label className="text-xs">
                                Why
                                <input
                                  className="border-input bg-card focus-visible:border-ring focus-visible:ring-ring/40 mt-0.5 w-full rounded-md border px-2 py-1 transition-shadow duration-200 outline-none focus-visible:ring-3"
                                  value={editing.reason}
                                  onChange={(e) => setEditing({ ...editing, reason: e.target.value })}
                                  required
                                />
                              </label>
                              <Button size="sm" type="submit" disabled={busy}>
                                <ShieldCheck aria-hidden /> Approve edited
                              </Button>
                            </form>
                          )}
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
