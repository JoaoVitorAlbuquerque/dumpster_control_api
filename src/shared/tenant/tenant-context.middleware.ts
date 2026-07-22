import { Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';

import { TenantContextService } from './tenant-context.service';

/**
 * Establishes a fresh tenant store for every request. The store starts empty and is
 * populated downstream by the AuthGuard (from the JWT) or by tenant resolution for
 * public routes. Running `next()` inside AsyncLocalStorage propagates the context to
 * all async work in the request lifecycle.
 */
@Injectable()
export class TenantContextMiddleware implements NestMiddleware {
  constructor(private readonly tenantContext: TenantContextService) {}

  use(_req: Request, _res: Response, next: NextFunction): void {
    this.tenantContext.run({}, () => next());
  }
}
