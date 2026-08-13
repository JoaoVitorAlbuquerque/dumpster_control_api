import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MaintenanceStatus, MaintenanceType } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';

/** Money: two decimals, never negative. */
const MONEY = { maxDecimalPlaces: 2 } as const;

export class CreateMaintenanceDto {
  @ApiProperty()
  @IsUUID()
  assetId: string;

  @ApiProperty({ enum: MaintenanceType })
  @IsEnum(MaintenanceType)
  type: MaintenanceType;

  @ApiProperty({ example: 'Troca de óleo e filtros' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(180)
  title: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({ description: 'Data prevista (ISO).' })
  @IsOptional()
  @IsDateString()
  scheduledFor?: string;

  @ApiPropertyOptional({
    description: 'Plano preventivo que originou a manutenção.',
  })
  @IsOptional()
  @IsUUID()
  planId?: string;

  @ApiPropertyOptional({
    description: 'OS em que o problema apareceu (comum nas corretivas).',
  })
  @IsOptional()
  @IsUUID()
  serviceOrderId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  supplier?: string;

  @ApiPropertyOptional({
    default: false,
    description:
      'Já inicia a manutenção, travando o ativo em MAINTENANCE. Devolve 409 se o ativo estiver em uso por uma OS aberta.',
  })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  startNow?: boolean;
}

export class UpdateMaintenanceDto {
  @ApiPropertyOptional({ enum: MaintenanceType })
  @IsOptional()
  @IsEnum(MaintenanceType)
  type?: MaintenanceType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(180)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  scheduledFor?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  supplier?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  invoiceNumber?: string;

  @ApiPropertyOptional({ description: 'Custo de peças.' })
  @IsOptional()
  @IsNumber(MONEY)
  @Min(0)
  partsCost?: number;

  @ApiPropertyOptional({ description: 'Custo de mão de obra.' })
  @IsOptional()
  @IsNumber(MONEY)
  @Min(0)
  laborCost?: number;
}

export class FinishMaintenanceDto {
  @ApiPropertyOptional({ description: 'Custo de peças.', default: 0 })
  @IsOptional()
  @IsNumber(MONEY)
  @Min(0)
  partsCost?: number;

  @ApiPropertyOptional({ description: 'Custo de mão de obra.', default: 0 })
  @IsOptional()
  @IsNumber(MONEY)
  @Min(0)
  laborCost?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  supplier?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  invoiceNumber?: string;

  @ApiPropertyOptional({
    description:
      'Leitura do medidor no fechamento (km ou horas). Atualiza o ativo e serve de base para a próxima preventiva.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  meterReading?: number;

  @ApiPropertyOptional({ description: 'O que foi feito.' })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({
    description: 'Data de conclusão (ISO). Padrão: agora.',
  })
  @IsOptional()
  @IsDateString()
  finishedAt?: string;
}

export class CancelMaintenanceDto {
  @ApiProperty({ description: 'Motivo do cancelamento (obrigatório).' })
  @IsString()
  @IsNotEmpty()
  reason: string;
}

export class MaintenanceFiltersDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  assetId?: string;

  @ApiPropertyOptional({ enum: MaintenanceType })
  @IsOptional()
  @IsEnum(MaintenanceType)
  type?: MaintenanceType;

  @ApiPropertyOptional({ enum: MaintenanceStatus })
  @IsOptional()
  @IsEnum(MaintenanceStatus)
  status?: MaintenanceStatus;

  @ApiPropertyOptional({ description: 'Filtra por `createdAt >= startDate`.' })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({
    description: 'Filtra por `createdAt < endDate` (exclusivo).',
  })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @IsInt()
  @Min(1)
  limit?: number;
}
