import { AssetKind } from '@prisma/client';

/**
 * Whether an order for this service must state what the dumpster will be used for.
 *
 * Derived from the asset category the service consumes: only dumpster-backed services
 * ask for an `activity`. Keeping it derived means the tenant configures this once, on
 * the service's asset category, instead of maintaining a second flag in sync.
 */
export function requiresActivity(kind?: AssetKind | null): boolean {
  return kind === AssetKind.DUMPSTER;
}
