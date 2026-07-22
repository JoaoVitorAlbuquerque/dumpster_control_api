import { AsyncLocalStorage } from 'node:async_hooks';

import { Injectable } from '@nestjs/common';
import { Role } from '@prisma/client';

export interface TenantStore {
  tenantId?: string;
  userId?: string;
  role?: Role;
  /** Per-request trace id, propagated to logs and responses. */
  correlationId?: string;
  /** When true, Prisma tenant scoping is skipped (platform/super-admin operations). */
  bypassTenantScope?: boolean;
}

/**
 * Request-scoped tenant context backed by AsyncLocalStorage. A single store object
 * is created per request by TenantContextMiddleware and later populated by the
 * AuthGuard (protected routes) or tenant resolution (public routes). The Prisma
 * client extension reads `tenantId` from here to isolate every query.
 */
@Injectable()
export class TenantContextService {
  private readonly als = new AsyncLocalStorage<TenantStore>();

  run<T>(store: TenantStore, callback: () => T): T {
    return this.als.run(store, callback);
  }

  getStore(): TenantStore | undefined {
    return this.als.getStore();
  }

  get tenantId(): string | undefined {
    return this.als.getStore()?.tenantId;
  }

  get userId(): string | undefined {
    return this.als.getStore()?.userId;
  }

  get role(): Role | undefined {
    return this.als.getStore()?.role;
  }

  get correlationId(): string | undefined {
    return this.als.getStore()?.correlationId;
  }

  get isSuperAdmin(): boolean {
    return this.als.getStore()?.role === Role.SUPER_ADMIN;
  }

  /** Whether the current context should bypass automatic tenant scoping. */
  get shouldBypassScope(): boolean {
    const store = this.als.getStore();
    return !!store?.bypassTenantScope || store?.role === Role.SUPER_ADMIN;
  }

  set(patch: Partial<TenantStore>): void {
    const store = this.als.getStore();

    if (store) {
      Object.assign(store, patch);
    }
  }
}
