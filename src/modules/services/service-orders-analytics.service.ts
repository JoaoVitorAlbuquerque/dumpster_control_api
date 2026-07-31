import { Injectable } from '@nestjs/common';
import { Prisma, WorkflowStateCategory } from '@prisma/client';

import { PrismaService } from 'src/shared/database/prisma.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import {
  AnalyticsBucket,
  ServiceOrderAnalyticsQueryDto,
} from './dto/service-order-analytics.dto';

/** Age buckets for the open backlog, in days. */
const AGING_BUCKETS = [3, 7, 30] as const;

@Injectable()
export class ServiceOrdersAnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  /**
   * Dashboard aggregates for service orders. Every section honours the same filter
   * set, so a drill-down (e.g. "só caçambas em janeiro") stays coherent across the
   * whole payload.
   */
  async getAnalytics(query: ServiceOrderAnalyticsQueryDto) {
    const bucket: AnalyticsBucket = query.bucket ?? 'day';
    const start = query.startDate ? new Date(query.startDate) : undefined;
    const end = query.endDate ? new Date(query.endDate) : undefined;

    // Workflows are configurable per tenant, so status semantics come from the
    // state's *category*. Both tables are small (tens of rows) and are loaded once
    // to resolve filters and to label the groupBy results without extra joins.
    const [states, services] = await Promise.all([
      this.prisma.client.workflowState.findMany({
        select: { id: true, name: true, category: true, order: true },
      }),
      this.prisma.client.service.findMany({
        where: { deletedAt: null },
        select: {
          id: true,
          name: true,
          assetCategoryId: true,
          assetCategory: { select: { id: true, name: true } },
        },
      }),
    ]);

    const stateById = new Map(states.map((s) => [s.id, s]));
    const serviceById = new Map(services.map((s) => [s.id, s]));

    const serviceIds = this.resolveServiceIds(query, services);
    const stateIds = query.stateCategory
      ? states
          .filter((s) => s.category === query.stateCategory)
          .map((s) => s.id)
      : null;
    // Backlog metrics only look at orders that are still being handled.
    const openStateIds = states
      .filter(
        (s) =>
          s.category === WorkflowStateCategory.OPEN ||
          s.category === WorkflowStateCategory.IN_PROGRESS,
      )
      .map((s) => s.id)
      .filter((id) => !stateIds || stateIds.includes(id));

    const where = this.buildWhere(query, serviceIds, stateIds, start, end);
    const orders = this.prisma.client.serviceOrder;

    const [
      total,
      byStateRows,
      byServiceRows,
      byPriorityRows,
      byActivityRows,
      byAssigneeRows,
      byRatingRows,
      ratingAgg,
      byGeocodeRows,
      byInsideCityRows,
      unassigned,
      withoutAsset,
    ] = await Promise.all([
      orders.count({ where }),
      orders.groupBy({ by: ['currentStateId'], where, _count: { _all: true } }),
      orders.groupBy({ by: ['serviceId'], where, _count: { _all: true } }),
      orders.groupBy({ by: ['priority'], where, _count: { _all: true } }),
      orders.groupBy({ by: ['activity'], where, _count: { _all: true } }),
      orders.groupBy({ by: ['assignedToId'], where, _count: { _all: true } }),
      orders.groupBy({
        by: ['rating'],
        where: { ...where, rating: { not: null } },
        _count: { _all: true },
      }),
      orders.aggregate({
        where: { ...where, rating: { not: null } },
        _avg: { rating: true },
        _count: { rating: true },
      }),
      orders.groupBy({ by: ['geocodeStatus'], where, _count: { _all: true } }),
      orders.groupBy({ by: ['insideCity'], where, _count: { _all: true } }),
      orders.count({ where: { ...where, assignedToId: null } }),
      orders.count({ where: { ...where, assetId: null } }),
    ]);

    const [timeSeries, sla, aging] = await Promise.all([
      this.timeSeries(query, serviceIds, stateIds, start, end, bucket),
      this.sla(query, serviceIds, stateIds, start, end),
      this.aging(query, serviceIds, openStateIds, start, end),
    ]);

    const countByCategory = new Map<string, number>();
    for (const row of byStateRows) {
      const category = stateById.get(row.currentStateId)?.category ?? 'OPEN';
      countByCategory.set(
        category,
        (countByCategory.get(category) ?? 0) + row._count._all,
      );
    }

    const done = countByCategory.get(WorkflowStateCategory.DONE) ?? 0;
    const cancelled = countByCategory.get(WorkflowStateCategory.CANCELLED) ?? 0;

    const assigneeNames = await this.resolveAssigneeNames(byAssigneeRows);
    const geocode = this.toMap(byGeocodeRows, 'geocodeStatus');
    const insideCity = this.toMap(byInsideCityRows, 'insideCity');

    return {
      filters: {
        startDate: query.startDate ?? null,
        endDate: query.endDate ?? null,
        bucket,
        serviceId: query.serviceId ?? null,
        assetCategoryId: query.assetCategoryId ?? null,
        assignedToId: query.assignedToId ?? null,
        assetId: query.assetId ?? null,
        activity: query.activity ?? null,
        priority: query.priority ?? null,
        stateCategory: query.stateCategory ?? null,
        origin: query.origin ?? null,
      },
      summary: {
        total,
        open: countByCategory.get(WorkflowStateCategory.OPEN) ?? 0,
        inProgress: countByCategory.get(WorkflowStateCategory.IN_PROGRESS) ?? 0,
        done,
        cancelled,
        // Share of the orders that already reached a final state and were not
        // cancelled — the closest thing to a "success rate" for the period.
        completionRate: total ? round((done / total) * 100, 1) : null,
        cancellationRate: total ? round((cancelled / total) * 100, 1) : null,
        unassigned,
        withoutAsset,
      },
      byStatus: byStateRows
        .map((row) => ({
          stateId: row.currentStateId,
          state: stateById.get(row.currentStateId)?.name ?? null,
          category: stateById.get(row.currentStateId)?.category ?? null,
          order: stateById.get(row.currentStateId)?.order ?? 0,
          count: row._count._all,
        }))
        .sort((a, b) => a.order - b.order),
      byService: byServiceRows
        .map((row) => ({
          serviceId: row.serviceId,
          service: serviceById.get(row.serviceId)?.name ?? null,
          count: row._count._all,
        }))
        .sort((a, b) => b.count - a.count),
      byAssetCategory: this.foldAssetCategories(byServiceRows, serviceById),
      byPriority: byPriorityRows.map((row) => ({
        priority: row.priority,
        count: row._count._all,
      })),
      // Only dumpster-backed services collect an activity; the null bucket is the
      // remaining services and is kept so the totals add up.
      byActivity: byActivityRows.map((row) => ({
        activity: row.activity,
        count: row._count._all,
      })),
      byAssignee: byAssigneeRows
        .map((row) => ({
          assignedToId: row.assignedToId,
          name: row.assignedToId
            ? (assigneeNames.get(row.assignedToId) ?? null)
            : null,
          count: row._count._all,
        }))
        .sort((a, b) => b.count - a.count),
      timeSeries,
      sla,
      satisfaction: {
        average: ratingAgg._avg.rating ? round(ratingAgg._avg.rating, 2) : null,
        count: ratingAgg._count.rating,
        // Share of finished orders that came back with a rating.
        responseRate: done
          ? round((ratingAgg._count.rating / done) * 100, 1)
          : null,
        distribution: byRatingRows
          .map((row) => ({ rating: row.rating, count: row._count._all }))
          .sort((a, b) => (a.rating ?? 0) - (b.rating ?? 0)),
      },
      aging,
      // Data quality for the operations map: an order only shows up as a pin once
      // the geocode worker resolves its address.
      geo: {
        geocoded: geocode.get('DONE') ?? 0,
        pending: geocode.get('PENDING') ?? 0,
        failed: geocode.get('FAILED') ?? 0,
        withoutAddress: geocode.get('null') ?? 0,
        insideCity: insideCity.get('true') ?? 0,
        outsideCity: insideCity.get('false') ?? 0,
      },
    };
  }

  // ---- filters ----

  /**
   * Collapses the service-level filters into a list of ids. `assetCategoryId` is
   * resolved here (instead of joining in every query) because a tenant has only a
   * handful of services. `null` means "no restriction".
   */
  private resolveServiceIds(
    query: ServiceOrderAnalyticsQueryDto,
    services: Array<{ id: string; assetCategoryId: string | null }>,
  ): string[] | null {
    if (!query.serviceId && !query.assetCategoryId) {
      return null;
    }

    return services
      .filter(
        (s) =>
          (!query.serviceId || s.id === query.serviceId) &&
          (!query.assetCategoryId ||
            s.assetCategoryId === query.assetCategoryId),
      )
      .map((s) => s.id);
  }

  private buildWhere(
    query: ServiceOrderAnalyticsQueryDto,
    serviceIds: string[] | null,
    stateIds: string[] | null,
    start?: Date,
    end?: Date,
  ): Prisma.ServiceOrderWhereInput {
    return {
      isActive: true,
      ...(start || end
        ? {
            createdAt: {
              ...(start ? { gte: start } : {}),
              ...(end ? { lt: end } : {}),
            },
          }
        : {}),
      ...(serviceIds ? { serviceId: { in: serviceIds } } : {}),
      ...(stateIds ? { currentStateId: { in: stateIds } } : {}),
      ...(query.assignedToId ? { assignedToId: query.assignedToId } : {}),
      ...(query.assetId ? { assetId: query.assetId } : {}),
      ...(query.activity ? { activity: query.activity } : {}),
      ...(query.priority ? { priority: query.priority } : {}),
      // Citizen orders carry no account: that is what distinguishes the portal
      // from an order opened by the staff.
      ...(query.origin === 'CITIZEN' ? { requesterAccountId: null } : {}),
      ...(query.origin === 'STAFF'
        ? { requesterAccountId: { not: null } }
        : {}),
    };
  }

  /**
   * Same filters as `buildWhere`, rendered as SQL. Raw queries bypass the tenant-scope
   * extension, so `tenant_id` is applied by hand here.
   */
  private rawFilters(
    query: ServiceOrderAnalyticsQueryDto,
    serviceIds: string[] | null,
    stateIds: string[] | null,
  ): Prisma.Sql {
    const conditions: Prisma.Sql[] = [
      Prisma.sql`o."is_active" = true`,
      Prisma.sql`o."tenant_id" = ${this.tenantContext.tenantId}::uuid`,
    ];

    if (serviceIds) {
      conditions.push(inList(Prisma.sql`o."service_id"`, serviceIds));
    }
    if (stateIds) {
      conditions.push(inList(Prisma.sql`o."current_state_id"`, stateIds));
    }
    if (query.assignedToId) {
      conditions.push(
        Prisma.sql`o."assigned_to_id" = ${query.assignedToId}::uuid`,
      );
    }
    if (query.assetId) {
      conditions.push(Prisma.sql`o."asset_id" = ${query.assetId}::uuid`);
    }
    if (query.activity) {
      conditions.push(Prisma.sql`o."activity"::text = ${query.activity}`);
    }
    if (query.priority) {
      conditions.push(Prisma.sql`o."priority"::text = ${query.priority}`);
    }
    if (query.origin === 'CITIZEN') {
      conditions.push(Prisma.sql`o."requester_account_id" IS NULL`);
    }
    if (query.origin === 'STAFF') {
      conditions.push(Prisma.sql`o."requester_account_id" IS NOT NULL`);
    }

    return Prisma.join(conditions, ' AND ');
  }

  // ---- raw aggregates ----

  /**
   * Demand vs. throughput. `created` is bucketed by `created_at` and `completed` by
   * `completed_at`, so the two lines answer different questions ("quantas entraram"
   * vs. "quantas saíram") instead of being a cohort of the same rows.
   */
  private async timeSeries(
    query: ServiceOrderAnalyticsQueryDto,
    serviceIds: string[] | null,
    stateIds: string[] | null,
    start: Date | undefined,
    end: Date | undefined,
    bucket: AnalyticsBucket,
  ) {
    const where = this.rawFilters(query, serviceIds, stateIds);
    const unit =
      bucket === 'month'
        ? Prisma.sql`'month'`
        : bucket === 'week'
          ? Prisma.sql`'week'`
          : Prisma.sql`'day'`;

    const [created, completed] = await Promise.all([
      this.prisma.$queryRaw<Array<{ date: string; count: number }>>(Prisma.sql`
        SELECT
          to_char(date_trunc(${unit}, o."created_at"), 'YYYY-MM-DD') AS "date",
          COUNT(*)::int AS "count"
        FROM "service_orders" o
        WHERE ${where}
        ${dateRange(Prisma.sql`o."created_at"`, start, end)}
        GROUP BY 1
        ORDER BY 1 ASC
      `),
      this.prisma.$queryRaw<Array<{ date: string; count: number }>>(Prisma.sql`
        SELECT
          to_char(date_trunc(${unit}, o."completed_at"), 'YYYY-MM-DD') AS "date",
          COUNT(*)::int AS "count"
        FROM "service_orders" o
        WHERE ${where} AND o."completed_at" IS NOT NULL
        ${dateRange(Prisma.sql`o."completed_at"`, start, end)}
        GROUP BY 1
        ORDER BY 1 ASC
      `),
    ]);

    const byDate = new Map<string, { created: number; completed: number }>();
    for (const row of created) {
      byDate.set(row.date, { created: row.count, completed: 0 });
    }
    for (const row of completed) {
      const entry = byDate.get(row.date) ?? { created: 0, completed: 0 };
      entry.completed = row.count;
      byDate.set(row.date, entry);
    }

    return [...byDate.entries()]
      .map(([date, counts]) => ({ date, ...counts }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  /**
   * Cycle time (creation → completion) and first response (creation → first workflow
   * transition). The median and p90 matter more than the average here: a handful of
   * forgotten orders skews the mean badly.
   */
  private async sla(
    query: ServiceOrderAnalyticsQueryDto,
    serviceIds: string[] | null,
    stateIds: string[] | null,
    start?: Date,
    end?: Date,
  ) {
    const where = this.rawFilters(query, serviceIds, stateIds);
    const period = dateRange(Prisma.sql`o."created_at"`, start, end);
    const hours = Prisma.sql`(EXTRACT(EPOCH FROM (o."completed_at" - o."created_at")) / 3600.0)::float8`;

    const [completion, firstResponse] = await Promise.all([
      this.prisma.$queryRaw<
        Array<{
          avg_hours: number | null;
          p50_hours: number | null;
          p90_hours: number | null;
        }>
      >(Prisma.sql`
        SELECT
          AVG(${hours})::float8 AS "avg_hours",
          (percentile_cont(0.5) WITHIN GROUP (ORDER BY ${hours}))::float8 AS "p50_hours",
          (percentile_cont(0.9) WITHIN GROUP (ORDER BY ${hours}))::float8 AS "p90_hours"
        FROM "service_orders" o
        WHERE ${where} AND o."completed_at" IS NOT NULL
        ${period}
      `),
      this.prisma.$queryRaw<Array<{ avg_hours: number | null }>>(Prisma.sql`
        SELECT
          AVG(EXTRACT(EPOCH FROM (fr."first_at" - o."created_at")) / 3600.0)::float8 AS "avg_hours"
        FROM "service_orders" o
        JOIN LATERAL (
          SELECT MIN(e."created_at") AS "first_at"
          FROM "service_order_events" e
          WHERE e."service_order_id" = o."id"
            AND e."type"::text = 'TRANSITION'
        ) fr ON fr."first_at" IS NOT NULL
        WHERE ${where}
        ${period}
      `),
    ]);

    return {
      avgToCompleteHours: round(completion[0]?.avg_hours, 1),
      medianToCompleteHours: round(completion[0]?.p50_hours, 1),
      p90ToCompleteHours: round(completion[0]?.p90_hours, 1),
      avgFirstResponseHours: round(firstResponse[0]?.avg_hours, 1),
    };
  }

  /**
   * How old the still-open backlog is. Uses the same filters (including the date
   * range), so it reads as "das OS do período, quantas continuam abertas e há
   * quanto tempo".
   */
  private async aging(
    query: ServiceOrderAnalyticsQueryDto,
    serviceIds: string[] | null,
    openStateIds: string[],
    start?: Date,
    end?: Date,
  ) {
    const [short, medium, long] = AGING_BUCKETS;
    const age = Prisma.sql`(now() - o."created_at")`;

    const rows = await this.prisma.$queryRaw<
      Array<{
        recent: number;
        short: number;
        medium: number;
        long: number;
        oldest_days: number | null;
      }>
    >(Prisma.sql`
      SELECT
        COUNT(*) FILTER (WHERE ${age} <= make_interval(days => ${short}::int))::int AS "recent",
        COUNT(*) FILTER (WHERE ${age} > make_interval(days => ${short}::int) AND ${age} <= make_interval(days => ${medium}::int))::int AS "short",
        COUNT(*) FILTER (WHERE ${age} > make_interval(days => ${medium}::int) AND ${age} <= make_interval(days => ${long}::int))::int AS "medium",
        COUNT(*) FILTER (WHERE ${age} > make_interval(days => ${long}::int))::int AS "long",
        (MAX(EXTRACT(EPOCH FROM ${age})) / 86400.0)::float8 AS "oldest_days"
      FROM "service_orders" o
      WHERE ${this.rawFilters(query, serviceIds, openStateIds)}
      ${dateRange(Prisma.sql`o."created_at"`, start, end)}
    `);

    const row = rows[0];

    return {
      openTotal:
        (row?.recent ?? 0) +
        (row?.short ?? 0) +
        (row?.medium ?? 0) +
        (row?.long ?? 0),
      upTo3Days: row?.recent ?? 0,
      from3To7Days: row?.short ?? 0,
      from7To30Days: row?.medium ?? 0,
      over30Days: row?.long ?? 0,
      oldestOpenDays: round(row?.oldest_days, 1),
    };
  }

  // ---- helpers ----

  private async resolveAssigneeNames(
    rows: Array<{ assignedToId: string | null }>,
  ) {
    const ids = rows
      .map((row) => row.assignedToId)
      .filter((id): id is string => !!id);

    if (ids.length === 0) {
      return new Map<string, string>();
    }

    const accounts = await this.prisma.client.account.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
    });

    return new Map(accounts.map((a) => [a.id, a.name]));
  }

  /** Rolls the per-service counts up to the asset taxonomy (frota vs. caçambas...). */
  private foldAssetCategories(
    rows: Array<{ serviceId: string; _count: { _all: number } }>,
    serviceById: Map<
      string,
      { assetCategory: { id: string; name: string } | null }
    >,
  ) {
    const counts = new Map<
      string,
      {
        assetCategoryId: string | null;
        assetCategory: string | null;
        count: number;
      }
    >();

    for (const row of rows) {
      const category = serviceById.get(row.serviceId)?.assetCategory ?? null;
      const key = category?.id ?? 'none';
      const entry = counts.get(key) ?? {
        assetCategoryId: category?.id ?? null,
        assetCategory: category?.name ?? null,
        count: 0,
      };
      entry.count += row._count._all;
      counts.set(key, entry);
    }

    return [...counts.values()].sort((a, b) => b.count - a.count);
  }

  /** groupBy rows -> Map keyed by the stringified value ('null' for nulls). */
  private toMap(rows: any[], key: string) {
    return new Map<string, number>(
      rows.map((row) => [String(row[key]), row._count._all]),
    );
  }
}

/**
 * `IN ()` is not valid SQL, and an empty list means the filter matched nothing —
 * which is exactly what `false` expresses.
 */
function inList(column: Prisma.Sql, values: string[]): Prisma.Sql {
  return values.length
    ? Prisma.sql`${column}::text IN (${Prisma.join(values)})`
    : Prisma.sql`false`;
}

function dateRange(column: Prisma.Sql, start?: Date, end?: Date): Prisma.Sql {
  return Prisma.sql`
    ${start ? Prisma.sql`AND ${column} >= ${start}` : Prisma.empty}
    ${end ? Prisma.sql`AND ${column} < ${end}` : Prisma.empty}
  `;
}

function round(value: number | null | undefined, decimals: number) {
  if (value == null || Number.isNaN(value)) {
    return null;
  }

  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
