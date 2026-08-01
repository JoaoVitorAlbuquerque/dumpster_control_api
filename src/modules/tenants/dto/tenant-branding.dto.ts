import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export class TenantLogoUploadUrlDto {
  @ApiProperty({ example: 'brasao-prefeitura.png' })
  @IsString()
  @IsNotEmpty()
  filename: string;

  @ApiProperty({ example: 'image/png' })
  @IsString()
  @IsNotEmpty()
  contentType: string;
}

export class ConfirmTenantLogoDto {
  @ApiProperty({ description: 'Chave devolvida por /logo/upload-url.' })
  @IsString()
  @IsNotEmpty()
  storageKey: string;

  @ApiProperty({ example: 'image/png' })
  @IsString()
  @IsNotEmpty()
  contentType: string;
}

export class ImportCityBoundaryDto {
  @ApiProperty({
    description: 'Código IBGE do município (7 dígitos).',
    example: '4116109',
  })
  @Matches(/^\d{7}$/, { message: 'ibgeCode deve ter 7 dígitos.' })
  ibgeCode: string;
}

export class CityBoundaryUploadUrlDto {
  @ApiProperty({ example: 'limite-municipal.geojson' })
  @IsString()
  @IsNotEmpty()
  filename: string;
}

export class ConfirmCityBoundaryDto {
  @ApiProperty({
    description: 'Chave devolvida por /city-boundary/upload-url.',
  })
  @IsString()
  @IsNotEmpty()
  storageKey: string;
}

export class UpdateTenantBrandingDto {
  @ApiPropertyOptional({
    description:
      'Nome exibido no portal do cidadão, se diferente do nome oficial.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  displayName?: string;

  @ApiPropertyOptional({
    description: 'Cor primária do portal.',
    example: '#0F62FE',
  })
  @IsOptional()
  @Matches(/^#[0-9a-fA-F]{6}$/, {
    message: 'primaryColor deve estar no formato #RRGGBB.',
  })
  primaryColor?: string;
}
