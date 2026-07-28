import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AssetKind, AssetStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  ValidateNested,
} from 'class-validator';

export class VehicleAttrsDto {
  @IsOptional() @IsString() plate?: string;
  @IsOptional() @IsString() brand?: string;
  @IsOptional() @IsString() model?: string;
  @IsOptional() @IsInt() year?: number;
  @IsOptional() @IsString() fuelType?: string;
  @IsOptional() @IsInt() odometer?: number;
}

export class MachineAttrsDto {
  @IsOptional() @IsString() manufacturer?: string;
  @IsOptional() @IsString() serialNumber?: string;
  @IsOptional() @IsInt() hourMeter?: number;
}

export class DumpsterAttrsDto {
  @IsOptional() @IsNumber() capacityM3?: number;
  @IsOptional() @IsString() sizeLabel?: string;
}

export class CreateAssetDto {
  @ApiProperty({ enum: AssetKind })
  @IsEnum(AssetKind)
  kind: AssetKind;

  @ApiProperty({
    description: 'Código/identificador único do ativo no tenant.',
  })
  @IsString()
  @IsNotEmpty()
  code: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  name: string;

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
