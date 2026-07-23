import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AssetKind, AssetStatus, Role } from '@prisma/client';

import { ActiveUserId } from 'src/shared/decorators/ActiveUserId';
import { Roles } from 'src/shared/decorators/Roles';
import { AssetsService } from './assets.service';
import {
  ConfirmAttachmentDto,
  RequestUploadUrlDto,
} from './dto/asset-attachment.dto';
import { CreateAssetDto } from './dto/create-asset.dto';
import { UpdateAssetDto } from './dto/update-asset.dto';

@ApiTags('Assets')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.OPERATOR)
@Controller('assets')
export class AssetsController {
  constructor(private readonly assetsService: AssetsService) {}

  @ApiOperation({
    summary: 'Cria um ativo (com atributos do tipo, se houver).',
  })
  @Post()
  create(@Body() dto: CreateAssetDto, @ActiveUserId() userId: string) {
    return this.assetsService.create(dto, userId);
  }

  @ApiOperation({ summary: 'Lista ativos com filtros e paginação.' })
  @Get()
  findAll(
    @Query('kind') kind?: AssetKind,
    @Query('status') status?: AssetStatus,
    @Query('categoryId') categoryId?: string,
    @Query('search') search?: string,
    @Query('page') page = '1',
    @Query('limit') limit = '20',
  ) {
    return this.assetsService.findAll({
      kind,
      status,
      categoryId,
      search,
      page: parseInt(page, 10),
      limit: parseInt(limit, 10),
    });
  }

  @ApiOperation({ summary: 'URL pre-signed para download de um anexo.' })
  @Get('attachments/:attachmentId/download-url')
  getAttachmentDownloadUrl(
    @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
  ) {
    return this.assetsService.getAttachmentDownloadUrl(attachmentId);
  }

  @ApiOperation({
    summary: 'Detalha um ativo (extensões, anexos e histórico).',
  })
  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.assetsService.findOne(id);
  }

  @ApiOperation({ summary: 'Histórico de eventos do ativo.' })
  @Get(':id/events')
  listEvents(@Param('id', ParseUUIDPipe) id: string) {
    return this.assetsService.listEvents(id);
  }

  @ApiOperation({ summary: 'Lista anexos do ativo (com URLs de download).' })
  @Get(':id/attachments')
  listAttachments(@Param('id', ParseUUIDPipe) id: string) {
    return this.assetsService.listAttachments(id);
  }

  @ApiOperation({
    summary: 'Gera URL pre-signed (PUT) para upload direto de anexo ao S3.',
  })
  @Post(':id/attachments/upload-url')
  requestUploadUrl(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RequestUploadUrlDto,
  ) {
    return this.assetsService.requestUploadUrl(id, dto);
  }

  @ApiOperation({ summary: 'Confirma o upload e registra o anexo.' })
  @Post(':id/attachments')
  confirmAttachment(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConfirmAttachmentDto,
    @ActiveUserId() userId: string,
  ) {
    return this.assetsService.confirmAttachment(id, dto, userId);
  }

  @ApiOperation({
    summary: 'Atualiza um ativo (registra eventos de histórico).',
  })
  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAssetDto,
    @ActiveUserId() userId: string,
  ) {
    return this.assetsService.update(id, dto, userId);
  }

  @ApiOperation({ summary: 'Desativa (soft delete) um ativo.' })
  @HttpCode(HttpStatus.OK)
  @Delete(':id')
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @ActiveUserId() userId: string,
  ) {
    return this.assetsService.softDelete(id, userId);
  }
}
