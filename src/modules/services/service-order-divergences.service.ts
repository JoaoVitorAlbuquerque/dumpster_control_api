import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ServiceOrderEventType, WorkflowStateCategory } from '@prisma/client';

import { PrismaService } from 'src/shared/database/prisma.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import {
  OpenDivergenceDto,
  ResolveDivergenceDto,
} from './dto/service-order-divergence.dto';
import { divergenceDurationHours } from './service-order-timeline';

const ACTOR_SELECT = { select: { id: true, name: true } } as const;

/**
 * Divergences: the crew's way of saying "this cannot move forward, and here is why".
 *
 * Lives apart from ServiceOrdersService, which is already large and is about moving an
 * order through its workflow; this is about stopping it.
 */
@Injectable()
export class ServiceOrderDivergencesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async open(orderId: string, dto: OpenDivergenceDto, userId?: string) {
    const order = await this.loadOrder(orderId);
    const state = await this.prisma.client.workflowState.findUnique({
      where: { id: order.currentStateId },
      select: { category: true },
    });

    // Blocking something that already ended means nothing, and it would keep counting
    // blocked hours against a closed order forever.
    if (state && isFinal(state.category)) {
      throw new BadRequestException(
        'This service order is already closed and cannot receive a divergence.',
      );
    }

    const divergence = await this.prisma.client.serviceOrderDivergence.create({
      data: {
        tenantId: this.tenantContext.tenantId,
        serviceOrderId: orderId,
        stateId: order.currentStateId,
        reason: dto.reason.trim(),
        openedById: userId ?? null,
      },
      include: { openedBy: ACTOR_SELECT, resolvedBy: ACTOR_SELECT },
    });

    await this.recordEvent(
      orderId,
      ServiceOrderEventType.DIVERGENCE_OPENED,
      userId,
      order.currentStateId,
      divergence.reason,
    );

    return this.present(divergence);
  }

  async resolve(
    orderId: string,
    divergenceId: string,
    dto: ResolveDivergenceDto,
    userId?: string,
  ) {
    const divergence =
      await this.prisma.client.serviceOrderDivergence.findFirst({
        where: { id: divergenceId, serviceOrderId: orderId },
      });

    if (!divergence) {
      throw new NotFoundException('Divergence not found for this order.');
    }

    // Resolving twice would rewrite the duration that was already reported.
    if (divergence.resolvedAt) {
      throw new ConflictException('This divergence is already resolved.');
    }

    const resolved = await this.prisma.client.serviceOrderDivergence.update({
      where: { id: divergenceId },
      data: {
        resolvedAt: new Date(),
        resolvedById: userId ?? null,
        resolution: dto.resolution?.trim() || null,
      },
      include: { openedBy: ACTOR_SELECT, resolvedBy: ACTOR_SELECT },
    });

    await this.recordEvent(
      orderId,
      ServiceOrderEventType.DIVERGENCE_RESOLVED,
      userId,
      resolved.stateId,
      resolved.resolution,
    );

    return this.present(resolved);
  }

  async findForOrder(orderId: string) {
    await this.loadOrder(orderId);

    const divergences =
      await this.prisma.client.serviceOrderDivergence.findMany({
        where: { serviceOrderId: orderId },
        orderBy: { createdAt: 'desc' },
        include: { openedBy: ACTOR_SELECT, resolvedBy: ACTOR_SELECT },
      });

    return divergences.map((d) => this.present(d));
  }

  private present<
    T extends { createdAt: Date; resolvedAt: Date | null; resolution: string },
  >(divergence: T) {
    return {
      ...divergence,
      isOpen: divergence.resolvedAt === null,
      durationHours: divergenceDurationHours(divergence),
    };
  }

  private async loadOrder(id: string) {
    const order = await this.prisma.client.serviceOrder.findFirst({
      where: { id, isActive: true },
      select: { id: true, currentStateId: true },
    });

    if (!order) {
      throw new NotFoundException('Service order not found.');
    }

    return order;
  }

  private recordEvent(
    serviceOrderId: string,
    type: ServiceOrderEventType,
    actorId: string | undefined,
    stateId: string,
    note: string | null,
  ) {
    return this.prisma.client.serviceOrderEvent.create({
      data: {
        tenantId: this.tenantContext.tenantId,
        serviceOrderId,
        type,
        actorAccountId: actorId ?? null,
        // Both sides point at the current state: the order does not move, so leaving
        // these null would be a lie, and filling only one would look like a transition.
        fromStateId: stateId,
        toStateId: null,
        note,
      },
    });
  }
}

function isFinal(category: string) {
  return (
    category === WorkflowStateCategory.DONE ||
    category === WorkflowStateCategory.CANCELLED
  );
}
