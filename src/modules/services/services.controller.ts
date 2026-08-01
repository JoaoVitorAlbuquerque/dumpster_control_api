import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';

import { Roles } from 'src/shared/decorators/Roles';
import {
  ConfirmServiceImageDto,
  CreateServiceDto,
  ServiceImageUploadUrlDto,
  UpdateServiceDto,
} from './dto/service.dto';
import { ServicesService } from './services.service';

@ApiTags('Services')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('services')
export class ServicesController {
  constructor(private readonly services: ServicesService) {}

  @Post()
  create(@Body() dto: CreateServiceDto) {
    return this.services.create(dto);
  }

  @Get()
  @Roles(Role.ADMIN, Role.OPERATOR)
  findAll() {
    return this.services.findAll();
  }

  @ApiOperation({
    summary:
      'Ativos que podem atender este serviço agora: filtrados pela categoria exigida pelo serviço e por disponibilidade real (livres e não presos a outra OS aberta).',
  })
  @Roles(Role.ADMIN, Role.OPERATOR)
  @Get(':id/available-assets')
  listAvailableAssets(@Param('id', ParseUUIDPipe) id: string) {
    return this.services.listAvailableAssets(id);
  }

  @Get(':id')
  @Roles(Role.ADMIN, Role.OPERATOR)
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.services.findOne(id);
  }

  @ApiOperation({
    summary:
      'URL pre-signed (PUT) para enviar a imagem de capa direto ao S3. Depois confirme com POST /services/:id/image.',
  })
  @Post(':id/image/upload-url')
  requestImageUploadUrl(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ServiceImageUploadUrlDto,
  ) {
    return this.services.requestImageUploadUrl(id, dto);
  }

  @ApiOperation({
    summary:
      'Confirma o upload e define a capa do serviço (substitui a anterior).',
  })
  @Post(':id/image')
  confirmImage(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConfirmServiceImageDto,
  ) {
    return this.services.confirmImage(id, dto);
  }

  @ApiOperation({ summary: 'Remove a imagem de capa do serviço.' })
  @Delete(':id/image')
  removeImage(@Param('id', ParseUUIDPipe) id: string) {
    return this.services.removeImage(id);
  }

  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateServiceDto,
  ) {
    return this.services.update(id, dto);
  }

  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.services.remove(id);
  }
}
