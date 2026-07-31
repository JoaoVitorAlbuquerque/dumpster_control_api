import { Injectable } from '@nestjs/common';
import { Activity, Prisma, WorkflowStateCategory } from '@prisma/client';
import { startOfYear } from 'date-fns';

import { PrismaService } from 'src/shared/database/prisma.service';
import { ServiceOrderAbuseQueryDto } from './dto/service-order-abuse.dto';
import { resolveServiceIds } from './service-order-filters';

const DEFAULT_THRESHOLDS = {
  cpf: 6,
  address: 4,
  contact: 4,
  email: 4,
} as const;

const DEFAULT_BURST = { threshold: 3, windowHours: 24 } as const;

/** Why an entry was flagged — badge material for the UI. */
export type AbuseReason = 'VOLUME' | 'BURST';

export interface AbuseOrderSummary {
  id: string;
  protocol: string;
  createdAt: Date;
  requesterName: string;
  requesterCpf: string | null;
  requesterContact: string | null;
  requesterEmail: string | null;
  address: string | null;
  service: string | null;
  status: string | null;
  statusCategory: WorkflowStateCategory | null;
  activity: Activity | null;
  insideCity: boolean | null;
  origin: 'CITIZEN' | 'STAFF';
}

export interface AbuseRankingItem {
  /** Normalized grouping key (digits only for CPF/phone, lowercased otherwise). */
  key: string;
  /** The value as the requester typed it, for display. */
  label: string;
  total: number;
  cancelled: number;
  cancellationRate: number | null;
  distinct: {
    cpfs: number;
    addresses: number;
    contacts: number;
    emails: number;
    services: number;
  };
  /** Largest number of orders inside `burstWindowHours`. */
  maxInWindow: number;
  firstAt: Date;
  lastAt: Date;
  reasons: AbuseReason[];
  orders: AbuseOrderSummary[];
}

export interface ServiceOrderAbuseReport {
  period: { startDate: Date; endDate: Date; year: number | null };
  thresholds: {
    cpf: number;
    address: number;
    contact: number;
    email: number;
    burst: number;
    burstWindowHours: number;
  };
  summary: {
    totalOrders: number;
    flaggedOrders: number;
    flagged: { cpf: number; address: number; contact: number; email: number };
  };
  rankingCpf: AbuseRankingItem[];
  rankingAddress: AbuseRankingItem[];
  rankingContact: AbuseRankingItem[];
  rankingEmail: AbuseRankingItem[];
}

/** One row as it comes from the database, before grouping. */
interface RawOrder {
  id: string;
  protocol: string;
  createdAt: Date;
  requesterName: string;
  requesterAccountId: string | null;
  requesterCpf: string | null;
  requesterContact: string | null;
  requesterEmail: string | null;
  address: string | null;
  addressFormatted: string | null;
  insideCity: boolean | null;
  activity: Activity | null;
  serviceId: string;
  currentStateId: string;
}

@Injectable()
export class ServiceOrdersAbuseService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Repeat-requester report: who is opening far more orders than a household should.
   *
   * Unlike `/requests/abuse`, which counts in the database with `groupBy ... having`,
   * this reads the period once and groups in memory. The volume is bounded by
   * (tenant, período) — a municipality opens thousands of orders a year, not millions
   * — and a single pass is what makes the cross-signals possible: the same phone under
   * several CPFs, the same CPF spread over many addresses, and bursts inside a few
   * hours. Those cannot be expressed as independent `groupBy` queries.
   */
  async getAbuseReport(
    query: ServiceOrderAbuseQueryDto,
  ): Promise<ServiceOrderAbuseReport> {
    const period = this.resolvePeriod(query);
    const thresholds = {
      cpf: query.cpfThreshold ?? DEFAULT_THRESHOLDS.cpf,
      address: query.addressThreshold ?? DEFAULT_THRESHOLDS.address,
      contact: query.contactThreshold ?? DEFAULT_THRESHOLDS.contact,
      email: query.emailThreshold ?? DEFAULT_THRESHOLDS.email,
      burst: query.burstThreshold ?? DEFAULT_BURST.threshold,
      burstWindowHours: query.burstWindowHours ?? DEFAULT_BURST.windowHours,
    };

    const [states, services] = await Promise.all([
      this.prisma.client.workflowState.findMany({
        select: { id: true, name: true, category: true },
      }),
      this.prisma.client.service.findMany({
        where: { deletedAt: null },
        select: { id: true, name: true, assetCategoryId: true },
      }),
    ]);

    const stateById = new Map(states.map((s) => [s.id, s]));
    const serviceById = new Map(services.map((s) => [s.id, s]));
    const serviceIds = resolveServiceIds(query, services);

    const cancelledStateIds = states
      .filter((s) => s.category === WorkflowStateCategory.CANCELLED)
      .map((s) => s.id);

    const where: Prisma.ServiceOrderWhereInput = {
      isActive: true,
      createdAt: { gte: period.startDate, lt: period.endDate },
      ...(serviceIds ? { serviceId: { in: serviceIds } } : {}),
      ...(query.activity ? { activity: query.activity } : {}),
      ...(query.origin === 'CITIZEN' ? { requesterAccountId: null } : {}),
      ...(query.origin === 'STAFF'
        ? { requesterAccountId: { not: null } }
        : {}),
      // Cancelled orders are kept by default: opening and abandoning is itself a
      // pattern worth seeing.
      ...(query.includeCancelled === false && cancelledStateIds.length
        ? { currentStateId: { notIn: cancelledStateIds } }
        : {}),
    };

    const orders = (await this.prisma.client.serviceOrder.findMany({
      where,
      select: {
        id: true,
        protocol: true,
        createdAt: true,
        requesterName: true,
        requesterAccountId: true,
        requesterCpf: true,
        requesterContact: true,
        requesterEmail: true,
        address: true,
        addressFormatted: true,
        insideCity: true,
        activity: true,
        serviceId: true,
        currentStateId: true,
      },
      orderBy: { createdAt: 'asc' },
    })) as RawOrder[];

    const summaries = orders.map((order) => ({
      raw: order,
      summary: this.toSummary(order, stateById, serviceById),
    }));

    const burstWindowMs = thresholds.burstWindowHours * 60 * 60 * 1000;
    const rank = (
      keyOf: (order: RawOrder) => { key: string; label: string } | null,
      threshold: number,
    ) =>
      this.buildRanking(
        summaries,
        keyOf,
        threshold,
        thresholds.burst,
        burstWindowMs,
      );

    const rankingCpf = rank(
      (o) => keyed(digitsOnly(o.requesterCpf), o.requesterCpf),
      thresholds.cpf,
    );
    const rankingAddress = rank(
      // The geocoded address is the reliable key; the typed one is the fallback so
      // orders still waiting on the geocode worker are not invisible here.
      (o) =>
        keyed(
          normalizeText(o.addressFormatted ?? o.address),
          o.addressFormatted ?? o.address,
        ),
      thresholds.address,
    );
    const rankingContact = rank(
      (o) => keyed(digitsOnly(o.requesterContact), o.requesterContact),
      thresholds.contact,
    );
    const rankingEmail = rank(
      (o) => keyed(normalizeText(o.requesterEmail), o.requesterEmail),
      thresholds.email,
    );

    const flaggedOrderIds = new Set<string>();
    for (const ranking of [
      rankingCpf,
      rankingAddress,
      rankingContact,
      rankingEmail,
    ]) {
      for (const item of ranking) {
        for (const order of item.orders) {
          flaggedOrderIds.add(order.id);
        }
      }
    }

    return {
      period,
      thresholds,
      summary: {
        totalOrders: orders.length,
        flaggedOrders: flaggedOrderIds.size,
        flagged: {
          cpf: rankingCpf.length,
          address: rankingAddress.length,
          contact: rankingContact.length,
          email: rankingEmail.length,
        },
      },
      rankingCpf,
      rankingAddress,
      rankingContact,
      rankingEmail,
    };
  }

  // ---- helpers ----

  /**
   * `startDate`/`endDate` win; otherwise the whole year, like /requests/abuse.
   * `endDate` is always **exclusive**, so the year runs up to Jan 1st of the next.
   */
  private resolvePeriod(query: ServiceOrderAbuseQueryDto) {
    if (query.startDate || query.endDate) {
      return {
        startDate: query.startDate ? new Date(query.startDate) : new Date(0),
        endDate: query.endDate ? new Date(query.endDate) : new Date(),
        year: null,
      };
    }

    const year = query.year ?? new Date().getFullYear();

    return {
      startDate: startOfYear(new Date(year, 0, 1)),
      endDate: startOfYear(new Date(year + 1, 0, 1)),
      year,
    };
  }

  private toSummary(
    order: RawOrder,
    stateById: Map<string, { name: string; category: WorkflowStateCategory }>,
    serviceById: Map<string, { name: string }>,
  ): AbuseOrderSummary {
    const state = stateById.get(order.currentStateId);

    return {
      id: order.id,
      protocol: order.protocol,
      createdAt: order.createdAt,
      requesterName: order.requesterName,
      requesterCpf: order.requesterCpf,
      requesterContact: order.requesterContact,
      requesterEmail: order.requesterEmail,
      address: order.addressFormatted ?? order.address,
      service: serviceById.get(order.serviceId)?.name ?? null,
      status: state?.name ?? null,
      statusCategory: state?.category ?? null,
      activity: order.activity,
      insideCity: order.insideCity,
      origin: order.requesterAccountId ? 'STAFF' : 'CITIZEN',
    };
  }

  /**
   * Groups the orders by one dimension and keeps only the groups that look abusive:
   * either too many orders in the period (volume) or too many in a short window
   * (burst). `orders` are already sorted by date, so each group inherits that order.
   */
  private buildRanking(
    rows: Array<{ raw: RawOrder; summary: AbuseOrderSummary }>,
    keyOf: (order: RawOrder) => { key: string; label: string } | null,
    threshold: number,
    burstThreshold: number,
    burstWindowMs: number,
  ): AbuseRankingItem[] {
    const groups = new Map<
      string,
      {
        label: string;
        rows: Array<{ raw: RawOrder; summary: AbuseOrderSummary }>;
      }
    >();

    for (const row of rows) {
      const entry = keyOf(row.raw);
      if (!entry) {
        continue;
      }

      const group = groups.get(entry.key) ?? { label: entry.label, rows: [] };
      group.rows.push(row);
      groups.set(entry.key, group);
    }

    const items: AbuseRankingItem[] = [];

    for (const [key, group] of groups) {
      const timestamps = group.rows.map((r) => r.raw.createdAt.getTime());
      const maxInWindow = maxWithinWindow(timestamps, burstWindowMs);

      const reasons: AbuseReason[] = [];
      if (group.rows.length > threshold) {
        reasons.push('VOLUME');
      }
      if (maxInWindow >= burstThreshold) {
        reasons.push('BURST');
      }
      if (reasons.length === 0) {
        continue;
      }

      const cancelled = group.rows.filter(
        (r) => r.summary.statusCategory === WorkflowStateCategory.CANCELLED,
      ).length;

      items.push({
        key,
        label: group.label,
        total: group.rows.length,
        cancelled,
        cancellationRate: group.rows.length
          ? round((cancelled / group.rows.length) * 100, 1)
          : null,
        distinct: {
          cpfs: countDistinct(group.rows, (r) =>
            digitsOnly(r.raw.requesterCpf),
          ),
          addresses: countDistinct(group.rows, (r) =>
            normalizeText(r.raw.addressFormatted ?? r.raw.address),
          ),
          contacts: countDistinct(group.rows, (r) =>
            digitsOnly(r.raw.requesterContact),
          ),
          emails: countDistinct(group.rows, (r) =>
            normalizeText(r.raw.requesterEmail),
          ),
          services: countDistinct(group.rows, (r) => r.raw.serviceId),
        },
        maxInWindow,
        firstAt: group.rows[0].summary.createdAt,
        lastAt: group.rows[group.rows.length - 1].summary.createdAt,
        reasons,
        orders: group.rows.map((r) => r.summary),
      });
    }

    return items.sort(
      (a, b) => b.total - a.total || b.maxInWindow - a.maxInWindow,
    );
  }
}

// ---- pure helpers ----

function keyed(key: string | null, label: string | null) {
  return key ? { key, label: label ?? key } : null;
}

/** CPFs and phones are typed with and without punctuation — compare the digits. */
function digitsOnly(value: string | null): string | null {
  const digits = value?.replace(/\D/g, '') ?? '';
  return digits.length ? digits : null;
}

function normalizeText(value: string | null): string | null {
  const normalized = value?.trim().toLowerCase().replace(/\s+/g, ' ') ?? '';
  return normalized.length ? normalized : null;
}

function countDistinct<T>(rows: T[], keyOf: (row: T) => string | null): number {
  const seen = new Set<string>();
  for (const row of rows) {
    const key = keyOf(row);
    if (key) {
      seen.add(key);
    }
  }
  return seen.size;
}

/**
 * Largest number of timestamps inside a sliding window of `windowMs`.
 * Expects `timestamps` sorted ascending.
 */
function maxWithinWindow(timestamps: number[], windowMs: number): number {
  let best = 0;
  let start = 0;

  for (let end = 0; end < timestamps.length; end++) {
    while (timestamps[end] - timestamps[start] > windowMs) {
      start++;
    }
    best = Math.max(best, end - start + 1);
  }

  return best;
}

function round(value: number, decimals: number) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
