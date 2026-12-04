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
