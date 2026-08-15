import { Injectable } from '@nestjs/common';
import { type Prisma } from '@prisma/client';

import {
  PrismaService,
  type TenantScopedTransactionClient,
} from '../prisma.service';

@Injectable()
export class AuditLogsRepository {
  constructor(private readonly prismaService: PrismaService) {}

  /**
   * `client` lets the caller write the log inside its own transaction, so an operation
   * and its audit entry commit or fail together.
   */
  create(
    createDto: Prisma.AuditLogCreateArgs,
    client?: TenantScopedTransactionClient,
  ) {
    return (client ?? this.prismaService.client).auditLog.create(createDto);
  }

  findMany(findManyDto: Prisma.AuditLogFindManyArgs) {
    return this.prismaService.client.auditLog.findMany(findManyDto);
  }

  count(countDto: Prisma.AuditLogCountArgs) {
    return this.prismaService.client.auditLog.count(countDto);
  }
}
