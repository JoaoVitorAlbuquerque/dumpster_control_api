import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Role, WorkflowStateCategory } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  ValidateNested,
} from 'class-validator';

export class WorkflowStateDto {
  @ApiProperty({
    description: 'Chave temporária para referência nas transições.',
  })
  @IsString()
  @IsNotEmpty()
  key: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  name: string;

  @ApiProperty()
  @IsInt()
  order: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isInitial?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isFinal?: boolean;

  @ApiPropertyOptional({ enum: WorkflowStateCategory })
  @IsOptional()
  @IsEnum(WorkflowStateCategory)
  category?: WorkflowStateCategory;
}

export class WorkflowTransitionDto {
  @ApiProperty({ description: 'key do estado de origem.' })
  @IsString()
  @IsNotEmpty()
  fromKey: string;

  @ApiProperty({ description: 'key do estado de destino.' })
  @IsString()
  @IsNotEmpty()
  toKey: string;

  @ApiPropertyOptional({ enum: Role, isArray: true })
  @IsOptional()
  @IsArray()
  @IsEnum(Role, { each: true })
  allowedRoles?: Role[];
}

export class UpdateWorkflowStateDto extends WorkflowStateDto {
  @ApiPropertyOptional({
    description:
      'Id do estado existente a atualizar. Omita para criar um estado novo. Estados existentes que não vierem na lista são removidos.',
  })
  @IsOptional()
  @IsUUID()
  id?: string;
}

export class UpdateWorkflowDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @ApiPropertyOptional({
    type: [UpdateWorkflowStateDto],
    description:
      'Lista completa dos estados desejados (substitui a atual). Deve vir junto com `transitions`.',
  })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => UpdateWorkflowStateDto)
  states?: UpdateWorkflowStateDto[];

  @ApiPropertyOptional({
    type: [WorkflowTransitionDto],
    description:
      'Lista completa das transições desejadas (substitui a atual). As `key` referenciam os estados enviados em `states`.',
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => WorkflowTransitionDto)
  transitions?: WorkflowTransitionDto[];
}

export class CreateWorkflowDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  name: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;

  @ApiProperty({ type: [WorkflowStateDto] })
  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => WorkflowStateDto)
  states: WorkflowStateDto[];

  @ApiProperty({ type: [WorkflowTransitionDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => WorkflowTransitionDto)
  transitions: WorkflowTransitionDto[];
}
