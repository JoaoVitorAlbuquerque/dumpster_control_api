import { Provider } from '@nestjs/common';
import { Redis } from 'ioredis';

import { env } from 'src/shared/config/env';

export const REDIS_HEALTH = 'REDIS_HEALTH';

/**
 * Dedicated Redis connection for readiness probes. Lazy + fail-fast so a probe against
 * a down broker rejects quickly instead of hanging or piling up retries.
 */
export const redisHealthProvider: Provider = {
  provide: REDIS_HEALTH,
  useFactory: () =>
    new Redis({
      host: env.redisHost,
      port: Number(env.redisPort),
      password: env.redisPassword,
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    }),
};
