import { ApiProperty } from '@nestjs/swagger';
import { ReportType } from '@prisma/client';
import { IsEnum, IsObject, IsOptional } from 'class-validator';

export class CreateReportDto {
  @ApiProperty({ enum: ReportType, description: 'Tipo de relatório a gerar.' })
  @IsEnum(ReportType)
  type: ReportType;

  @ApiProperty({
    required: false,
    description:
      'Filtros do relatório. REQUESTS_EXCEL: { startDate, endDate, status }. APPROVED_PDF: { ids: string[] }. SERVICE_ORDERS_PDF: { ids: string[] } (obrigatório, até 500).',
  })
  @IsObject()
  @IsOptional()
  filters?: Record<string, any>;
}
