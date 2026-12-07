import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from 'src/shared/database/prisma.service';
import { ServiceOrderPdfRow } from 'src/shared/reports/build-service-orders-pdf';
import {
  endOfDay,
  startOfDay,
  todayInBrazil,
} from 'src/shared/utils/day-bounds';

/**
 * Data access for the service-order PDF, shared by the synchronous endpoints
 * (`ServiceOrdersService`) and the report worker (`ReportsProcessor`) so both render
 * exactly the same rows. Everything goes through `prisma.client`, so the caller must
 * be inside a tenant context (the HTTP request, or the job via `tenantContext.run`).
 */

/** Selections come from a URL: cap them so a query string cannot ask for the table. */
export const MAX_PDF_IDS = 500;

/** Hard ceiling on rows for the "today" PDF, which has no selection to bound it. */
const MAX_PDF_ROWS = 2000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Parses `?ids=a,b,c`. Garbage is a 400 rather than a Prisma error (500). */
export function parseIdList(raw?: string): string[] {
  const ids = (raw ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);

  if (ids.length > MAX_PDF_IDS) {
    throw new BadRequestException(
      `Selecione no máximo ${MAX_PDF_IDS} ordens de serviço por PDF.`,
    );
  }

  if (ids.some((id) => !UUID.test(id))) {
    throw new BadRequestException('ids must be a comma-separated UUID list.');
  }

  return [...new Set(ids)];
}

export interface TodayPdfFilters {
  ids?: string[];
  serviceId?: string;
  stateId?: string;
  /** A UUID, or the literal `null` for orders without an operator. */
  assignedToId?: string;
}

/**
 * "Do dia" = orders opened today (Brazil time). `ids`, when given, narrows that to the
 * user's selection; it never widens it.
 */
export function todayWhere(
  filters: TodayPdfFilters = {},
  now: Date = new Date(),
): Prisma.ServiceOrderWhereInput {
  const today = todayInBrazil(now);

  return {
    isActive: true,
    createdAt: { gte: startOfDay(today), lte: endOfDay(today) },
    ...(filters.ids?.length ? { id: { in: filters.ids } } : {}),
    ...(filters.serviceId ? { serviceId: filters.serviceId } : {}),
    ...(filters.stateId ? { currentStateId: filters.stateId } : {}),
    ...(filters.assignedToId
      ? {
          assignedToId:
            filters.assignedToId === 'null' ? null : filters.assignedToId,
        }
      : {}),
  };
}

export function selectionWhere(ids: string[]): Prisma.ServiceOrderWhereInput {
  return { isActive: true, id: { in: ids } };
}

export async function fetchServiceOrderPdfRows(
  prisma: PrismaService,
  where: Prisma.ServiceOrderWhereInput,
): Promise<ServiceOrderPdfRow[]> {
  const orders = await prisma.client.serviceOrder.findMany({
    where,
    orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
    take: MAX_PDF_ROWS,
    include: {
      service: { select: { name: true } },
      assignedTo: { select: { name: true } },
    },
  });

  // The current state is a bare id on the order; one query resolves all the names.
  const states = await prisma.client.workflowState.findMany({
    where: { id: { in: [...new Set(orders.map((o) => o.currentStateId))] } },
    select: { id: true, name: true },
  });
  const stateName = new Map(states.map((s) => [s.id, s.name]));

  return orders.map((order) => ({
    protocol: order.protocol,
    createdAt: order.createdAt,
    address: order.address,
    addressFormatted: order.addressFormatted,
    requesterName: order.requesterName,
    requesterContact: order.requesterContact,
    serviceName: order.service?.name,
    stateName: stateName.get(order.currentStateId),
    assignedToName: order.assignedTo?.name,
    activity: order.activity,
    priority: order.priority,
    description: order.description,
  }));
}

/**
 * Heading of the PDF: the prefeitura's display name (branding) or, failing that, its
 * registered name. `tenant` is looked up through the base client by id, which is the
 * one global lookup the tenant itself needs.
 */
export async function getOrganizationName(
  prisma: PrismaService,
  tenantId: string,
): Promise<string> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { name: true, config: true },
  });

  const config = (tenant?.config ?? {}) as Record<string, any>;

  return (
    config?.branding?.displayName || tenant?.name || 'Prefeitura Municipal'
  );
}
