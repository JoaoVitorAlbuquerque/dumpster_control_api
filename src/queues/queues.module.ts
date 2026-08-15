import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { env } from 'src/shared/config/env';
import { EmailBrandingService } from 'src/shared/emails/email-branding.service';
import { MapboxService } from 'src/shared/mapbox/mapbox.service';
import { GeocodeProcessor } from './geocode.processor';
import { GeocodeQueue } from './geocode.queue';
import { MailProcessor } from './mail.processor';
import { MailQueue } from './mail.queue';
import { ReportsProcessor } from './reports.processor';
import { ReportsQueue } from './reports.queue';

@Module({
  imports: [
    BullModule.forRoot({
      connection: {
        host: env.redisHost,
        port: Number(env.redisPort),
        password: env.redisPassword,
        // tls: process.env.REDIS_TLS === 'true' ? {} : undefined,
      },
    }),
    // registra as filas
    BullModule.registerQueue({ name: 'mail' }),
    BullModule.registerQueue({ name: 'geocode' }),
    BullModule.registerQueue({ name: 'reports' }),
  ],
  providers: [
    MailProcessor,
    MailQueue,
    GeocodeQueue,
    GeocodeProcessor,
    ReportsQueue,
    ReportsProcessor,
    MapboxService,
    EmailBrandingService,
  ],
  exports: [MailQueue, GeocodeQueue, ReportsQueue],
})
export class QueuesModule {}
