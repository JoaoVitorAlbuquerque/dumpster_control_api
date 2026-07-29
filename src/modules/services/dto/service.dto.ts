import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
} from 'class-validator';

export class CreateServiceDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  code: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  name: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({
    description:
      'Rótulo livre para agrupar serviços na tela (ex.: "Limpeza urbana"). Não confundir com assetCategoryId.',
  })
  @IsOptional()
  @IsString()
  group?: string;

  @ApiPropertyOptional({
    description: 'Workflow a usar. Se omitido, usa/gera o workflow padrão.',
  })
  @IsOptional()
  @IsUUID()
  workflowId?: string;

  @ApiPropertyOptional({
    description:
      'Categoria de ativo que este serviço consome (ex.: "Caçamba 5m³"). Restringe a lista de ativos atribuíveis; como a categoria carrega o tipo, também restringe o AssetKind.',
  })
  @IsOptional()
  @IsUUID()
  assetCategoryId?: string;

  @ApiPropertyOptional({
    description:
      'Se true, a OS não avança para um estado IN_PROGRESS sem um ativo atribuído.',
  })
  @IsOptional()
  @IsBoolean()
  requiresAsset?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allowsCitizenRequest?: boolean;
}

export class UpdateServiceDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({ description: 'Rótulo livre de agrupamento na tela.' })
  @IsOptional()
  @IsString()
  group?: string;

  @ApiPropertyOptional({
    description: 'Categoria de ativo que este serviço consome.',
  })
  @IsOptional()
  @IsUUID()
  assetCategoryId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  requiresAsset?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allowsCitizenRequest?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
