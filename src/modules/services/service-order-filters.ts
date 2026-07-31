/** Minimal service row needed to resolve the service-level filters. */
export interface ServiceFilterRow {
  id: string;
  assetCategoryId: string | null;
}

/**
 * Collapses `serviceId` + `assetCategoryId` into a list of service ids, so the
 * reports filter on a single column instead of joining `services` in every query.
 * A tenant has only a handful of services, so this is cheaper than the join.
 *
 * Returns `null` when neither filter was given ("no restriction"), and an empty
 * array when they match no service — which must narrow the result to nothing, not
 * fall back to "no filter".
 */
export function resolveServiceIds(
  filters: { serviceId?: string; assetCategoryId?: string },
  services: ServiceFilterRow[],
): string[] | null {
  if (!filters.serviceId && !filters.assetCategoryId) {
    return null;
  }

  return services
    .filter(
      (service) =>
        (!filters.serviceId || service.id === filters.serviceId) &&
        (!filters.assetCategoryId ||
          service.assetCategoryId === filters.assetCategoryId),
    )
    .map((service) => service.id);
}
