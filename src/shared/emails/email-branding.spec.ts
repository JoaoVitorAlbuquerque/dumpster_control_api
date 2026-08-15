import { randomUUID } from 'node:crypto';

import { PrismaService } from 'src/shared/database/prisma.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { env } from 'src/shared/config/env';
import { StorageService } from 'src/shared/storage/storage.service';
import { buildServiceOrderEmail } from './build-service-order-email';
import { EmailBrandingService } from './email-branding.service';

/**
 * Per-tenant branding in transactional emails. Runs against the database configured
 * in .env; S3 is stubbed.
 */
describe('Email branding (integration)', () => {
  const ctx = new TenantContextService();
  const prisma = new PrismaService(ctx);

  const storage = {
    getPublicFileUrl: jest
      .fn()
      .mockImplementation((key: string) =>
        Promise.resolve(`https://cdn.example/${key}`),
      ),
  } as unknown as StorageService;

  const branding = new EmailBrandingService(prisma, storage);

  let tenantId: string;

  beforeAll(async () => {
    await prisma.$connect();
    const tenant = await prisma.tenant.create({
      data: { slug: `brand-${randomUUID()}`, name: 'Prefeitura de Teste' },
    });
    tenantId = tenant.id;
  });

  afterAll(async () => {
    await prisma.tenant.delete({ where: { id: tenantId } });
    await prisma.$disconnect();
  });

  const originalLogoUrl = env.logoUrl;

  beforeEach(() => {
    jest.restoreAllMocks();
    // restoreAllMocks only undoes spies; the hand-made storage stub keeps its call
    // history, which a "was it called?" assertion would read from a previous test.
    jest.clearAllMocks();
    // The CDN is what makes a tenant logo usable in an email.
    jest.spyOn(env, 'isCdnConfigured', 'get').mockReturnValue(true);
    env.logoUrl = 'https://default.example/logo.png';
  });

  afterAll(() => {
    env.logoUrl = originalLogoUrl;
  });

  const setBranding = (config: Record<string, unknown> | null) =>
    prisma.tenant.update({
      where: { id: tenantId },
      data: { config: config as any },
    });

  it('uses the tenant logo and display name', async () => {
    await setBranding({
      branding: {
        logoKey: `tenants/${tenantId}/branding/brasao.png`,
        displayName: 'Prefeitura Municipal de Teste',
      },
    });

    const resolved = await branding.resolve(tenantId);

    expect(resolved.logoUrl).toBe(
      `https://cdn.example/tenants/${tenantId}/branding/brasao.png`,
    );
    expect(resolved.orgName).toBe('Prefeitura Municipal de Teste');
  });

  it('falls back to the tenant name when there is no displayName', async () => {
    await setBranding({
      branding: { logoKey: `tenants/${tenantId}/branding/brasao.png` },
    });

    expect((await branding.resolve(tenantId)).orgName).toBe(
      'Prefeitura de Teste',
    );
  });

  it('falls back to the env logo when the tenant has none', async () => {
    await setBranding(null);

    expect((await branding.resolve(tenantId)).logoUrl).toBe(
      'https://default.example/logo.png',
    );
  });

  it('ignores the tenant logo when no CDN is configured', async () => {
    // Without a CDN the URL would be a pre-signed GET that expires in minutes —
    // useless in an email opened next week, so the stable default wins.
    jest.spyOn(env, 'isCdnConfigured', 'get').mockReturnValue(false);
    await setBranding({
      branding: { logoKey: `tenants/${tenantId}/branding/brasao.png` },
    });

    expect((await branding.resolve(tenantId)).logoUrl).toBe(
      'https://default.example/logo.png',
    );
    expect(storage.getPublicFileUrl).not.toHaveBeenCalled();
  });

  it('never fails the email because of branding', async () => {
    (storage.getPublicFileUrl as jest.Mock).mockRejectedValueOnce(
      new Error('S3 down'),
    );
    await setBranding({
      branding: { logoKey: `tenants/${tenantId}/branding/brasao.png` },
    });

    await expect(branding.resolve(tenantId)).resolves.toMatchObject({
      logoUrl: 'https://default.example/logo.png',
    });

    // An unknown tenant resolves to the defaults instead of throwing.
    await expect(branding.resolve(randomUUID())).resolves.toMatchObject({
      orgName: 'Prefeitura Municipal',
    });
  });

  describe('template', () => {
    it('renders the logo and signs with the org name', () => {
      const html = buildServiceOrderEmail({
        variant: 'CREATED',
        name: 'Fulano',
        protocol: 'OS7K2P1Q',
        serviceName: 'Coleta',
        statusUrl: 'https://portal.example/consult-protocol',
        logoUrl: 'https://cdn.example/brasao.png',
        orgName: 'Prefeitura de Teste',
      });

      expect(html).toContain('src="https://cdn.example/brasao.png"');
      expect(html).toContain('Prefeitura de Teste • Sistema');
      // The template must not reach for configuration on its own.
      expect(html).not.toContain('undefined');
    });

    it('drops the image block when there is no logo', () => {
      const html = buildServiceOrderEmail({
        variant: 'COMPLETED',
        name: 'Fulano',
        protocol: 'OS7K2P1Q',
        serviceName: 'Coleta',
        statusUrl: 'https://portal.example/consult-protocol',
        logoUrl: null,
      });

      // An <img> with an empty src shows a broken-image icon in most clients.
      expect(html).not.toContain('<img');
      expect(html).toContain('Prefeitura Municipal • Sistema');
    });

    it('escapes markup coming from the tenant name', () => {
      const html = buildServiceOrderEmail({
        variant: 'CREATED',
        name: 'Fulano',
        protocol: 'OS7K2P1Q',
        serviceName: 'Coleta',
        statusUrl: 'https://portal.example/consult-protocol',
        orgName: '<script>alert(1)</script>',
      });

      expect(html).not.toContain('<script>');
      expect(html).toContain('&lt;script&gt;');
    });
  });
});
