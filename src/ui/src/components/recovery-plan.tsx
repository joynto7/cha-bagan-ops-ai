import { Lock, Pencil, Play, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
          <code className="bg-surface text-muted-foreground rounded-md border px-1.5 py-0.5 text-[11px] font-normal">
            {plan.id}
          </code>
        </CardTitle>
        <CardDescription>{plan.summary}</CardDescription>
      </CardHeader>
      <CardContent>
        <ol className="space-y-2.5" aria-label="Ladder of actions">
          {plan.actions.map((a, i) => {
            const recommended = a.level === plan.recommended;
            return (
              <li
                key={a.id}
                className={cn(
                  "relative flex flex-wrap gap-x-6 gap-y-3 rounded-xl border p-4 transition-colors",
                  recommended && "border-primary/40 bg-primary/[0.04] shadow-[inset_3px_0_0_var(--primary)]",
                  !a.applicable && "bg-surface/40",
                )}
              >
                <div className="min-w-0 flex-1 basis-80 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-muted-foreground font-mono text-[11px] tabular-nums">{i + 1}</span>
                    <span
                      className={cn("font-semibold capitalize", !a.applicable && "text-muted-foreground")}
                    >
                      {level(a.level)}
                    </span>
                    {recommended && <Badge className="h-5">recommended</Badge>}
                    {!a.applicable && (
                      <Badge variant="secondary" className="text-muted-foreground h-5">
                        does not fit
                      </Badge>
                    )}
                  </div>
                  <p className="text-muted-foreground text-xs [overflow-wrap:anywhere]">
                    {a.applicable ? a.description : a.notApplicableReason}
                  </p>
                  {a.applicable && (
                    <dl className="grid gap-x-4 gap-y-1.5 text-xs sm:grid-cols-[auto_1fr]">
                      <dt className="text-muted-foreground">Idempotency</dt>
                      <dd>{a.idempotencyClass}</dd>
                      <dt className="text-muted-foreground">Reversible</dt>
                      <dd className="[overflow-wrap:anywhere]">
                        <span className={a.reversibility.reversible ? "text-ok-ink" : "text-warn-ink"}>
                          {a.reversibility.reversible ? "yes" : "no"}
                        </span>{" "}
                        — {a.reversibility.how}
                      </dd>
                      <dt className="text-muted-foreground">Blast radius</dt>
                      <dd className="[overflow-wrap:anywhere]">{a.blastRadius.scope}</dd>
                    </dl>
                  )}
                  {a.applicable &&
                    (a.requiresApproval ? (
                      <div className="bg-sev-2/[0.07] border-sev-2/25 rounded-lg border px-3 py-2 text-xs">
                        <span className="text-warn-ink flex items-center gap-1.5 font-semibold">
                          <Lock className="size-3.5" aria-hidden /> Held for {a.approverRole} approval
                        </span>
                        <ul className="text-muted-foreground mt-1 list-disc space-y-0.5 pl-5">
                          {a.holds.map((h) => (
                            <li key={h.kind}>{h.detail}</li>
                          ))}
                        </ul>
                      </div>
                    ) : (
                      <span className="text-ok-ink flex items-center gap-1.5 text-xs font-medium">
                        <ShieldCheck className="size-3.5" aria-hidden /> May proceed within autonomy
                      </span>
                    ))}
                </div>

                {onRun && a.applicable && a.level !== "escalate" && (
                  <div className="flex w-full flex-col gap-1.5 sm:w-48">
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
                        onClick={() => setEditing({ id: a.id, value: a.desiredValue ?? "", reason: "" })}
                      >
                        <Pencil aria-hidden /> Edit value
                      </Button>
                    )}
                    {onEdit && editing?.id === a.id && (
                      <form
                        className="animate-rise bg-surface flex flex-col gap-1.5 rounded-lg border p-2.5"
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
              </li>
            );
          })}
        </ol>
      </CardContent>
    </Card>
  );
}
