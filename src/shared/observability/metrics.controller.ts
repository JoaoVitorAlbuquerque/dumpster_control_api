import { Controller, Get, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Response } from 'express';

import { IsPublic } from 'src/shared/decorators/IsPublic';
import { MetricsService } from './metrics.service';

/**
 * Prometheus scrape endpoint. Public (unauthenticated) so a scraper/sidecar can reach
 * it; in production it should be reachable only from the private network. Excluded
 * from Swagger — it serves the Prometheus text exposition format, not JSON.
 */
@ApiExcludeController()
@IsPublic()
@Controller('metrics')
export class MetricsController {
  constructor(private readonly metrics: MetricsService) {}

  @Get()
  async scrape(@Res() res: Response): Promise<void> {
    res.setHeader('Content-Type', this.metrics.contentType);
    res.send(await this.metrics.metrics());
  }
}
