import { randomUUID } from 'node:crypto';

import { JwtService } from '@nestjs/jwt';
import { Role } from '@prisma/client';

import { MailQueue } from 'src/queues/mail.queue';
import { PrismaService } from 'src/shared/database/prisma.service';
import { AccountsRepository } from 'src/shared/database/repositories/accounts.repositories';
import { AuditLogsRepository } from 'src/shared/database/repositories/audit-logs.repositories';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AccountsService } from './accounts.service';

jest.mock('ioredis', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    set: jest.fn().mockResolvedValue('OK'),
    get: jest.fn(),
    del: jest.fn(),
  })),
}));

/**
 * Account management writes an audit entry in the same transaction as the account
 * itself. Runs against the database configured in .env; Redis and the mail queue are
 * stubbed.
 */
describe('Accounts auditing (integration)', () => {
  const ctx = new TenantContextService();
  const prisma = new PrismaService(ctx);

  const auditLogsService = new AuditLogsService(
    new AuditLogsRepository(prisma),
    ctx,
  );
  const sendAccountInviteEmail = jest.fn().mockResolvedValue(undefined);

  const service = new AccountsService(
    new AccountsRepository(prisma),
    auditLogsService,
    prisma,
    ctx,
    {
      signAsync: jest.fn().mockResolvedValue('invite-token'),
    } as unknown as JwtService,
    { sendAccountInviteEmail } as unknown as MailQueue,
  );

  let tenantId: string;
  let adminId: string;

  // The await must happen inside the ALS context, so the callback is awaited here.
  const asAdmin = <T>(cb: () => Promise<T>): Promise<T> =>
    ctx.run({ tenantId, userId: adminId, role: Role.ADMIN }, async () => cb());

  const newAccount = () => ({
    name: 'Operador Teste',
    cpf: randomUUID().replace(/\D/g, '').slice(0, 11),
    email: `op-${randomUUID()}@example.com`,
    role: Role.OPERATOR,
  });

  beforeAll(async () => {
    await prisma.$connect();

    const tenant = await prisma.tenant.create({
      data: { slug: `audit-${randomUUID()}`, name: 'Prefeitura de Teste' },
    });
    tenantId = tenant.id;

    const admin = await prisma.account.create({
      data: {
        tenantId,
        name: 'Admin',
        cpf: randomUUID().replace(/\D/g, '').slice(0, 11),
        email: `admin-${randomUUID()}@example.com`,
        password: 'x',
        role: Role.ADMIN,
      },
    });
    adminId = admin.id;
  });

  afterAll(async () => {
    // Cascade removes the accounts and audit logs created here.
    await prisma.tenant.delete({ where: { id: tenantId } });
    await prisma.$disconnect();
  });

  beforeEach(() => jest.clearAllMocks());

  it('audits an account creation and sends the invite', async () => {
    // `entity_id` used to carry a foreign key to `requests`, so auditing anything else
    // failed after the account had already been committed: user created, no email, 500.
    const created = await asAdmin(() => service.create(adminId, newAccount()));

    const logs = await asAdmin(() =>
      prisma.client.auditLog.findMany({
        where: { entity: 'Account', entityId: created.id },
      }),
    );

    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      tenantId,
      action: 'CREATE',
      actorAccountId: adminId,
      // Taken from the request context, not from the caller.
      actorRole: Role.ADMIN,
    });
    expect(sendAccountInviteEmail).toHaveBeenCalledTimes(1);
  });

  it('creates no account when the audit entry cannot be written', async () => {
    const dto = newAccount();
    jest
      .spyOn(auditLogsService, 'create')
      .mockRejectedValueOnce(new Error('audit unavailable'));

    await expect(asAdmin(() => service.create(adminId, dto))).rejects.toThrow(
      'audit unavailable',
    );

    // The whole operation rolled back, so retrying is not blocked by a half-created row.
    const orphan = await asAdmin(() =>
      prisma.client.account.findFirst({ where: { email: dto.email } }),
    );
    expect(orphan).toBeNull();
    expect(sendAccountInviteEmail).not.toHaveBeenCalled();
  });

  describe('listing', () => {
    it('pages newest-first and filters by entity and actor', async () => {
      const created = await asAdmin(() =>
        service.create(adminId, newAccount()),
      );
      await asAdmin(() =>
        service.update(adminId, created.id, { name: 'Novo' }),
      );

      const firstPage = await asAdmin(() =>
        auditLogsService.findAll({ entity: 'Account', page: 1, limit: 1 }),
      );

      // Two entries exist for this account alone, but only one comes back.
      expect(firstPage.data).toHaveLength(1);
      expect(firstPage.totalCount).toBeGreaterThanOrEqual(2);
      expect(firstPage.data[0].action).toBe('UPDATE');

      const secondPage = await asAdmin(() =>
        auditLogsService.findAll({ entity: 'Account', page: 2, limit: 1 }),
      );
      expect(secondPage.data[0].id).not.toBe(firstPage.data[0].id);

      const byEntity = await asAdmin(() =>
        auditLogsService.findAll({
          entity: 'Account',
          entityId: created.id,
          actorAccountId: adminId,
          page: 1,
          limit: 20,
        }),
      );
      expect(byEntity.totalCount).toBe(2);
    });

    it('excludes the upper bound of the period', async () => {
      const created = await asAdmin(() =>
        service.create(adminId, newAccount()),
      );

      const today = new Date();
      const tomorrow = new Date(today.getTime() + 86_400_000);

      const inRange = await asAdmin(() =>
        auditLogsService.findAll({
          entityId: created.id,
          startDate: today.toISOString().slice(0, 10),
          endDate: tomorrow.toISOString().slice(0, 10),
          page: 1,
          limit: 20,
        }),
      );
      expect(inRange.totalCount).toBe(1);

      // endDate is exclusive, so a window ending today must not include today.
      const excluded = await asAdmin(() =>
        auditLogsService.findAll({
          entityId: created.id,
          endDate: today.toISOString().slice(0, 10),
          page: 1,
          limit: 20,
        }),
      );
      expect(excluded.totalCount).toBe(0);
    });
  });

  it('audits an update with both sides of the change', async () => {
    const created = await asAdmin(() => service.create(adminId, newAccount()));

    await asAdmin(() =>
      service.update(adminId, created.id, { role: Role.USER }),
    );

    const log = await asAdmin(() =>
      prisma.client.auditLog.findFirst({
        where: { entity: 'Account', entityId: created.id, action: 'UPDATE' },
      }),
    );

    expect(log.before).toMatchObject({ role: Role.OPERATOR });
    expect(log.after).toMatchObject({ role: Role.USER });
  });
});
