import { Global, Module } from '@nestjs/common';

import { AppLogger } from './app-logger.service';
import { MetricsController } from './metrics.controller';
import { MetricsService } from './metrics.service';

@Global()
@Module({
  controllers: [MetricsController],
  providers: [AppLogger, MetricsService],
  exports: [AppLogger, MetricsService],
})
export class ObservabilityModule {}
