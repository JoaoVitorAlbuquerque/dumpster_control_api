import { Global, Module } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';

import { DomainEventBus } from './event-bus.service';
import { DomainEventsListener } from './domain-events.listener';
import { ExternalEventPublisher } from './external-event-publisher';

/**
 * Wires the in-process event emitter (wildcard mode, so `**` listeners can observe
 * every event) and exports the {@link DomainEventBus} used by feature services to
 * publish domain events.
 */
@Global()
@Module({
  imports: [EventEmitterModule.forRoot({ wildcard: true, delimiter: '.' })],
  providers: [DomainEventBus, ExternalEventPublisher, DomainEventsListener],
  exports: [DomainEventBus],
})
export class EventsModule {}
