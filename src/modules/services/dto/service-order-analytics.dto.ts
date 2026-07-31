import { ApiPropertyOptional } from '@nestjs/swagger';
import { Activity, Priority, WorkflowStateCategory } from '@prisma/client';
import {
  IsDateString,
  IsEnum,
  IsIn,
  IsOptional,
  IsUUID,
} from 'class-validator';

export type AnalyticsBucket = 'day' | 'week' | 'month';
export type ServiceOrderOrigin = 'CITIZEN' | 'STAFF';

export class ServiceOrderAnalyticsQueryDto {
  @ApiPropertyOptional({
    description:
      'Início do período (ISO). Filtra por `createdAt >= startDate`.',
    example: '2026-01-01',
  })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({
    description: 'Fim do período (ISO), exclusivo: `createdAt < endDate`.',
    example: '2026-02-01',
  })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({
    enum: ['day', 'week', 'month'],
    default: 'day',
    description: 'Granularidade da série temporal.',
  })
  @IsOptional()
  @IsIn(['day', 'week', 'month'])
  bucket?: AnalyticsBucket;

  @ApiPropertyOptional({ description: 'Restringe a um serviço.' })
  @IsOptional()
  @IsUUID()
  serviceId?: string;

  @ApiPropertyOptional({
    description:
      'Restringe aos serviços que consomem esta categoria de ativo (ex.: só caçambas).',
  })
  @IsOptional()
  @IsUUID()
  assetCategoryId?: string;

  @ApiPropertyOptional({ description: 'Restringe ao operador responsável.' })
  @IsOptional()
  @IsUUID()
  assignedToId?: string;

  @ApiPropertyOptional({ description: 'Restringe ao ativo que atendeu a OS.' })
  @IsOptional()
  @IsUUID()
  assetId?: string;

  @ApiPropertyOptional({ enum: Activity })
  @IsOptional()
  @IsEnum(Activity)
  activity?: Activity;

  @ApiPropertyOptional({ enum: Priority })
  @IsOptional()
  @IsEnum(Priority)
  priority?: Priority;

  @ApiPropertyOptional({
    enum: WorkflowStateCategory,
    description:
      'Restringe pela categoria do estado atual. Como os workflows são configuráveis por tenant, filtre por categoria e não por nome de status.',
  })
  @IsOptional()
  @IsEnum(WorkflowStateCategory)
  stateCategory?: WorkflowStateCategory;

  @ApiPropertyOptional({
    enum: ['CITIZEN', 'STAFF'],
    description:
      'Origem da OS: `CITIZEN` (aberta no portal, sem conta) ou `STAFF` (aberta internamente).',
  })
  @IsOptional()
  @IsIn(['CITIZEN', 'STAFF'])
  origin?: ServiceOrderOrigin;
}
