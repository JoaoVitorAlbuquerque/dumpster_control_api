import { randomUUID } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Role } from '@prisma/client';

import { GeocodeQueue } from 'src/queues/geocode.queue';
import { MailQueue } from 'src/queues/mail.queue';
import { PrismaService } from 'src/shared/database/prisma.service';
import { DomainEventBus } from 'src/shared/events/event-bus.service';
import { ExternalEventPublisher } from 'src/shared/events/external-event-publisher';
import { AppLogger } from 'src/shared/observability/app-logger.service';
import { StorageService } from 'src/shared/storage/storage.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { ServiceOrdersService } from 'src/modules/services/service-orders.service';
import { ServicesService } from 'src/modules/services/services.service';
import { WorkflowsService } from 'src/modules/services/workflows.service';
import { AssetCostsService } from './asset-costs.service';
import { AssetExpenseService } from './asset-expense.service';
import { AssetsService } from './assets.service';
import { FuelingService } from './fueling.service';
import { MaintenancePlanService } from './maintenance-plan.service';
import { MaintenanceService } from './maintenance.service';

/**
 * Maintenance, fuel and cost of ownership. Runs against the database configured in
 * .env; S3 and the queues are stubbed, so the suite makes no external calls.
 */
describe('Asset maintenance and costs (integration)', () => {
  const ctx = new TenantContextService();
  const prisma = new PrismaService(ctx);

  const storage = {
    getUploadUrl: jest.fn().mockResolvedValue('https://s3.example/put'),
    getDownloadUrl: jest.fn().mockResolvedValue('https://s3.example/get'),
    getPublicUploadUrl: jest.fn().mockResolvedValue('https://s3.example/put'),
    getPublicFileUrl: jest.fn().mockResolvedValue('https://cdn.example/x'),
    deletePublicObject: jest.fn().mockResolvedValue(undefined),
  } as unknown as StorageService;

  const assets = new AssetsService(prisma, storage, ctx);
  const maintenance = new MaintenanceService(prisma, ctx);
  const plans = new MaintenancePlanService(prisma, ctx);
  const fuelings = new FuelingService(prisma, ctx);
  const expenses = new AssetExpenseService(prisma, ctx);
  const costs = new AssetCostsService(prisma);

  // Only needed to park an asset inside an open service order.
  const workflows = new WorkflowsService(prisma, ctx);
  const services = new ServicesService(prisma, workflows, ctx, assets, storage);
  const logger = new AppLogger(ctx);
  const orders = new ServiceOrdersService(
    prisma,
    ctx,
    new DomainEventBus(
      new EventEmitter2({ wildcard: true, delimiter: '.' }),
      ctx,
      new ExternalEventPublisher(logger),
      logger,
    ),
    { enqueueServiceOrder: jest.fn() } as unknown as GeocodeQueue,
    { sendServiceOrderEmail: jest.fn() } as unknown as MailQueue,
  );

  let tenantId: string;

  const run = <T>(cb: () => Promise<T>): Promise<T> =>
    ctx.run({ tenantId, role: Role.ADMIN }, async () => await cb());

  const makeVehicle = (odometer?: number) =>
    assets.create({
      kind: 'VEHICLE',
      code: `VEI-${randomUUID().slice(0, 6)}`,
      name: 'Caminhão',
      ...(odometer != null ? { vehicle: { odometer } } : {}),
    } as any);

  beforeAll(async () => {
    await prisma.$connect();
    const tenant = await prisma.tenant.create({
      data: { slug: `mnt-${randomUUID()}`, name: 'Prefeitura Manutenção' },
    });
    tenantId = tenant.id;
  });

  afterAll(async () => {
    await prisma.tenant.delete({ where: { id: tenantId } });
    await prisma.$disconnect();
  });

  describe('maintenance lifecycle', () => {
    it('locks the asset while in the workshop and releases it on finish', async () => {
      await run(async () => {
        const asset = await makeVehicle(80000);

        const opened = await maintenance.create({
          assetId: asset.id,
          type: 'PREVENTIVE',
          title: 'Troca de óleo',
        });
        expect(opened.status).toBe('SCHEDULED');
        // Scheduling alone must not take the asset out of service.
        expect((await assets.findOne(asset.id)).status).toBe('AVAILABLE');

        const started = await maintenance.start(opened.id);
        expect(started.status).toBe('IN_PROGRESS');
        expect((await assets.findOne(asset.id)).status).toBe('MAINTENANCE');

        // While in the workshop it must not be offered to a service order.
        const available = await assets.findAvailable();
        expect(available.map((a) => a.id)).not.toContain(asset.id);

        const finished = await maintenance.finish(opened.id, {
          partsCost: 250.5,
          laborCost: 120,
          meterReading: 80500,
          supplier: 'Oficina Central',
        });

        expect(finished.status).toBe('DONE');
        expect(finished.totalCost).toBe(370.5);
        expect(finished.downtimeHours).toBeGreaterThanOrEqual(0);
        expect((await assets.findOne(asset.id)).status).toBe('AVAILABLE');
        // The closing reading rolls the odometer forward.
        expect((await assets.findOne(asset.id)).vehicle?.odometer).toBe(80500);
      });
    });

    it('refuses to start on an asset held by an open service order, naming it', async () => {
      await run(async () => {
        const category = await prisma.client.assetCategory.create({
          data: {
            tenantId,
            kind: 'DUMPSTER',
            name: `cat-${randomUUID().slice(0, 8)}`,
          },
        });
        const asset = await assets.create({
          kind: 'DUMPSTER',
          code: `CAC-${randomUUID().slice(0, 6)}`,
          name: 'Caçamba',
          categoryId: category.id,
        } as any);

        const service = await services.create({
          code: `svc-${randomUUID().slice(0, 8)}`,
          name: 'Coleta',
          assetCategoryId: category.id,
        });
        const order = await orders.create({
          serviceId: service.id,
          requesterName: 'Fulano',
          activity: 'CLEANING',
          assetId: asset.id,
        });

        const job = await maintenance.create({
          assetId: asset.id,
          type: 'CORRECTIVE',
          title: 'Solda na lateral',
        });

        // A 409 that does not say which order is holding the asset leaves the
        // operator hunting; the protocol has to be in the message.
        await expect(maintenance.start(job.id)).rejects.toThrow(
          new RegExp(order.protocol),
        );
        await expect(maintenance.start(job.id)).rejects.toBeInstanceOf(
          ConflictException,
        );
      });
    });

    it('requires a reason to cancel and frees the asset when it was locked', async () => {
      await run(async () => {
        const asset = await makeVehicle();
        const job = await maintenance.create({
          assetId: asset.id,
          type: 'CORRECTIVE',
          title: 'Revisão elétrica',
          startNow: true,
        });

        expect(job.status).toBe('IN_PROGRESS');
        expect((await assets.findOne(asset.id)).status).toBe('MAINTENANCE');

        const cancelled = await maintenance.cancel(job.id, {
          reason: 'Peça indisponível.',
        });

        expect(cancelled.status).toBe('CANCELLED');
        expect((await assets.findOne(asset.id)).status).toBe('AVAILABLE');
        await expect(maintenance.finish(job.id, {})).rejects.toBeInstanceOf(
          BadRequestException,
        );
      });
    });
  });

  describe('fuelings', () => {
    it('rejects assets that do not burn fuel', async () => {
      await run(async () => {
        const dumpster = await assets.create({
          kind: 'DUMPSTER',
          code: `CAC-${randomUUID().slice(0, 6)}`,
          name: 'Caçamba',
        } as any);

        await expect(
          fuelings.create(dumpster.id, {
            filledAt: new Date().toISOString(),
            liters: 30,
            pricePerLiter: 6,
            meterReading: 100,
          }),
        ).rejects.toBeInstanceOf(BadRequestException);
      });
    });

    it('computes the total, moves the odometer and refuses a reading that goes back', async () => {
      await run(async () => {
        const asset = await makeVehicle(100000);

        const first = await fuelings.create(asset.id, {
          filledAt: '2026-07-01T10:00:00.000Z',
          liters: 50,
          pricePerLiter: 6,
          meterReading: 100400,
        });

        // Derived server-side: a total sent by the client is never trusted.
        expect(first.totalCost).toBe(300);
        expect((await assets.findOne(asset.id)).vehicle?.odometer).toBe(100400);

        await expect(
          fuelings.create(asset.id, {
            filledAt: '2026-07-05T10:00:00.000Z',
            liters: 10,
            pricePerLiter: 6,
            meterReading: 99000,
          }),
        ).rejects.toBeInstanceOf(BadRequestException);
      });
    });

    it('only reports consumption between two full tanks', async () => {
      await run(async () => {
        const asset = await makeVehicle(0);

        await fuelings.create(asset.id, {
          filledAt: '2026-07-01T10:00:00.000Z',
          liters: 40,
          pricePerLiter: 6,
          meterReading: 1000,
        });
        // Partial fill: the litres left in the tank are unknown.
        await fuelings.create(asset.id, {
          filledAt: '2026-07-05T10:00:00.000Z',
          liters: 20,
          pricePerLiter: 6,
          meterReading: 1300,
          fullTank: false,
        });
        await fuelings.create(asset.id, {
          filledAt: '2026-07-10T10:00:00.000Z',
          liters: 50,
          pricePerLiter: 6,
          meterReading: 1400,
        });

        // Newest first.
        const [third, partial, first] = await fuelings.findAll(asset.id);

        expect(first.kmPerLiter).toBeNull(); // nothing before it
        expect(partial.kmPerLiter).toBeNull(); // not a full tank
        // 1400 - 1000 = 400 km on the 50 L that filled it back up.
        expect(third.kmPerLiter).toBe(8);
      });
    });
  });

  describe('preventive plans', () => {
    it('flags a plan as DUE once the interval is consumed', async () => {
      await run(async () => {
        const asset = await makeVehicle(50000);

        const plan = await plans.create({
          name: 'Troca de óleo',
          assetId: asset.id,
          everyKm: 10000,
        });

        // Never serviced: measured from the whole meter, so it is already due.
        const initial = await plans.listDue({ assetId: asset.id });
        expect(initial[0]).toMatchObject({
          planId: plan.id,
          status: 'DUE',
          basedOn: 'NEVER_SERVICED',
        });

        // Register the service at 50.000 km — the cycle restarts from there.
        const job = await maintenance.create({
          assetId: asset.id,
          type: 'PREVENTIVE',
          title: 'Troca de óleo',
          planId: plan.id,
          startNow: true,
        });
        await maintenance.finish(job.id, { meterReading: 50000 });

        const afterService = await plans.listDue({ assetId: asset.id });
        expect(afterService[0]).toMatchObject({
          status: 'OK',
          basedOn: 'LAST_MAINTENANCE',
          kmRemaining: 10000,
        });

        // 5.000 km later: still fine.
        await fuelings.create(asset.id, {
          filledAt: new Date().toISOString(),
          liters: 40,
          pricePerLiter: 6,
          meterReading: 55000,
        });
        expect((await plans.listDue({ assetId: asset.id }))[0]).toMatchObject({
          status: 'OK',
          kmRemaining: 5000,
        });

        // Past the interval: due again.
        await fuelings.create(asset.id, {
          filledAt: new Date().toISOString(),
          liters: 40,
          pricePerLiter: 6,
          meterReading: 60500,
        });
        expect((await plans.listDue({ assetId: asset.id }))[0]).toMatchObject({
          status: 'DUE',
          kmRemaining: -500,
        });
      });
    });

    it('demands exactly one target and at least one interval', async () => {
      await run(async () => {
        const asset = await makeVehicle();

        await expect(
          plans.create({ name: 'Sem alvo', everyKm: 1000 }),
        ).rejects.toBeInstanceOf(BadRequestException);

        await expect(
          plans.create({ name: 'Sem intervalo', assetId: asset.id }),
        ).rejects.toBeInstanceOf(BadRequestException);

        await expect(plans.findOne(randomUUID())).rejects.toBeInstanceOf(
          NotFoundException,
        );
      });
    });
  });

  describe('cost of ownership', () => {
    it('adds up maintenance, fuel and expenses for one asset', async () => {
      await run(async () => {
        const asset = await makeVehicle(200000);

        const job = await maintenance.create({
          assetId: asset.id,
          type: 'CORRECTIVE',
          title: 'Troca de embreagem',
          startNow: true,
        });
        await maintenance.finish(job.id, { partsCost: 1200, laborCost: 800 });

        await fuelings.create(asset.id, {
          filledAt: new Date().toISOString(),
          liters: 100,
          pricePerLiter: 6,
          meterReading: 200800,
        });

        await expenses.create(asset.id, {
          category: 'LICENSING',
          amount: 350.75,
          incurredAt: new Date().toISOString(),
          description: 'IPVA 2026',
        });

        const report = await costs.findForAsset(asset.id, {});

        expect(report.summary).toMatchObject({
          maintenance: 2000,
          fuel: 600,
          expenses: 350.75,
          total: 2950.75,
          maintenanceCount: 1,
        });
        expect(report.byExpenseCategory).toEqual([
          { category: 'LICENSING', amount: 350.75, count: 1 },
        ]);
        expect(report.fuel.liters).toBe(100);
        expect(report.meters.current).toBe(200800);
      });
    });

    it('ranks assets and keeps the numbers inside the tenant', async () => {
      await run(async () => {
        const asset = await makeVehicle();
        await expenses.create(asset.id, {
          category: 'FINE',
          amount: 195.23,
          incurredAt: new Date().toISOString(),
        });

        const ranking = await costs.ranking({});
        const row = ranking.data.find((item) => item.asset.id === asset.id);

        expect(row?.expenses).toBe(195.23);
        expect(ranking.data.length).toBeGreaterThan(0);
        // Ordered by what costs most — the replace/repair question.
        expect(ranking.data[0].total).toBeGreaterThanOrEqual(
          ranking.data[ranking.data.length - 1].total,
        );
      });
    });

    it('does not leak costs across tenants', async () => {
      const other = await prisma.tenant.create({
        data: { slug: `mnt-b-${randomUUID()}`, name: 'Outra Prefeitura' },
      });

      try {
        const mine = await run(() => costs.ranking({}));
        const theirs = await ctx.run(
          { tenantId: other.id, role: Role.ADMIN },
          () => costs.ranking({}),
        );

        expect(mine.data.length).toBeGreaterThan(0);
        expect(theirs.data).toEqual([]);
      } finally {
        await prisma.tenant.delete({ where: { id: other.id } });
      }
    });
  });
});
