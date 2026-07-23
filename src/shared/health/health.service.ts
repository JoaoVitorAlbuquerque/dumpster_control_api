import { Inject, Injectable } from '@nestjs/common';
import { Redis } from 'ioredis';

import { PrismaService } from 'src/shared/database/prisma.service';
import { REDIS_HEALTH } from './redis-health.provider';

interface CheckResult {
  ok: boolean;
  error?: string;
}

export interface ReadinessResult {
  status: 'ok' | 'degraded';
  checks: {
    database: CheckResult;
    redis: CheckResult;
  };
}

/** Runs dependency probes (Postgres + Redis) for the readiness endpoint. */
@Injectable()
export class HealthService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS_HEALTH) private readonly redis: Redis,
  ) {}

  async readiness(): Promise<ReadinessResult> {
    const [database, redis] = await Promise.all([
      this.pingDatabase(),
      this.pingRedis(),
    ]);

    return {
      status: database.ok && redis.ok ? 'ok' : 'degraded',
      checks: { database, redis },
    };
  }

  private async pingDatabase(): Promise<CheckResult> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return { ok: true };
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  }

  private async pingRedis(): Promise<CheckResult> {
    try {
      const pong = await this.redis.ping();
      return { ok: pong === 'PONG' };
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  }
}
