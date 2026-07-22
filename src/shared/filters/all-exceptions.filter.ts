import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { Request, Response } from 'express';

import { AppLogger } from 'src/shared/observability/app-logger.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';

/**
 * Catches every unhandled exception and returns a consistent JSON envelope carrying the
 * correlationId. 5xx errors are logged with their stack; 4xx are returned as-is.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(
    private readonly logger: AppLogger,
    private readonly tenantContext: TenantContextService,
  ) {}

  catch(exception: unknown, host: ArgumentsHost) {
    const httpCtx = host.switchToHttp();
    const response = httpCtx.getResponse<Response>();
    const request = httpCtx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: unknown = 'Internal server error';
    let error = 'InternalServerError';

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();

      if (typeof body === 'string') {
        message = body;
      } else {
        message = (body as any).message ?? message;
        error = (body as any).error ?? exception.name;
      }
    }

    const correlationId = this.tenantContext.correlationId;

    if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.error('unhandled_exception', {
        status,
        method: request.method,
        path: request.originalUrl,
        errorMessage: (exception as any)?.message,
        stack: (exception as any)?.stack,
      });
    }

    // A streamed response (e.g. PDF/Excel) may already be committed.
    if (response.headersSent) {
      return;
    }

    response.status(status).json({
      statusCode: status,
      error,
      message,
      correlationId,
      timestamp: new Date().toISOString(),
      path: request.originalUrl,
    });
  }
}
