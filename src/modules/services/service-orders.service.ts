import { randomBytes } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Activity,
  AssetEventType,
  AssetKind,
  Prisma,
  Role,
  ServiceOrderEventType,
  WorkflowStateCategory,
} from '@prisma/client';

import { GeocodeQueue } from 'src/queues/geocode.queue';
import { MailQueue, ServiceOrderMailData } from 'src/queues/mail.queue';
import { PrismaService } from 'src/shared/database/prisma.service';
import { getActivityRules } from 'src/shared/utils/get-activity-rules';
import { DomainEventName } from 'src/shared/events/domain-events';
import { DomainEventBus } from 'src/shared/events/event-bus.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import {
  AssignServiceOrderDto,
  CreateServiceOrderDto,
  PublicCreateServiceOrderDto,
  RateServiceOrderDto,
  TransitionServiceOrderDto,
} from './dto/service-order.dto';
import { buildServiceOrdersPdf } from 'src/shared/reports/build-service-orders-pdf';
import { endOfDay, startOfDay } from 'src/shared/utils/day-bounds';
import { requiresActivity } from './requires-activity';
import {
  buildOrderTiming,
  divergenceDurationHours,
} from './service-order-timeline';
import {
  fetchServiceOrderPdfRows,
  getOrganizationName,
  selectionWhere,
  TodayPdfFilters,
  todayWhere,
} from './service-orders-pdf.query';

/** Asset summary embedded in order payloads (enough to render a chip/row). */
const ASSET_SELECT = {
  select: { id: true, code: true, name: true, kind: true, status: true },
} as const;

export interface ServiceOrderFilters {
  serviceId?: string;
  stateId?: string;
  /** A UUID, or the literal `null` for orders without an operator. */
  assignedToId?: string;
  /** `createdAt` range; a bare `YYYY-MM-DD` covers the whole day (Brazil time). */
  startDate?: string;
  endDate?: string;
  page: number;
  limit: number;
}

@Injectable()
export class ServiceOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly events: DomainEventBus,
    private readonly geocodeQueue: GeocodeQueue,
    private readonly mailQueue: MailQueue,
  ) {}

  async create(dto: CreateServiceOrderDto, userId?: string) {
    const service = await this.loadActiveService(dto.serviceId);
    const activity = this.resolveActivity(service, dto.activity);
    const initial = await this.initialState(service.workflowId);

    const order = await this.prisma.client.serviceOrder.create({
      data: {
        tenantId: this.tenantContext.tenantId,
        serviceId: service.id,
        workflowId: service.workflowId,
        currentStateId: initial.id,
        protocol: this.generateProtocol(),
        requesterAccountId: userId ?? null,
        requesterName: dto.requesterName,
        requesterContact: dto.requesterContact ?? null,
        requesterCpf: dto.requesterCpf ?? null,
        requesterEmail: dto.requesterEmail ?? null,
        address: dto.address ?? null,
        // Coordinates are resolved asynchronously by the geocode worker.
        geocodeStatus: dto.address ? 'PENDING' : null,
        activity,
        priority: dto.priority ?? 'LOW',
        description: dto.description ?? null,
      },
    });

    await this.enqueueGeocode(order.id, order.address, order.tenantId);
    await this.notify(order, service.name, 'CREATED');

    await this.recordEvent(
      order.id,
      ServiceOrderEventType.CREATED,
      userId,
      null,
      initial.id,
      null,
    );

    await this.events.publish(DomainEventName.ServiceOrderCreated, {
      serviceOrderId: order.id,
      protocol: order.protocol,
      serviceId: service.id,
      public: false,
    });

    // Staff may already know which asset will serve the order; otherwise it is
    // assigned later, before execution.
    if (dto.assetId) {
      return this.assignAsset(order.id, dto.assetId, userId);
    }

    return this.findOne(order.id);
  }

  async createPublic(dto: PublicCreateServiceOrderDto) {
    const service = await this.loadActiveService(dto.serviceId);

    if (!service.allowsCitizenRequest) {
      throw new ForbiddenException(
        'This service does not accept citizen requests.',
      );
    }

    const activity = this.resolveActivity(service, dto.activity);
    const initial = await this.initialState(service.workflowId);

    const order = await this.prisma.client.serviceOrder.create({
      data: {
        tenantId: this.tenantContext.tenantId,
        serviceId: service.id,
        workflowId: service.workflowId,
        currentStateId: initial.id,
        protocol: this.generateProtocol(),
        requesterName: dto.name,
        requesterContact: dto.contact ?? null,
        requesterCpf: dto.cpf ?? null,
        requesterEmail: dto.email ?? null,
        address: dto.address ?? null,
        // Coordinates are resolved asynchronously by the geocode worker.
        geocodeStatus: dto.address ? 'PENDING' : null,
        activity,
        description: dto.description ?? null,
      },
    });

    await this.enqueueGeocode(order.id, order.address, order.tenantId);
    await this.notify(order, service.name, 'CREATED');

    await this.recordEvent(
      order.id,
      ServiceOrderEventType.CREATED,
      undefined,
      null,
      initial.id,
      null,
    );

    await this.events.publish(DomainEventName.ServiceOrderCreated, {
      serviceOrderId: order.id,
      protocol: order.protocol,
      serviceId: service.id,
      public: true,
    });

    return {
      protocol: order.protocol,
      status: initial.name,
      address: order.address,
      // Still PENDING here: the normalized address and coordinates arrive shortly
      // after, via the geocode worker (poll the protocol endpoint to display them).
      geocodeStatus: order.geocodeStatus,
    };
  }

  async findAll(filters: ServiceOrderFilters) {
    const where: Prisma.ServiceOrderWhereInput = {
      isActive: true,
      ...(filters.serviceId ? { serviceId: filters.serviceId } : {}),
      ...(filters.assignedToId
        ? {
            assignedToId:
              filters.assignedToId === 'null' ? null : filters.assignedToId,
          }
        : {}),
      ...(filters.stateId ? { currentStateId: filters.stateId } : {}),
      ...(filters.startDate || filters.endDate
        ? {
            createdAt: {
              ...(filters.startDate
                ? { gte: startOfDay(filters.startDate) }
                : {}),
              ...(filters.endDate ? { lte: endOfDay(filters.endDate) } : {}),
            },
          }
        : {}),
    };

    const [orders, totalCount] = await Promise.all([
      this.prisma.client.serviceOrder.findMany({
        where,
        include: {
          service: { select: { id: true, name: true } },
          assignedTo: { select: { id: true, name: true } },
          asset: ASSET_SELECT,
          // Enough for the list to flag a stuck order. The per-step timing needs every
          // event of every order, which belongs to the detail screen, not to a page of 20.
          _count: { select: { divergences: { where: { resolvedAt: null } } } },
        },
        skip: (filters.page - 1) * filters.limit,
        take: filters.limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.client.serviceOrder.count({ where }),
    ]);

    const stateMap = await this.getStatesMap(orders.map((o) => o.workflowId));

    const data = orders.map(({ _count, ...o }) => ({
      ...o,
      currentState: stateMap.get(o.currentStateId) ?? null,
      hasOpenDivergence: _count.divergences > 0,
    }));

    return { data, totalCount };
  }

  /** PDF of an explicit selection (ids already parsed by `parseIdList`). */
  async buildSelectedPdf(ids: string[]) {
    if (ids.length === 0) {
      throw new BadRequestException(
        'Selecione ao menos uma ordem de serviço para exportar.',
      );
    }

    const rows = await fetchServiceOrderPdfRows(
      this.prisma,
      selectionWhere(ids),
    );

    return buildServiceOrdersPdf(rows, {
      organization: await getOrganizationName(
        this.prisma,
        this.tenantContext.tenantId,
      ),
      subtitle: 'Relatório de Ordens de Serviço - Selecionadas',
    });
  }

  /** PDF of the orders opened today, optionally narrowed to a selection. */
  async buildTodayPdf(filters: TodayPdfFilters) {
    const rows = await fetchServiceOrderPdfRows(
      this.prisma,
      todayWhere(filters),
    );

    return buildServiceOrdersPdf(rows, {
      organization: await getOrganizationName(
        this.prisma,
        this.tenantContext.tenantId,
      ),
      subtitle: 'Relatório de Ordens de Serviço - Pedidos do dia',
    });
  }

  async findOne(id: string) {
    const order = await this.prisma.client.serviceOrder.findFirst({
      where: { id, isActive: true },
      include: {
        service: { select: { id: true, name: true } },
        assignedTo: { select: { id: true, name: true } },
        asset: ASSET_SELECT,
        events: { orderBy: { createdAt: 'asc' } },
        divergences: {
          orderBy: { createdAt: 'desc' },
          include: {
            openedBy: { select: { id: true, name: true } },
            resolvedBy: { select: { id: true, name: true } },
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException('Service order not found.');
    }

    const stateMap = await this.getStatesMap([order.workflowId]);

    return {
      ...order,
      currentState: stateMap.get(order.currentStateId) ?? null,
      // Derived from the events already loaded above — no extra query.
      timing: buildOrderTiming({
        events: order.events,
        divergences: order.divergences,
        states: stateMap,
      }),
      divergences: order.divergences.map((d) => ({
        ...d,
        isOpen: d.resolvedAt === null,
        durationHours: divergenceDurationHours(d),
        state: stateMap.get(d.stateId) ?? null,
      })),
      events: order.events.map((e) => ({
        ...e,
        fromState: e.fromStateId ? (stateMap.get(e.fromStateId) ?? null) : null,
        toState: e.toStateId ? (stateMap.get(e.toStateId) ?? null) : null,
      })),
    };
  }

  /**
   * Geocoded orders to plot on the operations map. Mirrors the requests map: an order
   * appears while it is being handled in the field and drops off the map once it
   * reaches a final state. Because workflows are configurable, membership is decided
   * by the *category* of the current state (default: IN_PROGRESS) rather than by a
   * hardcoded status name.
   */
  async findForMap(categories?: WorkflowStateCategory[]) {
    const wanted =
      categories && categories.length
        ? categories
        : [WorkflowStateCategory.IN_PROGRESS];

    const states = await this.prisma.client.workflowState.findMany({
      where: { category: { in: wanted } },
      select: { id: true, name: true, category: true },
    });

    if (states.length === 0) {
      return [];
    }

    const stateById = new Map(states.map((s) => [s.id, s]));

    const orders = await this.prisma.client.serviceOrder.findMany({
      where: {
        isActive: true,
        currentStateId: { in: states.map((s) => s.id) },
        geocodeStatus: 'DONE',
        latitude: { not: null },
        longitude: { not: null },
      },
      include: {
        service: { select: { id: true, name: true } },
        asset: ASSET_SELECT,
      },
      orderBy: { createdAt: 'desc' },
    });

    // Map-friendly shape, same contract style as GET /requests/map/delivered.
    return orders.map((o) => ({
      id: o.id,
      protocol: o.protocol,
      title: o.addressFormatted ?? o.address,
      address: o.address,
      addressFormatted: o.addressFormatted,
      lat: o.latitude,
      lng: o.longitude,
      insideCity: o.insideCity,
      service: o.service,
      asset: o.asset,
      status: stateById.get(o.currentStateId)?.name ?? null,
      statusCategory: stateById.get(o.currentStateId)?.category ?? null,
      priority: o.priority,
      assignedToId: o.assignedToId,
      scheduledFor: o.scheduledFor,
      createdAt: o.createdAt,
    }));
  }

  // ---- Asset assignment ----

  /**
   * Binds an asset to the order and locks it (status -> IN_USE).
   *
   * The lock is a conditional update (`updateMany` filtered by status AVAILABLE):
   * whichever concurrent request updates the row first wins, and the loser sees
   * count === 0 and gets a 409 — two admins can never grab the same asset.
   */
  async assignAsset(orderId: string, assetId: string, userId?: string) {
    const order = await this.loadOrder(orderId);
    const service = await this.loadActiveService(order.serviceId);

    const asset = await this.prisma.client.asset.findFirst({
      where: { id: assetId, deletedAt: null },
      select: { id: true, code: true, name: true, categoryId: true },
    });

    if (!asset) {
      throw new NotFoundException('Asset not found.');
    }

    if (
      service.assetCategoryId &&
      asset.categoryId !== service.assetCategoryId
    ) {
      throw new BadRequestException(
        'This asset does not belong to the category required by the service.',
      );
    }

    if (order.assetId === assetId) {
      return this.findOne(orderId);
    }

    const locked = await this.prisma.client.asset.updateMany({
      where: { id: assetId, status: 'AVAILABLE', deletedAt: null },
      data: { status: 'IN_USE' },
    });

    if (locked.count !== 1) {
      throw new ConflictException('This asset is no longer available.');
    }

    // Swapping assets: give the previous one back before pointing elsewhere.
    if (order.assetId) {
      await this.releaseAssetRow(order.assetId, orderId, userId);
    }

    await this.prisma.client.serviceOrder.update({
      where: { id: orderId },
      data: { assetId },
    });

    await this.recordEvent(
      orderId,
      ServiceOrderEventType.ASSET_ASSIGNED,
      userId,
      null,
      null,
      `Ativo ${asset.code} - ${asset.name}`,
    );

    await this.recordAssetEvent(assetId, AssetEventType.ASSIGNED, userId, {
      serviceOrderId: orderId,
      protocol: order.protocol,
    });

    return this.findOne(orderId);
  }

  /** Detaches the asset from the order and returns it to the pool. */
  async releaseAsset(orderId: string, userId?: string) {
    const order = await this.loadOrder(orderId);

    if (!order.assetId) {
      throw new BadRequestException('This order has no asset assigned.');
    }

    await this.releaseAssetRow(order.assetId, orderId, userId);

    await this.prisma.client.serviceOrder.update({
      where: { id: orderId },
      data: { assetId: null },
    });

    return this.findOne(orderId);
  }

  async assign(id: string, dto: AssignServiceOrderDto, userId?: string) {
    await this.loadOrder(id);

    const assignee = await this.prisma.client.account.findFirst({
      where: {
        id: dto.assignedToId,
        isActive: true,
        role: Role.OPERATOR,
      },
      select: { id: true },
    });
    if (!assignee) {
      throw new BadRequestException(
        'Active OPERATOR assignee account not found.',
      );
    }

    await this.prisma.client.serviceOrder.update({
      where: { id },
      data: { assignedToId: dto.assignedToId },
    });

    await this.recordEvent(
      id,
      ServiceOrderEventType.ASSIGNED,
      userId,
      null,
      null,
      null,
    );

    await this.events.publish(DomainEventName.ServiceOrderAssigned, {
      serviceOrderId: id,
      assignedToId: dto.assignedToId,
    });

    return this.findOne(id);
  }

  async transition(
    id: string,
    dto: TransitionServiceOrderDto,
    userId?: string,
  ) {
    const order = await this.loadOrder(id);

    const transition = await this.prisma.client.workflowTransition.findFirst({
      where: {
        workflowId: order.workflowId,
        fromStateId: order.currentStateId,
        toStateId: dto.toStateId,
      },
    });

    if (!transition) {
      throw new BadRequestException(
        'Transition not allowed from the current state.',
      );
    }

    const role = this.tenantContext.role;
    if (
      role !== Role.SUPER_ADMIN &&
      transition.allowedRoles.length > 0 &&
      (!role || !transition.allowedRoles.includes(role))
    ) {
      throw new ForbiddenException('Your role cannot perform this transition.');
    }

    const toState = await this.prisma.client.workflowState.findUnique({
      where: { id: dto.toStateId },
    });

    const service = await this.loadActiveService(order.serviceId);

    const blocking = await this.prisma.client.serviceOrderDivergence.findMany({
      where: { serviceOrderId: id, resolvedAt: null },
      select: { id: true, reason: true },
    });

    // Cancelling is deliberately exempt: a divergence with no solution (address does not
    // exist, duplicate request) would otherwise trap the order forever.
    const isCancelling = toState?.category === WorkflowStateCategory.CANCELLED;

    if (blocking.length > 0 && !isCancelling) {
      // 409, like the asset lock: the request is well formed, the resource state is what
      // refuses it. The reasons are named because a 409 that does not say what unblocks
      // it is a useless 409.
      throw new ConflictException(
        `This service order is blocked by ${blocking.length} open divergence(s): ${blocking
          .map((d) => d.reason)
          .join(
            ' | ',
          )}. Resolve them before moving forward, or cancel the order.`,
      );
    }

    // Services that consume an asset cannot start being executed without one.
    if (
      toState?.category === WorkflowStateCategory.IN_PROGRESS &&
      service.requiresAsset &&
      !order.assetId
    ) {
      throw new BadRequestException(
        'This service requires an asset before the order can be executed.',
      );
    }

    // The cancellation reason is sent to the requester, so it cannot be empty.
    if (
      toState?.category === WorkflowStateCategory.CANCELLED &&
      !dto.note?.trim()
    ) {
      throw new BadRequestException(
        'A reason (note) is required to cancel a service order.',
      );
    }

    const data: any = { currentStateId: dto.toStateId };
    if (toState?.category === 'DONE') {
      data.completedAt = new Date();
    }

    await this.prisma.client.serviceOrder.update({ where: { id }, data });

    // Reaching a final state frees the asset for other orders. `assetId` stays on
    // the order as the record of which asset served it.
    const reachedFinalState =
      toState?.category === WorkflowStateCategory.DONE ||
      toState?.category === WorkflowStateCategory.CANCELLED;

    if (reachedFinalState && order.assetId) {
      await this.releaseAssetRow(order.assetId, id, userId);
    }

    // A divergence left open on a cancelled order would keep accruing blocked hours
    // against an order nobody will ever touch again.
    if (isCancelling && blocking.length > 0) {
      await this.prisma.client.serviceOrderDivergence.updateMany({
        where: { serviceOrderId: id, resolvedAt: null },
        data: {
          resolvedAt: new Date(),
          resolvedById: userId ?? null,
          resolution: 'Encerrada automaticamente: OS cancelada.',
        },
      });
    }

    await this.recordEvent(
      id,
      ServiceOrderEventType.TRANSITION,
      userId,
      order.currentStateId,
      dto.toStateId,
      dto.note ?? null,
    );

    await this.events.publish(DomainEventName.ServiceOrderTransitioned, {
      serviceOrderId: id,
      fromStateId: order.currentStateId,
      toStateId: dto.toStateId,
    });

    if (toState?.category === 'DONE') {
      await this.events.publish(DomainEventName.ServiceOrderCompleted, {
        serviceOrderId: id,
        stateId: dto.toStateId,
      });
      await this.notify(order, service.name, 'COMPLETED');
    }

    if (toState?.category === WorkflowStateCategory.CANCELLED) {
      await this.notify(order, service.name, 'CANCELLED', dto.note);
    }

    return this.findOne(id);
  }

  // ---- Citizen portal (public) ----

  async findByProtocol(protocol: string) {
    const order = await this.prisma.client.serviceOrder.findFirst({
      where: { protocol },
      include: {
        service: { select: { name: true } },
        events: { orderBy: { createdAt: 'asc' } },
      },
    });

    if (!order) {
      throw new NotFoundException('Ordem de serviço não encontrada.');
    }

    const stateMap = await this.getStatesMap([order.workflowId]);
    const current = stateMap.get(order.currentStateId);

    return {
      protocol: order.protocol,
      service: order.service.name,
      status: current?.name ?? null,
      statusCategory: current?.category ?? null,
      requesterName: order.requesterName,
      activity: order.activity,
      address: order.address,
      // Geocode result so the citizen can see the pin on the tracking map.
      addressFormatted: order.addressFormatted,
      latitude: order.latitude,
      longitude: order.longitude,
      geocodeStatus: order.geocodeStatus,
      insideCity: order.insideCity,
      scheduledFor: order.scheduledFor,
      completedAt: order.completedAt,
      rating: order.rating,
      canRate:
        !!current?.isFinal &&
        current?.category === 'DONE' &&
        order.rating == null,
      createdAt: order.createdAt,
      timeline: order.events
        .filter(
          (e) =>
            e.type === ServiceOrderEventType.TRANSITION ||
            e.type === ServiceOrderEventType.CREATED,
        )
        .map((e) => ({
          at: e.createdAt,
          state: e.toStateId ? (stateMap.get(e.toStateId)?.name ?? null) : null,
          note: e.note,
        })),
    };
  }

  async rate(protocol: string, dto: RateServiceOrderDto) {
    const order = await this.prisma.client.serviceOrder.findFirst({
      where: { protocol },
    });

    if (!order) {
      throw new NotFoundException('Ordem de serviço não encontrada.');
    }

    const state = await this.prisma.client.workflowState.findUnique({
      where: { id: order.currentStateId },
    });

    if (!state?.isFinal || state.category !== 'DONE') {
      throw new BadRequestException(
        'Só é possível avaliar após a finalização do atendimento.',
      );
    }

    if (order.rating != null) {
      throw new ConflictException('Este atendimento já foi avaliado.');
    }

    await this.prisma.client.serviceOrder.update({
      where: { id: order.id },
      data: { rating: dto.rating, ratingComment: dto.comment ?? null },
    });

    await this.recordEvent(
      order.id,
      ServiceOrderEventType.RATED,
      undefined,
      null,
      null,
      `Nota: ${dto.rating}`,
    );

    await this.events.publish(DomainEventName.ServiceOrderRated, {
      serviceOrderId: order.id,
      rating: dto.rating,
    });

    return { ok: true };
  }

  // ---- helpers ----

  /**
   * Returns an asset to the pool and records it on both histories. Only flips a row
   * that is still IN_USE, so an asset moved to MAINTENANCE/INACTIVE meanwhile is not
   * silently resurrected as available.
   */
  private async releaseAssetRow(
    assetId: string,
    orderId: string,
    userId?: string,
  ) {
    await this.prisma.client.asset.updateMany({
      where: { id: assetId, status: 'IN_USE' },
      data: { status: 'AVAILABLE' },
    });

    await this.recordEvent(
      orderId,
      ServiceOrderEventType.ASSET_RELEASED,
      userId,
      null,
      null,
      null,
    );

    await this.recordAssetEvent(assetId, AssetEventType.RELEASED, userId, {
      serviceOrderId: orderId,
    });
  }

  private recordAssetEvent(
    assetId: string,
    type: AssetEventType,
    userId: string | undefined,
    after: Record<string, unknown>,
  ) {
    return this.prisma.client.assetEvent.create({
      data: {
        tenantId: this.tenantContext.tenantId,
        assetId,
        type,
        actorAccountId: userId ?? null,
        after: after as Prisma.InputJsonValue,
      },
    });
  }

  /**
   * Queues address resolution. Best-effort: a broker hiccup must not fail the order
   * that was just created — the row simply stays PENDING and can be re-queued.
   */
  private async enqueueGeocode(
    orderId: string,
    address: string | null,
    tenantId: string,
  ) {
    if (!address) {
      return;
    }

    try {
      await this.geocodeQueue.enqueueServiceOrder(orderId, address, tenantId);
    } catch {
      // Swallowed on purpose: geocoding is asynchronous and non-critical.
    }
  }

  private async loadActiveService(serviceId: string) {
    const service = await this.prisma.client.service.findFirst({
      where: { id: serviceId, deletedAt: null, isActive: true },
      include: { assetCategory: { select: { kind: true } } },
    });
    if (!service) {
      throw new NotFoundException('Service not found or inactive.');
    }
    return service;
  }

  /**
   * Dumpster services must state what the dumpster is for; other services have no
   * activity, so anything sent is discarded rather than stored as noise.
   */
  private resolveActivity(
    service: { assetCategory?: { kind: AssetKind } | null },
    activity?: Activity,
  ): Activity | null {
    if (!requiresActivity(service.assetCategory?.kind)) {
      return null;
    }

    if (!activity) {
      throw new BadRequestException(
        'This service requires an activity (CLEANING, TREE, CONSTRUCTION or GROUND).',
      );
    }

    return activity;
  }

  /**
   * Notifies the requester about the order's lifecycle. Best-effort: a mail/broker
   * failure must never roll back the operation that triggered it.
   */
  private async notify(
    order: {
      requesterEmail: string | null;
      requesterName: string;
      protocol: string;
      activity: Activity | null;
    },
    serviceName: string,
    variant: ServiceOrderMailData['variant'],
    reason?: string | null,
  ) {
    if (!order.requesterEmail) {
      return;
    }

    try {
      await this.mailQueue.sendServiceOrderEmail({
        variant,
        to: order.requesterEmail,
        name: order.requesterName,
        protocol: order.protocol,
        serviceName,
        // The queue crosses the ALS boundary, so the tenant travels in the payload.
        tenantId: this.tenantContext.tenantId,
        activity: order.activity,
        // Usage guidance only makes sense when opening a dumpster order.
        rules:
          variant === 'CREATED' && order.activity
            ? getActivityRules(order.activity)
            : undefined,
        reason,
      });
    } catch {
      // Swallowed on purpose: notifications are not part of the transaction.
    }
  }

  private async initialState(workflowId: string) {
    const initial = await this.prisma.client.workflowState.findFirst({
      where: { workflowId, isInitial: true },
    });
    if (!initial) {
      throw new BadRequestException('Service workflow has no initial state.');
    }
    return initial;
  }

  private async loadOrder(id: string) {
    const order = await this.prisma.client.serviceOrder.findFirst({
      where: { id, isActive: true },
    });
    if (!order) {
      throw new NotFoundException('Service order not found.');
    }
    return order;
  }

  private async getStatesMap(workflowIds: string[]) {
    const ids = [...new Set(workflowIds)];
    const map = new Map<
      string,
      {
        id: string;
        name: string;
        category: string;
        isInitial: boolean;
        isFinal: boolean;
        order: number;
      }
    >();

    if (ids.length === 0) {
      return map;
    }

    const states = await this.prisma.client.workflowState.findMany({
      where: { workflowId: { in: ids } },
    });

    for (const s of states) {
      map.set(s.id, {
        id: s.id,
        name: s.name,
        category: s.category,
        isInitial: s.isInitial,
        isFinal: s.isFinal,
        order: s.order,
      });
    }

    return map;
  }

  private recordEvent(
    serviceOrderId: string,
    type: ServiceOrderEventType,
    actorId: string | undefined,
    fromStateId: string | null,
    toStateId: string | null,
    note: string | null,
  ) {
    return this.prisma.client.serviceOrderEvent.create({
      data: {
        tenantId: this.tenantContext.tenantId,
        serviceOrderId,
        type,
        actorAccountId: actorId ?? null,
        fromStateId,
        toStateId,
        note,
      },
    });
  }

  private generateProtocol(): string {
    const alphabet = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ';
    const bytes = randomBytes(6);
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += alphabet[bytes[i] % alphabet.length];
    }
    return `OS${code}`;
  }
}
