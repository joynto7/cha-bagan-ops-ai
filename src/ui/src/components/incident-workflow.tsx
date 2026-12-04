import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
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

const waiting = (i: IncidentRecord | undefined) =>
  !!i &&
  (i.status === "EXECUTING" ||
    (i.status === "VERIFYING" &&
      (i.execution?.verifications.length ?? 0) <
        (i.execution?.actions.filter((a) => a.status === "applied").length ?? 0)));

/** Attribute → review → plan → execute → verify → close, driven against the API; all of it lands in the history. */
export function IncidentWorkflow({ incidentId }: { incidentId: string }) {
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
  const plan = useMutation({ mutationFn: () => api.plan(incidentId), onSuccess: refresh });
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
        <CardHeader className="gap-3">
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            Incident <code className="text-sm">{i.id}</code>
            <span className="text-muted-foreground text-sm font-normal">· {i.status.replace(/_/g, " ")}</span>
            {canPlan && (
              <Button size="sm" className="ml-auto" disabled={busy} onClick={() => plan.mutate()}>
                <ListChecks aria-hidden /> Propose recovery plan
              </Button>
            )}
          </CardTitle>
          <LifecycleStepper status={i.status} />
        </CardHeader>
        {error && (
          <CardContent>
            <Alert variant="destructive">
              <AlertTitle>{error.body.error}</AlertTitle>
              <AlertDescription>
                {error.message}
                {Array.isArray(error.body.detail["gate"]) && (
                  <ol className="mt-1 list-decimal pl-5 text-xs">
                    {(error.body.detail["gate"] as { link: string; verdict: string; detail: string }[]).map(
                      (s) => (
                        <li key={s.link}>
                          {s.link.replace(/_/g, " ")}: {s.verdict} — {s.detail}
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
      <AgentPanel incidentId={incidentId} onChange={refresh} />
      <AttributionCard
        incident={i}
        busy={busy}
        onConfirm={() => review.mutate({ decision: "confirm" })}
        onDecline={(reason) => review.mutate({ decision: "decline", reason })}
      />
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
    </>
  );
}
