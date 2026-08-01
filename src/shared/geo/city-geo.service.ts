import { Injectable } from '@nestjs/common';
import booleanPointInPolygon from '@turf/boolean-point-in-polygon';
import { point } from '@turf/helpers';

import { PrismaService } from 'src/shared/database/prisma.service';

/**
 * Parsed boundaries are cached per tenant: the geocode worker asks for them on every
 * job, and re-reading tens of KB from the database and re-parsing them per address is
 * pure waste. Short TTL so a boundary change takes effect without a restart.
 */
const CACHE_TTL_MS = 5 * 60 * 1000;

interface CachedBoundary {
  polygons: any[];
  cachedAt: number;
}

@Injectable()
export class CityGeoService {
  private readonly cache = new Map<string, CachedBoundary>();

  constructor(private readonly prisma: PrismaService) {}

  /** Normalizes any GeoJSON shape into a list of polygon Features. */
  static extractPolygons(geojson: any): any[] {
    if (!geojson) return [];

    if (
      geojson?.type === 'FeatureCollection' &&
      Array.isArray(geojson.features)
    ) {
      return geojson.features.filter(
        (f: any) =>
          f?.type === 'Feature' &&
          f?.geometry &&
          (f.geometry.type === 'Polygon' ||
            f.geometry.type === 'MultiPolygon') &&
          Array.isArray(f.geometry.coordinates),
      );
    }

    if (geojson?.type === 'Feature') {
      return [geojson];
    }

    if (geojson?.type === 'Polygon' || geojson?.type === 'MultiPolygon') {
      return [{ type: 'Feature', properties: {}, geometry: geojson }];
    }

    return [];
  }

  /** Boundary configured for the tenant, or `[]` when it has none. */
  async getTenantPolygons(tenantId: string): Promise<any[]> {
    const hit = this.cache.get(tenantId);

    if (hit && Date.now() - hit.cachedAt < CACHE_TTL_MS) {
      return hit.polygons;
    }

    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { config: true },
    });

    const config = (tenant?.config ?? {}) as Record<string, any>;
    const polygons = CityGeoService.extractPolygons(config.cityGeoJson);

    this.cache.set(tenantId, { polygons, cachedAt: Date.now() });

    return polygons;
  }

  /** Drops the cached boundary so the next job picks up a fresh one. */
  invalidate(tenantId: string): void {
    this.cache.delete(tenantId);
  }

  /**
   * turf works in [lng, lat].
   *
   * Returns `null` when the tenant has no boundary configured — deliberately not
   * `false`. There used to be a fallback to a bundled city.geojson, which meant a
   * prefeitura without a boundary had its addresses validated against *another*
   * municipality. Saying "not evaluated" is the only honest answer here.
   */
  isInsideCity(lng: number, lat: number, polygons?: any[]): boolean | null {
    if (!polygons || polygons.length === 0) {
      return null;
    }

    const pt = point([lng, lat]);

    for (const poly of polygons) {
      if (booleanPointInPolygon(pt, poly)) return true;
    }

    return false;
  }
}
