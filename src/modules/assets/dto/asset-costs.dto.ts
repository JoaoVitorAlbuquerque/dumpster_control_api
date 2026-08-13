import { ApiPropertyOptional } from '@nestjs/swagger';
import { AssetKind } from '@prisma/client';
import {
  IsDateString,
  IsEnum,
  IsIn,
  IsOptional,
  IsUUID,
} from 'class-validator';

export class AssetCostsQueryDto {
  @ApiPropertyOptional({
    description: 'Início do período (ISO). Padrão: 12 meses atrás.',
  })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({
    description: 'Fim do período (ISO), exclusivo. Padrão: agora.',
  })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({
    enum: ['month', 'day'],
    default: 'month',
    description: 'Granularidade da série temporal.',
  })
  @IsOptional()
  @IsIn(['month', 'day'])
  bucket?: 'month' | 'day';
}

export class AssetCostsRankingQueryDto extends AssetCostsQueryDto {
  @ApiPropertyOptional({ enum: AssetKind })
  @IsOptional()
  @IsEnum(AssetKind)
  kind?: AssetKind;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  categoryId?: string;
}
