import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AssetEventType,
  AssetKind,
  MaintenanceStatus,
  Prisma,
} from '@prisma/client';

import { PrismaService } from 'src/shared/database/prisma.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import {
  CancelMaintenanceDto,
  CreateMaintenanceDto,
  FinishMaintenanceDto,
  MaintenanceFiltersDto,
  UpdateMaintenanceDto,
} from './dto/maintenance.dto';
import { findOpenOrderHoldingAsset } from './open-service-orders';
import { meterKindFor } from './tracks-fuel';

const ASSET_SELECT = {
  select: { id: true, code: true, name: true, kind: true, status: true },
} as const;

@Injectable()
export class MaintenanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async create(dto: CreateMaintenanceDto, userId?: string) {
    const asset = await this.loadAsset(dto.assetId);

    const maintenance = await this.prisma.client.assetMaintenance.create({
      data: {
        tenantId: this.tenantContext.tenantId,
        assetId: asset.id,
        type: dto.type,
        title: dto.title,
        description: dto.description ?? null,
        scheduledFor: dto.scheduledFor ? new Date(dto.scheduledFor) : null,
        planId: dto.planId ?? null,
        serviceOrderId: dto.serviceOrderId ?? null,
        supplier: dto.supplier ?? null,
        openedById: userId ?? null,
      },
    });

    if (dto.startNow) {
      return this.start(maintenance.id, userId);
    }

    return this.findOne(maintenance.id);
  }

  async findAll(filters: MaintenanceFiltersDto) {
    const page = filters.page ?? 1;
    const limit = filters.limit ?? 20;

    const where: Prisma.AssetMaintenanceWhereInput = {
      ...(filters.assetId ? { assetId: filters.assetId } : {}),
      ...(filters.type ? { type: filters.type } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.startDate || filters.endDate
        ? {
            createdAt: {
              ...(filters.startDate
                ? { gte: new Date(filters.startDate) }
                : {}),
              ...(filters.endDate ? { lt: new Date(filters.endDate) } : {}),
            },
          }
        : {}),
    };

    const [rows, totalCount] = await Promise.all([
      this.prisma.client.assetMaintenance.findMany({
        where,
        include: {
          asset: ASSET_SELECT,
          plan: { select: { id: true, name: true } },
        },
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.client.assetMaintenance.count({ where }),
    ]);

    return { data: rows.map((row) => this.present(row)), totalCount };
  }

  async findOne(id: string) {
    const maintenance = await this.prisma.client.assetMaintenance.findFirst({
      where: { id },
      include: {
        asset: ASSET_SELECT,
        plan: { select: { id: true, name: true } },
      },
    });

    if (!maintenance) {
      throw new NotFoundException('Manutenção não encontrada.');
    }

    return this.present(maintenance);
  }

  async update(id: string, dto: UpdateMaintenanceDto) {
    const maintenance = await this.load(id);

    if (maintenance.status === MaintenanceStatus.CANCELLED) {
      throw new BadRequestException(
        'Uma manutenção cancelada não pode ser editada.',
      );
    }

    await this.prisma.client.assetMaintenance.update({
      where: { id },
      data: {
        ...(dto.type !== undefined ? { type: dto.type } : {}),
        ...(dto.title !== undefined ? { title: dto.title } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description }
          : {}),
        ...(dto.scheduledFor !== undefined
          ? { scheduledFor: new Date(dto.scheduledFor) }
          : {}),
        ...(dto.supplier !== undefined ? { supplier: dto.supplier } : {}),
        ...(dto.invoiceNumber !== undefined
          ? { invoiceNumber: dto.invoiceNumber }
          : {}),
        ...(dto.partsCost !== undefined ? { partsCost: dto.partsCost } : {}),
        ...(dto.laborCost !== undefined ? { laborCost: dto.laborCost } : {}),
      },
    });

    return this.findOne(id);
  }

  /**
   * Takes the asset into the workshop.
   *
   * The lock is the same compare-and-swap used to assign an asset to a service order:
   * whoever flips the row first wins, and the loser sees `count === 0`. Without it,
   * two admins could send the same asset to maintenance and to the field at once.
   */
  async start(id: string, userId?: string) {
    const maintenance = await this.load(id);

    if (maintenance.status === MaintenanceStatus.IN_PROGRESS) {
      return this.findOne(id);
    }

    if (maintenance.status !== MaintenanceStatus.SCHEDULED) {
      throw new BadRequestException(
        'Só uma manutenção agendada pode ser iniciada.',
      );
    }

    const locked = await this.prisma.client.asset.updateMany({
      where: {
        id: maintenance.assetId,
        status: 'AVAILABLE',
        deletedAt: null,
      },
      data: { status: 'MAINTENANCE' },
    });

    if (locked.count !== 1) {
      throw new ConflictException(await this.explainLockFailure(maintenance));
    }

    const startedAt = new Date();

    await this.prisma.client.assetMaintenance.update({
      where: { id },
      data: { status: MaintenanceStatus.IN_PROGRESS, startedAt },
    });

    await this.recordAssetEvent(
      maintenance.assetId,
      AssetEventType.MAINTENANCE_STARTED,
      userId,
      { maintenanceId: id, title: maintenance.title, type: maintenance.type },
    );

    return this.findOne(id);
  }

  /** Closes the job, books the costs and gives the asset back to the pool. */
  async finish(id: string, dto: FinishMaintenanceDto, userId?: string) {
    const maintenance = await this.load(id);

    if (maintenance.status !== MaintenanceStatus.IN_PROGRESS) {
      throw new BadRequestException(
        'Só uma manutenção em andamento pode ser finalizada.',
      );
    }

    const finishedAt = dto.finishedAt ? new Date(dto.finishedAt) : new Date();
    const startedAt = maintenance.startedAt ?? finishedAt;

    if (finishedAt < startedAt) {
      throw new BadRequestException(
        'A data de conclusão não pode ser anterior ao início.',
      );
    }

    const downtimeHours = round(
      (finishedAt.getTime() - startedAt.getTime()) / 3_600_000,
      2,
    );

    const asset = await this.loadAsset(maintenance.assetId);
    const meterKind = meterKindFor(asset.kind);

    if (dto.meterReading != null && !meterKind) {
      throw new BadRequestException(
        'Este tipo de ativo não possui medidor (odômetro/horímetro).',
      );
    }

    await this.prisma.client.assetMaintenance.update({
      where: { id },
      data: {
        status: MaintenanceStatus.DONE,
        finishedAt,
        downtimeHours,
        partsCost: dto.partsCost ?? maintenance.partsCost,
        laborCost: dto.laborCost ?? maintenance.laborCost,
        ...(dto.supplier !== undefined ? { supplier: dto.supplier } : {}),
        ...(dto.invoiceNumber !== undefined
          ? { invoiceNumber: dto.invoiceNumber }
          : {}),
        ...(dto.description !== undefined
          ? { description: dto.description }
          : {}),
        ...(dto.meterReading != null
          ? { meterReading: dto.meterReading, meterKind }
          : {}),
        closedById: userId ?? null,
      },
    });

    if (dto.meterReading != null && meterKind) {
      await this.applyMeterReading(asset, dto.meterReading);
    }

    await this.releaseAsset(maintenance.assetId);

    await this.recordAssetEvent(
      maintenance.assetId,
      AssetEventType.MAINTENANCE_FINISHED,
      userId,
      {
        maintenanceId: id,
        downtimeHours,
        totalCost: round(
          Number(dto.partsCost ?? maintenance.partsCost) +
            Number(dto.laborCost ?? maintenance.laborCost),
          2,
        ),
      },
    );

    return this.findOne(id);
  }

  async cancel(id: string, dto: CancelMaintenanceDto, userId?: string) {
    const maintenance = await this.load(id);

    if (maintenance.status === MaintenanceStatus.DONE) {
      throw new BadRequestException(
        'Uma manutenção concluída não pode ser cancelada.',
      );
    }

    await this.prisma.client.assetMaintenance.update({
      where: { id },
      data: {
        status: MaintenanceStatus.CANCELLED,
        cancelReason: dto.reason,
        closedById: userId ?? null,
      },
    });

    // Only frees the asset if this maintenance was the one holding it.
    if (maintenance.status === MaintenanceStatus.IN_PROGRESS) {
      await this.releaseAsset(maintenance.assetId);
    }

    return this.findOne(id);
  }

  // ---- helpers ----

  /**
   * Turns a failed lock into a message that says what to do. The generic "asset is
   * not available" leaves the operator hunting for which order is holding it.
   */
  private async explainLockFailure(maintenance: {
    assetId: string;
  }): Promise<string> {
    const asset = await this.prisma.client.asset.findFirst({
      where: { id: maintenance.assetId },
      select: { status: true, code: true },
    });

    if (asset?.status === 'IN_USE') {
      const order = await findOpenOrderHoldingAsset(
        this.prisma,
        maintenance.assetId,
      );

      return order
        ? `O ativo ${asset.code} está em uso pela OS ${order.protocol}. Libere o ativo dessa ordem antes de iniciar a manutenção.`
        : `O ativo ${asset.code} está em uso e precisa ser liberado antes da manutenção.`;
    }

    if (asset?.status === 'MAINTENANCE') {
      return `O ativo ${asset.code} já está em outra manutenção.`;
    }

    return `O ativo ${asset?.code ?? ''} não está disponível (status ${asset?.status ?? 'desconhecido'}).`;
  }

  /**
   * Only flips a row that is still MAINTENANCE: an asset moved to INACTIVE while it
   * was in the workshop must not be resurrected as available.
   */
  private releaseAsset(assetId: string) {
    return this.prisma.client.asset.updateMany({
      where: { id: assetId, status: 'MAINTENANCE' },
      data: { status: 'AVAILABLE' },
    });
  }

  /** Meters only ever move forward — see FuelingService for the same rule. */
  private async applyMeterReading(
    asset: { id: string; kind: AssetKind },
    reading: number,
  ) {
    if (asset.kind === AssetKind.VEHICLE) {
      await this.prisma.client.assetVehicle.updateMany({
        where: {
          assetId: asset.id,
          OR: [{ odometer: null }, { odometer: { lt: reading } }],
        },
        data: { odometer: reading },
      });
      return;
    }

    if (asset.kind === AssetKind.MACHINE) {
      await this.prisma.client.assetMachine.updateMany({
        where: {
          assetId: asset.id,
          OR: [{ hourMeter: null }, { hourMeter: { lt: reading } }],
        },
        data: { hourMeter: reading },
      });
    }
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

  private async load(id: string) {
    const maintenance = await this.prisma.client.assetMaintenance.findFirst({
      where: { id },
    });

    if (!maintenance) {
      throw new NotFoundException('Manutenção não encontrada.');
    }

    return maintenance;
  }

  private async loadAsset(assetId: string) {
    const asset = await this.prisma.client.asset.findFirst({
      where: { id: assetId, deletedAt: null },
      select: { id: true, code: true, kind: true, status: true },
    });

    if (!asset) {
      throw new NotFoundException('Ativo não encontrado.');
    }

    return asset;
  }

  /** Costs are Decimal in the database; the API speaks numbers. */
  private present(maintenance: any) {
    const partsCost = Number(maintenance.partsCost);
    const laborCost = Number(maintenance.laborCost);

    return {
      ...maintenance,
      partsCost,
      laborCost,
      totalCost: round(partsCost + laborCost, 2),
      downtimeHours:
        maintenance.downtimeHours != null
          ? Number(maintenance.downtimeHours)
          : null,
    };
  }
}

function round(value: number, decimals: number) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
