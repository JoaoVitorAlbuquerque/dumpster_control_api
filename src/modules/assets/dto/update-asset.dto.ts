import { ApiPropertyOptional } from '@nestjs/swagger';
import { AssetStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  ValidateNested,
} from 'class-validator';

import {
  DumpsterAttrsDto,
  MachineAttrsDto,
  VehicleAttrsDto,
} from './create-asset.dto';

export class UpdateAssetDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  code?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({ enum: AssetStatus })
  @IsOptional()
  @IsEnum(AssetStatus)
  status?: AssetStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  latitude?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  longitude?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  responsibleId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({ type: VehicleAttrsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => VehicleAttrsDto)
  vehicle?: VehicleAttrsDto;

  @ApiPropertyOptional({ type: MachineAttrsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => MachineAttrsDto)
  machine?: MachineAttrsDto;

  @ApiPropertyOptional({ type: DumpsterAttrsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => DumpsterAttrsDto)
  dumpster?: DumpsterAttrsDto;
}
