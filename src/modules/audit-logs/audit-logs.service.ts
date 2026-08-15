import { Injectable } from '@nestjs/common';
import { type Prisma } from '@prisma/client';

import { CreateAuditLogDto } from './dto/create-audit-log.dto';
import { ListAuditLogsDto } from './dto/list-audit-logs.dto';
import { AuditLogsRepository } from 'src/shared/database/repositories/audit-logs.repositories';
import { type TenantScopedTransactionClient } from 'src/shared/database/prisma.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';

@Injectable()
export class AuditLogsService {
  constructor(
    private readonly auditLogsRepo: AuditLogsRepository,
    private readonly tenantContext: TenantContextService,
  ) {}

  /**
   * Pass `client` to write the log inside the caller's transaction — an operation that
   * cannot be audited should not commit.
   *
   * `actorRole` is filled from the request context rather than by each call site: "who
   * did it" is worth little without "with what authority", and a field every caller has
   * to remember is a field that ends up null.
   */
  create(
    createAuditLogDto: CreateAuditLogDto,
    client?: TenantScopedTransactionClient,
  ) {
    return this.auditLogsRepo.create(
      {
        data: {
          ...createAuditLogDto,
          tenantId: this.tenantContext.tenantId,
          actorRole: this.tenantContext.role ?? null,
        },
      },
      client,
    );
  }

  async findAll(query: ListAuditLogsDto) {
    const where: Prisma.AuditLogWhereInput = {
      ...(query.entity ? { entity: query.entity } : {}),
      ...(query.entityId ? { entityId: query.entityId } : {}),
      ...(query.action ? { action: query.action } : {}),
      ...(query.actorAccountId ? { actorAccountId: query.actorAccountId } : {}),
      ...(query.startDate || query.endDate
        ? {
            createdAt: {
              ...(query.startDate ? { gte: new Date(query.startDate) } : {}),
              // Exclusive, so "até 01/02" does not depend on the time of day.
              ...(query.endDate ? { lt: new Date(query.endDate) } : {}),
            },
          }
        : {}),
    };

    const [data, totalCount] = await Promise.all([
      this.auditLogsRepo.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.auditLogsRepo.count({ where }),
    ]);

    return { data, totalCount };
  }
}
