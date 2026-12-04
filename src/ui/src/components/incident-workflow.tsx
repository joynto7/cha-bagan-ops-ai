import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ListChecks } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { AttributionCard } from "@/components/attribution-card";
import { LifecycleStepper } from "@/components/lifecycle-stepper";
import { RecoveryPlanCard } from "@/components/recovery-plan";
import { api, ApiFailure, type AttributionReview } from "@/lib/api";

/** Attribute → human review → plan, driven against the API; every step lands in the history. */
export function IncidentWorkflow({ incidentId }: { incidentId: string }) {
  const qc = useQueryClient();
  const incident = useQuery({ queryKey: ["incident", incidentId], queryFn: () => api.incident(incidentId) });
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

  if (incident.isPending) return <Skeleton className="h-40 w-full" />;
  if (incident.isError) return null;
  const i = incident.data;
  const error = (review.error ?? plan.error) as ApiFailure | null;
  const busy = review.isPending || plan.isPending;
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
              <AlertDescription>{error.message}</AlertDescription>
            </Alert>
          </CardContent>
        )}
      </Card>
      <AttributionCard
        incident={i}
        busy={busy}
        onConfirm={() => review.mutate({ decision: "confirm" })}
        onDecline={(reason) => review.mutate({ decision: "decline", reason })}
      />
      {i.plan && <RecoveryPlanCard plan={i.plan} />}
    </>
  );
}
