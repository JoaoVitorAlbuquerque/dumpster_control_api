import { randomUUID } from 'node:crypto';

import { BadRequestException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Role } from '@prisma/client';

import { GeocodeQueue } from 'src/queues/geocode.queue';
import { PrismaService } from 'src/shared/database/prisma.service';
import { DomainEventBus } from 'src/shared/events/event-bus.service';
import { ExternalEventPublisher } from 'src/shared/events/external-event-publisher';
import { AppLogger } from 'src/shared/observability/app-logger.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { ServiceOrdersService } from './service-orders.service';
import { ServicesService } from './services.service';
import { WorkflowsService } from './workflows.service';

/**
 * Integration test for the configurable workflow engine: default workflow seeding,
 * service creation, order opening at the initial state, valid/invalid transitions and
 * the public citizen flow. Runs against the database configured in .env.
 */
describe('Service orders workflow (integration)', () => {
  const ctx = new TenantContextService();
  const prisma = new PrismaService(ctx);
  const workflows = new WorkflowsService(prisma, ctx);
  const services = new ServicesService(prisma, workflows, ctx);
  const logger = new AppLogger(ctx);
  const eventBus = new DomainEventBus(
    new EventEmitter2({ wildcard: true, delimiter: '.' }),
    ctx,
    new ExternalEventPublisher(logger),
    logger,
  );
  // Geocoding is asynchronous and irrelevant here: a stub keeps the test off Redis.
  const geocodeQueue = {
    enqueueServiceOrder: jest.fn().mockResolvedValue(undefined),
  } as unknown as GeocodeQueue;
  const orders = new ServiceOrdersService(prisma, ctx, eventBus, geocodeQueue);

  let tenantId: string;

  const run = <T>(cb: () => Promise<T>): Promise<T> =>
    ctx.run({ tenantId, role: Role.ADMIN }, async () => await cb());

  beforeAll(async () => {
    await prisma.$connect();
    const t = await prisma.tenant.create({
      data: { slug: `wf-${randomUUID()}`, name: 'WF Tenant' },
    });
    tenantId = t.id;
  });

  afterAll(async () => {
    await prisma.tenant.delete({ where: { id: tenantId } });
    await prisma.$disconnect();
  });

  it('seeds a default workflow, opens an order and validates transitions', async () => {
    await run(async () => {
      const workflowId = await workflows.ensureDefaultWorkflowId();
      const workflow = await workflows.findOne(workflowId);

      const initial = workflow.states.find((s) => s.isInitial)!;
      const triagem = workflow.states.find((s) => s.name === 'Triagem')!;
      const finalizacao = workflow.states.find(
        (s) => s.name === 'Finalização',
      )!;

      const service = await services.create({
        code: `svc-${randomUUID().slice(0, 8)}`,
        name: 'Limpeza',
        allowsCitizenRequest: true,
      });

      const order = await orders.create({
        serviceId: service.id,
        requesterName: 'Fulano',
      });

      expect(order.currentState?.id).toBe(initial.id);

      // Valid transition: initial -> Triagem.
      const moved = await orders.transition(order.id, {
        toStateId: triagem.id,
      });
      expect(moved.currentState?.name).toBe('Triagem');

      // Invalid transition: Triagem -> Finalização (no such edge).
      await expect(
        orders.transition(order.id, { toStateId: finalizacao.id }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  it('supports the public citizen flow (create + track by protocol)', async () => {
    await run(async () => {
      const service = await services.create({
        code: `svc-${randomUUID().slice(0, 8)}`,
        name: 'Coleta',
        allowsCitizenRequest: true,
      });

      const created = await orders.createPublic({
        serviceId: service.id,
        name: 'Cidadão',
        contact: '99999999',
        address: 'Rua Principal, 100',
      });

      expect(created.protocol).toMatch(/^OS/);

      const tracked = await orders.findByProtocol(created.protocol);
      expect(tracked.service).toBe('Coleta');
      expect(tracked.status).toBe('Solicitação');
      expect(tracked.canRate).toBe(false);
    });
  });

  it('queues geocoding for the typed address instead of taking coordinates', async () => {
    await run(async () => {
      const service = await services.create({
        code: `svc-${randomUUID().slice(0, 8)}`,
        name: 'Poda',
        allowsCitizenRequest: true,
      });

      const order = await orders.create({
        serviceId: service.id,
        requesterName: 'Fulano',
        address: 'Av. Brasil, 500',
      });

      // Coordinates start empty and the row is queued for resolution.
      expect(order.address).toBe('Av. Brasil, 500');
      expect(order.geocodeStatus).toBe('PENDING');
      expect(order.latitude).toBeNull();
      expect(order.addressFormatted).toBeNull();

      expect(geocodeQueue.enqueueServiceOrder).toHaveBeenCalledWith(
        order.id,
        'Av. Brasil, 500',
        tenantId,
      );

      // Not geocoded yet -> not on the map.
      const onMap = await orders.findForMap();
      expect(onMap.some((o) => o.id === order.id)).toBe(false);
    });
  });

  it('omits orders without an address from the geocode queue', async () => {
    await run(async () => {
      (geocodeQueue.enqueueServiceOrder as jest.Mock).mockClear();

      const service = await services.create({
        code: `svc-${randomUUID().slice(0, 8)}`,
        name: 'Sem endereço',
      });

      await orders.create({ serviceId: service.id, requesterName: 'Beltrano' });

      expect(geocodeQueue.enqueueServiceOrder).not.toHaveBeenCalled();
    });
  });
});
