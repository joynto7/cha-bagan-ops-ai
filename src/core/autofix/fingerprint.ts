/**
 * Grouping: events with the same error type and the same in-app call path are one signature, whatever
 * the line numbers (they move between releases) or the ids inside the message. No crypto import is
 * needed in the domain: a 64-bit FNV-1a over the normalised key is enough to group.
 */
import type { ErrorEvent, ErrorSignature, ParsedError, StackFrame } from "./model.js";

function fnv1a(text: string, seed: number): string {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function stableHash(text: string): string {
  return fnv1a(text, 0x811c9dc5) + fnv1a(text, 0x01000193 ^ 0x5bd1e995);
}

/** Replaces volatile parts of a message (ids, numbers, addresses) so variants group together. */
export function normalizeMessage(message: string): string {
  return message
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
    .replace(/\b[0-9a-f]{12,}\b/gi, "<hex>")
    .replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, "<ip>")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "<email>")
    .replace(/\b[A-Z]{2,}-[\w-]*\d[\w-]*\b/g, "<id>")
    .replace(/\b\d+(\.\d+)?\b/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

/** File name without the deploy-specific prefix: `/app/src/a.js` and `/srv/x/src/a.js` group together. */
function frameKey(f: StackFrame): string {
  const tail = f.file.split("/").slice(-3).join("/");
  return `${tail}#${f.fn ?? "?"}`;
}

export function fingerprintOf(service: string, parsed: ParsedError): string {
  const inApp = parsed.frames.filter((f) => f.inApp).slice(0, 3);
  const path = inApp.length > 0 ? inApp.map(frameKey).join(">") : normalizeMessage(parsed.message);
  return stableHash(`${service}|${parsed.errorType}|${path}`);
}

export interface ParsedEvent {
  readonly event: ErrorEvent;
  readonly parsed: ParsedError;
  readonly fingerprint: string;
}

/** Groups parsed events into signatures, most frequent first. Pure: the same input gives the same output. */
export function groupSignatures(events: readonly ParsedEvent[], samples: number): ErrorSignature[] {
  const groups = new Map<string, ParsedEvent[]>();
  for (const e of events) {
    const g = groups.get(e.fingerprint);
    if (g) g.push(e);
    else groups.set(e.fingerprint, [e]);
  }
  const uniq = <T>(xs: readonly (T | null)[]) => [...new Set(xs.filter((x): x is T => x !== null))];
  return [...groups.entries()]
    .map(([fingerprint, list]) => {
      const sorted = [...list].sort((a, b) => a.event.timestamp.localeCompare(b.event.timestamp));
      const latest = sorted[sorted.length - 1]!;
      return {
        fingerprint,
        service: latest.event.service,
        runtime: latest.parsed.runtime,
        errorType: latest.parsed.errorType,
        normalizedMessage: normalizeMessage(latest.parsed.message),
        frames: latest.parsed.frames,
        count: list.length,
        firstSeen: sorted[0]!.event.timestamp,
        lastSeen: latest.event.timestamp,
        releases: uniq(sorted.map((e) => e.event.release)),
        routes: uniq(sorted.map((e) => e.event.route)),
        statuses: uniq(sorted.map((e) => e.event.status)),
        sampleEventIds: sorted
          .slice(-samples)
          .reverse()
          .map((e) => e.event.id),
      } satisfies ErrorSignature;
    })
    .sort((a, b) => b.count - a.count || a.fingerprint.localeCompare(b.fingerprint));
}
