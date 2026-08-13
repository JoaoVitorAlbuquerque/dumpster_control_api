import { Injectable, NotFoundException } from '@nestjs/common';
import {
  AssetKind,
  MaintenanceStatus,
  MaintenanceType,
  Prisma,
} from '@prisma/client';

import { PrismaService } from 'src/shared/database/prisma.service';
import {
  AssetCostsQueryDto,
  AssetCostsRankingQueryDto,
} from './dto/asset-costs.dto';

const MS_PER_HOUR = 3_600_000;

interface CostBucket {
  maintenance: number;
  fuel: number;
  expenses: number;
}

/**
 * Cost of ownership per asset: what it consumed in repairs, fuel and everything else,
 * and how much of that time it spent unavailable.
 *
 * Everything here reads `Decimal` columns. Prisma returns those as `Decimal` objects,
 * and `a + b` on two of them concatenates strings instead of adding — so every value
 * crosses into `number` at the boundary, via `_sum` plus `Number()`.
 */
@Injectable()
export class AssetCostsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Financial record of a single asset. */
  async findForAsset(assetId: string, query: AssetCostsQueryDto) {
    const asset = await this.prisma.client.asset.findFirst({
      where: { id: assetId, deletedAt: null },
      select: {
        id: true,
        code: true,
        name: true,
        kind: true,
        createdAt: true,
        vehicle: { select: { odometer: true } },
        machine: { select: { hourMeter: true } },
      },
    });

    if (!asset) {
      throw new NotFoundException('Ativo não encontrado.');
    }

    const { startDate, endDate } = resolvePeriod(query);
    const bucket = query.bucket ?? 'month';

    const [maintenances, fuelings, expenses] = await Promise.all([
      this.prisma.client.assetMaintenance.findMany({
        where: {
          assetId,
          status: MaintenanceStatus.DONE,
          finishedAt: { gte: startDate, lt: endDate },
        },
        select: {
          type: true,
          partsCost: true,
          laborCost: true,
          downtimeHours: true,
          finishedAt: true,
        },
      }),
      this.prisma.client.assetFueling.findMany({
        where: { assetId, filledAt: { gte: startDate, lt: endDate } },
        select: {
          liters: true,
          totalCost: true,
          pricePerLiter: true,
          meterReading: true,
          fullTank: true,
          filledAt: true,
        },
        orderBy: { filledAt: 'asc' },
      }),
      this.prisma.client.assetExpense.findMany({
        where: { assetId, incurredAt: { gte: startDate, lt: endDate } },
        select: { category: true, amount: true, incurredAt: true },
      }),
    ]);

    const maintenanceCost = sum(
      maintenances.map((m) => Number(m.partsCost) + Number(m.laborCost)),
    );
    const fuelCost = sum(fuelings.map((f) => Number(f.totalCost)));
    const expenseCost = sum(expenses.map((e) => Number(e.amount)));
    const downtimeHours = sum(
      maintenances.map((m) => Number(m.downtimeHours ?? 0)),
    );

    const fuel = this.summariseFuel(fuelings, asset.kind);
    const total = round(maintenanceCost + fuelCost + expenseCost, 2);

    // Availability is measured over the asset's life inside the window, so an asset
    // created halfway through the period is not punished for not existing.
    const periodHours =
      (endDate.getTime() -
        Math.max(startDate.getTime(), asset.createdAt.getTime())) /
      MS_PER_HOUR;

    return {
      asset: {
        id: asset.id,
        code: asset.code,
        name: asset.name,
        kind: asset.kind,
      },
      period: { startDate, endDate },
      summary: {
        total,
        maintenance: round(maintenanceCost, 2),
        fuel: round(fuelCost, 2),
        expenses: round(expenseCost, 2),
        maintenanceCount: maintenances.length,
        downtimeHours: round(downtimeHours, 2),
        availabilityRate:
          periodHours > 0
            ? round(Math.max(0, 1 - downtimeHours / periodHours) * 100, 1)
            : null,
        costPerDistance:
          fuel.traveled && fuel.traveled > 0
            ? round(total / fuel.traveled, 2)
            : null,
      },
      byMaintenanceType: groupSum(
        maintenances,
        (m) => m.type,
        (m) => Number(m.partsCost) + Number(m.laborCost),
      ).map(([type, cost, count]) => ({ type, cost, count })),
      byExpenseCategory: groupSum(
        expenses,
        (e) => e.category,
        (e) => Number(e.amount),
      ).map(([category, amount, count]) => ({ category, amount, count })),
      fuel: {
        liters: fuel.liters,
        cost: round(fuelCost, 2),
        entries: fuelings.length,
        avgPricePerLiter: fuel.avgPricePerLiter,
        avgConsumption: fuel.avgConsumption,
        consumptionUnit: fuel.unit,
      },
      meters: {
        kind: asset.kind === AssetKind.VEHICLE ? 'ODOMETER' : 'HOUR_METER',
        current:
          asset.kind === AssetKind.VEHICLE
            ? (asset.vehicle?.odometer ?? null)
            : (asset.machine?.hourMeter ?? null),
        traveledInPeriod: fuel.traveled,
      },
      timeSeries: this.timeSeries(maintenances, fuelings, expenses, bucket),
    };
  }

  /**
   * Ranking across assets — the view that answers "which one should I replace?".
   *
   * `correctiveRatio` is the signal that matters: an asset whose repairs are mostly
   * unplanned is failing, not just aging.
   */
  async ranking(query: AssetCostsRankingQueryDto) {
    const { startDate, endDate } = resolvePeriod(query);

    const assets = await this.prisma.client.asset.findMany({
      where: {
        deletedAt: null,
        ...(query.kind ? { kind: query.kind } : {}),
        ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      },
      select: {
        id: true,
        code: true,
        name: true,
        kind: true,
        category: { select: { id: true, name: true } },
      },
    });

    if (assets.length === 0) {
      return { period: { startDate, endDate }, data: [] };
    }

    const assetIds = assets.map((asset) => asset.id);

    const [maintenances, fuelSums, expenseSums] = await Promise.all([
      this.prisma.client.assetMaintenance.groupBy({
        by: ['assetId', 'type'],
        where: {
          assetId: { in: assetIds },
          status: MaintenanceStatus.DONE,
          finishedAt: { gte: startDate, lt: endDate },
        },
        _sum: { partsCost: true, laborCost: true, downtimeHours: true },
        _count: { _all: true },
      }),
      this.prisma.client.assetFueling.groupBy({
        by: ['assetId'],
        where: {
          assetId: { in: assetIds },
          filledAt: { gte: startDate, lt: endDate },
        },
        _sum: { totalCost: true, liters: true },
        _count: { _all: true },
      }),
      this.prisma.client.assetExpense.groupBy({
        by: ['assetId'],
        where: {
          assetId: { in: assetIds },
          incurredAt: { gte: startDate, lt: endDate },
        },
        _sum: { amount: true },
      }),
    ]);

    const fuelByAsset = new Map(fuelSums.map((row) => [row.assetId, row]));
    const expenseByAsset = new Map(
      expenseSums.map((row) => [row.assetId, row]),
    );

    const data = assets.map((asset) => {
      const rows = maintenances.filter((row) => row.assetId === asset.id);

      const maintenanceCost = sum(
        rows.map(
          (row) =>
            Number(row._sum.partsCost ?? 0) + Number(row._sum.laborCost ?? 0),
        ),
      );
      const maintenanceCount = sum(rows.map((row) => row._count._all));
      const correctiveCount = sum(
        rows
          .filter((row) => row.type === MaintenanceType.CORRECTIVE)
          .map((row) => row._count._all),
      );
      const downtimeHours = sum(
        rows.map((row) => Number(row._sum.downtimeHours ?? 0)),
      );

      const fuelCost = Number(fuelByAsset.get(asset.id)?._sum.totalCost ?? 0);
      const expenseCost = Number(
        expenseByAsset.get(asset.id)?._sum.amount ?? 0,
      );

      return {
        asset: {
          id: asset.id,
          code: asset.code,
          name: asset.name,
          kind: asset.kind,
          category: asset.category,
        },
        total: round(maintenanceCost + fuelCost + expenseCost, 2),
        maintenance: round(maintenanceCost, 2),
        fuel: round(fuelCost, 2),
        expenses: round(expenseCost, 2),
        maintenanceCount,
        correctiveCount,
        correctiveRatio: maintenanceCount
          ? round((correctiveCount / maintenanceCount) * 100, 1)
          : null,
        downtimeHours: round(downtimeHours, 2),
      };
    });

    return {
      period: { startDate, endDate },
      data: data.sort((a, b) => b.total - a.total),
    };
  }

  // ---- helpers ----

  /**
   * Distance and consumption from the fuel log. Only full-tank-to-full-tank legs
   * count: with a partial fill the litres actually burned are unknown, so any
   * consumption figure would be invented.
   */
  private summariseFuel(
    fuelings: Array<{
      liters: Prisma.Decimal;
      pricePerLiter: Prisma.Decimal;
      totalCost: Prisma.Decimal;
      meterReading: number;
      fullTank: boolean;
    }>,
    kind: AssetKind,
  ) {
    const liters = sum(fuelings.map((f) => Number(f.liters)));
    const cost = sum(fuelings.map((f) => Number(f.totalCost)));

    let measuredDistance = 0;
    let measuredLiters = 0;
    let previousFull: (typeof fuelings)[number] | null = null;

    for (const entry of fuelings) {
      if (entry.fullTank && previousFull) {
        const distance = entry.meterReading - previousFull.meterReading;
        if (distance > 0) {
          measuredDistance += distance;
          measuredLiters += Number(entry.liters);
        }
      }
      if (entry.fullTank) {
        previousFull = entry;
      }
    }

    const readings = fuelings.map((f) => f.meterReading);
    const traveled = readings.length
      ? Math.max(...readings) - Math.min(...readings)
      : null;

    return {
      liters: round(liters, 3),
      avgPricePerLiter: liters > 0 ? round(cost / liters, 3) : null,
      avgConsumption:
        measuredLiters > 0 ? round(measuredDistance / measuredLiters, 2) : null,
      unit: kind === AssetKind.VEHICLE ? 'km/L' : 'h/L',
      traveled,
    };
  }

  private timeSeries(
    maintenances: Array<{
      finishedAt: Date | null;
      partsCost: Prisma.Decimal;
      laborCost: Prisma.Decimal;
    }>,
    fuelings: Array<{ filledAt: Date; totalCost: Prisma.Decimal }>,
    expenses: Array<{ incurredAt: Date; amount: Prisma.Decimal }>,
    bucket: 'month' | 'day',
  ) {
    const buckets = new Map<string, CostBucket>();

    const add = (date: Date | null, key: keyof CostBucket, value: number) => {
      if (!date) {
        return;
      }
      const label = bucketLabel(date, bucket);
      const entry = buckets.get(label) ?? {
        maintenance: 0,
        fuel: 0,
        expenses: 0,
      };
      entry[key] = round(entry[key] + value, 2);
      buckets.set(label, entry);
    };

    for (const row of maintenances) {
      add(
        row.finishedAt,
        'maintenance',
        Number(row.partsCost) + Number(row.laborCost),
      );
    }
    for (const row of fuelings) {
      add(row.filledAt, 'fuel', Number(row.totalCost));
    }
    for (const row of expenses) {
      add(row.incurredAt, 'expenses', Number(row.amount));
    }

    return [...buckets.entries()]
      .map(([date, values]) => ({
        date,
        ...values,
        total: round(values.maintenance + values.fuel + values.expenses, 2),
      }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }
}

// ---- pure helpers ----

/** Defaults to the last 12 months, which is the window a fleet report is read in. */
function resolvePeriod(query: AssetCostsQueryDto) {
  const endDate = query.endDate ? new Date(query.endDate) : new Date();
  const startDate = query.startDate
    ? new Date(query.startDate)
    : new Date(new Date(endDate).setFullYear(endDate.getFullYear() - 1));

  return { startDate, endDate };
}

function bucketLabel(date: Date, bucket: 'month' | 'day') {
  const iso = date.toISOString();
  return bucket === 'month' ? iso.slice(0, 7) : iso.slice(0, 10);
}

function groupSum<T>(
  rows: T[],
  keyOf: (row: T) => string,
  valueOf: (row: T) => number,
): Array<[string, number, number]> {
  const totals = new Map<string, { sum: number; count: number }>();

  for (const row of rows) {
    const key = keyOf(row);
    const entry = totals.get(key) ?? { sum: 0, count: 0 };
    entry.sum += valueOf(row);
    entry.count += 1;
    totals.set(key, entry);
  }

  return [...totals.entries()]
    .map(([key, value]): [string, number, number] => [
      key,
      round(value.sum, 2),
      value.count,
    ])
    .sort((a, b) => b[1] - a[1]);
}

function sum(values: number[]): number {
  return values.reduce((acc, value) => acc + value, 0);
}

function round(value: number, decimals: number) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
