import { Injectable } from '@nestjs/common';
import { CreateAuditLogDto } from './dto/create-audit-log.dto';
import { AuditLogsRepository } from 'src/shared/database/repositories/audit-logs.repositories';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';

@Injectable()
export class AuditLogsService {
  constructor(
    private readonly auditLogsRepo: AuditLogsRepository,
    private readonly tenantContext: TenantContextService,
  ) {}

  create(createAuditLogDto: CreateAuditLogDto) {
    return this.auditLogsRepo.create({
      data: {
        tenantId: this.tenantContext.tenantId,
        ...createAuditLogDto,
      },
    });
  }

  findAll() {
    return this.auditLogsRepo.findMany({});
  }

  remove(auditLogId: string) {
    return this.auditLogsRepo.delete({
      where: { id: auditLogId },
    });
  }
}
