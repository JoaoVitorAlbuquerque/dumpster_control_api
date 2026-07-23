import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { AppLogger } from 'src/shared/observability/app-logger.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { DomainEventEnvelope, DomainEventName } from './domain-events';
import { ExternalEventPublisher } from './external-event-publisher';

/**
 * Publishes domain events. Each event is wrapped in an envelope stamped with the
 * current tenant and correlation id, dispatched to in-process listeners (`@OnEvent`)
 * and forwarded to the external bus. Publishing never throws: observability and
 * side-effect fan-out must not be able to fail the operation that raised the event.
 */
@Injectable()
export class DomainEventBus {
  constructor(
    private readonly emitter: EventEmitter2,
    private readonly tenantContext: TenantContextService,
    private readonly external: ExternalEventPublisher,
    private readonly logger: AppLogger,
  ) {}

  async publish<T extends Record<string, unknown>>(
    name: DomainEventName,
    payload: T,
  ): Promise<void> {
    const envelope: DomainEventEnvelope<T> = {
      name,
      tenantId: this.tenantContext.tenantId,
      correlationId: this.tenantContext.correlationId,
      occurredAt: new Date().toISOString(),
      payload,
    };

    try {
      // In-process consumers. emit() is fire-and-forget; listeners guard their own
      // errors, so a faulty consumer cannot bubble up here.
      this.emitter.emit(name, envelope);
      await this.external.publish(envelope);
    } catch (error) {
      this.logger.error('domain-event.publish.failed', {
        event: name,
        error: String(error),
      });
    }
  }
}
