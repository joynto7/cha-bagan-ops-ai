import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, type ReactNode } from "react";
import { ListChecks } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { AgentPanel } from "@/components/agent-panel";
import { AttributionCard } from "@/components/attribution-card";
import { ExecutionCard } from "@/components/execution-card";
import { LifecycleStepper } from "@/components/lifecycle-stepper";
import { RecoveryPlanCard } from "@/components/recovery-plan";
import { api, ApiFailure, type AttributionReview, type IncidentRecord } from "@/lib/api";

/** Status pill colour follows meaning: amber waits on a human, red is escalated, green only when resolved. */
const STATUS_NEUTRAL = "bg-secondary text-secondary-foreground ring-border";
const STATUS_TONE: Partial<Record<IncidentRecord["status"], string>> = {
  AWAITING_APPROVAL: "bg-sev-2/15 text-warn-ink ring-sev-2/40",
  NEEDS_REVIEW: "bg-sev-2/15 text-warn-ink ring-sev-2/40",
  ESCALATED: "bg-sev-1/10 text-bad-ink ring-sev-1/30",
  RESOLVED: "bg-ok/12 text-ok-ink ring-ok/30",
};

const waiting = (i: IncidentRecord | undefined) =>
  !!i &&
  (i.status === "EXECUTING" ||
    (i.status === "VERIFYING" &&
      (i.execution?.verifications.length ?? 0) <
        (i.execution?.actions.filter((a) => a.status === "applied").length ?? 0)));

export type WorkflowPane = "attribution" | "response";

/**
 * Attribute → review → plan → execute → verify → close, driven against the API; all of it lands in the history.
 * Every part stays mounted; `pane` only chooses which group is shown, so polling and idempotency keys survive.
 */
export function IncidentWorkflow({
  incidentId,
  pane = "attribution",
  tabs,
  onPlanned,
}: {
  incidentId: string;
  pane?: WorkflowPane | null;
  /** Rendered between the status card and the panes (the console's section tabs). */
  tabs?: ReactNode;
  /** Called once a recovery plan is proposed, so the console can bring the plan into view. */
  onPlanned?: () => void;
}) {
  const qc = useQueryClient();
  const incident = useQuery({
    queryKey: ["incident", incidentId],
    queryFn: async () => {
      const record = await api.incident(incidentId);
      void qc.invalidateQueries({ queryKey: ["history", incidentId] });
      return record;
    },
    // The worker applies and verifies asynchronously (outbox); poll until it has.
    refetchInterval: (q) => (waiting(q.state.data) ? 1000 : false),
  });
  // One idempotency key per planned action: a retried or double-clicked run replays, never re-applies.
  const keys = useRef(new Map<string, string>());
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["incident", incidentId] });
    void qc.invalidateQueries({ queryKey: ["history", incidentId] });
    void qc.invalidateQueries({ queryKey: ["incidents"] });
  };
  const review = useMutation({
    mutationFn: (r: AttributionReview) => api.review(incidentId, r),
    onSuccess: refresh,
  });
  const plan = useMutation({
    mutationFn: () => api.plan(incidentId),
    onSuccess: () => {
      refresh();
      onPlanned?.();
    },
  });
  const act = useMutation({
    mutationFn: ({
      planId,
      actionId,
      approve,
      edit,
    }: {
      planId: string;
      actionId: string;
      approve: boolean;
      edit?: { desired_value: string; reason: string };
    }) => {
      const id = `${actionId}:${approve}:${edit?.desired_value ?? ""}`;
      const key = keys.current.get(id) ?? crypto.randomUUID();
      keys.current.set(id, key);
      return api.act(incidentId, {
        plan_id: planId,
        action_id: actionId,
        idempotency_key: key,
        approve,
        ...(approve && { note: "approved from the incident console" }),
        ...(edit && { edit }),
      });
    },
    onSettled: refresh,
  });
  const close = useMutation({
    mutationFn: (note: string) => api.close(incidentId, note),
    onSettled: refresh,
  });

  if (incident.isPending) return <Skeleton className="h-40 w-full" />;
  if (incident.isError) return null;
  const i = incident.data;
  const error = (review.error ?? plan.error ?? act.error ?? close.error) as ApiFailure | null;
  const busy = review.isPending || plan.isPending || act.isPending || close.isPending;
  const canRun = i.status === "PLANNING" || i.status === "AWAITING_APPROVAL";
  const canPlan =
    i.status === "ATTRIBUTED" &&
    (i.decision?.decision === "confirmed" || i.decision?.decision === "corrected");

  return (
    <>
      <Card>
        <CardHeader className="gap-4">
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            Incident <code className="bg-secondary rounded-md px-1.5 py-0.5 text-sm">{i.id}</code>
            <span
              key={i.status}
              className={`animate-pop rounded-full px-2.5 py-0.5 text-[11px] font-semibold tracking-wide uppercase ring-1 ring-inset ${STATUS_TONE[i.status] ?? STATUS_NEUTRAL}`}
            >
              {i.status.replace(/_/g, " ")}
            </span>
            {canPlan && (
              <Button size="sm" className="ml-auto" disabled={busy} onClick={() => plan.mutate()}>
                <ListChecks aria-hidden /> Propose recovery plan
              </Button>
            )}
          </CardTitle>
          <LifecycleStepper key={i.id} status={i.status} />
        </CardHeader>
        {error && (
          <CardContent>
            <Alert variant="destructive">
              <AlertTitle>{error.body.error}</AlertTitle>
              <AlertDescription>
                {error.message}
                {Array.isArray(error.body.detail["gate"]) && (
                  <ol className="mt-1.5 list-decimal space-y-0.5 pl-5 text-xs">
                    {(error.body.detail["gate"] as { link: string; verdict: string; detail: string }[]).map(
                      (s) => (
                        <li key={s.link}>
                          <b>{s.link.replace(/_/g, " ")}</b>: {s.verdict} — {s.detail}
                        </li>
                      ),
                    )}
                  </ol>
                )}
              </AlertDescription>
            </Alert>
          </CardContent>
        )}
      </Card>
      {tabs}
      <div className={pane === "attribution" ? "space-y-6" : "hidden"}>
        <AttributionCard
          incident={i}
          busy={busy}
          onConfirm={() => review.mutate({ decision: "confirm" })}
          onDecline={(reason) => review.mutate({ decision: "decline", reason })}
        />
      </div>
      <div className={pane === "response" ? "space-y-6" : "hidden"}>
        <AgentPanel incidentId={incidentId} onChange={refresh} />
        {i.plan && (
          <RecoveryPlanCard
            plan={i.plan}
            busy={busy}
            {...(canRun && {
              onRun: (a, approve) => act.mutate({ planId: i.plan!.id, actionId: a.id, approve }),
              onEdit: (a, value, reason) =>
                act.mutate({
                  planId: i.plan!.id,
                  actionId: a.id,
                  approve: true,
                  edit: { desired_value: value, reason },
                }),
            })}
          />
        )}
        <ExecutionCard incident={i} busy={busy} onClose={(note) => close.mutate(note)} />
      </div>
    </>
  );
}
