export function round2(value) {
  return Math.round(value * 100) / 100;
}

/** Invariant: every amount leaving the service is a finite, non-negative number. */
export function assertAmount(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`invalid amount: ${value}`);
  }
  return value;
}

export function formatAmount(value) {
  return value.toFixed(2);
}
