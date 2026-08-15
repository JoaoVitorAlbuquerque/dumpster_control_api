import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

import { TenantContextService } from '../tenant/tenant-context.service';
import { createTenantScopeExtension } from './prisma-tenant-scope.extension';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit {
  private extendedClient?: ReturnType<PrismaService['buildExtendedClient']>;

  constructor(private readonly tenantContext: TenantContextService) {
    super();
  }

  async onModuleInit() {
    await this.$connect();
  }

  private buildExtendedClient() {
    return this.$extends(createTenantScopeExtension(this.tenantContext));
  }

  /**
   * Tenant-scoped client used by all repositories. Reads/writes to tenant-scoped
   * models are automatically filtered by the current request's tenant.
   */
  get client(): ReturnType<PrismaService['buildExtendedClient']> {
    if (!this.extendedClient) {
      this.extendedClient = this.buildExtendedClient();
    }

    return this.extendedClient;
  }
}

/** The tenant-scoped client returned by `PrismaService.client`. */
export type TenantScopedClient = PrismaService['client'];

/**
 * Client handed to a `$transaction` callback: the same tenant-scoped models, minus the
 * connection/transaction controls Prisma denies inside one. Services that must join an
 * ongoing transaction take this instead of PrismaService.
 */
export type TenantScopedTransactionClient = Omit<
  TenantScopedClient,
  '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'
>;
