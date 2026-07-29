import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Priority } from '@prisma/client';
import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
} from 'class-validator';

export class CreateServiceOrderDto {
  @ApiProperty()
  @IsUUID()
  serviceId: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  requesterName: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  requesterContact?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  requesterCpf?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  requesterEmail?: string;

  @ApiPropertyOptional({
    description:
      'Endereço digitado. É geocodificado em background (Mapbox): as coordenadas e o endereço padronizado são preenchidos automaticamente.',
  })
  @IsOptional()
  @IsString()
  address?: string;

  @ApiPropertyOptional({ enum: Priority })
  @IsOptional()
  @IsEnum(Priority)
  priority?: Priority;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;
}

export class PublicCreateServiceOrderDto {
  @ApiProperty()
  @IsUUID()
  serviceId: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  name: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  contact?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cpf?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  email?: string;

  @ApiPropertyOptional({
    description:
      'Endereço digitado pelo cidadão. É geocodificado em background (Mapbox): as coordenadas e o endereço padronizado são preenchidos automaticamente.',
  })
  @IsOptional()
  @IsString()
  address?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;
}

export class AssignServiceOrderDto {
  @ApiProperty()
  @IsUUID()
  assignedToId: string;
}

export class TransitionServiceOrderDto {
  @ApiProperty({
    description: 'Estado de destino (deve haver transição válida).',
  })
  @IsUUID()
  toStateId: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  note?: string;
}

export class RateServiceOrderDto {
  @ApiProperty({ minimum: 1, maximum: 5 })
  @IsInt()
  @Min(1)
  @Max(5)
  rating: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  comment?: string;
}
