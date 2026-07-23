import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AttachmentKind } from '@prisma/client';
import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
} from 'class-validator';

export class RequestUploadUrlDto {
  @ApiProperty({ enum: AttachmentKind })
  @IsEnum(AttachmentKind)
  kind: AttachmentKind;

  @ApiProperty({ description: 'Nome original do arquivo.' })
  @IsString()
  @IsNotEmpty()
  filename: string;

  @ApiProperty({ description: 'MIME type do arquivo (ex.: image/jpeg).' })
  @IsString()
  @IsNotEmpty()
  contentType: string;
}

export class ConfirmAttachmentDto {
  @ApiProperty({ enum: AttachmentKind })
  @IsEnum(AttachmentKind)
  kind: AttachmentKind;

  @ApiProperty({ description: 'storageKey retornado por upload-url.' })
  @IsString()
  @IsNotEmpty()
  storageKey: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  filename: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  contentType: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  size?: number;
}
