const UNIT_SECONDS: Readonly<Record<string, number>> = { s: 1, m: 60, h: 3600, d: 86_400 };

/** Parses config durations such as `30s`, `5m`, `1h`, `3d` into seconds. */
export function parseDuration(text: string): number {
  const match = /^(\d+(?:\.\d+)?)([smhd])$/.exec(text.trim());
  if (!match) throw new Error(`invalid duration "${text}" (expected e.g. 30s, 5m, 1h, 3d)`);
  return Number(match[1]) * (UNIT_SECONDS[match[2]!] ?? 0);
}

/** Formats seconds back into the shortest exact unit (3600 → "1h"). */
export function formatDuration(seconds: number): string {
  for (const unit of ["d", "h", "m"] as const) {
    const size = UNIT_SECONDS[unit]!;
    if (seconds >= size && seconds % size === 0) return `${seconds / size}${unit}`;
  }
  return `${seconds}s`;
}
