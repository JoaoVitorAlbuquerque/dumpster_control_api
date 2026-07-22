import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { AccountsRepository } from './repositories/accounts.repositories';
import { RequestsRepository } from './repositories/requests.repositories';
import { AuditLogsRepository } from './repositories/audit-logs.repositories';
import { TenantContextService } from '../tenant/tenant-context.service';

@Global()
@Module({
  providers: [
    TenantContextService,
    PrismaService,
    AccountsRepository,
    RequestsRepository,
    AuditLogsRepository,
  ],
  exports: [
    TenantContextService,
    PrismaService,
    AccountsRepository,
    RequestsRepository,
    AuditLogsRepository,
  ],
})
export class DatabaseModule {}
