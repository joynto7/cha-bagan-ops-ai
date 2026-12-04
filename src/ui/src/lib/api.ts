/** Thin client for the REST API. Types come from the backend's own domain and contracts. */
import type { ActionRequest, AttributionReview, DemoRole, ErrorBody } from "../../../contracts/index.js";
import type { Assessment, Attribution, HistoryEvent, IncidentStatus } from "../../../core/index.js";
import type {
  ActionRecord,
  IncidentRecord,
  StoredPlan,
  VerificationRecord,
} from "../../../app/repositories.js";
import type { IncidentSummary } from "../../../ports/incident-command.js";

export type {
  ActionRecord,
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
  recompute: (id: string) =>
    call<IncidentRecord>(`/incidents/${id}/recompute`, { method: "POST", body: "{}" }),
};
