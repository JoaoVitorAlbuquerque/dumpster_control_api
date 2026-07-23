import { randomBytes } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Role, ServiceOrderEventType } from '@prisma/client';

import { PrismaService } from 'src/shared/database/prisma.service';
import { DomainEventBus } from 'src/shared/events/event-bus.service';
import { DomainEventName } from 'src/shared/events/domain-events';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import {
  AssignServiceOrderDto,
  CreateServiceOrderDto,
  PublicCreateServiceOrderDto,
  RateServiceOrderDto,
  TransitionServiceOrderDto,
} from './dto/service-order.dto';

export interface ServiceOrderFilters {
  serviceId?: string;
  stateId?: string;
  assignedToId?: string;
  page: number;
  limit: number;
}

@Injectable()
export class ServiceOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly events: DomainEventBus,
  ) {}

  async create(dto: CreateServiceOrderDto, userId?: string) {
    const service = await this.loadActiveService(dto.serviceId);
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
        latitude: dto.latitude ?? null,
        longitude: dto.longitude ?? null,
        priority: dto.priority ?? 'LOW',
        description: dto.description ?? null,
      },
    });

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

    return this.findOne(order.id);
  }

  async createPublic(dto: PublicCreateServiceOrderDto) {
    const service = await this.loadActiveService(dto.serviceId);

    if (!service.allowsCitizenRequest) {
      throw new ForbiddenException(
        'This service does not accept citizen requests.',
      );
    }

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
        latitude: dto.latitude ?? null,
        longitude: dto.longitude ?? null,
        description: dto.description ?? null,
      },
    });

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

    return { protocol: order.protocol, status: initial.name };
  }

  async findAll(filters: ServiceOrderFilters) {
    const where: any = {
      isActive: true,
      ...(filters.serviceId ? { serviceId: filters.serviceId } : {}),
      ...(filters.assignedToId ? { assignedToId: filters.assignedToId } : {}),
      ...(filters.stateId ? { currentStateId: filters.stateId } : {}),
    };

    const [orders, totalCount] = await Promise.all([
      this.prisma.client.serviceOrder.findMany({
        where,
        include: {
          service: { select: { id: true, name: true } },
          assignedTo: { select: { id: true, name: true } },
        },
        skip: (filters.page - 1) * filters.limit,
        take: filters.limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.client.serviceOrder.count({ where }),
    ]);

    const stateMap = await this.getStatesMap(
      orders.map((o) => o.workflowId),
    );

    const data = orders.map((o) => ({
      ...o,
      currentState: stateMap.get(o.currentStateId) ?? null,
    }));

    return { data, totalCount };
  }

  async findOne(id: string) {
    const order = await this.prisma.client.serviceOrder.findFirst({
      where: { id, isActive: true },
      include: {
        service: { select: { id: true, name: true } },
        assignedTo: { select: { id: true, name: true } },
        events: { orderBy: { createdAt: 'asc' } },
      },
    });

    if (!order) {
      throw new NotFoundException('Service order not found.');
    }

    const stateMap = await this.getStatesMap([order.workflowId]);

    return {
      ...order,
      currentState: stateMap.get(order.currentStateId) ?? null,
      events: order.events.map((e) => ({
        ...e,
        fromState: e.fromStateId ? stateMap.get(e.fromStateId) ?? null : null,
        toState: e.toStateId ? stateMap.get(e.toStateId) ?? null : null,
      })),
    };
  }

  async assign(id: string, dto: AssignServiceOrderDto, userId?: string) {
    await this.loadOrder(id);

    const assignee = await this.prisma.client.account.findFirst({
      where: { id: dto.assignedToId, isActive: true },
      select: { id: true },
    });
    if (!assignee) {
      throw new BadRequestException('Assignee account not found.');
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

  async transition(id: string, dto: TransitionServiceOrderDto, userId?: string) {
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
      throw new ForbiddenException(
        'Your role cannot perform this transition.',
      );
    }

    const toState = await this.prisma.client.workflowState.findUnique({
      where: { id: dto.toStateId },
    });

    const data: any = { currentStateId: dto.toStateId };
    if (toState?.category === 'DONE') {
      data.completedAt = new Date();
    }

    await this.prisma.client.serviceOrder.update({ where: { id }, data });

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
      address: order.address,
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
          state: e.toStateId ? stateMap.get(e.toStateId)?.name ?? null : null,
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

  private async loadActiveService(serviceId: string) {
    const service = await this.prisma.client.service.findFirst({
      where: { id: serviceId, deletedAt: null, isActive: true },
    });
    if (!service) {
      throw new NotFoundException('Service not found or inactive.');
    }
    return service;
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
