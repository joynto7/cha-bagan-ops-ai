import { describe, expect, it } from "vitest";
import { InvalidTransitionError } from "../../src/core/index.js";
import { AttributionNotConfirmedError, RevisionNotFoundError } from "../../src/app/decide.js";
import { harness, sre } from "./harness.js";

const engineer = { id: "pe-demo", role: "platform-engineer" as const };

async function replay(id: string) {
  const h = harness();
  const { incident } = await h.service.replay(id, "corrected", sre);
  return { h, incident: incident! };
}
const types = async (h: ReturnType<typeof harness>, id: string) =>
  (await h.audit.history(id)).map((e) => e.type);

describe("attribute → review → plan", () => {
  it("A: replay attributes automatically but waits for a human before planning", async () => {
    const { h, incident } = await replay("A");
    expect(incident.status).toBe("ATTRIBUTED");
    expect(incident.attribution?.cause?.field).toContain("maxConnections");
    expect(incident.decision).toBeNull();
    await expect(h.decide.plan(incident.id, sre)).rejects.toBeInstanceOf(AttributionNotConfirmedError);

    const history = await h.audit.history(incident.id);
    const attributed = history.find((e) => e.type === "cause_attributed")!;
    expect(attributed.actor.role).toBe("system");
    expect(attributed.note).toMatch(/Awaiting human confirmation/);
  });

  it("A end-to-end: confirm, then a ladder plan held for approval with the history recorded", async () => {
    const { h, incident } = await replay("A");
    await h.decide.review(incident.id, sre, { decision: "confirm" });
    const planned = await h.decide.plan(incident.id, sre);
    expect(planned.status).toBe("AWAITING_APPROVAL");
    expect(planned.plan?.recommended).toBe("roll_back");
    expect(planned.plan?.actions).toHaveLength(7);
    expect(await types(h, incident.id)).toEqual([
      "incident_detected",
      "indicator_computed",
      "severity_changed",
      "cause_attributed",
      "cause_attributed",
      "plan_proposed",
      "approval_requested",
    ]);
    const confirm = (await h.audit.history(incident.id))[4]!;
    expect(confirm.actor).toEqual(sre);
    expect((await h.audit.history(planned.plan!.id)).map((e) => e.type)).toEqual(["plan_proposed"]);
  });

  it("F: the approval request names the human, the age of the change and the emergency marker", async () => {
    const { h, incident } = await replay("F");
    await h.decide.review(incident.id, sre, { decision: "confirm" });
    const planned = await h.decide.plan(incident.id, sre);
    expect(planned.status).toBe("AWAITING_APPROVAL");
    const request = (await h.audit.history(incident.id)).find((e) => e.type === "approval_requested")!;
    expect(request.note).toContain(planned.attribution!.cause!.change.author);
    expect(request.note).toMatch(/22m/);
    expect(request.note).toMatch(/emergency/);
  });

  it("E: declined attribution lands in NEEDS_REVIEW with the missing evidence recorded", async () => {
    const { h, incident } = await replay("E");
    expect(incident.status).toBe("NEEDS_REVIEW");
    const declined = (await h.audit.history(incident.id)).find((e) => e.type === "cause_declined")!;
    expect((declined.after as { missingEvidence: string[] }).missingEvidence.length).toBeGreaterThan(0);
    await expect(h.decide.plan(incident.id, sre)).rejects.toBeInstanceOf(InvalidTransitionError);
  });

  it("a human can decline a pipeline attribution, then supply the cause from a stored revision", async () => {
    const { h, incident } = await replay("A");
    const declined = await h.decide.review(incident.id, sre, {
      decision: "decline",
      reason: "want a second look",
    });
    expect(declined.status).toBe("NEEDS_REVIEW");

    const set = (await h.observations.get("A", "corrected"))!;
    const rev = set.revisions.find((r) => r.field.includes("tcp.maxConnections"))!;
    const correction = {
      decision: "correct" as const,
      objectKind: rev.objectKind,
      objectName: rev.objectName,
      field: rev.field,
      previousValue: rev.previousValue,
      currentValue: rev.currentValue,
      changeEvent: rev.commitSha!,
      ruledOut: ["ledger-service pod failure: all replicas ready"],
    };
    await expect(
      h.decide.review(incident.id, engineer, { ...correction, changeEvent: "0000000" }),
    ).rejects.toBeInstanceOf(RevisionNotFoundError);
    await expect(
      h.decide.review(incident.id, engineer, { ...correction, previousValue: "5" }),
    ).rejects.toBeInstanceOf(RevisionNotFoundError);
    const corrected = await h.decide.review(incident.id, engineer, correction);
    expect(corrected.status).toBe("ATTRIBUTED");
    expect(corrected.decision?.decision).toBe("corrected");
    expect((await h.decide.plan(incident.id, engineer)).status).toBe("AWAITING_APPROVAL");
  });

  it("H: the plan escalates and the incident is ESCALATED with the reason recorded", async () => {
    const { h, incident } = await replay("H");
    await h.decide.review(incident.id, sre, { decision: "confirm" });
    const planned = await h.decide.plan(incident.id, sre);
    expect(planned.status).toBe("ESCALATED");
    expect(await types(h, incident.id)).toContain("incident_escalated");
  });

  it("refuses a second confirm before planning and keeps the first decision", async () => {
    const { h, incident } = await replay("A");
    const first = await h.decide.review(incident.id, sre, { decision: "confirm" });
    await expect(h.decide.review(incident.id, engineer, { decision: "confirm" })).rejects.toThrow(
      /ATTRIBUTED/,
    );
    expect((await h.incidents.get(incident.id))?.decision).toEqual(first.decision);
    const confirms = (await h.audit.history(incident.id)).filter(
      (e) => e.type === "cause_attributed" && e.actor.role !== "system",
    );
    expect(confirms).toHaveLength(1);
  });

  it("refuses confirming twice through the wrong state and keeps the prior state", async () => {
    const { h, incident } = await replay("A");
    await h.decide.review(incident.id, sre, { decision: "confirm" });
    await h.decide.plan(incident.id, sre);
    await expect(h.decide.review(incident.id, sre, { decision: "confirm" })).rejects.toThrow(
      /AWAITING_APPROVAL/,
    );
    expect((await h.incidents.get(incident.id))?.status).toBe("AWAITING_APPROVAL");
  });
});

describe("validation order (§12)", () => {
  it("an unknown change event is a 404-class error even when the state is also wrong", async () => {
    const { h, incident } = await replay("A"); // ATTRIBUTED, so "correct" is also a bad transition
    await expect(
      h.decide.review(incident.id, engineer, {
        decision: "correct",
        objectKind: "DestinationRule",
        objectName: "ledger-service",
        field: "x",
        previousValue: "1",
        currentValue: "2",
        changeEvent: "missing",
        ruledOut: ["n/a"],
      }),
    ).rejects.toBeInstanceOf(RevisionNotFoundError);
  });
});
