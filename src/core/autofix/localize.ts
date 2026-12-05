/**
 * Localisation: which file and line of the repository, at the deployed revision, the error points to.
 * Production paths differ from repo paths (`/app/src/x.js`, `file:///srv/x/src/x.js`, `webpack://`),
 * so a frame maps to the repo file with the LONGEST matching path suffix; ties are not guessed.
 */
import type { ErrorSignature, Localization, MappedFrame, SuspectChange } from "./model.js";

function segments(path: string): string[] {
  return path
    .replace(/^file:\/\//, "")
    .replace(/^webpack:\/\/[^/]*\//, "")
    .replace(/\\/g, "/")
    .split("/")
    .filter((s) => s.length > 0 && s !== ".");
}

/** Returns the repo path whose trailing segments match the frame path best, or null when ambiguous/absent. */
export function mapToRepo(framePath: string, repoFiles: readonly string[]): string | null {
  const frame = segments(framePath);
  let best: string | null = null;
  let bestScore = 0;
  let tie = false;
  for (const file of repoFiles) {
    const repo = segments(file);
    let score = 0;
    while (
      score < repo.length &&
      score < frame.length &&
      repo[repo.length - 1 - score] === frame[frame.length - 1 - score]
    )
      score++;
    if (score === 0) continue;
    if (score > bestScore) {
      best = file;
      bestScore = score;
      tie = false;
    } else if (score === bestScore) tie = true;
  }
  // A bare file-name match shared by two files (e.g. two index.js) is ambiguous.
  return tie ? null : best;
}

export function localize(
  signature: ErrorSignature,
  repoFiles: readonly string[],
  suspect: SuspectChange | null,
): Localization {
  const frames: MappedFrame[] = [];
  signature.frames.forEach((f, depth) => {
    if (!f.inApp || f.line === null) return;
    const path = mapToRepo(f.file, repoFiles);
    if (path) frames.push({ path, line: f.line, column: f.column, fn: f.fn, depth });
  });
  if (frames.length === 0)
    return {
      primary: null,
      frames,
      confidence: 0,
      reason: "no in-app frame maps to a file in the repository at the deployed revision",
      suspectTouchesPrimary: false,
    };
  const primary = frames[0]!;
  const touched = new Set((suspect?.files ?? []).map((f) => f.path));
  const suspectTouchesPrimary = touched.has(primary.path);
  const suspectTouchesAny = frames.some((f) => touched.has(f.path));
  let confidence = primary.depth === 0 ? 0.8 : 0.65;
  const notes = [
    primary.depth === 0
      ? `thrown at ${primary.path}:${primary.line}`
      : `nearest in-app frame ${primary.path}:${primary.line} (${primary.depth} frame(s) below the throw site)`,
  ];
  if (suspectTouchesPrimary) {
    confidence += 0.15;
    notes.push(`the suspect deploy ${suspect!.revision.slice(0, 8)} changed this file`);
  } else if (suspectTouchesAny) {
    confidence += 0.1;
    notes.push(`the suspect deploy changed a file on the call path`);
  } else if (suspect) {
    notes.push(
      "the suspect deploy changed no file on the stack (the cause may be a callee it changed, a latent defect or new input)",
    );
  }
  return {
    primary,
    frames,
    confidence: Math.min(1, Number(confidence.toFixed(2))),
    reason: notes.join("; "),
    suspectTouchesPrimary,
  };
}
