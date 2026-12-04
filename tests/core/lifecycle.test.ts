import { describe, expect, it } from "vitest";
import {
  INCIDENT_STATUSES,
  InvalidTransitionError,
  TRANSITIONS,
  canTransition,
  transition,
} from "../../src/core/index.js";

describe("incident lifecycle (§9)", () => {
  it("covers every status and only names known statuses", () => {
    expect(Object.keys(TRANSITIONS).sort()).toEqual([...INCIDENT_STATUSES].sort());
    for (const targets of Object.values(TRANSITIONS))
      for (const t of targets) expect(INCIDENT_STATUSES).toContain(t);
  });

  it("walks the forward path", () => {
    expect(
      transition(
        "DETECTED",
        "ATTRIBUTING",
        "ATTRIBUTED",
        "PLANNING",
        "AWAITING_APPROVAL",
        "EXECUTING",
        "VERIFYING",
        "RESOLVED",
      ),
    ).toBe("RESOLVED");
  });

  it("keeps the three return paths", () => {
    expect(canTransition("VERIFYING", "PLANNING")).toBe(true); // recovery failed
    expect(canTransition("ESCALATED", "PLANNING")).toBe(true); // a human resumes
    expect(canTransition("NEEDS_REVIEW", "ATTRIBUTING")).toBe(true); // reviewer input
  });

  it("refuses shortcuts and names the current status", () => {
    expect(() => transition("DETECTED", "PLANNING")).toThrow(InvalidTransitionError);
    expect(() => transition("EXECUTING", "RESOLVED")).toThrow(/from EXECUTING to RESOLVED/);
    expect(canTransition("PLANNING", "RESOLVED")).toBe(false);
  });

  it("RESOLVED is reached only from VERIFYING", () => {
    const into = INCIDENT_STATUSES.filter((s) => TRANSITIONS[s].includes("RESOLVED"));
    expect(into).toEqual(["VERIFYING"]);
  });
});
