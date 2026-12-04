/**
 * Platform view (CP6, §14B): dependency status and degraded mode, the three alerts with their
 * firing/clearing history and the dead-man's switch, the live dashboard, and the collection-pipeline
 * fault checks. Everything is read from the API, which reads Prometheus / Loki / Tempo.
 */
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, CircleDashed, RefreshCw, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { bst, pct } from "@/lib/format";
import { platformApi, type AlertInfo, type PlatformStatus } from "@/lib/platform-api";

const fixed = (n: number | null | undefined, d = 2) =>
  n === null || n === undefined || !Number.isFinite(n) ? "—" : n.toFixed(d);

/** A one-line banner under the header: shows the mode and every degradation label. */
export function PlatformBanner() {
  const status = useQuery({
    queryKey: ["platform-status"],
    queryFn: platformApi.status,
    refetchInterval: 5000,
    retry: false,
  });
  if (status.isError)
    return (
      <div className="bg-destructive/10 text-destructive px-6 py-2 text-sm">
        Platform status unavailable through the balancer — the UI keeps retrying.
      </div>
    );
  const s = status.data;
  if (!s || s.mode === "normal") return null;
  return (
    <div
      className={
        s.mode === "read-only"
          ? "bg-destructive/10 text-destructive px-6 py-2 text-sm"
          : "bg-amber-500/10 px-6 py-2 text-sm text-amber-700 dark:text-amber-400"
      }
    >
      <span className="font-semibold uppercase">
        {s.mode === "read-only" ? "Read-only mode" : "Degraded mode"}
      </span>
      {" · "}
      {s.labels.join(" · ")}
      <span className="text-muted-foreground"> · answered by {s.instance}</span>
    </div>
  );
}

function ModeBadge({ mode }: { mode: PlatformStatus["mode"] }) {
  return <Badge variant={mode === "normal" ? "outline" : "destructive"}>{mode}</Badge>;
}

function AlertRow({ a }: { a: AlertInfo }) {
  // The dead-man's switch is healthy while it fires; every other alert is a problem while it fires.
  const firing = a.name === "Watchdog" ? a.state !== "firing" : a.state === "firing";
  return (
    <TableRow>
      <TableCell className="align-top">
        <div className="flex items-center gap-2 font-medium">
          {firing ? (
            <AlertTriangle className="text-destructive size-4" aria-hidden />
          ) : (
            <CheckCircle2 className="size-4 text-emerald-600" aria-hidden />
          )}
          {a.name}
        </div>
        <div className="text-muted-foreground text-xs">{a.id ?? "meta"}</div>
      </TableCell>
      <TableCell className="align-top">
        <Badge variant={firing ? "destructive" : "outline"}>
          {a.name === "Watchdog" && a.state === "firing" ? "firing (healthy)" : a.state}
        </Badge>
      </TableCell>
      <TableCell className="max-w-md align-top text-xs whitespace-normal">
        <div>{a.condition}</div>
        {a.window && <div className="text-muted-foreground">window: {a.window}</div>}
        {a.recovery && <div className="text-muted-foreground">recovery: {a.recovery}</div>}
        <code className="text-muted-foreground mt-1 block truncate" title={a.query}>
          {a.query.replace(/\s+/g, " ")}
        </code>
      </TableCell>
      <TableCell className="align-top text-xs">
        {a.history.length === 0 ? (
          <span className="text-muted-foreground">not fired in the last 30 min</span>
        ) : (
          <ul className="space-y-0.5">
            {a.history.slice(-4).map((h, i) => (
              <li key={i}>
                fired {bst(h.from)} → {h.to ? `cleared ${bst(h.to)}` : <strong>still firing</strong>}
                {h.labels["service_name"] ? ` · ${h.labels["service_name"]}` : ""}
              </li>
            ))}
          </ul>
        )}
      </TableCell>
    </TableRow>
  );
}

export function PlatformView() {
  const [minutes, setMinutes] = useState(5);
  const status = useQuery({
    queryKey: ["platform-status"],
    queryFn: platformApi.status,
    refetchInterval: 5000,
    retry: false,
  });
  const alerts = useQuery({
    queryKey: ["platform-alerts"],
    queryFn: platformApi.alerts,
    refetchInterval: 5000,
    retry: false,
  });
  const dash = useQuery({
    queryKey: ["platform-dashboard"],
    queryFn: platformApi.dashboard,
    refetchInterval: 10000,
    retry: false,
  });
  const pipeline = useQuery({
    queryKey: ["platform-pipeline", minutes],
    queryFn: () => platformApi.pipeline(minutes),
    refetchInterval: 30000,
    retry: false,
  });
  const s = status.data;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Platform status {s && <ModeBadge mode={s.mode} />}
          </CardTitle>
          <CardDescription>
            Dependency state as seen by {s?.instance ?? "…"} (behind the load balancer) · readiness and the
            read-only gate follow it
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {s && s.labels.length > 0 && (
            <Alert variant={s.mode === "read-only" ? "destructive" : "default"}>
              <ShieldAlert aria-hidden />
              <AlertTitle>
                {s.mode === "read-only"
                  ? "Read-only: remediation refused"
                  : "Degraded: analysis continues on labelled fallbacks"}
              </AlertTitle>
              <AlertDescription>
                <ul className="list-disc pl-4">
                  {s.labels.map((l) => (
                    <li key={l}>{l}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          )}
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {s?.dependencies.map((d) => (
              <div key={d.name} className="rounded-md border p-3 text-sm">
                <div className="flex items-center gap-2 font-medium">
                  {d.up ? (
                    <CheckCircle2 className="size-4 text-emerald-600" aria-hidden />
                  ) : (
                    <AlertTriangle className="text-destructive size-4" aria-hidden />
                  )}
                  {d.name}
                </div>
                <div className="text-muted-foreground mt-1 text-xs break-words">{d.detail}</div>
              </div>
            ))}
          </div>
          {s && (
            <p className="text-muted-foreground text-xs">
              Telemetry adapter <strong>{s.telemetry.adapter}</strong> · {s.telemetry.queriesLastMinute}{" "}
              backend queries in the last minute · self-telemetry{" "}
              {s.selfTelemetry.reachable
                ? "exporting"
                : `buffering since ${s.selfTelemetry.downSince ? bst(s.selfTelemetry.downSince) : "?"}`}{" "}
              ({s.selfTelemetry.exportedSpans} spans, {s.selfTelemetry.exportedLogs} logs sent,{" "}
              {s.selfTelemetry.buffered} buffered, {s.selfTelemetry.dropped} dropped) · reasoning{" "}
              {s.reasoning.adapter}
              {s.reasoning.reason ? ` (${s.reasoning.reason})` : ""}
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Alerts (§14B)</CardTitle>
          <CardDescription>
            Evaluated by Prometheus every 5 s · dead-man&apos;s switch: {alerts.data?.deadMansSwitch ?? "…"}
            {alerts.data && !alerts.data.available ? ` · ${alerts.data.reason}` : ""}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Alert</TableHead>
                <TableHead>State</TableHead>
                <TableHead>Condition · window · recovery</TableHead>
                <TableHead>Fired / cleared (BST)</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(alerts.data?.alerts ?? []).map((a) => (
                <AlertRow key={a.name} a={a} />
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Live dashboard</CardTitle>
          <CardDescription>
            {dash.data ? `${dash.data.label} · ${bst(dash.data.measuredAt)}` : "…"}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Service</TableHead>
                <TableHead className="text-right">Requests/s</TableHead>
                <TableHead className="text-right">User-visible error rate</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(dash.data?.services ?? []).map((r) => (
                <TableRow key={r.service}>
                  <TableCell>{r.service}</TableCell>
                  <TableCell className="text-right tabular-nums">{fixed(r.requestRate)}</TableCell>
                  <TableCell className="text-right tabular-nums">{pct(r.errorRate)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="grid gap-3 text-sm sm:grid-cols-3">
            <div className="rounded-md border p-3">
              <div className="font-medium">Worker</div>
              <div className="text-muted-foreground text-xs">
                {dash.data?.worker.healthy ? "healthy" : "STALLED"} · heartbeat{" "}
                {fixed(dash.data?.worker.ageSeconds, 1)} s ago · {dash.data?.worker.processed ?? 0} jobs
              </div>
            </div>
            <div className="rounded-md border p-3">
              <div className="font-medium">Action queue (outbox)</div>
              <div className="text-muted-foreground text-xs">
                depth {dash.data?.queue?.depth ?? "—"} · oldest {fixed(dash.data?.queue?.oldestAgeSeconds, 0)}{" "}
                s · ok {dash.data?.queue?.succeeded ?? "—"} · failed {dash.data?.queue?.failed ?? "—"}
              </div>
            </div>
            <div className="rounded-md border p-3">
              <div className="font-medium">Platform API (own SLO)</div>
              <div className="text-muted-foreground text-xs">
                availability 5m {pct(dash.data?.platformApi.availability5m ?? null, 3)} · p95{" "}
                {fixed((dash.data?.platformApi.latencyP95Seconds ?? NaN) * 1000, 0)} ms ·{" "}
                {(dash.data?.platformApi.requestRatePerInstance ?? [])
                  .map((i) => `${i.instance.replace("host.docker.internal:", ":")} ${fixed(i.rps)} rps`)
                  .join(" · ")}
              </div>
            </div>
          </div>
          {dash.data && (
            <p className="text-muted-foreground text-xs">Latency method: {dash.data.platformApi.method}</p>
          )}
          {(dash.data?.incidents.length ?? 0) > 0 && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Open incident</TableHead>
                  <TableHead>Burn tier 1 (long / short)</TableHead>
                  <TableHead className="text-right">Error budget left (30 d)</TableHead>
                  <TableHead>Excluded by rule</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {dash.data!.incidents.slice(0, 8).map((i) => (
                  <TableRow key={i.id}>
                    <TableCell>
                      {i.id} · {i.scenario} · {i.status}
                    </TableCell>
                    <TableCell className="tabular-nums">
                      {fixed(i.burn[0]?.long, 1)}× / {fixed(i.burn[0]?.short, 1)}×{" "}
                      {i.burn[0]?.fires ? "· fires" : ""}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{pct(i.errorBudgetRemaining)}</TableCell>
                    <TableCell className="text-xs">
                      {i.excludedByRule.map((r) => `${r.id ?? "?"}: ${r.removed?.total ?? 0}`).join(" · ")}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div>
            <CardTitle>Collection pipeline checks (R7)</CardTitle>
            <CardDescription>
              Broken traceparent · split tail sampler · dropped exemplars · collection gaps, over the last{" "}
              {minutes} min ({pipeline.data?.sampledTraces ?? 0} traces sampled)
            </CardDescription>
          </div>
          <div className="flex gap-1">
            {[5, 15, 60].map((m) => (
              <Button
                key={m}
                size="sm"
                variant={m === minutes ? "default" : "outline"}
                onClick={() => setMinutes(m)}
              >
                {m}m
              </Button>
            ))}
            <Button
              size="sm"
              variant="outline"
              onClick={() => void pipeline.refetch()}
              aria-label="Re-run checks"
            >
              <RefreshCw aria-hidden />
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-2">
          {(pipeline.data?.findings ?? []).map((f) => (
            <div key={f.kind} className="flex items-start gap-3 rounded-md border p-3 text-sm">
              {f.detected ? (
                <AlertTriangle className="text-destructive mt-0.5 size-4 shrink-0" aria-hidden />
              ) : (
                <CircleDashed className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden />
              )}
              <div>
                <div className="font-medium">
                  {f.kind.replace(/_/g, " ")}{" "}
                  <Badge variant={f.detected ? "destructive" : "outline"}>
                    {f.detected ? "detected" : "clear"}
                  </Badge>
                </div>
                <div className="text-muted-foreground text-xs">{f.detail}</div>
                {f.evidence.length > 0 && (
                  <div className="text-muted-foreground mt-1 truncate font-mono text-xs">
                    {f.evidence.slice(0, 3).join(" · ")}
                  </div>
                )}
              </div>
            </div>
          ))}
          {(pipeline.data?.errors ?? []).map((e) => (
            <p key={e} className="text-destructive text-xs">
              {e}
            </p>
          ))}
          {pipeline.isError && (
            <p className="text-destructive text-xs">{(pipeline.error as Error).message}</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
