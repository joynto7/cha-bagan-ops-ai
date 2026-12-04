/** Client for the CP6 platform routes (status, alerts, dashboard, collection pipeline). */
export interface DependencyState {
  name: string;
  impact: string;
  up: boolean;
  detail: string;
}
export interface PlatformStatus {
  instance: string;
  checkedAt: string;
  mode: "normal" | "degraded" | "read-only";
  ready: boolean;
  labels: string[];
  dependencies: DependencyState[];
  telemetry: {
    adapter: string;
    queriesLastMinute: number;
    failovers: { at: string; signal: string; reason: string; servedBy: string }[];
  };
  selfTelemetry: {
    reachable: boolean;
    buffered: number;
    dropped: number;
    exportedSpans: number;
    exportedLogs: number;
    downSince: string | null;
  };
  reasoning: { adapter: string; available: boolean; reason?: string };
}
export interface AlertInfo {
  name: string;
  id: string | null;
  state: string;
  severity: string | null;
  condition: string;
  window: string | null;
  recovery: string | null;
  query: string;
  active: { since: string | null; labels: Record<string, string> }[];
  history: { from: string; to: string | null; labels: Record<string, string> }[];
}
export interface AlertsResponse {
  available: boolean;
  source: string;
  reason?: string;
  deadMansSwitch: string;
  alerts: AlertInfo[];
}
export interface Dashboard {
  measuredAt: string;
  label: string;
  services: { service: string; requestRate: number; errorRate: number }[];
  incidents: {
    id: string;
    scenario: string;
    status: string;
    objective: number;
    burn: { tier: number; long: number; short: number; fires: boolean }[];
    errorBudgetRemaining: number;
    excludedByRule: { id?: string; removed?: { total: number; errors: number } }[];
  }[];
  worker: { healthy: boolean; ageSeconds?: number; workerId?: string; processed?: number; detail?: string };
  queue: {
    depth: number;
    oldestAgeSeconds: number;
    succeeded: number;
    failed: number;
    retrying: number;
  } | null;
  platformApi: {
    requestRatePerInstance: { instance: string; rps: number }[];
    latencyP95Seconds: number | null;
    availability5m: number | null;
    method: string;
  };
  queries: string[];
}
export interface PipelineReport {
  measuredAt: string;
  sampledTraces: number;
  findings: {
    kind: string;
    detected: boolean;
    measured: number;
    threshold: number;
    detail: string;
    evidence: string[];
  }[];
  queries: { backend: string; query: string }[];
  errors: string[];
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`/api${path}`);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

export const platformApi = {
  status: () => get<PlatformStatus>("/platform/status"),
  alerts: () => get<AlertsResponse>("/platform/alerts"),
  dashboard: () => get<Dashboard>("/platform/dashboard"),
  pipeline: (minutes: number) => get<PipelineReport>(`/platform/pipeline?minutes=${minutes}`),
};
