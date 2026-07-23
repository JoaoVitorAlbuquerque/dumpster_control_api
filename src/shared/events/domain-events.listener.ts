import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import { AppLogger } from 'src/shared/observability/app-logger.service';
import { MetricsService } from 'src/shared/observability/metrics.service';
import { DomainEventEnvelope } from './domain-events';

/**
 * Cross-cutting consumer of every domain event: increments the event metric and emits
 * a structured audit line. Decoupled from the producers, it models the seam where
 * Lambda consumers plug in once events flow through EventBridge (Phase 7). It must
 * never throw — a listener failure cannot break the emitter.
 */
@Injectable()
export class DomainEventsListener {
  constructor(
    private readonly metrics: MetricsService,
    private readonly logger: AppLogger,
  ) {}

  @OnEvent('**')
  handleAny(envelope: DomainEventEnvelope): void {
    try {
      this.metrics.recordDomainEvent(envelope.name);
      this.logger.log('domain-event', {
        event: envelope.name,
        tenantId: envelope.tenantId,
        correlationId: envelope.correlationId,
      });
    } catch {
      // Observability must not affect the request path.
    }
  }
}
