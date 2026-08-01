import { randomUUID } from 'node:crypto';

import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
// Individual packages, not the `@turf/turf` bundle: it drags in kdbush, which is
// ESM-only and blows up under Jest. Same reason city-geo.service.ts does it.
import bbox from '@turf/bbox';
import { coordEach } from '@turf/meta';
import simplify from '@turf/simplify';

import { PrismaService } from 'src/shared/database/prisma.service';
import { CityGeoService } from 'src/shared/geo/city-geo.service';
import { IbgeService } from 'src/shared/ibge/ibge.service';
import { StorageService } from 'src/shared/storage/storage.service';
import {
  TenantBoundaryMeta,
  mergeTenantConfig,
  readTenantConfig,
  toConfigInput,
} from './tenant-config';

/**
 * Simplification ladder, in degrees. ~0.0005° is roughly 55 m on the ground: far below
 * the geocoder's own error, and irrelevant to the only question this polygon answers —
 * "is this address inside the municipality?".
 */
const TOLERANCES = [0.0001, 0.0002, 0.0005];
const TARGET_POINT_COUNT = 1500;

/** Uploads are read into memory to be validated, so they need a hard ceiling. */
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

@Injectable()
export class CityBoundaryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly ibge: IbgeService,
    private readonly cityGeo: CityGeoService,
  ) {}

  /** Simplified polygon + metadata, for drawing the boundary on a map. */
  async findOne(tenantId: string) {
    const tenant = await this.loadTenant(tenantId);
    const config = readTenantConfig(tenant);

    if (!config.cityGeoJson) {
      throw new NotFoundException(
        'Esta prefeitura ainda não tem limite geográfico configurado.',
      );
    }

    return {
      geoJson: config.cityGeoJson,
      cityName: config.cityName ?? null,
      state: config.state ?? null,
      ...config.cityBoundary,
    };
  }

  /** Imports the official mesh straight from the IBGE — the recommended path. */
  async importFromIbge(tenantId: string, ibgeCode: string) {
    await this.loadTenant(tenantId);

    const [geoJson, municipality] = await Promise.all([
      this.ibge.fetchMunicipalityBoundary(ibgeCode),
      this.ibge.findMunicipality(ibgeCode),
    ]);

    const original = Buffer.from(JSON.stringify(geoJson));

    return this.applyBoundary(tenantId, geoJson, original, {
      source: 'IBGE',
      ibgeCode,
      ...(municipality
        ? { cityName: municipality.nome, state: municipality.uf ?? undefined }
        : {}),
    });
  }

  /**
   * Pre-signed PUT for a custom boundary file. Same three-step flow as the other
   * uploads: the file goes straight to S3 and only the confirm call brings it back
   * into the API, to be validated.
   */
  async requestUploadUrl(tenantId: string, filename: string) {
    await this.loadTenant(tenantId);

    if (!/\.(geojson|json)$/i.test(filename)) {
      throw new BadRequestException('O arquivo deve ser .geojson.');
    }

    const safeName = filename.replace(/[^\w.\-]/g, '_');
    const storageKey = `tenants/${tenantId}/geo/${randomUUID()}-${safeName}`;

    const uploadUrl = await this.storage.getUploadUrl(
      storageKey,
      'application/geo+json',
    );

    return { uploadUrl, storageKey };
  }

  async confirmUpload(tenantId: string, storageKey: string) {
    await this.loadTenant(tenantId);

    if (!storageKey.startsWith(`tenants/${tenantId}/geo/`)) {
      throw new BadRequestException(
        'storageKey não pertence a esta prefeitura.',
      );
    }

    const file = await this.storage.getObjectBuffer(
      storageKey,
      MAX_UPLOAD_BYTES,
    );

    let geoJson: unknown;
    try {
      geoJson = JSON.parse(file.toString('utf-8'));
    } catch {
      throw new BadRequestException('O arquivo não é um JSON válido.');
    }

    return this.applyBoundary(tenantId, geoJson, null, {
      source: 'UPLOAD',
      storageKey,
    });
  }

  async remove(tenantId: string) {
    const tenant = await this.loadTenant(tenantId);
    const config = readTenantConfig(tenant);

    if (!config.cityGeoJson) {
      throw new NotFoundException(
        'Esta prefeitura não tem limite geográfico configurado.',
      );
    }

    await this.writeConfig(tenantId, tenant.config, {
      cityGeoJson: null,
      cityBoundary: null,
    });

    this.cityGeo.invalidate(tenantId);
    await this.deleteStored(config.cityBoundary?.storageKey);

    return { ok: true };
  }

  // ---- pipeline ----

  /**
   * Single write path for both origins: validate, simplify, archive the pristine
   * file and store the light copy the geocode worker will read.
   */
  private async applyBoundary(
    tenantId: string,
    geoJson: unknown,
    original: Buffer | null,
    meta: {
      source: TenantBoundaryMeta['source'];
      ibgeCode?: string;
      storageKey?: string;
      cityName?: string;
      state?: string;
    },
  ) {
    const polygons = CityGeoService.extractPolygons(geoJson);

    if (polygons.length === 0) {
      throw new BadRequestException(
        'O arquivo não contém polígonos (Polygon ou MultiPolygon).',
      );
    }

    assertGeographicCoordinates(polygons);

    const { simplified, pointCount } = simplifyPolygons(polygons);

    // The IBGE payload is archived here; an upload is already sitting in S3.
    let storageKey = meta.storageKey;
    if (original) {
      storageKey = `tenants/${tenantId}/geo/${randomUUID()}-ibge-${meta.ibgeCode}.geojson`;
      await this.storage.putObject(
        storageKey,
        original,
        'application/geo+json',
      );
    }

    const tenant = await this.loadTenant(tenantId);
    const previousKey = readTenantConfig(tenant).cityBoundary?.storageKey;

    const updated = await this.writeConfig(tenantId, tenant.config, {
      cityGeoJson: simplified,
      cityBoundary: {
        source: meta.source,
        ibgeCode: meta.ibgeCode,
        storageKey,
        pointCount,
        updatedAt: new Date().toISOString(),
      },
      ...(meta.cityName ? { cityName: meta.cityName } : {}),
      ...(meta.state ? { state: meta.state } : {}),
    });

    // Without this the geocode worker keeps validating against the old boundary
    // until the cache expires.
    this.cityGeo.invalidate(tenantId);

    if (previousKey && previousKey !== storageKey) {
      await this.deleteStored(previousKey);
    }

    const config = readTenantConfig(updated);

    return {
      cityName: config.cityName ?? null,
      state: config.state ?? null,
      ...config.cityBoundary,
      geoJson: config.cityGeoJson,
    };
  }

  private async writeConfig(
    tenantId: string,
    current: any,
    patch: Record<string, unknown>,
  ) {
    return this.prisma.tenant.update({
      where: { id: tenantId },
      data: { config: toConfigInput(mergeTenantConfig(current, patch as any)) },
    });
  }

  private async loadTenant(tenantId: string) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true, config: true },
    });

    if (!tenant) {
      throw new NotFoundException('Tenant not found.');
    }

    return tenant;
  }

  /** Best-effort: a stale archived file must not fail the operation. */
  private async deleteStored(key?: string) {
    if (!key) {
      return;
    }

    try {
      await this.storage.deleteObject(key);
    } catch {
      // Ignored on purpose.
    }
  }
}

// ---- pure helpers ----

/**
 * Rejects projected coordinates (UTM/SIRGAS metres) posing as GeoJSON. Without this
 * the file imports cleanly and every `insideCity` silently comes back false, because
 * the polygon sits nowhere near the geocoded lat/lng.
 */
function assertGeographicCoordinates(polygons: any[]) {
  const [minX, minY, maxX, maxY] = bbox({
    type: 'FeatureCollection',
    features: polygons,
  } as any);

  const valid = minX >= -180 && maxX <= 180 && minY >= -90 && maxY <= 90;

  if (!valid) {
    throw new BadRequestException(
      'As coordenadas não são geográficas (WGS84). Converta o arquivo para EPSG:4326 antes de enviar.',
    );
  }
}

/**
 * Simplifies until the polygon is light enough to be read on every geocode job,
 * walking up the tolerance ladder. Returns the original when it is already small —
 * simplifying a coarse polygon only loses accuracy for nothing.
 */
function simplifyPolygons(polygons: any[]): {
  simplified: unknown;
  pointCount: number;
} {
  const collection = { type: 'FeatureCollection', features: polygons };
  let best = collection;
  let count = countPoints(collection);

  for (const tolerance of TOLERANCES) {
    if (count <= TARGET_POINT_COUNT) {
      break;
    }

    try {
      const candidate = simplify(structuredClone(collection) as any, {
        tolerance,
        highQuality: false,
        mutate: true,
      });
      const candidateCount = countPoints(candidate);

      // Over-simplification can collapse a ring into nothing; keep the last good one.
      if (candidateCount === 0) {
        break;
      }

      best = candidate as any;
      count = candidateCount;
    } catch {
      break;
    }
  }

  return { simplified: best, pointCount: count };
}

function countPoints(geojson: any): number {
  let total = 0;

  coordEach(geojson, () => {
    total++;
  });

  return total;
}
