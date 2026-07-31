import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { Activity } from '@prisma/client';
import {
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';

import { ServiceOrderOrigin } from './service-order-analytics.dto';

/** Query-string booleans arrive as strings; only the explicit truthy forms count. */
const toBoolean = ({ value }: { value: unknown }) =>
  value === true || value === 'true' || value === '1';

export class ServiceOrderAbuseQueryDto {
  @ApiPropertyOptional({
    description:
      'Ano analisado (padrão: ano corrente). Ignorado se `startDate`/`endDate` forem enviados.',
    example: 2026,
  })
  @IsOptional()
  @IsInt()
  @Min(2000)
  @Max(2100)
  year?: number;

  @ApiPropertyOptional({
    description: 'Início do período (ISO). Sobrepõe `year`.',
  })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({
    description: 'Fim do período (ISO), exclusivo. Sobrepõe `year`.',
  })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({ description: 'Analisa apenas um serviço.' })
  @IsOptional()
  @IsUUID()
  serviceId?: string;

  @ApiPropertyOptional({
    description:
      'Analisa apenas os serviços que consomem esta categoria de ativo (ex.: só caçambas, onde o abuso costuma acontecer).',
  })
  @IsOptional()
  @IsUUID()
  assetCategoryId?: string;

  @ApiPropertyOptional({ enum: Activity })
  @IsOptional()
  @IsEnum(Activity)
  activity?: Activity;

  @ApiPropertyOptional({
    enum: ['CITIZEN', 'STAFF'],
    description:
      'Origem da OS. O abuso normalmente é investigado em `CITIZEN` (aberturas pelo portal, sem conta).',
  })
  @IsOptional()
  @IsIn(['CITIZEN', 'STAFF'])
  origin?: ServiceOrderOrigin;

  @ApiPropertyOptional({
    default: true,
    description:
      'Inclui as OS canceladas. Ao contrário de `/requests/abuse`, o padrão é `true`: abrir e abandonar pedidos é justamente um dos padrões de abuso, e é o que alimenta `cancellationRate`.',
  })
  @IsOptional()
  @Transform(toBoolean)
  includeCancelled?: boolean;

  @ApiPropertyOptional({
    default: 6,
    description: 'Sinaliza um CPF acima deste total de OS no período.',
  })
  @IsOptional()
  @IsInt()
  @Min(2)
  cpfThreshold?: number;

  @ApiPropertyOptional({
    default: 4,
    description: 'Sinaliza um endereço acima deste total de OS no período.',
  })
  @IsOptional()
  @IsInt()
  @Min(2)
  addressThreshold?: number;

  @ApiPropertyOptional({
    default: 4,
    description: 'Sinaliza um telefone acima deste total de OS no período.',
  })
  @IsOptional()
  @IsInt()
  @Min(2)
  contactThreshold?: number;

  @ApiPropertyOptional({
    default: 4,
    description: 'Sinaliza um e-mail acima deste total de OS no período.',
  })
  @IsOptional()
  @IsInt()
  @Min(2)
  emailThreshold?: number;

  @ApiPropertyOptional({
    default: 3,
    description:
      'Rajada: sinaliza quem abrir este número de OS (ou mais) dentro de `burstWindowHours`, mesmo sem atingir o total do período. Aumente para reduzir ruído.',
  })
  @IsOptional()
  @IsInt()
  @Min(2)
  burstThreshold?: number;

  @ApiPropertyOptional({
    default: 24,
    description: 'Janela da rajada, em horas.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(720)
  burstWindowHours?: number;
}
