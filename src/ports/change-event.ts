/** Driven: change events from Git, GitOps, Kubernetes audit and feature flags (R2, R10). */
import type { ConfigRevision, GitOpsController } from "../core/index.js";
import type { TimeRange } from "./telemetry.js";

export interface ChangeEvent {
  revisions(
    range: TimeRange,
    filter?: { repository?: string; objectName?: string },
  ): Promise<readonly ConfigRevision[]>;
  /** Which controller (if any) owns and self-heals a repository path. */
  controllers(): Promise<readonly GitOpsController[]>;
}
