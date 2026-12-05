/**
 * Platform view (CP6, §14B): dependency status and degraded mode, the three alerts with their
 * firing/clearing history and the dead-man's switch, the live dashboard, and the collection-pipeline
 * fault checks. Everything is read from the API, which reads Prometheus / Loki / Tempo.
 */
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  BellRing,
  CheckCircle2,
  CircleDashed,
  Cpu,
  Database,
  Gauge,
  Inbox,
  Radar,
  RefreshCw,
  Server,
  ShieldAlert,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { bst, pct } from "@/lib/format";
import { platformApi, type AlertInfo, type DependencyState, type PlatformStatus } from "@/lib/platform-api";
import { cn } from "@/lib/utils";
import {
  EmptyState,
  Pill,
  Section,
  Segmented,
  Stat,
  thClass,
  toneDot,
  toneText,
  type Tone,
} from "@/components/panel";

const fixed = (n: number | null | undefined, d = 2) =>
  n === null || n === undefined || !Number.isFinite(n) ? "—" : n.toFixed(d);

const depIcon = (name: string): LucideIcon => {
  const n = name.toLowerCase();
  if (n.includes("postgres")) return Database;
  if (n.includes("worker")) return Cpu;
  if (n.includes("reason") || n.includes("llm")) return Workflow;
  if (n.includes("dead") || n.includes("alert")) return BellRing;
  if (n.includes("collector")) return Radar;
  return Server;
};

function DependencyTile({ d }: { d: DependencyState }) {
  const Icon = depIcon(d.name);
  return (
    <div
      className={cn(
        "group relative flex min-w-0 gap-3 rounded-xl border p-3.5 transition-colors",
        d.up ? "bg-card hover:bg-muted/40" : "border-sev-1/20 bg-sev-1/[0.035]",
      )}
      title={d.impact}
    >
      <span
        className={cn(
          "grid size-8 shrink-0 place-items-center rounded-lg",
          d.up ? "bg-ok/10 text-ok-ink" : "bg-sev-1/10 text-bad-ink",
        )}
      >
        <Icon className="size-4" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <span className="min-w-0 text-[13px] leading-snug font-medium break-words">{d.name}</span>
          <span
            className={cn(
              "mt-0.5 shrink-0 text-[10.5px] font-semibold tracking-wider uppercase",
              d.up ? "text-ok-ink" : "text-bad-ink",
            )}
          >
            {d.up ? "up" : "down"}
          </span>
        </div>
        <div className="text-muted-foreground mt-0.5 line-clamp-2 text-xs break-words">{d.detail}</div>
      </div>
    </div>
  );
}

function modeTone(mode: PlatformStatus["mode"]): Tone {
  return mode === "normal" ? "ok" : mode === "degraded" ? "warn" : "bad";
}

function AlertRow({ a }: { a: AlertInfo }) {
  // The dead-man's switch is healthy while it fires; every other alert is a problem while it fires.
  const firing = a.name === "Watchdog" ? a.state !== "firing" : a.state === "firing";
  return (
    <TableRow>
      <TableCell className="py-3 pl-6 align-top">
        <div className="flex items-center gap-2 font-medium">
          {firing ? (
            <AlertTriangle className="text-bad-ink size-4" aria-hidden />
          ) : (
            <CheckCircle2 className="text-ok-ink size-4" aria-hidden />
          )}
          {a.name}
        </div>
        <div className="text-muted-foreground mt-0.5 font-mono text-[11px]">{a.id ?? "meta"}</div>
      </TableCell>
      <TableCell className="py-3 align-top">
        <Pill tone={firing ? "bad" : "ok"} pulse={a.state === "firing"}>
          {a.name === "Watchdog" && a.state === "firing" ? "firing (healthy)" : a.state}
        </Pill>
      </TableCell>
      <TableCell className="max-w-md py-3 align-top text-xs whitespace-normal">
        <div>{a.condition}</div>
        {a.window && <div className="text-muted-foreground">window: {a.window}</div>}
        {a.recovery && <div className="text-muted-foreground">recovery: {a.recovery}</div>}
        <code
          className="bg-muted text-muted-foreground mt-1.5 block truncate rounded-md px-2 py-1 text-[11px]"
          title={a.query}
        >
          {a.query.replace(/\s+/g, " ")}
        </code>
      </TableCell>
      <TableCell className="py-3 pr-6 align-top text-xs">
        {a.history.length === 0 ? (
          <span className="text-muted-foreground">not fired in the last 30 min</span>
        ) : (
          <ul className="space-y-0.5 tabular-nums">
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
  const d = dash.data;
  const tone = s ? modeTone(s.mode) : "idle";
  const deps = s?.dependencies ?? [];
  const up = deps.filter((x) => x.up).length;
  // The adapter can be configured yet unreachable: trust the live dependency probe when there is one.
  const llmDep = deps.find((x) => /reasoning|llm/i.test(x.name));
  const modelLive = !!s?.reasoning.available && (llmDep ? llmDep.up : true);
  const pipelineErrors = [
    ...(pipeline.data?.errors ?? []),
    ...(pipeline.isError ? [(pipeline.error as Error).message] : []),
  ];

  return (
    <div className="stagger space-y-6">
      {/* ── Status hero ─────────────────────────────────────────────────────────────────────────── */}
      <Card className="card-edge relative gap-0 overflow-hidden py-0">
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-0",
            tone === "ok" &&
              "[background:radial-gradient(40rem_14rem_at_0%_0%,color-mix(in_oklch,var(--ok)_12%,transparent),transparent_70%)]",
            tone === "warn" &&
              "[background:radial-gradient(40rem_14rem_at_0%_0%,color-mix(in_oklch,var(--sev-2)_12%,transparent),transparent_70%)]",
            tone === "bad" &&
              "[background:radial-gradient(40rem_14rem_at_0%_0%,color-mix(in_oklch,var(--sev-1)_12%,transparent),transparent_70%)]",
          )}
        />
        <div className="hairline-t absolute inset-x-0 top-0 h-px" aria-hidden />
        <div className="relative flex flex-wrap items-start justify-between gap-4 px-6 pt-6 pb-5">
          <div className="min-w-0">
            <div className="eyebrow">Platform status</div>
            <div className="mt-1.5 flex flex-wrap items-center gap-3">
              <h2 className="text-[22px] font-semibold tracking-[-0.02em] capitalize">
                {s
                  ? s.mode === "normal"
                    ? "All systems operational"
                    : s.mode
                  : status.isError
                    ? "Unreachable"
                    : "Checking…"}
              </h2>
              {s && (
                <Pill tone={tone} pulse>
                  {s.ready ? "ready" : "not ready"}
                </Pill>
              )}
            </div>
            <p className="text-muted-foreground mt-1.5 text-xs">
              {status.isError
                ? "Platform status unavailable through the balancer — the UI keeps retrying."
                : `Dependency state as seen by ${s?.instance ?? "…"} (behind the load balancer) · readiness and the read-only gate follow it`}
            </p>
          </div>
          {s && (
            <div className="text-muted-foreground text-right text-xs tabular-nums">
              <div className="eyebrow">Checked</div>
              <div className="text-foreground mt-1 font-medium">{bst(s.checkedAt)}</div>
            </div>
          )}
        </div>

        {s && (
          <div className="relative grid grid-cols-2 border-t lg:grid-cols-4 [&>*+*]:border-l max-lg:[&>*:nth-child(3)]:border-l-0 max-lg:[&>*:nth-child(n+3)]:border-t">
            <Stat
              label="Dependencies up"
              tone={up === deps.length ? "ok" : up === 0 ? "bad" : "warn"}
              value={
                <>
                  {up}
                  <span className="text-muted-foreground text-base font-normal"> / {deps.length}</span>
                </>
              }
              hint={up === deps.length ? "every dependency answering" : `${deps.length - up} down`}
            />
            <Stat
              label="Telemetry adapter"
              value={<span className="capitalize">{s.telemetry.adapter}</span>}
              hint={`${s.telemetry.queriesLastMinute} backend queries / min`}
            />
            <Stat
              label="Self-telemetry"
              tone={s.selfTelemetry.reachable ? "ok" : "warn"}
              value={s.selfTelemetry.reachable ? "Exporting" : `${s.selfTelemetry.buffered.toLocaleString()}`}
              hint={
                s.selfTelemetry.reachable
                  ? `${s.selfTelemetry.exportedSpans} spans · ${s.selfTelemetry.exportedLogs} logs sent`
                  : `buffered since ${s.selfTelemetry.downSince ? bst(s.selfTelemetry.downSince) : "?"} · ${s.selfTelemetry.dropped} dropped`
              }
            />
            <Stat
              label="Reasoning"
              tone={modelLive ? "ok" : "warn"}
              value={modelLive ? "Model" : "Rules fallback"}
              hint={`${s.reasoning.adapter}${s.reasoning.reason ? ` · ${s.reasoning.reason}` : ""}`}
            />
          </div>
        )}

        {s && s.labels.length > 0 && (
          <div className="relative border-t px-6 py-4">
            <div className="mb-2.5 flex items-center gap-2">
              <ShieldAlert className={cn("size-4", toneText[tone])} aria-hidden />
              <span className="text-[13px] font-semibold">
                {s.mode === "read-only"
                  ? "Read-only: remediation refused"
                  : "Degraded: analysis continues on labelled fallbacks"}
              </span>
            </div>
            <ul className="grid gap-x-8 gap-y-1.5 text-[13px] md:grid-cols-2">
              {s.labels.map((l) => {
                const [head, ...rest] = l.split(" — ");
                return (
                  <li key={l} className="flex gap-2.5">
                    <span
                      className={cn("mt-[7px] size-1.5 shrink-0 rounded-full", toneDot[tone])}
                      aria-hidden
                    />
                    <span>
                      <span className="font-medium">{head}</span>
                      {rest.length > 0 && (
                        <span className="text-muted-foreground"> — {rest.join(" — ")}</span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {deps.length > 0 && (
          <div className="relative grid gap-2.5 border-t p-6 sm:grid-cols-2 xl:grid-cols-4">
            {deps.map((x) => (
              <DependencyTile key={x.name} d={x} />
            ))}
          </div>
        )}
      </Card>

      {/* ── Alerts ──────────────────────────────────────────────────────────────────────────────── */}
      <Section
        icon={BellRing}
        eyebrow="Alerting · §14B"
        title="Alerts"
        description="Evaluated by Prometheus every 5 s"
        actions={
          alerts.data && (
            <div className="flex items-center gap-2 text-xs">
              <span className="text-muted-foreground">Dead-man&apos;s switch</span>
              <Pill tone={/unknown|silent/i.test(alerts.data.deadMansSwitch) ? "warn" : "ok"}>
                {alerts.data.deadMansSwitch}
              </Pill>
            </div>
          )
        }
      >
        {(alerts.data?.alerts.length ?? 0) > 0 ? (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className={thClass}>Alert</TableHead>
                <TableHead className={thClass}>State</TableHead>
                <TableHead className={thClass}>Condition · window · recovery</TableHead>
                <TableHead className={thClass}>Fired / cleared (BST)</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {alerts.data!.alerts.map((a) => (
                <AlertRow key={a.name} a={a} />
              ))}
            </TableBody>
          </Table>
        ) : (
          <EmptyState
            icon={BellRing}
            title={alerts.data && !alerts.data.available ? "Alert rules unavailable" : "No alerts"}
            detail={
              alerts.data && !alerts.data.available
                ? `Prometheus did not answer (${alerts.data.reason ?? "unknown"}) — firing history appears here once it is reachable.`
                : alerts.isError
                  ? (alerts.error as Error).message
                  : undefined
            }
          />
        )}
      </Section>

      {/* ── Live dashboard ──────────────────────────────────────────────────────────────────────── */}
      <Section
        icon={Activity}
        eyebrow="Live"
        title="Live dashboard"
        description={
          d
            ? `${d.label} · measured ${bst(d.measuredAt)}`
            : dash.isError
              ? "Metrics backend unavailable"
              : "Loading…"
        }
      >
        {d ? (
          <>
            <div className="grid sm:grid-cols-3 [&>*+*]:border-l max-sm:[&>*+*]:border-t max-sm:[&>*+*]:border-l-0">
              <Stat
                label="Worker"
                tone={d.worker.healthy ? "ok" : "bad"}
                value={d.worker.healthy ? "Healthy" : "Stalled"}
                hint={`heartbeat ${fixed(d.worker.ageSeconds, 1)} s ago · ${d.worker.processed ?? 0} jobs`}
              />
              <Stat
                label="Action queue (outbox)"
                tone={d.queue && d.queue.failed > 0 ? "warn" : undefined}
                value={d.queue?.depth ?? "—"}
                hint={`oldest ${fixed(d.queue?.oldestAgeSeconds, 0)} s · ok ${d.queue?.succeeded ?? "—"} · failed ${d.queue?.failed ?? "—"}`}
              />
              <Stat
                label="Platform API · own SLO"
                value={pct(d.platformApi.availability5m ?? null, 3)}
                hint={`p95 ${fixed((d.platformApi.latencyP95Seconds ?? NaN) * 1000, 0)} ms · ${d.platformApi.requestRatePerInstance
                  .map((i) => `${i.instance.replace("host.docker.internal:", ":")} ${fixed(i.rps)} rps`)
                  .join(" · ")}`}
              />
            </div>
            <div className="border-t">
              {d.services.length > 0 ? (
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead className={thClass}>Service</TableHead>
                      <TableHead className={cn(thClass, "text-right")}>Requests/s</TableHead>
                      <TableHead className={cn(thClass, "text-right")}>User-visible error rate</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {d.services.map((r) => (
                      <TableRow key={r.service}>
                        <TableCell className="pl-6 font-medium">{r.service}</TableCell>
                        <TableCell className="text-right tabular-nums">{fixed(r.requestRate)}</TableCell>
                        <TableCell className="pr-6 text-right tabular-nums">{pct(r.errorRate)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <EmptyState icon={Gauge} title="No mesh traffic in the window" />
              )}
            </div>
            {d.incidents.length > 0 && (
              <div className="border-t">
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead className={thClass}>Open incident</TableHead>
                      <TableHead className={thClass}>Burn tier 1 (long / short)</TableHead>
                      <TableHead className={cn(thClass, "text-right")}>Error budget left (30 d)</TableHead>
                      <TableHead className={thClass}>Excluded by rule</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {d.incidents.slice(0, 8).map((i) => (
                      <TableRow key={i.id}>
                        <TableCell className="pl-6">
                          <code className="text-[12px]">{i.id}</code>
                          <span className="text-muted-foreground">
                            {" "}
                            · {i.scenario} · {i.status}
                          </span>
                        </TableCell>
                        <TableCell className="tabular-nums">
                          {fixed(i.burn[0]?.long, 1)}× / {fixed(i.burn[0]?.short, 1)}×{" "}
                          {i.burn[0]?.fires && <Pill tone="bad">fires</Pill>}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {pct(i.errorBudgetRemaining)}
                        </TableCell>
                        <TableCell className="pr-6 text-xs">
                          {i.excludedByRule
                            .map((r) => `${r.id ?? "?"}: ${r.removed?.total ?? 0}`)
                            .join(" · ")}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            <p className="text-muted-foreground border-t px-6 py-3 text-[11px]">
              Latency method: {d.platformApi.method}
            </p>
          </>
        ) : (
          <EmptyState
            icon={Gauge}
            title={dash.isError ? "Dashboard unavailable" : "Loading dashboard…"}
            detail={
              dash.isError
                ? "The metrics backend did not answer, so request rates, queue depth and the API SLO cannot be measured right now."
                : undefined
            }
          />
        )}
      </Section>

      {/* ── Collection pipeline ─────────────────────────────────────────────────────────────────── */}
      <Section
        icon={Radar}
        eyebrow="Collection pipeline · R7"
        title="Pipeline checks"
        description={`Broken traceparent · split tail sampler · dropped exemplars · collection gaps, over the last ${minutes} min (${pipeline.data?.sampledTraces ?? 0} traces sampled)`}
        actions={
          <div className="flex items-center gap-2">
            <Segmented value={minutes} options={[5, 15, 60]} onChange={setMinutes} label={(m) => `${m}m`} />
            <button
              type="button"
              onClick={() => void pipeline.refetch()}
              aria-label="Re-run checks"
              className="text-muted-foreground hover:text-foreground hover:bg-muted grid size-8 place-items-center rounded-lg border transition-colors"
            >
              <RefreshCw className={cn("size-3.5", pipeline.isFetching && "animate-spin")} aria-hidden />
            </button>
          </div>
        }
      >
        {(pipeline.data?.findings.length ?? 0) > 0 && (
          <div className="divide-y">
            {pipeline.data!.findings.map((f) => (
              <div key={f.kind} className="flex items-start gap-3 px-6 py-3.5 text-sm">
                {f.detected ? (
                  <AlertTriangle className="text-bad-ink mt-0.5 size-4 shrink-0" aria-hidden />
                ) : (
                  <CircleDashed className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-medium capitalize">{f.kind.replace(/_/g, " ")}</span>
                    <Pill tone={f.detected ? "bad" : "ok"}>{f.detected ? "detected" : "clear"}</Pill>
                  </div>
                  <div className="text-muted-foreground mt-0.5 text-xs">{f.detail}</div>
                  {f.evidence.length > 0 && (
                    <div className="text-muted-foreground mt-1 truncate font-mono text-[11px]">
                      {f.evidence.slice(0, 3).join(" · ")}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        {pipelineErrors.length > 0 && (
          <div className={cn("px-6 py-4", (pipeline.data?.findings.length ?? 0) > 0 && "border-t")}>
            <div className="border-sev-1/20 bg-sev-1/[0.04] rounded-xl border p-3.5">
              <div className="text-bad-ink flex items-center gap-2 text-[13px] font-semibold">
                <AlertTriangle className="size-4" aria-hidden />
                Telemetry backends did not answer
              </div>
              <ul className="mt-2 grid gap-1.5 sm:grid-cols-3">
                {pipelineErrors.map((e) => {
                  const [what, ...why] = e.split(": ");
                  return (
                    <li
                      key={e}
                      className="bg-card flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
                    >
                      <span className="font-medium capitalize">{why.length ? what : "check"}</span>
                      <span className="text-bad-ink truncate font-mono text-[11px]">
                        {why.length ? why.join(": ") : e}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        )}
        {(pipeline.data?.findings.length ?? 0) === 0 && pipelineErrors.length === 0 && (
          <EmptyState
            icon={Inbox}
            title={pipeline.isFetching ? "Running checks…" : "No findings in the window"}
          />
        )}
      </Section>
    </div>
  );
}
