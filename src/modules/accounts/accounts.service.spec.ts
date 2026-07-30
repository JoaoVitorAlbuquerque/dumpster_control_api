import { ForbiddenException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Role } from '@prisma/client';

import { MailQueue } from 'src/queues/mail.queue';
import { PrismaService } from 'src/shared/database/prisma.service';
import { AccountsRepository } from 'src/shared/database/repositories/accounts.repositories';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AccountsService } from './accounts.service';
import { AccountOptionContext } from './dto/list-accounts.dto';

jest.mock('ioredis', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    set: jest.fn(),
    get: jest.fn(),
    del: jest.fn(),
  })),
}));

describe('AccountsService', () => {
  const findMany = jest.fn();
  const count = jest.fn();
  const prisma = {
    client: { account: { findMany, count } },
  } as unknown as PrismaService;
  const context = {
    tenantId: 'tenant-1',
    role: Role.ADMIN,
  } as TenantContextService;
  const service = new AccountsService(
    {} as AccountsRepository,
    {} as AuditLogsService,
    prisma,
    context,
    {} as JwtService,
    {} as MailQueue,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    Object.assign(context, { tenantId: 'tenant-1', role: Role.ADMIN });
  });

  it('returns only safe administrative account fields', async () => {
    findMany.mockResolvedValue([
      {
        id: 'account-1',
        name: 'Operador',
        email: 'op@example.com',
        role: Role.OPERATOR,
        isActive: true,
        passwordInitializedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    count.mockResolvedValue(1);

    const result = await service.findAll({ page: 1, limit: 10 });

    expect(result.totalCount).toBe(1);
    expect(result.data[0]).toMatchObject({
      id: 'account-1',
      invitationPending: true,
    });
    expect(result.data[0]).not.toHaveProperty('password');
    expect(result.data[0]).not.toHaveProperty('cpf');
    expect(result.data[0]).not.toHaveProperty('passwordInitializedAt');
  });

  it('limits service-order options to active operators', async () => {
    findMany.mockResolvedValue([]);

    await service.getOptions(AccountOptionContext.SERVICE_ORDER_ASSIGNEE);

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          isActive: true,
          role: { in: [Role.OPERATOR] },
        },
      }),
    );
  });

  it('explicitly blocks SUPER_ADMIN despite the global guard bypass', async () => {
    Object.assign(context, { role: Role.SUPER_ADMIN });

    await expect(
      service.findAll({ page: 1, limit: 10 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.getOptions(AccountOptionContext.ASSET_RESPONSIBLE),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
