import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Activity, Priority } from '@prisma/client';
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

  @ApiPropertyOptional({
    description:
      'Ativo que atenderá a OS. Opcional: pode ser atribuído depois, antes da execução. Deve pertencer à categoria exigida pelo serviço e estar disponível.',
  })
  @IsOptional()
  @IsUUID()
  assetId?: string;

  @ApiPropertyOptional({
    enum: Activity,
    description:
      'Uso da caçamba (Limpeza/Árvore/Construção/Terra). Obrigatório quando o serviço é de caçamba (`requiresActivity: true`); ignorado nos demais.',
  })
  @IsOptional()
  @IsEnum(Activity)
  activity?: Activity;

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

  @ApiPropertyOptional({
    enum: Activity,
    description:
      'Uso da caçamba. Obrigatório quando o serviço tem `requiresActivity: true` (ver GET /public/services).',
  })
  @IsOptional()
  @IsEnum(Activity)
  activity?: Activity;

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

export class AssignAssetDto {
  @ApiProperty({
    description:
      'Ativo a atribuir. Use GET /services/:id/available-assets para listar os elegíveis.',
  })
  @IsUUID()
  assetId: string;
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
