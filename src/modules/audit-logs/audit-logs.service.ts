import { Injectable } from '@nestjs/common';
import { CreateAuditLogDto } from './dto/create-audit-log.dto';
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

  findAll() {
    return this.auditLogsRepo.findMany({});
  }
}
