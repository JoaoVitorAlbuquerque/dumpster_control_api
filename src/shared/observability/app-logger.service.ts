import { Injectable, LoggerService } from '@nestjs/common';

import { env } from 'src/shared/config/env';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';

type LogLevel = 'info' | 'warn' | 'error' | 'debug';

/**
 * Structured JSON logger. Every line carries the request correlationId and tenantId
 * (when available), making logs traceable across the request lifecycle and ready for
 * ingestion by CloudWatch/ELK.
 */
@Injectable()
export class AppLogger implements LoggerService {
  constructor(private readonly tenantContext: TenantContextService) {}

  private write(
    level: LogLevel,
    message: unknown,
    meta?: Record<string, unknown>,
  ) {
    const entry = {
      level,
      time: new Date().toISOString(),
      message: typeof message === 'string' ? message : JSON.stringify(message),
      correlationId: this.tenantContext.correlationId,
      tenantId: this.tenantContext.tenantId,
      ...meta,
    };

    const serialized = JSON.stringify(entry);

    if (level === 'error') {
      // eslint-disable-next-line no-console
      console.error(serialized);
    } else {
      // eslint-disable-next-line no-console
      console.log(serialized);
    }
  }

  log(message: unknown, meta?: Record<string, unknown>) {
    this.write('info', message, meta);
  }

  warn(message: unknown, meta?: Record<string, unknown>) {
    this.write('warn', message, meta);
  }

  error(message: unknown, meta?: Record<string, unknown>) {
    this.write('error', message, meta);
  }

  debug(message: unknown, meta?: Record<string, unknown>) {
    if (!env.isProduction) {
      this.write('debug', message, meta);
    }
  }

  verbose(message: unknown, meta?: Record<string, unknown>) {
    if (!env.isProduction) {
      this.write('debug', message, meta);
    }
  }
}
