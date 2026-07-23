import { Injectable } from '@nestjs/common';

import { env } from 'src/shared/config/env';
import { AppLogger } from 'src/shared/observability/app-logger.service';
import { DomainEventEnvelope } from './domain-events';

/**
 * Forwards domain events to an external bus for cross-service consumers (Lambda
 * workers in the target architecture). Today it is a fail-open no-op unless an event
 * bus is configured; the EventBridge adapter lands in Phase 7 alongside the AWS infra.
 * It must never throw — a broker outage cannot break the domain flow that emitted the
 * event.
 */
@Injectable()
export class ExternalEventPublisher {
  constructor(private readonly logger: AppLogger) {}

  async publish(envelope: DomainEventEnvelope): Promise<void> {
    if (!env.isExternalEventBusConfigured) {
      return;
    }

    try {
      // TODO(phase-7): PutEvents to EventBridge (env.eventBusName) — detail-type from
      // envelope.name, detail = envelope. Keep the call fail-open below.
      this.logger.log('domain-event.forward', {
        event: envelope.name,
        bus: env.eventBusName,
      });
    } catch (error) {
      this.logger.error('domain-event.forward.failed', {
        event: envelope.name,
        error: String(error),
      });
    }
  }
}
