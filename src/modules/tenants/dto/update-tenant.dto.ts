import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsObject, IsOptional, IsString } from 'class-validator';

import { UpdateTenantBrandingDto } from './tenant-branding.dto';

export class UpdateTenantDto extends UpdateTenantBrandingDto {
  @IsString()
  @IsOptional()
  name?: string;

  @IsString()
  @IsOptional()
  cnpj?: string;

  @ApiPropertyOptional({
    description:
      'Chaves soltas do config (ex.: `cityName`). É **mesclado** com o config atual — o limite geográfico e a marca não são apagados por um PATCH parcial.',
  })
  @IsObject()
  @IsOptional()
  config?: Record<string, unknown>;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}
