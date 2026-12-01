import { InternalServerErrorException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { TenantContextService } from '../tenant/tenant-context.service';

/** Models that carry a tenant_id and must never leak across tenants. */
const SCOPED_MODELS = new Set([
  'Account',
  'Request',
  'RefreshToken',
  'AuditLog',
  'Report',
  'Asset',
  'AssetCategory',
  'AssetVehicle',
  'AssetMachine',
  'AssetDumpster',
  'AssetEvent',
  'AssetAttachment',
  'AssetMaintenance',
  'AssetFueling',
  'AssetExpense',
  'MaintenancePlan',
  'ServiceWorkflow',
  'WorkflowState',
  'WorkflowTransition',
  'Service',
  'ServiceOrder',
  'ServiceOrderEvent',
  'ServiceOrderDivergence',
]);

/** Operations whose `where` clause is filtered by tenant. */
const WHERE_OPERATIONS = new Set([
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'findUnique',
  'findUniqueOrThrow',
  'count',
  'aggregate',
  'groupBy',
  'updateMany',
  'deleteMany',
  'update',
  'delete',
]);

/**
 * Prisma client extension that forces tenant isolation. For every operation on a
 * tenant-scoped model it injects the current tenantId into the `where` (reads/updates/
 * deletes) or `data` (creates), reading the tenant from the request-scoped
 * TenantContextService. SUPER_ADMIN / explicit-bypass contexts are not scoped.
 *
 * Note: raw queries ($queryRaw/$executeRaw) are NOT intercepted here and must scope
 * tenant manually.
 */
export function createTenantScopeExtension(
  tenantContext: TenantContextService,
) {
  return Prisma.defineExtension({
    name: 'tenant-scope',
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          if (!SCOPED_MODELS.has(model) || tenantContext.shouldBypassScope) {
            return query(args);
          }

          const tenantId = tenantContext.tenantId;

          if (!tenantId) {
            throw new InternalServerErrorException(
              `Tenant context is required to access "${model}".`,
            );
          }

          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const scoped: any = args ?? {};

          if (operation === 'create') {
            scoped.data = { ...scoped.data, tenantId };
          } else if (
            operation === 'createMany' ||
            operation === 'createManyAndReturn'
          ) {
            scoped.data = Array.isArray(scoped.data)
              ? scoped.data.map((row: unknown) => ({
                  ...(row as object),
                  tenantId,
                }))
              : { ...scoped.data, tenantId };
          } else if (operation === 'upsert') {
            scoped.where = { ...scoped.where, tenantId };
            scoped.create = { ...scoped.create, tenantId };
          } else if (WHERE_OPERATIONS.has(operation)) {
            scoped.where = { ...scoped.where, tenantId };
          }

          return query(scoped);
        },
      },
    },
  });
}
