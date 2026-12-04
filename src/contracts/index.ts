/**
 * Wire contracts shared by the API and the UI. The API validates every request with these schemas;
 * the UI imports the same types so both sides agree on shapes.
 */
import { z } from "zod";

/** Demo roles (no real auth; §11). The agent and system roles are never accepted from a client. */
export const DEMO_ROLES = [
  "on-call-sre",
  "platform-engineer",
  "service-owner",
  "engineering-manager",
] as const;
export const DemoRole = z.enum(DEMO_ROLES);
export type DemoRole = z.infer<typeof DemoRole>;
export const ROLE_HEADER = "x-demo-role";

export const Reading = z.enum(["part1", "corrected"]);

export const ReplayRequest = z.strictObject({
  scenario: z.string().min(1).max(32),
  reading: Reading.default("corrected"),
});
export type ReplayRequest = z.infer<typeof ReplayRequest>;

export const ReadingQuery = z.object({ reading: Reading.default("corrected") });

/** Every error the API returns has this body (§12). */
export interface ErrorBody {
  readonly error: string;
  readonly message: string;
  readonly detail: Readonly<Record<string, unknown>>;
}

/** POST /incidents/:id/attribution — confirm the pipeline's cause, decline it, or supply one. */
export const AttributionReview = z.discriminatedUnion("decision", [
  z.strictObject({ decision: z.literal("confirm"), note: z.string().max(500).optional() }),
  z.strictObject({ decision: z.literal("decline"), reason: z.string().min(1).max(500) }),
  z.strictObject({
    decision: z.literal("correct"),
    object_kind: z.string().min(1),
    object_name: z.string().min(1),
    field: z.string().min(1),
    previous_value: z.string(),
    current_value: z.string(),
    change_event: z.string().min(1),
    ruled_out: z.array(z.string().min(1)).min(1),
  }),
]);
export type AttributionReview = z.infer<typeof AttributionReview>;

export const RevisionsQuery = z.object({
  scenario: z.string().min(1).max(32),
  reading: Reading.default("corrected"),
  repository: z.string().optional(),
  path: z.string().optional(),
});

/** POST /incidents/:id/actions — run one planned action; `approve` approves that exact action. */
export const ActionRequest = z.strictObject({
  plan_id: z.string().min(1),
  action_id: z.string().min(1),
  idempotency_key: z.string().min(8).max(128),
  approve: z.boolean().default(false),
  note: z.string().max(500).optional(),
  channel: z.enum(["git", "direct"]).optional(),
  /** An approver may edit the action's value before approving it; the edit is stored as a correction. */
  edit: z
    .strictObject({ desired_value: z.string().min(1).max(200), reason: z.string().min(1).max(500) })
    .optional(),
});
export type ActionRequest = z.infer<typeof ActionRequest>;

/** POST /incidents/:id/closure — a human closes after a recorded verification. */
export const ClosureRequest = z.strictObject({ note: z.string().min(1).max(500) });
export type ClosureRequest = z.infer<typeof ClosureRequest>;

export const AutonomyLevel = z.enum(["L0", "L1", "L2", "L3"]);
/** POST /incidents/:id/autonomy — a human sets this incident's autonomy (R15 checkpoint). */
export const AutonomyRequest = z.strictObject({
  level: AutonomyLevel,
  rationale: z.string().min(1).max(500),
});
/** POST /agent/kill-switch — drops every incident to L0 within one agent step. */
export const KillSwitchRequest = z.strictObject({
  on: z.boolean(),
  rationale: z.string().min(1).max(500),
});
/** POST /incidents/:id/agent/takeover — a human takes over a running agent. */
export const TakeoverRequest = z.strictObject({ rationale: z.string().min(1).max(500) });

// ---- CP5: advanced analysis, evidence queries, feedback, SLO export (R8, R9, R10, R14) ----
export const QueryLanguage = z.enum(["PromQL", "LogQL", "TraceQL"]);
/** GET /advanced/:id/query?lang=PromQL&q=... — runs the evidence query the analysis cited. */
export const EvidenceQueryParams = z.strictObject({
  lang: QueryLanguage,
  q: z.string().min(1).max(2000),
});
export const BudgetingMethodParam = z.strictObject({
  method: z.enum(["occurrences", "timeslices"]).optional(),
});
export const ExportParams = z.strictObject({
  format: z.enum(["openslo", "prometheus"]),
  method: z.enum(["occurrences", "timeslices"]).optional(),
});
/**
 * POST /advanced/:id/feedback — an operator judges an analysis. `corrected` names the logical change the
 * operator says caused it (`change_id` from the analysis' candidates); it becomes a reusable preference.
 */
export const FeedbackRequest = z
  .strictObject({
    verdict: z.enum(["confirmed", "corrected", "abstention_right", "abstention_wrong"]),
    change_id: z.string().min(1).max(64).optional(),
    note: z.string().max(500).default(""),
  })
  .refine((f) => f.verdict !== "corrected" || f.change_id !== undefined, {
    message: "change_id is required when verdict is corrected",
    path: ["change_id"],
  });
export type FeedbackRequest = z.infer<typeof FeedbackRequest>;
