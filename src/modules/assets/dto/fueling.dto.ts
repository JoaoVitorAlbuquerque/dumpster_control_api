import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ExpenseCategory } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Min,
} from 'class-validator';

export class CreateFuelingDto {
  @ApiProperty({ description: 'Data/hora do abastecimento (ISO).' })
  @IsDateString()
  filledAt: string;

  @ApiProperty({ example: 48.5, description: 'Litros abastecidos.' })
  @IsNumber({ maxDecimalPlaces: 3 })
  @IsPositive()
  liters: number;

  @ApiProperty({ example: 6.19, description: 'Preço por litro.' })
  @IsNumber({ maxDecimalPlaces: 3 })
  @IsPositive()
  pricePerLiter: number;

  @ApiProperty({
    description:
      'Leitura do medidor: km (veículo) ou horas (maquinário). Obrigatório — sem ela não há como calcular consumo.',
    example: 148230,
  })
  @IsInt()
  @Min(0)
  meterReading: number;

  @ApiPropertyOptional({
    default: true,
    description:
      'Tanque completado. O consumo (km/L) só é calculado entre dois abastecimentos de tanque cheio.',
  })
  @IsOptional()
  @Transform(
    ({ value }) => value !== false && value !== 'false' && value !== '0',
  )
  @IsBoolean()
  fullTank?: boolean;

  @ApiPropertyOptional({ example: 'Diesel S10' })
  @IsOptional()
  @IsString()
  fuelType?: string;

  @ApiPropertyOptional({ description: 'Posto/fornecedor.' })
  @IsOptional()
  @IsString()
  supplier?: string;

  @ApiPropertyOptional({ description: 'Motorista/operador.' })
  @IsOptional()
  @IsUUID()
  driverId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  note?: string;
}

export class CreateExpenseDto {
  @ApiProperty({ enum: ExpenseCategory })
  @IsEnum(ExpenseCategory)
  category: ExpenseCategory;

  @ApiProperty({ example: 1250.4 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  amount: number;

  @ApiProperty({ description: 'Data do fato gerador (ISO).' })
  @IsDateString()
  incurredAt: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  description?: string;

  @ApiPropertyOptional({ description: 'Vencimento, quando houver.' })
  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  supplier?: string;

  @ApiPropertyOptional({ description: 'Nº da nota/guia/documento.' })
  @IsOptional()
  @IsString()
  documentNumber?: string;
}

export class UpdateExpenseDto {
  @ApiPropertyOptional({ enum: ExpenseCategory })
  @IsOptional()
  @IsEnum(ExpenseCategory)
  category?: ExpenseCategory;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  amount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  incurredAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  supplier?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  documentNumber?: string;
}
