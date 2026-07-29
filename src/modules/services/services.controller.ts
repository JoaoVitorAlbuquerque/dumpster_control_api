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
import { CreateServiceDto, UpdateServiceDto } from './dto/service.dto';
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
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.services.findOne(id);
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
