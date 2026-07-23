import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { IsPublic } from 'src/shared/decorators/IsPublic';
import { HealthService } from './health.service';

/**
 * Liveness and readiness probes for load balancers / orchestrators (ALB target group,
 * ECS/Kubernetes). Public so probes need no credentials.
 */
@ApiTags('Observability')
@IsPublic()
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @ApiOperation({ summary: 'Liveness — the process is up.' })
  @Get()
  live() {
    return { status: 'ok' };
  }

  @ApiOperation({
    summary: 'Readiness — dependencies (Postgres, Redis) reachable.',
  })
  @Get('ready')
  async ready() {
    const result = await this.health.readiness();

    if (result.status !== 'ok') {
      // 503 so orchestrators stop routing traffic until dependencies recover.
      throw new ServiceUnavailableException(result);
    }

    return result;
  }
}
