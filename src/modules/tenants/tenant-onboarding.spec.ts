import { randomUUID } from 'node:crypto';

import { BadRequestException, NotFoundException } from '@nestjs/common';

import { PrismaService } from 'src/shared/database/prisma.service';
import { AccountsRepository } from 'src/shared/database/repositories/accounts.repositories';
import { CityGeoService } from 'src/shared/geo/city-geo.service';
import { IbgeService } from 'src/shared/ibge/ibge.service';
import { StorageService } from 'src/shared/storage/storage.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { CityBoundaryService } from './city-boundary.service';
import { mergeTenantConfig, readTenantConfig } from './tenant-config';
import { TenantsService } from './tenants.service';

/** Circle-ish polygon with `points` vertices, so simplification has work to do. */
function makeBoundary(
  lng: number,
  lat: number,
  radius: number,
  points: number,
) {
  const ring: number[][] = [];

  for (let i = 0; i < points; i++) {
    const angle = (2 * Math.PI * i) / points;
    ring.push([
      +(lng + radius * Math.cos(angle)).toFixed(7),
      +(lat + radius * Math.sin(angle)).toFixed(7),
    ]);
  }
  ring.push(ring[0]);

  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {},
        geometry: { type: 'Polygon', coordinates: [ring] },
      },
    ],
  };
}

// Moreira Sales, the municipality the old hardcoded city.geojson used to describe.
const CITY = { lng: -53.13, lat: -24.1 };
const OUTSIDE = { lng: -46.63, lat: -23.55 }; // São Paulo

/**
 * Onboarding of a prefeitura: city boundary (IBGE import and custom upload) and
 * branding. Runs against the database configured in .env; the IBGE API and S3 are
 * stubbed, so the suite makes no network calls.
 */
describe('Tenant onboarding (integration)', () => {
  const ctx = new TenantContextService();
  const prisma = new PrismaService(ctx);
  const accountsRepo = new AccountsRepository(prisma);
  const cityGeo = new CityGeoService(prisma);

  // Holds whatever the "uploaded" file should contain for the next confirmUpload.
  let uploadedFile = Buffer.from('{}');

  const storage = {
    putObject: jest.fn().mockResolvedValue(undefined),
    deleteObject: jest.fn().mockResolvedValue(undefined),
    getUploadUrl: jest.fn().mockResolvedValue('https://s3.example/put-geo'),
    getObjectBuffer: jest.fn().mockImplementation(() => uploadedFile),
    getPublicUploadUrl: jest
      .fn()
      .mockResolvedValue('https://s3.example/put-logo'),
    getPublicFileUrl: jest
      .fn()
      .mockImplementation((key: string) =>
        Promise.resolve(`https://cdn.example/${key}`),
      ),
    deletePublicObject: jest.fn().mockResolvedValue(undefined),
  } as unknown as StorageService;

  const ibge = {
    fetchMunicipalityBoundary: jest.fn(),
    findMunicipality: jest.fn(),
  } as unknown as IbgeService;

  const tenants = new TenantsService(prisma, accountsRepo, storage);
  const boundaries = new CityBoundaryService(prisma, storage, ibge, cityGeo);

  let tenantId: string;

  beforeAll(async () => {
    await prisma.$connect();
    const tenant = await prisma.tenant.create({
      data: { slug: `onb-${randomUUID()}`, name: 'Prefeitura de Teste' },
    });
    tenantId = tenant.id;
  });

  afterAll(async () => {
    await prisma.tenant.delete({ where: { id: tenantId } });
    await prisma.$disconnect();
  });

  beforeEach(() => jest.clearAllMocks());

  describe('city boundary', () => {
    it('imports the official mesh from the IBGE and simplifies it', async () => {
      const original = makeBoundary(CITY.lng, CITY.lat, 0.05, 2000);
      (ibge.fetchMunicipalityBoundary as jest.Mock).mockResolvedValue(original);
      (ibge.findMunicipality as jest.Mock).mockResolvedValue({
        id: '4116109',
        nome: 'Moreira Sales',
        uf: 'PR',
      });

      const result = await boundaries.importFromIbge(tenantId, '4116109');

      expect(result.source).toBe('IBGE');
      expect(result.ibgeCode).toBe('4116109');
      // Name and UF come for free with the import — no extra typing.
      expect(result.cityName).toBe('Moreira Sales');
      expect(result.state).toBe('PR');

      // The pristine mesh is archived; the stored copy is the light one.
      expect(storage.putObject).toHaveBeenCalledTimes(1);
      expect(result.pointCount).toBeLessThan(2000);

      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
      });
      expect(readTenantConfig(tenant).cityGeoJson).toBeDefined();
    });

    it('keeps the inside/outside verdict after simplifying', async () => {
      const polygons = await cityGeo.getTenantPolygons(tenantId);

      expect(cityGeo.isInsideCity(CITY.lng, CITY.lat, polygons)).toBe(true);
      expect(cityGeo.isInsideCity(OUTSIDE.lng, OUTSIDE.lat, polygons)).toBe(
        false,
      );
    });

    it('accepts a custom .geojson upload', async () => {
      uploadedFile = Buffer.from(
        JSON.stringify(makeBoundary(CITY.lng, CITY.lat, 0.02, 40)),
      );

      const { storageKey } = await boundaries.requestUploadUrl(
        tenantId,
        'limite municipal.geojson',
      );
      expect(storageKey).toMatch(new RegExp(`^tenants/${tenantId}/geo/`));
      expect(storageKey).not.toContain(' ');

      const result = await boundaries.confirmUpload(tenantId, storageKey);

      expect(result.source).toBe('UPLOAD');
      expect(result.storageKey).toBe(storageKey);
      // Replacing the boundary drops the previously archived file.
      expect(storage.deleteObject).toHaveBeenCalledTimes(1);
    });

    it('rejects a non-geojson filename and a file without polygons', async () => {
      await expect(
        boundaries.requestUploadUrl(tenantId, 'limite.pdf'),
      ).rejects.toBeInstanceOf(BadRequestException);

      const { storageKey } = await boundaries.requestUploadUrl(
        tenantId,
        'vazio.geojson',
      );

      uploadedFile = Buffer.from('nao é json');
      await expect(
        boundaries.confirmUpload(tenantId, storageKey),
      ).rejects.toBeInstanceOf(BadRequestException);

      uploadedFile = Buffer.from(
        JSON.stringify({ type: 'FeatureCollection', features: [] }),
      );
      await expect(
        boundaries.confirmUpload(tenantId, storageKey),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects projected coordinates posing as GeoJSON', async () => {
      // UTM metres. Without the check this imports fine and every insideCity
      // silently comes back false.
      uploadedFile = Buffer.from(
        JSON.stringify(makeBoundary(283_000, 7_333_000, 500, 20)),
      );

      const { storageKey } = await boundaries.requestUploadUrl(
        tenantId,
        'utm.geojson',
      );

      await expect(
        boundaries.confirmUpload(tenantId, storageKey),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuses a storageKey from another tenant', async () => {
      await expect(
        boundaries.confirmUpload(
          tenantId,
          `tenants/${randomUUID()}/geo/roubado.geojson`,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('removes the boundary and stops evaluating insideCity', async () => {
      await boundaries.remove(tenantId);

      const polygons = await cityGeo.getTenantPolygons(tenantId);
      expect(polygons).toEqual([]);

      // Not `false`: without a boundary the question was never answered. The old
      // fallback to a bundled city.geojson made this lie.
      expect(cityGeo.isInsideCity(CITY.lng, CITY.lat, polygons)).toBeNull();

      await expect(boundaries.findOne(tenantId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('branding', () => {
    it('uploads the logo, exposes the CDN url and replaces the previous file', async () => {
      const { uploadUrl, storageKey } = await tenants.requestLogoUploadUrl(
        tenantId,
        { filename: 'brasão oficial.png', contentType: 'image/png' },
      );

      expect(uploadUrl).toBe('https://s3.example/put-logo');
      expect(storageKey).toMatch(new RegExp(`^tenants/${tenantId}/branding/`));
      expect(storageKey).not.toContain(' ');

      const saved = await tenants.confirmLogo(tenantId, {
        storageKey,
        contentType: 'image/png',
      });
      expect(saved.logoUrl).toBe(`https://cdn.example/${storageKey}`);

      const second = await tenants.requestLogoUploadUrl(tenantId, {
        filename: 'nova.svg',
        contentType: 'image/svg+xml',
      });
      await tenants.confirmLogo(tenantId, {
        storageKey: second.storageKey,
        contentType: 'image/svg+xml',
      });

      expect(storage.deletePublicObject).toHaveBeenCalledWith(storageKey);
    });

    it('rejects a non-image logo', async () => {
      await expect(
        tenants.requestLogoUploadUrl(tenantId, {
          filename: 'contrato.pdf',
          contentType: 'application/pdf',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('serves the citizen portal profile and nothing else', async () => {
      await tenants.update(tenantId, {
        displayName: 'Prefeitura Municipal',
        primaryColor: '#0F62FE',
      });

      const profile = await tenants.findPublicProfile(tenantId);

      expect(profile).toMatchObject({
        name: 'Prefeitura de Teste',
        displayName: 'Prefeitura Municipal',
        primaryColor: '#0F62FE',
      });
      expect(profile.logoUrl).toContain('https://cdn.example/');
      // Public route: no CNPJ, no raw config, no storage keys.
      expect(profile).not.toHaveProperty('cnpj');
      expect(profile).not.toHaveProperty('config');
      expect(JSON.stringify(profile)).not.toContain('logoKey');
    });

    it('removes the logo', async () => {
      const updated = await tenants.removeLogo(tenantId);

      expect(updated.logoUrl).toBeUndefined();
      await expect(tenants.removeLogo(tenantId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('config merging', () => {
    it('does not wipe the boundary on a partial PATCH', async () => {
      (ibge.fetchMunicipalityBoundary as jest.Mock).mockResolvedValue(
        makeBoundary(CITY.lng, CITY.lat, 0.03, 60),
      );
      (ibge.findMunicipality as jest.Mock).mockResolvedValue(null);
      await boundaries.importFromIbge(tenantId, '4116109');

      // The bug this guards: `update` used to assign `config` wholesale.
      await tenants.update(tenantId, { name: 'Prefeitura Renomeada' });

      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
      });
      const config = readTenantConfig(tenant);

      expect(tenant.name).toBe('Prefeitura Renomeada');
      expect(config.cityGeoJson).toBeDefined();
      expect(config.cityBoundary?.source).toBe('IBGE');
      expect(config.branding?.primaryColor).toBe('#0F62FE');
    });

    it('merges nested sections and deletes on null', () => {
      const current = {
        cityName: 'Moreira Sales',
        branding: { primaryColor: '#000000', logoKey: 'k' },
      };

      expect(
        mergeTenantConfig(current as any, {
          branding: { primaryColor: '#FFFFFF' },
        }),
      ).toEqual({
        cityName: 'Moreira Sales',
        // logoKey survives: the section merges instead of being replaced.
        branding: { primaryColor: '#FFFFFF', logoKey: 'k' },
      });

      expect(
        mergeTenantConfig(current as any, { branding: null } as any),
      ).toEqual({ cityName: 'Moreira Sales' });
    });
  });
});
