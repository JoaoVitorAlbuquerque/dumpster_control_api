import { AssetKind, MeterKind } from '@prisma/client';

/**
 * Whether this kind of asset burns fuel worth tracking.
 *
 * Derived from `AssetKind` instead of a per-asset flag, for the same reason as
 * `requires-activity.ts`: it is a structural fact about the kind, not something a
 * tenant should have to configure (and keep in sync) on every row.
 */
export function tracksFuel(kind?: AssetKind | null): boolean {
  return kind === AssetKind.VEHICLE || kind === AssetKind.MACHINE;
}

/**
 * Which meter measures usage: vehicles count kilometres, machines count engine hours.
 * Anything else has no meter at all.
 */
export function meterKindFor(kind?: AssetKind | null): MeterKind | null {
  if (kind === AssetKind.VEHICLE) return MeterKind.ODOMETER;
  if (kind === AssetKind.MACHINE) return MeterKind.HOUR_METER;
  return null;
}

/** Unit label for the meter, for messages and reports. */
export function meterUnit(meterKind: MeterKind): string {
  return meterKind === MeterKind.ODOMETER ? 'km' : 'h';
}
