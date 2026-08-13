import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AssetEventType, AssetKind, MeterKind, Prisma } from '@prisma/client';

import { PrismaService } from 'src/shared/database/prisma.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { CreateFuelingDto } from './dto/fueling.dto';
import { meterKindFor, meterUnit, tracksFuel } from './tracks-fuel';

@Injectable()
export class FuelingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async create(assetId: string, dto: CreateFuelingDto, userId?: string) {
    const asset = await this.loadFuelAsset(assetId);
    const meterKind = meterKindFor(asset.kind)!;
    const currentReading = this.currentReading(asset);

    // A mistyped digit here poisons every consumption figure from this point on,
    // so a reading that goes backwards is rejected rather than stored.
    if (currentReading != null && dto.meterReading < currentReading) {
      throw new BadRequestException(
        `A leitura (${dto.meterReading} ${meterUnit(meterKind)}) é menor que a atual do ativo (${currentReading} ${meterUnit(meterKind)}).`,
      );
    }

    // Never trust a total sent by the client: it is derived, so derive it.
    const totalCost = round(dto.liters * dto.pricePerLiter, 2);

    const fueling = await this.prisma.client.assetFueling.create({
      data: {
        tenantId: this.tenantContext.tenantId,
        assetId,
        filledAt: new Date(dto.filledAt),
        liters: dto.liters,
        pricePerLiter: dto.pricePerLiter,
        totalCost,
        meterReading: dto.meterReading,
        meterKind,
        fullTank: dto.fullTank ?? true,
        fuelType: dto.fuelType ?? null,
        supplier: dto.supplier ?? null,
        driverId: dto.driverId ?? null,
        note: dto.note ?? null,
        createdById: userId ?? null,
      },
    });

    await this.updateMeter(asset, dto.meterReading);

    await this.prisma.client.assetEvent.create({
      data: {
        tenantId: this.tenantContext.tenantId,
        assetId,
        type: AssetEventType.FUELED,
        actorAccountId: userId ?? null,
        after: {
          fuelingId: fueling.id,
          liters: dto.liters,
          totalCost,
          meterReading: dto.meterReading,
        } as Prisma.InputJsonValue,
      },
    });

    return this.present(fueling);
  }

  /**
   * Fuel history with the consumption of each leg.
   *
   * `kmPerLiter` is only computed between two **full tanks**: with a partial fill the
   * litres in the tank are unknown, so any number would be made up. Those entries come
   * back `null` on purpose — better a gap than a plausible lie.
   */
  async findAll(assetId: string) {
    await this.loadFuelAsset(assetId);

    const rows = await this.prisma.client.assetFueling.findMany({
      where: { assetId },
      orderBy: { filledAt: 'asc' },
    });

    let lastFullTank: (typeof rows)[number] | null = null;
    const withConsumption = rows.map((row) => {
      let distance: number | null = null;
      let perLiter: number | null = null;

      if (row.fullTank && lastFullTank) {
        distance = row.meterReading - lastFullTank.meterReading;
        const liters = Number(row.liters);
        perLiter =
          liters > 0 && distance > 0 ? round(distance / liters, 2) : null;
      }

      if (row.fullTank) {
        lastFullTank = row;
      }

      return {
        ...this.present(row),
        distanceSincePrevious: distance,
        // km/L for vehicles, h/L for machines — the meter kind says which.
        kmPerLiter: row.meterKind === MeterKind.ODOMETER ? perLiter : null,
        hoursPerLiter: row.meterKind === MeterKind.HOUR_METER ? perLiter : null,
      };
    });

    return withConsumption.reverse();
  }

  async remove(assetId: string, fuelingId: string) {
    const fueling = await this.prisma.client.assetFueling.findFirst({
      where: { id: fuelingId, assetId },
    });

    if (!fueling) {
      throw new NotFoundException('Abastecimento não encontrado.');
    }

    await this.prisma.client.assetFueling.delete({ where: { id: fuelingId } });

    // The asset meter is left alone on purpose: it reflects the real vehicle, and a
    // wrong entry being removed does not mean the vehicle drove backwards.
    return { ok: true };
  }

  // ---- helpers ----

  private async loadFuelAsset(assetId: string) {
    const asset = await this.prisma.client.asset.findFirst({
      where: { id: assetId, deletedAt: null },
      select: {
        id: true,
        kind: true,
        code: true,
        vehicle: { select: { odometer: true } },
        machine: { select: { hourMeter: true } },
      },
    });

    if (!asset) {
      throw new NotFoundException('Ativo não encontrado.');
    }

    if (!tracksFuel(asset.kind)) {
      throw new BadRequestException(
        'Este ativo não controla combustível. Apenas veículos e maquinários possuem abastecimento.',
      );
    }

    return asset;
  }

  private currentReading(asset: {
    kind: AssetKind;
    vehicle?: { odometer: number | null } | null;
    machine?: { hourMeter: number | null } | null;
  }): number | null {
    return asset.kind === AssetKind.VEHICLE
      ? (asset.vehicle?.odometer ?? null)
      : (asset.machine?.hourMeter ?? null);
  }

  /** Upsert because the extension row may not exist yet on a bare asset. */
  private async updateMeter(
    asset: { id: string; kind: AssetKind },
    reading: number,
  ) {
    const tenantId = this.tenantContext.tenantId;

    if (asset.kind === AssetKind.VEHICLE) {
      await this.prisma.client.assetVehicle.upsert({
        where: { assetId: asset.id },
        create: { tenantId, assetId: asset.id, odometer: reading },
        update: { odometer: reading },
      });
      return;
    }

    await this.prisma.client.assetMachine.upsert({
      where: { assetId: asset.id },
      create: { tenantId, assetId: asset.id, hourMeter: reading },
      update: { hourMeter: reading },
    });
  }

  private present(fueling: any) {
    return {
      ...fueling,
      liters: Number(fueling.liters),
      pricePerLiter: Number(fueling.pricePerLiter),
      totalCost: Number(fueling.totalCost),
    };
  }
}

function round(value: number, decimals: number) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
