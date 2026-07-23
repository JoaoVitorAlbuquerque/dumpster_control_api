import { EventEmitter2 } from '@nestjs/event-emitter';

import { AppLogger } from 'src/shared/observability/app-logger.service';
import { MetricsService } from 'src/shared/observability/metrics.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import {
  DomainEventEnvelope,
  DomainEventName,
} from './domain-events';
import { DomainEventsListener } from './domain-events.listener';
import { DomainEventBus } from './event-bus.service';
import { ExternalEventPublisher } from './external-event-publisher';

/**
 * Unit test for the in-process event pipeline: envelope stamping (tenant + correlation
 * id from the async context), wildcard fan-out to the cross-cutting listener, and the
 * resilience guarantee that a faulty listener can never break the publisher. Uses a
 * metrics stub so no prom-client collectors are started under Jest.
 */
describe('DomainEventBus (in-process)', () => {
  const ctx = new TenantContextService();
  const emitter = new EventEmitter2({ wildcard: true, delimiter: '.' });
  const logger = new AppLogger(ctx);
  const external = new ExternalEventPublisher(logger);
  const bus = new DomainEventBus(emitter, ctx, external, logger);

  const recordedEvents: string[] = [];
  const metricsStub = {
    recordDomainEvent: (event: string) => recordedEvents.push(event),
  } as unknown as MetricsService;
  const listener = new DomainEventsListener(metricsStub, logger);

  // In the app the @OnEvent('**') decorator performs this binding.
  emitter.on('**', (envelope: DomainEventEnvelope) =>
    listener.handleAny(envelope),
  );

  it('stamps tenant + correlation id and fans out to listeners', async () => {
    const received: DomainEventEnvelope[] = [];
    emitter.on('**', (e: DomainEventEnvelope) => received.push(e));

    await ctx.run(
      { tenantId: 'tenant-1', correlationId: 'corr-abc' },
      async () => {
        await bus.publish(DomainEventName.ServiceOrderCreated, {
          serviceOrderId: 'so-1',
          protocol: 'OSABC12',
          serviceId: 'svc-1',
          public: false,
        });
      },
    );

    expect(received).toHaveLength(1);
    expect(received[0].name).toBe(DomainEventName.ServiceOrderCreated);
    expect(received[0].tenantId).toBe('tenant-1');
    expect(received[0].correlationId).toBe('corr-abc');
    expect(received[0].payload).toMatchObject({ serviceOrderId: 'so-1' });

    // Cross-cutting listener recorded the metric.
    expect(recordedEvents).toContain(DomainEventName.ServiceOrderCreated);
  });

  it('never throws even if a listener fails', async () => {
    emitter.on('**', () => {
      throw new Error('listener boom');
    });

    await expect(
      ctx.run({ tenantId: 't2' }, () =>
        bus.publish(DomainEventName.RequestCreated, {
          requestId: 'r1',
          protocol: 'REQZZZ',
          public: true,
        }),
      ),
    ).resolves.toBeUndefined();
  });
});
