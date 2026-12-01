import { randomUUID } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Role } from '@prisma/client';

import { AssetsService } from 'src/modules/assets/assets.service';
import { GeocodeQueue } from 'src/queues/geocode.queue';
import { MailQueue } from 'src/queues/mail.queue';
import { StorageService } from 'src/shared/storage/storage.service';
import { PrismaService } from 'src/shared/database/prisma.service';
import { DomainEventBus } from 'src/shared/events/event-bus.service';
import { ExternalEventPublisher } from 'src/shared/events/external-event-publisher';
import { AppLogger } from 'src/shared/observability/app-logger.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { ServiceOrderDivergencesService } from './service-order-divergences.service';
import { ServiceOrdersAbuseService } from './service-orders-abuse.service';
import { ServiceOrdersAnalyticsService } from './service-orders-analytics.service';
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
  // Storage is only used by attachments/cover images; a stub keeps these tests off S3.
  const storage = {
    getPublicUploadUrl: jest
      .fn()
      .mockResolvedValue('https://s3.example/presigned-put'),
    getPublicFileUrl: jest
      .fn()
      .mockImplementation((key: string) =>
        Promise.resolve(`https://cdn.example/${key}`),
      ),
    deletePublicObject: jest.fn().mockResolvedValue(undefined),
  } as unknown as StorageService;
  const assets = new AssetsService(prisma, storage, ctx);
  const services = new ServicesService(prisma, workflows, ctx, assets, storage);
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
  // Captures the notifications that would be queued, without touching Redis.
  const mailQueue = {
    sendServiceOrderEmail: jest.fn().mockResolvedValue(undefined),
  } as unknown as MailQueue;
  const sentMails = () =>
    (mailQueue.sendServiceOrderEmail as jest.Mock).mock.calls.map(
      ([data]) => data,
    );
  const orders = new ServiceOrdersService(
    prisma,
    ctx,
    eventBus,
    geocodeQueue,
    mailQueue,
  );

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

  describe('dumpster activity and notifications', () => {
    /** A service backed by a DUMPSTER category — the trigger for the activity field. */
    const makeDumpsterService = async (extra: Record<string, any> = {}) => {
      const category = await prisma.client.assetCategory.create({
        data: {
          tenantId,
          kind: 'DUMPSTER',
          name: `cat-${randomUUID().slice(0, 8)}`,
        },
      });

      return services.create({
        code: `svc-${randomUUID().slice(0, 8)}`,
        name: 'Coleta de entulho',
        assetCategoryId: category.id,
        allowsCitizenRequest: true,
        ...extra,
      });
    };

    beforeEach(() =>
      (mailQueue.sendServiceOrderEmail as jest.Mock).mockClear(),
    );

    it('flags dumpster services and requires the activity', async () => {
      await run(async () => {
        const service = await makeDumpsterService();

        // The catalog tells the client to render the activity select.
        const detail = await services.findOne(service.id);
        expect(detail.requiresActivity).toBe(true);
        const citizenCatalog = await services.listCitizenServices();
        expect(
          citizenCatalog.find((s) => s.id === service.id)?.requiresActivity,
        ).toBe(true);

        await expect(
          orders.create({ serviceId: service.id, requesterName: 'Fulano' }),
        ).rejects.toBeInstanceOf(BadRequestException);

        const order = await orders.create({
          serviceId: service.id,
          requesterName: 'Fulano',
          activity: 'CONSTRUCTION',
        });
        expect(order.activity).toBe('CONSTRUCTION');
      });
    });

    it('ignores the activity on services that are not dumpster-backed', async () => {
      await run(async () => {
        const service = await services.create({
          code: `svc-${randomUUID().slice(0, 8)}`,
          name: 'Poda de árvore',
        });

        expect((await services.findOne(service.id)).requiresActivity).toBe(
          false,
        );

        const order = await orders.create({
          serviceId: service.id,
          requesterName: 'Fulano',
          activity: 'CLEANING',
        });

        expect(order.activity).toBeNull();
      });
    });

    it('emails the requester on opening, with the dumpster guidance', async () => {
      await run(async () => {
        const service = await makeDumpsterService();

        await orders.createPublic({
          serviceId: service.id,
          name: 'Cidadão',
          email: 'cidadao@example.com',
          activity: 'TREE',
        });

        const [mail] = sentMails();
        expect(mail).toMatchObject({
          variant: 'CREATED',
          to: 'cidadao@example.com',
          serviceName: 'Coleta de entulho',
          activity: 'TREE',
        });
        expect(mail.rules.length).toBeGreaterThan(0);
      });
    });

    it('does not email when no address for it was given', async () => {
      await run(async () => {
        const service = await makeDumpsterService();

        await orders.create({
          serviceId: service.id,
          requesterName: 'Sem e-mail',
          activity: 'GROUND',
        });

        expect(sentMails()).toHaveLength(0);
      });
    });

    it('requires a reason to cancel and forwards it in the email', async () => {
      await run(async () => {
        const workflowId = await workflows.ensureDefaultWorkflowId();
        const workflow = await workflows.findOne(workflowId);
        const cancelado = workflow.states.find((s) => s.name === 'Cancelado')!;

        const service = await makeDumpsterService();
        const order = await orders.create({
          serviceId: service.id,
          requesterName: 'Fulano',
          requesterEmail: 'fulano@example.com',
          activity: 'CLEANING',
        });

        await expect(
          orders.transition(order.id, { toStateId: cancelado.id }),
        ).rejects.toBeInstanceOf(BadRequestException);

        await orders.transition(order.id, {
          toStateId: cancelado.id,
          note: 'Endereço fora do município.',
        });

        expect(sentMails()).toContainEqual(
          expect.objectContaining({
            variant: 'CANCELLED',
            to: 'fulano@example.com',
            reason: 'Endereço fora do município.',
          }),
        );
      });
    });

    it('emails the requester when the order is completed', async () => {
      await run(async () => {
        const workflowId = await workflows.ensureDefaultWorkflowId();
        const workflow = await workflows.findOne(workflowId);
        const byName = (n: string) =>
          workflow.states.find((s) => s.name === n)!.id;

        const service = await makeDumpsterService();
        const order = await orders.create({
          serviceId: service.id,
          requesterName: 'Fulano',
          requesterEmail: 'fulano@example.com',
          activity: 'CLEANING',
        });

        for (const state of [
          'Triagem',
          'Aprovação',
          'Agendamento',
          'Execução',
          'Finalização',
        ]) {
          await orders.transition(order.id, { toStateId: byName(state) });
        }

        expect(sentMails()).toContainEqual(
          expect.objectContaining({
            variant: 'COMPLETED',
            to: 'fulano@example.com',
          }),
        );
      });
    });
  });

  describe('service cover image', () => {
    it('uploads, exposes the CDN url and replaces the previous file', async () => {
      await run(async () => {
        const service = await services.create({
          code: `svc-${randomUUID().slice(0, 8)}`,
          name: 'Com capa',
          allowsCitizenRequest: true,
        });

        const { uploadUrl, storageKey } = await services.requestImageUploadUrl(
          service.id,
          {
            filename: 'caçamba foto.jpg',
            contentType: 'image/jpeg',
          },
        );

        expect(uploadUrl).toBe('https://s3.example/presigned-put');
        // Tenant-scoped path, with the filename sanitised.
        expect(storageKey).toMatch(
          new RegExp(`^tenants/${tenantId}/services/${service.id}/`),
        );
        expect(storageKey).not.toContain(' ');

        await services.confirmImage(service.id, {
          storageKey,
          contentType: 'image/jpeg',
        });

        // The citizen portal gets a plain CDN url — no pre-signed link.
        const catalog = await services.listCitizenServices();
        const listed = catalog.find((s) => s.id === service.id)!;
        expect(listed.imageUrl).toBe(`https://cdn.example/${storageKey}`);
        expect(listed).not.toHaveProperty('imageKey');

        // Replacing the cover drops the old object.
        const second = await services.requestImageUploadUrl(service.id, {
          filename: 'nova.png',
          contentType: 'image/png',
        });
        await services.confirmImage(service.id, {
          storageKey: second.storageKey,
          contentType: 'image/png',
        });

        expect(storage.deletePublicObject).toHaveBeenCalledWith(storageKey);
        expect((await services.findOne(service.id)).imageUrl).toBe(
          `https://cdn.example/${second.storageKey}`,
        );
      });
    });

    it('rejects a non-image cover and removes the image on request', async () => {
      await run(async () => {
        const service = await services.create({
          code: `svc-${randomUUID().slice(0, 8)}`,
          name: 'Capa inválida',
        });

        await expect(
          services.requestImageUploadUrl(service.id, {
            filename: 'contrato.pdf',
            contentType: 'application/pdf',
          }),
        ).rejects.toBeInstanceOf(BadRequestException);

        // Nothing to remove yet.
        await expect(services.removeImage(service.id)).rejects.toBeInstanceOf(
          NotFoundException,
        );

        const { storageKey } = await services.requestImageUploadUrl(
          service.id,
          { filename: 'capa.webp', contentType: 'image/webp' },
        );
        await services.confirmImage(service.id, {
          storageKey,
          contentType: 'image/webp',
        });

        await services.removeImage(service.id);

        const after = await services.findOne(service.id);
        expect(after.imageKey).toBeNull();
        expect(after.imageUrl).toBeUndefined();
      });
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
          // Dumpster-backed service, so the activity is mandatory.
          activity: 'CLEANING',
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
          activity: 'CLEANING',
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
          activity: 'CLEANING',
          assetId: asset.id,
        });
        expect(first.assetId).toBe(asset.id);

        const second = await orders.create({
          serviceId: service.id,
          requesterName: 'Segundo',
          activity: 'CLEANING',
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
          activity: 'CLEANING',
          assetId: asset.id,
        });

        const finished = await orders.transition(order.id, {
          toStateId: cancelado.id,
          note: 'Solicitante desistiu.',
        });

        // Asset is back in the pool, but the order keeps the historical link.
        expect(finished.assetId).toBe(asset.id);
        expect(finished.asset?.status).toBe('AVAILABLE');

        const eligible = await services.listAvailableAssets(service.id);
        expect(eligible.map((a) => a.id)).toContain(asset.id);
      });
    });
  });

  describe('divergences and step timing', () => {
    const divergences = new ServiceOrderDivergencesService(prisma, ctx);

    /** An order sitting in 'Triagem', which is where a blocker usually appears. */
    const orderInTriagem = async () => {
      const workflowId = await workflows.ensureDefaultWorkflowId();
      const workflow = await workflows.findOne(workflowId);
      const byName = (n: string) => workflow.states.find((s) => s.name === n)!;

      const service = await services.create({
        code: `svc-${randomUUID().slice(0, 8)}`,
        name: 'Com divergência',
      });
      const order = await orders.create({
        serviceId: service.id,
        requesterName: 'Fulano',
      });
      await orders.transition(order.id, { toStateId: byName('Triagem').id });

      return { order, byName };
    };

    it('blocks the transition while a divergence is open, naming the reason', async () => {
      await run(async () => {
        const { order, byName } = await orderInTriagem();

        await divergences.open(order.id, {
          reason: 'Endereço não localizado.',
        });

        // 409, and the message says what unblocks it.
        await expect(
          orders.transition(order.id, { toStateId: byName('Aprovação').id }),
        ).rejects.toMatchObject({
          status: 409,
          message: expect.stringContaining('Endereço não localizado.'),
        });

        const [open] = await divergences.findForOrder(order.id);
        expect(open.isOpen).toBe(true);
        expect(open.durationHours).toBeGreaterThanOrEqual(0);

        await divergences.resolve(order.id, open.id, {
          resolution: 'Endereço corrigido.',
        });

        // Unblocked.
        const moved = await orders.transition(order.id, {
          toStateId: byName('Aprovação').id,
        });
        expect(moved.currentState?.name).toBe('Aprovação');
      });
    });

    it('reports elapsed and blocked hours per step without discounting', async () => {
      await run(async () => {
        const { order } = await orderInTriagem();
        const opened = await divergences.open(order.id, { reason: 'Pendente' });
        await divergences.resolve(order.id, opened.id, {});

        const detail = await orders.findOne(order.id);

        expect(detail.timing.steps.map((s) => s.stateName)).toEqual([
          'Solicitação',
          'Triagem',
        ]);
        expect(detail.timing.isFinished).toBe(false);
        // Everything happens within milliseconds here; what matters is that the shape
        // is present and the blocked time is attributed to the step it happened in.
        expect(detail.timing.steps[1].isCurrent).toBe(true);
        expect(detail.timing.steps[1].blockedHours).toBeGreaterThanOrEqual(0);
        expect(detail.timing.steps[0].blockedHours).toBe(0);
        expect(detail.timing.totalHours).toBeGreaterThanOrEqual(0);
      });
    });

    it('lets a blocked order be cancelled and closes the divergence with it', async () => {
      await run(async () => {
        const { order, byName } = await orderInTriagem();
        await divergences.open(order.id, { reason: 'Pedido duplicado.' });

        // An unsolvable divergence must not trap the order forever.
        const cancelled = await orders.transition(order.id, {
          toStateId: byName('Cancelado').id,
          note: 'Duplicidade confirmada.',
        });

        expect(cancelled.currentState?.name).toBe('Cancelado');
        expect(cancelled.divergences.every((d) => !d.isOpen)).toBe(true);
        // A final state has no duration of its own.
        expect(cancelled.timing.isFinished).toBe(true);
        expect(
          cancelled.timing.steps[cancelled.timing.steps.length - 1]
            .elapsedHours,
        ).toBeNull();
      });
    });

    it('refuses a second resolution and a divergence on a closed order', async () => {
      await run(async () => {
        const { order, byName } = await orderInTriagem();
        const opened = await divergences.open(order.id, { reason: 'Pendente' });
        await divergences.resolve(order.id, opened.id, {});

        // Resolving twice would rewrite a duration that was already reported.
        await expect(
          divergences.resolve(order.id, opened.id, {}),
        ).rejects.toBeInstanceOf(ConflictException);

        await orders.transition(order.id, {
          toStateId: byName('Cancelado').id,
          note: 'Encerrada.',
        });

        await expect(
          divergences.open(order.id, { reason: 'Tarde demais' }),
        ).rejects.toBeInstanceOf(BadRequestException);
      });
    });

    it('does not leak divergences across tenants', async () => {
      const { order } = await run(async () => {
        const created = await orderInTriagem();
        await divergences.open(created.order.id, { reason: 'Segredo' });
        return created;
      });

      const other = await prisma.tenant.create({
        data: { slug: `wf-other-${randomUUID()}`, name: 'Outro' },
      });

      try {
        // The model is in SCOPED_MODELS, so a direct query under another tenant sees
        // nothing — not even by the order id.
        const leaked = await ctx.run(
          { tenantId: other.id, role: Role.ADMIN },
          async () =>
            prisma.client.serviceOrderDivergence.findMany({
              where: { serviceOrderId: order.id },
            }),
        );

        expect(leaked).toEqual([]);
      } finally {
        await prisma.tenant.delete({ where: { id: other.id } });
      }
    });

    it('flags the blocked order in the listing', async () => {
      await run(async () => {
        const { order } = await orderInTriagem();
        await divergences.open(order.id, { reason: 'Trava' });

        const { data } = await orders.findAll({ page: 1, limit: 100 });
        const listed = data.find((o) => o.id === order.id)!;

        expect(listed.hasOpenDivergence).toBe(true);
        expect(data.some((o) => o.hasOpenDivergence === false)).toBe(true);
      });
    });
  });

  describe('analytics', () => {
    const analytics = new ServiceOrdersAnalyticsService(prisma, ctx);

    // Every assertion filters by this service, so the numbers stay deterministic
    // even though the whole file shares one tenant.
    let serviceId: string;
    let categoryId: string;
    /** Fake account id: `requesterAccountId` has no FK, it only marks the origin. */
    const staffAccountId = randomUUID();

    beforeAll(async () => {
      await run(async () => {
        const workflowId = await workflows.ensureDefaultWorkflowId();
        const workflow = await workflows.findOne(workflowId);
        const byName = (n: string) =>
          workflow.states.find((s) => s.name === n)!.id;

        const category = await prisma.client.assetCategory.create({
          data: {
            tenantId,
            kind: 'DUMPSTER',
            name: `cat-${randomUUID().slice(0, 8)}`,
          },
        });
        categoryId = category.id;

        const service = await services.create({
          code: `svc-${randomUUID().slice(0, 8)}`,
          name: 'Serviço analisado',
          assetCategoryId: category.id,
          allowsCitizenRequest: true,
        });
        serviceId = service.id;

        // 1) opened by the staff and carried all the way to DONE.
        const done = await orders.create(
          {
            serviceId,
            requesterName: 'Concluída',
            activity: 'CLEANING',
            priority: 'HIGH',
          },
          staffAccountId,
        );
        for (const state of [
          'Triagem',
          'Aprovação',
          'Agendamento',
          'Execução',
          'Finalização',
        ]) {
          await orders.transition(done.id, { toStateId: byName(state) });
        }
        await orders.rate((await orders.findOne(done.id)).protocol, {
          rating: 4,
        });

        // 2) cancelled.
        const cancelled = await orders.create({
          serviceId,
          requesterName: 'Cancelada',
          activity: 'TREE',
        });
        await orders.transition(cancelled.id, {
          toStateId: byName('Cancelado'),
          note: 'Fora do município.',
        });

        // 3) still open, opened by a citizen.
        await orders.createPublic({
          serviceId,
          name: 'Aberta',
          activity: 'CONSTRUCTION',
        });
      });
    });

    it('summarises volume, status and the asset taxonomy', async () => {
      await run(async () => {
        const result = await analytics.getAnalytics({ serviceId });

        expect(result.summary).toMatchObject({
          total: 3,
          done: 1,
          cancelled: 1,
          open: 1,
          inProgress: 0,
          completionRate: 33.3,
          cancellationRate: 33.3,
          unassigned: 3,
          withoutAsset: 3,
        });

        expect(result.byService).toEqual([
          { serviceId, service: 'Serviço analisado', count: 3 },
        ]);
        expect(result.byAssetCategory).toEqual([
          expect.objectContaining({ assetCategoryId: categoryId, count: 3 }),
        ]);
        expect(result.byActivity.map((a) => a.activity).sort()).toEqual([
          'CLEANING',
          'CONSTRUCTION',
          'TREE',
        ]);
        // States come back in workflow order, not by count.
        expect(result.byStatus.map((s) => s.category)).toEqual([
          'OPEN',
          'DONE',
          'CANCELLED',
        ]);
      });
    });

    it('reports the time series, SLA, satisfaction and the open backlog', async () => {
      await run(async () => {
        const result = await analytics.getAnalytics({ serviceId });

        // Bucket labels depend on the database timezone, so assert the totals.
        const sum = (key: 'created' | 'completed') =>
          result.timeSeries.reduce((acc, point) => acc + point[key], 0);
        expect(sum('created')).toBe(3);
        expect(sum('completed')).toBe(1);

        // Everything happened within the test run: hours are ~0 but present.
        expect(result.sla.avgToCompleteHours).toBeGreaterThanOrEqual(0);
        expect(result.sla.p90ToCompleteHours).toBeGreaterThanOrEqual(0);
        expect(result.sla.avgFirstResponseHours).toBeGreaterThanOrEqual(0);

        expect(result.satisfaction).toMatchObject({
          average: 4,
          count: 1,
          responseRate: 100,
        });

        // Only the order that is neither DONE nor CANCELLED counts as backlog.
        expect(result.aging).toMatchObject({ openTotal: 1, upTo3Days: 1 });
        expect(result.aging.over30Days).toBe(0);
      });
    });

    it('narrows by origin, activity, priority and state category', async () => {
      await run(async () => {
        const citizen = await analytics.getAnalytics({
          serviceId,
          origin: 'CITIZEN',
        });
        expect(citizen.summary.total).toBe(2);

        const staff = await analytics.getAnalytics({
          serviceId,
          origin: 'STAFF',
        });
        expect(staff.summary.total).toBe(1);
        expect(staff.summary.done).toBe(1);

        const tree = await analytics.getAnalytics({
          serviceId,
          activity: 'TREE',
        });
        expect(tree.summary).toMatchObject({ total: 1, cancelled: 1 });

        const high = await analytics.getAnalytics({
          serviceId,
          priority: 'HIGH',
        });
        expect(high.summary.total).toBe(1);

        const open = await analytics.getAnalytics({
          serviceId,
          stateCategory: 'OPEN',
        });
        expect(open.summary).toMatchObject({ total: 1, open: 1, done: 0 });
        // The backlog is already restricted to open states, so it does not change.
        expect(open.aging.openTotal).toBe(1);
      });
    });

    it('scopes by asset category and returns zeros when nothing matches', async () => {
      await run(async () => {
        const byCategory = await analytics.getAnalytics({
          assetCategoryId: categoryId,
        });
        expect(byCategory.summary.total).toBe(3);

        // A category with no service behind it must not fall back to "no filter".
        const empty = await analytics.getAnalytics({
          assetCategoryId: randomUUID(),
        });
        expect(empty.summary.total).toBe(0);
        expect(empty.timeSeries).toEqual([]);
        expect(empty.aging.openTotal).toBe(0);
        expect(empty.sla.avgToCompleteHours).toBeNull();
      });
    });

    it('honours the date range', async () => {
      await run(async () => {
        const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);

        const future = await analytics.getAnalytics({
          serviceId,
          startDate: tomorrow.toISOString(),
        });
        expect(future.summary.total).toBe(0);

        const untilNow = await analytics.getAnalytics({
          serviceId,
          endDate: tomorrow.toISOString(),
          bucket: 'month',
        });
        expect(untilNow.summary.total).toBe(3);
        expect(untilNow.timeSeries).toHaveLength(1);
      });
    });
  });

  describe('abuse report', () => {
    const abuse = new ServiceOrdersAbuseService(prisma);

    // Scoped to this service so the shared tenant does not leak into the numbers.
    let serviceId: string;
    let categoryId: string;
    let cancelledStateId: string;
    /** The five orders that share a CPF (typed both formatted and raw). */
    let repeatOrderIds: string[];

    const SHARED_CONTACT = '(44) 99999-0001';
    const SHARED_ADDRESS = 'Rua das Flores, 100';
    const SHARED_EMAIL = 'Abuso@Example.com';

    beforeAll(async () => {
      await run(async () => {
        const workflowId = await workflows.ensureDefaultWorkflowId();
        const workflow = await workflows.findOne(workflowId);
        cancelledStateId = workflow.states.find(
          (s) => s.name === 'Cancelado',
        )!.id;

        const category = await prisma.client.assetCategory.create({
          data: {
            tenantId,
            kind: 'DUMPSTER',
            name: `cat-${randomUUID().slice(0, 8)}`,
          },
        });
        categoryId = category.id;

        const service = await services.create({
          code: `svc-${randomUUID().slice(0, 8)}`,
          name: 'Serviço fiscalizado',
          assetCategoryId: category.id,
          allowsCitizenRequest: true,
        });
        serviceId = service.id;

        const open = (dto: Record<string, any>, userId?: string) =>
          orders.create(
            {
              serviceId,
              requesterName: 'Reincidente',
              activity: 'CONSTRUCTION',
              ...dto,
            } as any,
            userId,
          );

        // Same person, CPF typed with and without punctuation — must collapse into
        // a single group.
        const cpfVariants = [
          '111.222.333-44',
          '111.222.333-44',
          '111.222.333-44',
          '11122233344',
          '11122233344',
        ];
        repeatOrderIds = [];
        for (const [index, cpf] of cpfVariants.entries()) {
          const order = await open({
            requesterCpf: cpf,
            requesterContact: SHARED_CONTACT,
            requesterEmail: SHARED_EMAIL,
            address: SHARED_ADDRESS,
            // One order on another activity, to exercise the activity filter.
            ...(index === 4 ? { activity: 'CLEANING' } : {}),
          });
          repeatOrderIds.push(order.id);
        }

        // Different CPF, same phone: the "same line, many CPFs" pattern.
        await open({
          requesterCpf: '555.666.777-88',
          requesterContact: SHARED_CONTACT,
          address: 'Rua Isolada, 9',
        });

        // Control: unique in every dimension and opened internally (STAFF).
        await open(
          {
            requesterCpf: '999.888.777-66',
            requesterContact: '(44) 98888-0002',
            requesterEmail: 'unico@example.com',
            address: 'Rua Tranquila, 1',
          },
          randomUUID(),
        );
      });
    });

    it('groups by normalized CPF and flags the burst', async () => {
      await run(async () => {
        const report = await abuse.getAbuseReport({ serviceId });

        expect(report.summary.totalOrders).toBe(7);

        // The five orders collapse into one entry despite the CPF formatting.
        expect(report.rankingCpf).toHaveLength(1);
        const [cpf] = report.rankingCpf;
        expect(cpf.key).toBe('11122233344');
        expect(cpf.total).toBe(5);
        // 5 orders is under the default volume threshold (6) — the burst catches it.
        expect(cpf.reasons).toEqual(['BURST']);
        expect(cpf.maxInWindow).toBe(5);
        expect(cpf.orders).toHaveLength(5);

        // Only the control order stays out of every ranking.
        expect(report.summary.flaggedOrders).toBe(6);
      });
    });

    it('exposes the cross-signals (same phone, different CPFs)', async () => {
      await run(async () => {
        const report = await abuse.getAbuseReport({ serviceId });

        const contact = report.rankingContact.find(
          (item) => item.key === '44999990001',
        )!;
        expect(contact.total).toBe(6);
        expect(contact.distinct.cpfs).toBe(2);
        expect(contact.distinct.addresses).toBe(2);
        // Over the default contact threshold (4) *and* a burst.
        expect(contact.reasons).toEqual(['VOLUME', 'BURST']);

        const address = report.rankingAddress.find((item) =>
          item.key.startsWith('rua das flores'),
        )!;
        expect(address.total).toBe(5);
        expect(address.distinct.cpfs).toBe(1);

        // E-mail is matched case-insensitively.
        const email = report.rankingEmail.find(
          (item) => item.key === 'abuso@example.com',
        )!;
        expect(email.total).toBe(5);
        expect(email.label).toBe(SHARED_EMAIL);
      });
    });

    it('honours the configurable thresholds', async () => {
      await run(async () => {
        // Burst effectively disabled: only the volume rule remains.
        const volumeOnly = await abuse.getAbuseReport({
          serviceId,
          burstThreshold: 100,
          cpfThreshold: 4,
        });
        expect(volumeOnly.rankingCpf[0].reasons).toEqual(['VOLUME']);

        // Raising the CPF threshold above the group size clears the ranking.
        const quiet = await abuse.getAbuseReport({
          serviceId,
          burstThreshold: 100,
          cpfThreshold: 10,
        });
        expect(quiet.rankingCpf).toEqual([]);

        // A narrower burst window breaks the group apart.
        const narrow = await abuse.getAbuseReport({
          serviceId,
          cpfThreshold: 100,
          burstThreshold: 6,
        });
        expect(narrow.rankingCpf).toEqual([]);
      });
    });

    it('counts cancellations and can leave them out', async () => {
      await run(async () => {
        for (const id of repeatOrderIds.slice(0, 2)) {
          await orders.transition(id, {
            toStateId: cancelledStateId,
            note: 'Pedido duplicado.',
          });
        }

        const withCancelled = await abuse.getAbuseReport({ serviceId });
        expect(withCancelled.rankingCpf[0]).toMatchObject({
          total: 5,
          cancelled: 2,
          cancellationRate: 40,
        });

        const without = await abuse.getAbuseReport({
          serviceId,
          includeCancelled: false,
        });
        expect(without.summary.totalOrders).toBe(5);
        expect(without.rankingCpf[0]).toMatchObject({
          total: 3,
          cancelled: 0,
        });
      });
    });

    it('applies the period, origin, activity and asset-category filters', async () => {
      await run(async () => {
        const otherYear = await abuse.getAbuseReport({ serviceId, year: 2000 });
        expect(otherYear.summary.totalOrders).toBe(0);
        expect(otherYear.rankingCpf).toEqual([]);
        expect(otherYear.period.year).toBe(2000);

        const citizen = await abuse.getAbuseReport({
          serviceId,
          origin: 'CITIZEN',
        });
        expect(citizen.summary.totalOrders).toBe(6);

        const staff = await abuse.getAbuseReport({
          serviceId,
          origin: 'STAFF',
        });
        expect(staff.summary.totalOrders).toBe(1);
        expect(staff.rankingCpf).toEqual([]);

        const construction = await abuse.getAbuseReport({
          serviceId,
          activity: 'CONSTRUCTION',
        });
        expect(construction.summary.totalOrders).toBe(6);

        // The asset category reaches the same orders through the service.
        const byCategory = await abuse.getAbuseReport({
          assetCategoryId: categoryId,
        });
        expect(byCategory.summary.totalOrders).toBe(7);

        const unknownCategory = await abuse.getAbuseReport({
          assetCategoryId: randomUUID(),
        });
        expect(unknownCategory.summary.totalOrders).toBe(0);
      });
    });
  });
});
