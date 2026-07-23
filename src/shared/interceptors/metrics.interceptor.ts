import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';

import { MetricsService } from 'src/shared/observability/metrics.service';

/**
 * Records HTTP latency/throughput into Prometheus. Uses the matched route template
 * (e.g. `/service-orders/:id`) rather than the raw URL to keep label cardinality low.
 */
@Injectable()
export class MetricsInterceptor implements NestInterceptor {
  constructor(private readonly metrics: MetricsService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const request = context.switchToHttp().getRequest<Request>();
    const startedAt = process.hrtime.bigint();

    const record = () => {
      const response = context.switchToHttp().getResponse<Response>();
      const route =
        request.route?.path ?? request.originalUrl?.split('?')[0] ?? 'unknown';
      const seconds = Number(process.hrtime.bigint() - startedAt) / 1e9;

      this.metrics.recordHttp(
        request.method,
        route,
        response.statusCode,
        seconds,
      );
    };

    return next.handle().pipe(tap({ next: record, error: record }));
  }
}
