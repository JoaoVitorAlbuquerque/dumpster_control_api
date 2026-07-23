import { randomUUID } from 'node:crypto';

import { TenantContextService } from '../tenant/tenant-context.service';
import { PrismaService } from './prisma.service';

/**
 * Integration test that proves the Prisma tenant-scope extension isolates data
 * between tenants. Runs against the database configured in .env.
 */
describe('Tenant isolation (integration)', () => {
  const ctx = new TenantContextService();
  const prisma = new PrismaService(ctx);

  let tenantA: string;
  let tenantB: string;

  // The await must happen inside the ALS context, so the callback is awaited here.
  const run = <T>(tenantId: string, cb: () => Promise<T>): Promise<T> =>
    ctx.run({ tenantId }, async () => await cb());

  const makeReq = (tenantId: string | undefined, tag: string): any => ({
    ...(tenantId ? { tenantId } : {}),
    protocol: `REQ-${randomUUID().slice(0, 12)}`,
    cpf: '00000000000',
    address: `Rua ${tag}`,
    name: `Name ${tag}`,
    contact: '99999999',
    activity: 'CLEANING',
    description: 'desc',
  });

  beforeAll(async () => {
    await prisma.$connect();

    const a = await prisma.tenant.create({
      data: { slug: `test-a-${randomUUID()}`, name: 'Tenant A' },
    });
    const b = await prisma.tenant.create({
      data: { slug: `test-b-${randomUUID()}`, name: 'Tenant B' },
    });

    tenantA = a.id;
    tenantB = b.id;
  });

  afterAll(async () => {
    // Cascade removes accounts/requests/audit logs created during the test.
    await prisma.tenant.deleteMany({
      where: { id: { in: [tenantA, tenantB] } },
    });
    await prisma.$disconnect();
  });

  it('scopes findMany to the current tenant', async () => {
    const reqB = await run(tenantB, () =>
      prisma.client.request.create({ data: makeReq(tenantB, 'B') }),
    );
    await run(tenantA, () =>
      prisma.client.request.create({ data: makeReq(tenantA, 'A') }),
    );

    const aList = await run(tenantA, () =>
      prisma.client.request.findMany({}),
    );

    expect(aList.length).toBeGreaterThanOrEqual(1);
    expect(aList.every((r) => r.tenantId === tenantA)).toBe(true);
    expect(aList.find((r) => r.id === reqB.id)).toBeUndefined();
  });

  it('injects the tenantId on create even when it is omitted', async () => {
    const created = await run(tenantA, () =>
      prisma.client.request.create({ data: makeReq(undefined, 'auto') }),
    );

    expect(created.tenantId).toBe(tenantA);
  });

  it('cannot read another tenant row by id', async () => {
    const reqB = await run(tenantB, () =>
      prisma.client.request.create({ data: makeReq(tenantB, 'B2') }),
    );

    const found = await run(tenantA, () =>
      prisma.client.request.findUnique({ where: { id: reqB.id } }),
    );

    expect(found).toBeNull();
  });

  it('cannot update or delete another tenant row', async () => {
    const reqB = await run(tenantB, () =>
      prisma.client.request.create({ data: makeReq(tenantB, 'B3') }),
    );

    const updated = await run(tenantA, () =>
      prisma.client.request.updateMany({
        where: { id: reqB.id },
        data: { description: 'hacked' },
      }),
    );
    expect(updated.count).toBe(0);

    const deleted = await run(tenantA, () =>
      prisma.client.request.deleteMany({ where: { id: reqB.id } }),
    );
    expect(deleted.count).toBe(0);

    const stillThere = await run(tenantB, () =>
      prisma.client.request.findUnique({ where: { id: reqB.id } }),
    );
    expect(stillThere).not.toBeNull();
    expect(stillThere?.description).toBe('desc');
  });

  it('fails closed when a scoped model is queried with no tenant context', async () => {
    await expect(prisma.client.request.findMany({})).rejects.toThrow();
  });

  it('scopes assets (extension applies to newly added models)', async () => {
    const assetB = await run(tenantB, () =>
      prisma.client.asset.create({
        data: {
          tenantId: tenantB,
          kind: 'EQUIPMENT',
          code: `A-${randomUUID().slice(0, 8)}`,
          name: 'Asset B',
        },
      }),
    );
    await run(tenantA, () =>
      prisma.client.asset.create({
        data: {
          tenantId: tenantA,
          kind: 'EQUIPMENT',
          code: `A-${randomUUID().slice(0, 8)}`,
          name: 'Asset A',
        },
      }),
    );

    const aList = await run(tenantA, () => prisma.client.asset.findMany({}));
    expect(aList.every((a) => a.tenantId === tenantA)).toBe(true);
    expect(aList.find((a) => a.id === assetB.id)).toBeUndefined();

    const crossRead = await run(tenantA, () =>
      prisma.client.asset.findUnique({ where: { id: assetB.id } }),
    );
    expect(crossRead).toBeNull();
  });
});
