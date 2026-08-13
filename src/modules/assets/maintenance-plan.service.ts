import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AssetKind, MaintenanceStatus } from '@prisma/client';

import { PrismaService } from 'src/shared/database/prisma.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import {
  CreateMaintenancePlanDto,
  MaintenancePlanDueQueryDto,
  UpdateMaintenancePlanDto,
} from './dto/maintenance-plan.dto';

/** Within this fraction of the interval, the service is flagged as coming up. */
const SOON_RATIO = 0.1;

export type DueStatus = 'DUE' | 'SOON' | 'OK';

export interface DueItem {
  planId: string;
  planName: string;
  type: string;
  asset: { id: string; code: string; name: string; kind: AssetKind };
  status: DueStatus;
  /** Where the interval is counted from — the UI needs this to explain a DUE. */
  basedOn: 'LAST_MAINTENANCE' | 'NEVER_SERVICED';
  lastMaintenanceAt: Date | null;
  kmRemaining: number | null;
  hoursRemaining: number | null;
  daysRemaining: number | null;
  estimatedCost: number | null;
}

@Injectable()
export class MaintenancePlanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async create(dto: CreateMaintenancePlanDto) {
    this.assertValid(dto);

    if (dto.assetId) {
      await this.assertAssetExists(dto.assetId);
    }
    if (dto.categoryId) {
      await this.assertCategoryExists(dto.categoryId);
    }

    const plan = await this.prisma.client.maintenancePlan.create({
      data: {
        tenantId: this.tenantContext.tenantId,
        name: dto.name,
        assetId: dto.assetId ?? null,
        categoryId: dto.categoryId ?? null,
        type: dto.type ?? 'PREVENTIVE',
        everyKm: dto.everyKm ?? null,
        everyHours: dto.everyHours ?? null,
        everyDays: dto.everyDays ?? null,
        estimatedCost: dto.estimatedCost ?? null,
        description: dto.description ?? null,
      },
    });

    return this.present(plan);
  }

  async findAll(filters: { assetId?: string; categoryId?: string }) {
    const plans = await this.prisma.client.maintenancePlan.findMany({
      where: {
        isActive: true,
        ...(filters.assetId ? { assetId: filters.assetId } : {}),
        ...(filters.categoryId ? { categoryId: filters.categoryId } : {}),
      },
      include: {
        asset: { select: { id: true, code: true, name: true } },
        category: { select: { id: true, name: true } },
      },
      orderBy: { name: 'asc' },
    });

    return plans.map((plan) => this.present(plan));
  }

  async findOne(id: string) {
    const plan = await this.prisma.client.maintenancePlan.findFirst({
      where: { id },
      include: {
        asset: { select: { id: true, code: true, name: true } },
        category: { select: { id: true, name: true } },
      },
    });

    if (!plan) {
      throw new NotFoundException('Plano de manutenção não encontrado.');
    }

    return this.present(plan);
  }

  async update(id: string, dto: UpdateMaintenancePlanDto) {
    const current = await this.findOne(id);

    // Validate the merged plan, not just the patch: clearing the only interval
    // through a partial update would leave a plan that can never come due.
    this.assertValid({
      name: dto.name ?? current.name,
      assetId:
        dto.assetId !== undefined
          ? dto.assetId
          : (current.assetId ?? undefined),
      categoryId:
        dto.categoryId !== undefined
          ? dto.categoryId
          : (current.categoryId ?? undefined),
      everyKm:
        dto.everyKm !== undefined
          ? dto.everyKm
          : (current.everyKm ?? undefined),
      everyHours:
        dto.everyHours !== undefined
          ? dto.everyHours
          : (current.everyHours ?? undefined),
      everyDays:
        dto.everyDays !== undefined
          ? dto.everyDays
          : (current.everyDays ?? undefined),
    });

    await this.prisma.client.maintenancePlan.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.assetId !== undefined ? { assetId: dto.assetId } : {}),
        ...(dto.categoryId !== undefined ? { categoryId: dto.categoryId } : {}),
        ...(dto.type !== undefined ? { type: dto.type } : {}),
        ...(dto.everyKm !== undefined ? { everyKm: dto.everyKm } : {}),
        ...(dto.everyHours !== undefined ? { everyHours: dto.everyHours } : {}),
        ...(dto.everyDays !== undefined ? { everyDays: dto.everyDays } : {}),
        ...(dto.estimatedCost !== undefined
          ? { estimatedCost: dto.estimatedCost }
          : {}),
        ...(dto.description !== undefined
          ? { description: dto.description }
          : {}),
      },
    });

    return this.findOne(id);
  }

  async remove(id: string) {
    await this.findOne(id);

    await this.prisma.client.maintenancePlan.update({
      where: { id },
      data: { isActive: false },
    });

    return { ok: true };
  }

  /**
   * The preventive dashboard: every (plan × asset) pair with how much is left before
   * the next service.
   *
   * Three queries total — plans, assets and last maintenances — then arithmetic in
   * memory. Expanding a category plan asset by asset in the database would be an N+1.
   */
  async listDue(query: MaintenancePlanDueQueryDto): Promise<DueItem[]> {
    const plans = await this.prisma.client.maintenancePlan.findMany({
      where: {
        isActive: true,
        ...(query.assetId
          ? { OR: [{ assetId: query.assetId }, { categoryId: { not: null } }] }
          : {}),
        ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      },
      orderBy: { name: 'asc' },
    });

    if (plans.length === 0) {
      return [];
    }

    const assets = await this.prisma.client.asset.findMany({
      where: {
        deletedAt: null,
        ...(query.assetId ? { id: query.assetId } : {}),
        ...(query.kind ? { kind: query.kind } : {}),
      },
      select: {
        id: true,
        code: true,
        name: true,
        kind: true,
        categoryId: true,
        createdAt: true,
        vehicle: { select: { odometer: true } },
        machine: { select: { hourMeter: true } },
      },
    });

    const assetById = new Map(assets.map((asset) => [asset.id, asset]));

    // Last completed run of each plan, per asset.
    const done = await this.prisma.client.assetMaintenance.findMany({
      where: {
        planId: { in: plans.map((plan) => plan.id) },
        status: MaintenanceStatus.DONE,
      },
      select: {
        planId: true,
        assetId: true,
        finishedAt: true,
        meterReading: true,
      },
      orderBy: { finishedAt: 'desc' },
    });

    const lastByPlanAsset = new Map<string, (typeof done)[number]>();
    for (const row of done) {
      const key = `${row.planId}:${row.assetId}`;
      if (!lastByPlanAsset.has(key)) {
        lastByPlanAsset.set(key, row);
      }
    }

    const items: DueItem[] = [];

    for (const plan of plans) {
      const targets = plan.assetId
        ? [assetById.get(plan.assetId)].filter(Boolean)
        : assets.filter((asset) => asset.categoryId === plan.categoryId);

      for (const asset of targets) {
        const last = lastByPlanAsset.get(`${plan.id}:${asset.id}`);
        const currentMeter =
          asset.kind === AssetKind.VEHICLE
            ? asset.vehicle?.odometer
            : asset.machine?.hourMeter;

        // Never serviced under this plan: measure from the asset's whole life. That
        // flags an existing fleet as DUE on the first run, which is the honest answer
        // — the service has not happened.
        const sinceDate = last?.finishedAt ?? asset.createdAt;
        const baseMeter = last?.meterReading ?? 0;

        const usedMeter =
          currentMeter != null ? Math.max(currentMeter - baseMeter, 0) : null;
        const usedDays = Math.floor(
          (Date.now() - sinceDate.getTime()) / 86_400_000,
        );

        const kmRemaining =
          plan.everyKm != null &&
          asset.kind === AssetKind.VEHICLE &&
          usedMeter != null
            ? plan.everyKm - usedMeter
            : null;
        const hoursRemaining =
          plan.everyHours != null &&
          asset.kind === AssetKind.MACHINE &&
          usedMeter != null
            ? plan.everyHours - usedMeter
            : null;
        const daysRemaining =
          plan.everyDays != null ? plan.everyDays - usedDays : null;

        const status = resolveStatus([
          [kmRemaining, plan.everyKm],
          [hoursRemaining, plan.everyHours],
          [daysRemaining, plan.everyDays],
        ]);

        items.push({
          planId: plan.id,
          planName: plan.name,
          type: plan.type,
          asset: {
            id: asset.id,
            code: asset.code,
            name: asset.name,
            kind: asset.kind,
          },
          status,
          basedOn: last ? 'LAST_MAINTENANCE' : 'NEVER_SERVICED',
          lastMaintenanceAt: last?.finishedAt ?? null,
          kmRemaining,
          hoursRemaining,
          daysRemaining,
          estimatedCost:
            plan.estimatedCost != null ? Number(plan.estimatedCost) : null,
        });
      }
    }

    const filtered = query.status
      ? items.filter((item) => item.status === query.status)
      : items;

    // Most overdue first: that is the working order of the maintenance queue.
    return filtered.sort(
      (a, b) => severity(a) - severity(b) || urgency(a) - urgency(b),
    );
  }

  // ---- helpers ----

  private assertValid(dto: Partial<CreateMaintenancePlanDto>) {
    if (!!dto.assetId === !!dto.categoryId) {
      throw new BadRequestException(
        'Informe exatamente um alvo: `assetId` (um ativo) ou `categoryId` (toda a categoria).',
      );
    }

    if (!dto.everyKm && !dto.everyHours && !dto.everyDays) {
      throw new BadRequestException(
        'Informe ao menos um intervalo: `everyKm`, `everyHours` ou `everyDays`.',
      );
    }
  }

  private async assertAssetExists(assetId: string) {
    const asset = await this.prisma.client.asset.findFirst({
      where: { id: assetId, deletedAt: null },
      select: { id: true },
    });

    if (!asset) {
      throw new NotFoundException('Ativo não encontrado.');
    }
  }

  private async assertCategoryExists(categoryId: string) {
    const category = await this.prisma.client.assetCategory.findFirst({
      where: { id: categoryId },
      select: { id: true },
    });

    if (!category) {
      throw new NotFoundException('Categoria de ativo não encontrada.');
    }
  }

  private present(plan: any) {
    return {
      ...plan,
      estimatedCost:
        plan.estimatedCost != null ? Number(plan.estimatedCost) : null,
    };
  }
}

/** DUE if any interval is exhausted; SOON if any is within 10% of the end. */
function resolveStatus(
  intervals: Array<[remaining: number | null, total: number | null]>,
): DueStatus {
  let soon = false;

  for (const [remaining, total] of intervals) {
    if (remaining == null || total == null) {
      continue;
    }
    if (remaining <= 0) {
      return 'DUE';
    }
    if (remaining <= total * SOON_RATIO) {
      soon = true;
    }
  }

  return soon ? 'SOON' : 'OK';
}

function severity(item: DueItem): number {
  return { DUE: 0, SOON: 1, OK: 2 }[item.status];
}

/** Smallest remaining slack across the intervals that apply. */
function urgency(item: DueItem): number {
  const values = [
    item.kmRemaining,
    item.hoursRemaining,
    item.daysRemaining,
  ].filter((value): value is number => value != null);

  return values.length ? Math.min(...values) : Number.MAX_SAFE_INTEGER;
}
