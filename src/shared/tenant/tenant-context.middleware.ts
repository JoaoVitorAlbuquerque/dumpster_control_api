import { randomUUID } from 'node:crypto';

import { Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';

import { TenantContextService } from './tenant-context.service';

/**
 * Establishes a fresh request context (correlation id + empty tenant slots) for every
 * request. Tenant/user/role are populated downstream by the AuthGuard or public tenant
 * resolution. Running `next()` inside AsyncLocalStorage propagates the context to all
 * async work in the request lifecycle.
 */
@Injectable()
export class TenantContextMiddleware implements NestMiddleware {
  constructor(private readonly tenantContext: TenantContextService) {}

  use(req: Request, res: Response, next: NextFunction): void {
    const headerId = req.headers['x-correlation-id'];
    const correlationId =
      (Array.isArray(headerId) ? headerId[0] : headerId) || randomUUID();

    res.setHeader('x-correlation-id', correlationId);

    this.tenantContext.run({ correlationId }, () => next());
  }
}
