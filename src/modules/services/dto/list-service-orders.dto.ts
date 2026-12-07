import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsInt,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';

/** An empty query value (`?stateId=`) means "no filter", not "invalid". */
const emptyToUndefined = ({ value }: { value: unknown }) =>
  value === '' ? undefined : value;

const UUID_OR_NULL =
  /^(null|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export class ListServiceOrdersQueryDto {
  @ApiPropertyOptional({ description: 'Restringe a um serviço.' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUUID()
  serviceId?: string;

  @ApiPropertyOptional({ description: 'Restringe ao estado atual da OS.' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUUID()
  stateId?: string;

  @ApiPropertyOptional({
    description:
      'Restringe ao operador responsável. Use o literal `null` para listar só as OS sem operador.',
    example: 'null',
  })
  @Transform(emptyToUndefined)
  @IsOptional()
  @Matches(UUID_OR_NULL, {
    message: 'assignedToId must be a UUID or the literal "null"',
  })
  assignedToId?: string;

  @ApiPropertyOptional({
    description:
      'Início do período (`YYYY-MM-DD` ou ISO). Filtra por `createdAt`; uma data sem hora vale desde 00:00:00 (horário de Brasília).',
    example: '2026-12-01',
  })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({
    description:
      'Fim do período (`YYYY-MM-DD` ou ISO), **inclusivo**: uma data sem hora vale até 23:59:59.999 (horário de Brasília).',
    example: '2026-12-06',
  })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 200 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number = 20;
}

/** Filters shared by the "today" PDF, which also accepts an optional selection. */
export class TodayServiceOrdersPdfQueryDto {
  @ApiPropertyOptional({
    description:
      'Ids separados por vírgula. Quando presentes, restringem o PDF a essa seleção (dentro das OS do dia).',
  })
  @Transform(emptyToUndefined)
  @IsOptional()
  ids?: string;

  @ApiPropertyOptional({ description: 'Restringe a um serviço.' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUUID()
  serviceId?: string;

  @ApiPropertyOptional({ description: 'Restringe ao estado atual da OS.' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUUID()
  stateId?: string;

  @ApiPropertyOptional({
    description: 'Operador responsável, ou o literal `null` para sem operador.',
  })
  @Transform(emptyToUndefined)
  @IsOptional()
  @Matches(UUID_OR_NULL, {
    message: 'assignedToId must be a UUID or the literal "null"',
  })
  assignedToId?: string;
}
