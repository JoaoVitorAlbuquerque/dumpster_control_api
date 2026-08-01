import { Prisma } from '@prisma/client';

/**
 * Shape of `Tenant.config`. The column is a free `Json`, so this interface is the
 * only place that says what actually lives in there — keep it in sync with whoever
 * writes to the column.
 */
export interface TenantConfig {
  /** City name passed to the geocoder to bias results. */
  cityName?: string;
  /** UF (two letters), filled in by the IBGE import. */
  state?: string;
  /**
   * **Simplified** city boundary. This is the copy the geocode worker reads on every
   * job, so it is deliberately not the pristine file — that one lives in S3.
   */
  cityGeoJson?: unknown;
  cityBoundary?: TenantBoundaryMeta;
  branding?: TenantBranding;
}

export interface TenantBoundaryMeta {
  source: 'IBGE' | 'UPLOAD';
  /** Municipality code, when the boundary came from the IBGE mesh. */
  ibgeCode?: string;
  /** Key of the untouched original in the private bucket. */
  storageKey?: string;
  /** Coordinate count after simplification — the cheap way to spot a heavy polygon. */
  pointCount: number;
  updatedAt: string;
}

export interface TenantBranding {
  displayName?: string;
  /** `#RRGGBB`. */
  primaryColor?: string;
  logoKey?: string;
  logoContentType?: string;
}

/** Sections that are merged key-by-key instead of being replaced wholesale. */
const NESTED_SECTIONS = ['cityBoundary', 'branding'] as const;

export function readTenantConfig(tenant: {
  config?: Prisma.JsonValue | null;
}): TenantConfig {
  const config = tenant?.config;

  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return {};
  }

  return config as TenantConfig;
}

/**
 * Merges a partial config into the stored one.
 *
 * Writing `config` wholesale is how the city boundary gets silently wiped: a PATCH
 * that only means to change the branding would drop `cityGeoJson` with it. Every
 * writer must go through here. `null` on a key removes it, which is how the
 * "remove logo/boundary" flows clear their own section.
 */
export function mergeTenantConfig(
  current: Prisma.JsonValue | null | undefined,
  patch: Partial<TenantConfig>,
): TenantConfig {
  const base = readTenantConfig({ config: current });
  const merged: TenantConfig = { ...base };

  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete merged[key];
      continue;
    }

    if (value === undefined) {
      continue;
    }

    if (
      (NESTED_SECTIONS as readonly string[]).includes(key) &&
      isPlainObject(value)
    ) {
      const previous = merged[key];
      merged[key] = isPlainObject(previous)
        ? { ...previous, ...value }
        : { ...value };
      continue;
    }

    merged[key] = value;
  }

  return merged;
}

/** Ready to hand to Prisma: an empty config is stored as SQL NULL, not `{}`. */
export function toConfigInput(
  config: TenantConfig,
): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  return Object.keys(config).length
    ? (config as Prisma.InputJsonValue)
    : Prisma.JsonNull;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
