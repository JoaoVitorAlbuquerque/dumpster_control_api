import { randomUUID } from 'node:crypto';

import { BadRequestException, ConflictException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Role } from '@prisma/client';

import { AssetsService } from 'src/modules/assets/assets.service';
import { GeocodeQueue } from 'src/queues/geocode.queue';
import { StorageService } from 'src/shared/storage/storage.service';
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
  // Storage is only used by attachments, which these tests do not touch.
  const assets = new AssetsService(prisma, {} as StorageService, ctx);
  const services = new ServicesService(prisma, workflows, ctx, assets);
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

  describe('workflow editing', () => {
    /** A throwaway 3-state workflow: A (initial) -> B -> C (final). */
    const makeWorkflow = () =>
      workflows.create({
        name: `wf-${randomUUID().slice(0, 8)}`,
        states: [
          { key: 'a', name: 'A', order: 0, isInitial: true, category: 'OPEN' },
          { key: 'b', name: 'B', order: 1, category: 'IN_PROGRESS' },
          { key: 'c', name: 'C', order: 2, isFinal: true, category: 'DONE' },
        ],
        transitions: [
          { fromKey: 'a', toKey: 'b' },
          { fromKey: 'b', toKey: 'c' },
        ],
      });

    it('renames the workflow and its states, and reorders them', async () => {
      await run(async () => {
        const wf = await makeWorkflow();
        const [a, b, c] = wf.states;

        const updated = await workflows.update(wf.id, {
          name: `renomeado-${randomUUID().slice(0, 8)}`,
          states: [
            { id: a.id, key: 'a', name: 'A', order: 0, isInitial: true },
            // Renamed and pushed to the end.
            { id: b.id, key: 'b', name: 'Execução', order: 2 },
            { id: c.id, key: 'c', name: 'C', order: 1, isFinal: true },
          ],
          transitions: [
            { fromKey: 'a', toKey: 'b' },
            { fromKey: 'b', toKey: 'c' },
          ],
        });

        expect(updated.name).toMatch(/^renomeado-/);
        // findOne returns states ordered by `order`.
        expect(updated.states.map((s) => s.name)).toEqual([
          'A',
          'C',
          'Execução',
        ]);
        // Ids are preserved, so in-flight orders keep pointing at valid states.
        expect(updated.states.map((s) => s.id).sort()).toEqual(
          [a.id, b.id, c.id].sort(),
        );
      });
    });

    it('adds a new state and rewires the transitions', async () => {
      await run(async () => {
        const wf = await makeWorkflow();
        const [a, b, c] = wf.states;

        const updated = await workflows.update(wf.id, {
          states: [
            { id: a.id, key: 'a', name: 'A', order: 0, isInitial: true },
            { id: b.id, key: 'b', name: 'B', order: 1 },
            { key: 'novo', name: 'Vistoria', order: 2 },
            { id: c.id, key: 'c', name: 'C', order: 3, isFinal: true },
          ],
          transitions: [
            { fromKey: 'a', toKey: 'b' },
            { fromKey: 'b', toKey: 'novo' },
            { fromKey: 'novo', toKey: 'c' },
          ],
        });

        const novo = updated.states.find((s) => s.name === 'Vistoria');
        expect(novo).toBeDefined();
        expect(updated.transitions).toHaveLength(3);
        expect(
          updated.transitions.some(
            (t) => t.fromStateId === b.id && t.toStateId === novo!.id,
          ),
        ).toBe(true);
      });
    });

    it('refuses to remove a state an open order sits in', async () => {
      await run(async () => {
        const wf = await makeWorkflow();
        const [a, b, c] = wf.states;

        const service = await services.create({
          code: `svc-${randomUUID().slice(0, 8)}`,
          name: 'Usa workflow próprio',
          workflowId: wf.id,
        });
        await orders.create({
          serviceId: service.id,
          requesterName: 'Fulano',
        });

        // 'A' is where the order currently is — dropping it would orphan the order.
        await expect(
          workflows.update(wf.id, {
            states: [
              { id: b.id, key: 'b', name: 'B', order: 0, isInitial: true },
              { id: c.id, key: 'c', name: 'C', order: 1, isFinal: true },
            ],
            transitions: [{ fromKey: 'b', toKey: 'c' }],
          }),
        ).rejects.toBeInstanceOf(ConflictException);

        // Nothing was applied.
        const untouched = await workflows.findOne(wf.id);
        expect(untouched.states).toHaveLength(3);
        expect(untouched.states.some((s) => s.id === a.id)).toBe(true);
      });
    });

    it('rejects an invalid graph', async () => {
      await run(async () => {
        const wf = await makeWorkflow();
        const [a, b, c] = wf.states;

        // Two initial states.
        await expect(
          workflows.update(wf.id, {
            states: [
              { id: a.id, key: 'a', name: 'A', order: 0, isInitial: true },
              { id: b.id, key: 'b', name: 'B', order: 1, isInitial: true },
              { id: c.id, key: 'c', name: 'C', order: 2, isFinal: true },
            ],
            transitions: [{ fromKey: 'a', toKey: 'c' }],
          }),
        ).rejects.toBeInstanceOf(BadRequestException);

        // States without transitions.
        await expect(
          workflows.update(wf.id, {
            states: [
              { id: a.id, key: 'a', name: 'A', order: 0, isInitial: true },
              { id: c.id, key: 'c', name: 'C', order: 1, isFinal: true },
            ],
          }),
        ).rejects.toBeInstanceOf(BadRequestException);
      });
    });

    it('edits only the name when states are omitted', async () => {
      await run(async () => {
        const wf = await makeWorkflow();
        const name = `so-nome-${randomUUID().slice(0, 8)}`;

        const updated = await workflows.update(wf.id, { name });

        expect(updated.name).toBe(name);
        expect(updated.states).toHaveLength(3);
        expect(updated.transitions).toHaveLength(2);
      });
    });
  });

  describe('asset assignment', () => {
    /** Creates a category plus an asset of that category, both in the test tenant. */
    const makeAsset = (categoryId: string, code: string) =>
      assets.create({
        kind: 'DUMPSTER',
        code,
        name: `Caçamba ${code}`,
        categoryId,
      });

    const makeCategory = (name: string) =>
      prisma.client.assetCategory.create({
        data: { tenantId, kind: 'DUMPSTER', name },
      });

    it('assigns an asset of the required category and locks it as IN_USE', async () => {
      await run(async () => {
        const category = await makeCategory(`cat-${randomUUID().slice(0, 8)}`);
        const asset = await makeAsset(
          category.id,
          `AST-${randomUUID().slice(0, 6)}`,
        );

        const service = await services.create({
          code: `svc-${randomUUID().slice(0, 8)}`,
          name: 'Coleta com caçamba',
          assetCategoryId: category.id,
        });

        // The service exposes only the assets of its category.
        const eligible = await services.listAvailableAssets(service.id);
        expect(eligible.map((a) => a.id)).toContain(asset.id);

        const order = await orders.create({
          serviceId: service.id,
          requesterName: 'Fulano',
          assetId: asset.id,
        });

        expect(order.assetId).toBe(asset.id);
        expect(order.asset?.status).toBe('IN_USE');

        // Now locked, so it drops out of the eligible list.
        const after = await services.listAvailableAssets(service.id);
        expect(after.map((a) => a.id)).not.toContain(asset.id);
      });
    });

    it('rejects an asset from another category', async () => {
      await run(async () => {
        const wanted = await makeCategory(`cat-${randomUUID().slice(0, 8)}`);
        const other = await makeCategory(`cat-${randomUUID().slice(0, 8)}`);
        const foreignAsset = await makeAsset(
          other.id,
          `AST-${randomUUID().slice(0, 6)}`,
        );

        const service = await services.create({
          code: `svc-${randomUUID().slice(0, 8)}`,
          name: 'Só caçamba grande',
          assetCategoryId: wanted.id,
        });

        const order = await orders.create({
          serviceId: service.id,
          requesterName: 'Fulano',
        });

        await expect(
          orders.assignAsset(order.id, foreignAsset.id),
        ).rejects.toBeInstanceOf(BadRequestException);
      });
    });

    it('refuses to hand the same asset to a second order', async () => {
      await run(async () => {
        const category = await makeCategory(`cat-${randomUUID().slice(0, 8)}`);
        const asset = await makeAsset(
          category.id,
          `AST-${randomUUID().slice(0, 6)}`,
        );

        const service = await services.create({
          code: `svc-${randomUUID().slice(0, 8)}`,
          name: 'Disputa de ativo',
          assetCategoryId: category.id,
        });

        const first = await orders.create({
          serviceId: service.id,
          requesterName: 'Primeiro',
          assetId: asset.id,
        });
        expect(first.assetId).toBe(asset.id);

        const second = await orders.create({
          serviceId: service.id,
          requesterName: 'Segundo',
        });

        await expect(
          orders.assignAsset(second.id, asset.id),
        ).rejects.toBeInstanceOf(ConflictException);
      });
    });

    it('blocks execution when the service requires an asset and none is set', async () => {
      await run(async () => {
        const workflowId = await workflows.ensureDefaultWorkflowId();
        const workflow = await workflows.findOne(workflowId);
        const triagem = workflow.states.find((s) => s.name === 'Triagem')!;
        const aprovacao = workflow.states.find((s) => s.name === 'Aprovação')!;
        const agendamento = workflow.states.find(
          (s) => s.name === 'Agendamento',
        )!;

        const service = await services.create({
          code: `svc-${randomUUID().slice(0, 8)}`,
          name: 'Exige ativo',
          requiresAsset: true,
        });

        const order = await orders.create({
          serviceId: service.id,
          requesterName: 'Fulano',
        });

        // Open states are fine...
        await orders.transition(order.id, { toStateId: triagem.id });
        await orders.transition(order.id, { toStateId: aprovacao.id });

        // ...but the first IN_PROGRESS state requires an asset.
        await expect(
          orders.transition(order.id, { toStateId: agendamento.id }),
        ).rejects.toBeInstanceOf(BadRequestException);
      });
    });

    it('releases the asset when the order reaches a final state', async () => {
      await run(async () => {
        const workflowId = await workflows.ensureDefaultWorkflowId();
        const workflow = await workflows.findOne(workflowId);
        const cancelado = workflow.states.find((s) => s.name === 'Cancelado')!;

        const category = await makeCategory(`cat-${randomUUID().slice(0, 8)}`);
        const asset = await makeAsset(
          category.id,
          `AST-${randomUUID().slice(0, 6)}`,
        );

        const service = await services.create({
          code: `svc-${randomUUID().slice(0, 8)}`,
          name: 'Libera ao finalizar',
          assetCategoryId: category.id,
        });

        const order = await orders.create({
          serviceId: service.id,
          requesterName: 'Fulano',
          assetId: asset.id,
        });

        const finished = await orders.transition(order.id, {
          toStateId: cancelado.id,
        });

        // Asset is back in the pool, but the order keeps the historical link.
        expect(finished.assetId).toBe(asset.id);
        expect(finished.asset?.status).toBe('AVAILABLE');

        const eligible = await services.listAvailableAssets(service.id);
        expect(eligible.map((a) => a.id)).toContain(asset.id);
      });
    });
  });
});
