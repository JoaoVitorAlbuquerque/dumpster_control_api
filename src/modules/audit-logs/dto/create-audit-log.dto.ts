/**
 * Internal input for AuditLogsService.create — audit entries are never accepted over
 * HTTP. `tenantId` and `actorRole` are not listed on purpose: both come from the request
 * context, so a caller cannot sign a log with an authority it does not hold.
 */
export class CreateAuditLogDto {
  actorAccountId?: string;
  entityId?: string;
  action: string;
  entity: string;
  before?: any;
  after?: any;
  ip?: string;
  userAgent?: string;
  isActive?: boolean;
}
