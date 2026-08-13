import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { AssetKind, MaintenanceType } from '@prisma/client';
import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

export class CreateMaintenancePlanDto {
  @ApiProperty({ example: 'Troca de óleo e filtros' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(180)
  name: string;

  @ApiPropertyOptional({
    description: 'Aplica a um ativo específico. Use este **ou** `categoryId`.',
  })
  @IsOptional()
  @IsUUID()
  assetId?: string;

  @ApiPropertyOptional({
    description:
      'Aplica a todos os ativos da categoria. Use este **ou** `assetId`.',
  })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({ enum: MaintenanceType, default: 'PREVENTIVE' })
  @IsOptional()
  @IsEnum(MaintenanceType)
  type?: MaintenanceType;

  @ApiPropertyOptional({ example: 10000, description: 'Intervalo em km.' })
  @IsOptional()
  @IsInt()
  @IsPositive()
  everyKm?: number;

  @ApiPropertyOptional({ example: 250, description: 'Intervalo em horas.' })
  @IsOptional()
  @IsInt()
  @IsPositive()
  everyHours?: number;

  @ApiPropertyOptional({ example: 180, description: 'Intervalo em dias.' })
  @IsOptional()
  @IsInt()
  @IsPositive()
  everyDays?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  estimatedCost?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;
}

export class UpdateMaintenancePlanDto extends PartialType(
  CreateMaintenancePlanDto,
) {}

export class MaintenancePlanDueQueryDto {
  @ApiPropertyOptional({ description: 'Restringe a um ativo.' })
  @IsOptional()
  @IsUUID()
  assetId?: string;

  @ApiPropertyOptional({ description: 'Restringe a uma categoria de ativo.' })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({ enum: AssetKind })
  @IsOptional()
  @IsEnum(AssetKind)
  kind?: AssetKind;

  @ApiPropertyOptional({
    enum: ['DUE', 'SOON', 'OK'],
    description: 'Filtra pelo status calculado.',
  })
  @IsOptional()
  @IsEnum({ DUE: 'DUE', SOON: 'SOON', OK: 'OK' })
  status?: 'DUE' | 'SOON' | 'OK';
}
