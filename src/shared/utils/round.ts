/**
 * Rounds to a fixed number of decimals, preserving "no value" as `null`.
 *
 * Aggregates come back from SQL as `null` (no rows) and from division as `NaN`; both mean
 * "not measurable" and must not be reported as `0`, which reads as a real measurement.
 */
export function round(
  value: number | null | undefined,
  decimals: number,
): number | null {
  if (value == null || Number.isNaN(value)) {
    return null;
  }

  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
