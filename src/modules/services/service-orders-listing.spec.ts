import { randomUUID } from 'node:crypto';

import { BadRequestException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Role } from '@prisma/client';

import { AssetsService } from 'src/modules/assets/assets.service';
import { ReportsService } from 'src/modules/reports/reports.service';
import { GeocodeQueue } from 'src/queues/geocode.queue';
import { MailQueue } from 'src/queues/mail.queue';
import { PrismaService } from 'src/shared/database/prisma.service';
import { DomainEventBus } from 'src/shared/events/event-bus.service';
import { ExternalEventPublisher } from 'src/shared/events/external-event-publisher';
import { AppLogger } from 'src/shared/observability/app-logger.service';
import { StorageService } from 'src/shared/storage/storage.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import {
  endOfDay,
  startOfDay,
  todayInBrazil,
} from 'src/shared/utils/day-bounds';
import {
  fetchServiceOrderPdfRows,
  parseIdList,
  selectionWhere,
  todayWhere,
} from './service-orders-pdf.query';
import { ServiceOrdersService } from './service-orders.service';
import { ServicesService } from './services.service';
import { WorkflowsService } from './workflows.service';

describe('day bounds', () => {
  it('reads a bare date as that day in Brazil time, not in UTC', () => {
    expect(startOfDay('2026-12-06').toISOString()).toBe(
      '2026-12-06T03:00:00.000Z',
    );
    expect(endOfDay('2026-12-06').toISOString()).toBe(
      '2026-12-07T02:59:59.999Z',
    );
  });

  it('keeps an explicit timestamp as-is', () => {
    expect(startOfDay('2026-12-06T10:00:00.000Z').toISOString()).toBe(
      '2026-12-06T10:00:00.000Z',
    );
  });

  it('names "today" by the Brazil calendar even when UTC is already tomorrow', () => {
    // 01:30 UTC on the 7th is still 22:30 on the 6th in Brasília.
    expect(todayInBrazil(new Date('2026-12-07T01:30:00.000Z'))).toBe(
      '2026-12-06',
    );
  });
});

describe('parseIdList', () => {
  const a = randomUUID();
  const b = randomUUID();

  it('splits, trims and de-duplicates', () => {
    expect(parseIdList(` ${a}, ${b} ,${a}`)).toEqual([a, b]);
  });

  it('returns an empty list for no input', () => {
    expect(parseIdList(undefined)).toEqual([]);
    expect(parseIdList('')).toEqual([]);
  });

  it('answers 400 for something that is not a UUID', () => {
    expect(() => parseIdList(`${a},nope`)).toThrow(BadRequestException);
  });

  it('answers 400 beyond the cap', () => {
    const many = Array.from({ length: 501 }, () => randomUUID()).join(',');

    expect(() => parseIdList(many)).toThrow(BadRequestException);
  });
});

describe('ReportsService SERVICE_ORDERS_PDF filters', () => {
  const ctx = new TenantContextService();
  const reports = new ReportsService(
    null as any,
    null as any,
    null as any,
    ctx,
    null as any,
  );

  it.each([
    ['no filters', undefined],
    ['no ids', {}],
    ['an empty list', { ids: [] }],
    ['ids that are not an array', { ids: 'a,b' }],
    ['ids that are not UUIDs', { ids: ['nope'] }],
  ])('refuses %s before queueing anything', async (_label, filters) => {
    await expect(
      ctx.run({ tenantId: randomUUID() }, () =>
        reports.request('SERVICE_ORDERS_PDF', filters as any),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

/**
 * Server-side listing filters and the PDF rows, against the database in .env.
 */
describe('Service orders listing and PDF (integration)', () => {
  const ctx = new TenantContextService();
  const prisma = new PrismaService(ctx);
  const workflows = new WorkflowsService(prisma, ctx);
  const storage = {} as unknown as StorageService;
  const assets = new AssetsService(prisma, storage, ctx);
  const services = new ServicesService(prisma, workflows, ctx, assets, storage);
  const logger = new AppLogger(ctx);
  const eventBus = new DomainEventBus(
    new EventEmitter2({ wildcard: true, delimiter: '.' }),
    ctx,
    new ExternalEventPublisher(logger),
    logger,
  );
  const orders = new ServiceOrdersService(
    prisma,
    ctx,
    eventBus,
    { enqueueServiceOrder: jest.fn() } as unknown as GeocodeQueue,
    { sendServiceOrderEmail: jest.fn() } as unknown as MailQueue,
  );

  let tenantId: string;
  let otherTenantId: string;
  let operatorId: string;
  let serviceId: string;
  // Opened before today / today / today and assigned to the operator.
  let oldOrderId: string;
  let freshOrderId: string;
  let assignedOrderId: string;
  let foreignOrderId: string;

  const run = <T>(cb: () => Promise<T>, tenant = tenantId): Promise<T> =>
    ctx.run({ tenantId: tenant, role: Role.ADMIN }, async () => await cb());

  const ids = (rows: { id: string }[]) => rows.map((r) => r.id).sort();

  beforeAll(async () => {
    await prisma.$connect();

    const t = await prisma.tenant.create({
      data: { slug: `ls-${randomUUID()}`, name: 'Prefeitura de Listagem' },
    });
    tenantId = t.id;

    const other = await prisma.tenant.create({
      data: { slug: `ls-${randomUUID()}`, name: 'Outra Prefeitura' },
    });
    otherTenantId = other.id;

    const operator = await prisma.account.create({
      data: {
        tenantId,
        name: 'Operadora',
        email: `op-${randomUUID()}@example.com`,
        cpf: randomUUID().slice(0, 11),
        password: 'x',
        role: Role.OPERATOR,
        passwordInitializedAt: new Date(),
      },
    });
    operatorId = operator.id;

    await run(async () => {
      const service = await services.create({
        code: `svc-${randomUUID().slice(0, 8)}`,
        name: 'Limpeza',
      });
      serviceId = service.id;

      const old = await orders.create({ serviceId, requesterName: 'Antiga' });
      oldOrderId = old.id;
      await prisma.client.serviceOrder.update({
        where: { id: old.id },
        // 36h back is before today's start in Brasília at any hour of the day.
        data: { createdAt: new Date(Date.now() - 36 * 60 * 60 * 1000) },
      });

      freshOrderId = (
        await orders.create({ serviceId, requesterName: 'Recente' })
      ).id;

      assignedOrderId = (
        await orders.create({ serviceId, requesterName: 'Atribuída' })
      ).id;
      await prisma.client.serviceOrder.update({
        where: { id: assignedOrderId },
        data: { assignedToId: operatorId },
      });
    });

    await run(async () => {
      const service = await services.create({
        code: `svc-${randomUUID().slice(0, 8)}`,
        name: 'Outro serviço',
      });

      foreignOrderId = (
        await orders.create({
          serviceId: service.id,
          requesterName: 'De outra prefeitura',
        })
      ).id;
    }, otherTenantId);
  });

  afterAll(async () => {
    await prisma.tenant.delete({ where: { id: tenantId } });
    await prisma.tenant.delete({ where: { id: otherTenantId } });
    await prisma.$disconnect();
  });

  const list = (extra: Record<string, any> = {}) =>
    run(() => orders.findAll({ page: 1, limit: 50, serviceId, ...extra }));

  it('filters by period on the server, with an inclusive end day', async () => {
    const today = todayInBrazil();

    const fromToday = await list({ startDate: today });
    expect(ids(fromToday.data)).toEqual([freshOrderId, assignedOrderId].sort());
    expect(fromToday.totalCount).toBe(2);

    // endDate is the whole of that day: an order opened today is still in.
    const upToToday = await list({ endDate: today });
    expect(upToToday.totalCount).toBe(3);

    const beforeToday = await list({ endDate: '2000-01-01' });
    expect(beforeToday.totalCount).toBe(0);
  });

  it('lists only orders without an operator for assignedToId=null', async () => {
    const unassigned = await list({ assignedToId: 'null' });

    expect(ids(unassigned.data)).toEqual([oldOrderId, freshOrderId].sort());

    const mine = await list({ assignedToId: operatorId });

    expect(ids(mine.data)).toEqual([assignedOrderId]);
  });

  it('paginates with a total that ignores the page', async () => {
    const page = await run(() =>
      orders.findAll({ page: 2, limit: 2, serviceId }),
    );

    expect(page.totalCount).toBe(3);
    expect(page.data).toHaveLength(1);
  });

  it('keeps the selection PDF inside the tenant', async () => {
    const rows = await run(() =>
      fetchServiceOrderPdfRows(
        prisma,
        selectionWhere([freshOrderId, foreignOrderId]),
      ),
    );

    // The other prefeitura's order is invisible, not a 403: it simply is not there.
    expect(rows.map((r) => r.requesterName)).toEqual(['Recente']);
    expect(rows[0]).toMatchObject({
      serviceName: 'Limpeza',
      assignedToName: undefined,
    });
    expect(rows[0].stateName).toEqual(expect.any(String));
  });

  it("limits the 'today' PDF to today and narrows to a selection", async () => {
    const allToday = await run(() =>
      fetchServiceOrderPdfRows(prisma, todayWhere({ serviceId })),
    );

    expect(allToday.map((r) => r.requesterName).sort()).toEqual([
      'Atribuída',
      'Recente',
    ]);

    const selected = await run(() =>
      fetchServiceOrderPdfRows(
        prisma,
        // The old order is selected too, but it was not opened today.
        todayWhere({ ids: [freshOrderId, oldOrderId] }),
      ),
    );

    expect(selected.map((r) => r.requesterName)).toEqual(['Recente']);

    const withoutOperator = await run(() =>
      fetchServiceOrderPdfRows(
        prisma,
        todayWhere({ serviceId, assignedToId: 'null' }),
      ),
    );

    expect(withoutOperator.map((r) => r.requesterName)).toEqual(['Recente']);
  });

  it('renders both PDFs and refuses an empty selection', async () => {
    const selected = await run(() => orders.buildSelectedPdf([freshOrderId]));
    const today = await run(() => orders.buildTodayPdf({ serviceId }));

    expect(selected.subarray(0, 4).toString()).toBe('%PDF');
    expect(today.subarray(0, 4).toString()).toBe('%PDF');

    await expect(run(() => orders.buildSelectedPdf([]))).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
