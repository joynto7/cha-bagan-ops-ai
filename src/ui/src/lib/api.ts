/** Thin client for the REST API. Types come from the backend's own domain and contracts. */
import type { ActionRequest, AttributionReview, DemoRole, ErrorBody } from "../../../contracts/index.js";
import type {
  Assessment,
  Attribution,
  AutonomyLevel,
  GuardrailDecision,
  HistoryEvent,
  IncidentStatus,
} from "../../../core/index.js";
import type {
  ActionRecord,
  AgentControls,
  AgentRun,
  AgentStep,
  AutonomySetting,
  IncidentRecord,
  StoredPlan,
  VerificationRecord,
} from "../../../app/repositories.js";
import type { IncidentSummary } from "../../../ports/incident-command.js";
import type { AnalysisView, ObserveView } from "../../../app/advanced.js";
import type { BudgetingMethod, Calibration, Feedback, FeedbackVerdict } from "../../../core/index.js";

export type { AnalysisView, ObserveView, BudgetingMethod, Calibration, Feedback, FeedbackVerdict };
export interface AdvancedEntry {
  id: string;
  title: string;
  variantOf: string | null;
}

export type {
  ActionRecord,
  AgentControls,
  AgentRun,
  AgentStep,
  AutonomyLevel,
  AutonomySetting,
  GuardrailDecision,
  ActionRequest,
  Assessment,
  Attribution,
  AttributionReview,
  DemoRole,
  HistoryEvent,
  IncidentRecord,
  IncidentStatus,
  IncidentSummary,
  StoredPlan,
  VerificationRecord,
};
export type Reading = "part1" | "corrected";

export const ROLES: readonly { value: DemoRole; label: string }[] = [
  { value: "on-call-sre", label: "On-Call SRE" },
  { value: "platform-engineer", label: "Platform Engineer" },
  { value: "service-owner", label: "Service Owner" },
  { value: "engineering-manager", label: "Engineering Manager" },
];

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly body: ErrorBody,
  ) {
    super(body.message);
  }
}

let currentRole: DemoRole = "on-call-sre";
export const setRole = (role: DemoRole) => {
  currentRole = role;
};

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: { "content-type": "application/json", "x-demo-role": currentRole, ...init.headers },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiFailure(res.status, {
      error: json.error ?? "http_error",
      message: json.message ?? res.statusText,
      detail: json.detail ?? {},
    });
  }
  return json as T;
}

export interface ScenarioEntry {
  id: string;
  title: string;
  reading: Reading;
}

export const api = {
  ready: () => call<{ status: string; store: string }>("/ready"),
  scenarios: (reading: Reading) => call<{ scenarios: ScenarioEntry[] }>(`/scenarios?reading=${reading}`),
  replay: (scenario: string, reading: Reading) =>
    call<{ incident: IncidentRecord | null; assessment: Assessment; ingested: boolean }>(
      "/scenarios/replay",
      {
        method: "POST",
        body: JSON.stringify({ scenario, reading }),
      },
    ),
  incidents: () => call<{ incidents: IncidentSummary[] }>("/incidents"),
  incident: (id: string) => call<IncidentRecord>(`/incidents/${id}`),
  history: (id: string) => call<{ events: HistoryEvent[] }>(`/incidents/${id}/history`),
  review: (id: string, review: AttributionReview) =>
    call<IncidentRecord>(`/incidents/${id}/attribution`, { method: "POST", body: JSON.stringify(review) }),
  plan: (id: string) => call<IncidentRecord>(`/incidents/${id}/plans`, { method: "POST", body: "{}" }),
  evidence: (scenario: string, id: string, reading: Reading) =>
    call<{ kind: string; record: Record<string, unknown> }>(`/evidence/${scenario}/${id}?reading=${reading}`),
  act: (id: string, body: Partial<ActionRequest> & Pick<ActionRequest, "plan_id" | "action_id">) =>
    call<{ replayed: boolean; action: ActionRecord; incident: IncidentRecord }>(`/incidents/${id}/actions`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  close: (id: string, note: string) =>
    call<IncidentRecord>(`/incidents/${id}/closure`, { method: "POST", body: JSON.stringify({ note }) }),
  trajectory: (id: string) => call<Trajectory>(`/incidents/${id}/trajectory`),
  startAgent: (id: string) =>
    call<{ run: AgentRun }>(`/incidents/${id}/agent`, { method: "POST", body: "{}" }),
  takeOver: (id: string, rationale: string) =>
    call<{ run: AgentRun }>(`/incidents/${id}/agent/takeover`, {
      method: "POST",
      body: JSON.stringify({ rationale }),
    }),
  setAutonomy: (id: string, level: AutonomyLevel, rationale: string) =>
    call<IncidentRecord>(`/incidents/${id}/autonomy`, {
      method: "POST",
      body: JSON.stringify({ level, rationale }),
    }),
  controls: () => call<AgentControls>("/agent/controls"),
  killSwitch: (on: boolean, rationale: string) =>
    call<AgentControls>("/agent/kill-switch", { method: "POST", body: JSON.stringify({ on, rationale }) }),
  recompute: (id: string) =>
    call<IncidentRecord>(`/incidents/${id}/recompute`, { method: "POST", body: "{}" }),
  // CP5
  advancedCases: () => call<{ cases: AdvancedEntry[] }>("/advanced"),
  analysis: (id: string) => call<AnalysisView>(`/advanced/${id}/analysis`),
  feedback: (id: string, body: { verdict: FeedbackVerdict; change_id?: string; note: string }) =>
    call<{ feedback: Feedback }>(`/advanced/${id}/feedback`, { method: "POST", body: JSON.stringify(body) }),
  calibration: () => call<Calibration & { brokenPaths: string[] }>("/calibration"),
  observe: (method: BudgetingMethod) => call<ObserveView>(`/observe/slo?method=${method}`),
};

/** Evidence links open the exact query the analysis cited (served by the API, readable JSON). */
export const queryHref = (caseId: string, language: string, text: string) =>
  `/api/advanced/${encodeURIComponent(caseId)}/query?lang=${encodeURIComponent(language)}&q=${encodeURIComponent(text)}`;
export const pirHref = (caseId: string) => `/api/advanced/${encodeURIComponent(caseId)}/pir`;
export const exportHref = (format: "openslo" | "prometheus", method: BudgetingMethod) =>
  `/api/observe/slo/export?format=${format}&method=${method}`;

export interface Trajectory {
  incidentId: string;
  level: { level: AutonomyLevel; reason: string };
  autonomy: AutonomySetting | null;
  controls: AgentControls;
  run: AgentRun | null;
}
