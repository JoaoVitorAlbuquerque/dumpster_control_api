import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role, WorkflowStateCategory } from '@prisma/client';

import { ActiveUserId } from 'src/shared/decorators/ActiveUserId';
import { Roles } from 'src/shared/decorators/Roles';
import { ServiceOrderAnalyticsQueryDto } from './dto/service-order-analytics.dto';
import {
  AssignAssetDto,
  AssignServiceOrderDto,
  CreateServiceOrderDto,
  TransitionServiceOrderDto,
} from './dto/service-order.dto';
import { ServiceOrdersAnalyticsService } from './service-orders-analytics.service';
import { ServiceOrdersService } from './service-orders.service';

@ApiTags('Service Orders')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.OPERATOR)
@Controller('service-orders')
export class ServiceOrdersController {
  constructor(
    private readonly orders: ServiceOrdersService,
    private readonly analytics: ServiceOrdersAnalyticsService,
  ) {}

  @ApiOperation({ summary: 'Abre uma ordem de serviço.' })
  @Post()
  create(@Body() dto: CreateServiceOrderDto, @ActiveUserId() userId: string) {
    return this.orders.create(dto, userId);
  }

  @ApiOperation({ summary: 'Lista ordens de serviço (filtros + paginação).' })
  @Get()
  findAll(
    @Query('serviceId') serviceId?: string,
    @Query('stateId') stateId?: string,
    @Query('assignedToId') assignedToId?: string,
    @Query('page') page = '1',
    @Query('limit') limit = '20',
  ) {
    return this.orders.findAll({
      serviceId,
      stateId,
      assignedToId,
      page: parseInt(page, 10),
      limit: parseInt(limit, 10),
    });
  }

  @ApiOperation({
    summary:
      'OS geocodificadas para plotar no mapa. Por padrão traz as em andamento (categoria IN_PROGRESS); use ?categories=OPEN,IN_PROGRESS para ampliar.',
  })
  // Declared before ':id' so "map" is not parsed as a UUID param.
  @Get('map')
  findForMap(@Query('categories') categories?: string) {
    const parsed = categories
      ?.split(',')
      .map((c) => c.trim().toUpperCase())
      .filter((c): c is WorkflowStateCategory =>
        Object.values(WorkflowStateCategory).includes(
          c as WorkflowStateCategory,
        ),
      );

    return this.orders.findForMap(parsed);
  }

  @ApiOperation({
    summary:
      'Indicadores das ordens de serviço para o dashboard (volume, status, SLA, satisfação, backlog).',
    description:
      'Todos os filtros valem para o payload inteiro, então um drill-down permanece coerente entre as seções. O período filtra por `createdAt`, exceto a série `completed`, que usa `completedAt`.',
  })
  // Declared before ':id' so "analytics" is not parsed as a UUID param.
  @Get('analytics')
  analyticsSummary(@Query() query: ServiceOrderAnalyticsQueryDto) {
    return this.analytics.getAnalytics(query);
  }

  @ApiOperation({ summary: 'Detalha uma OS (estado atual + histórico).' })
  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.orders.findOne(id);
  }

  @ApiOperation({ summary: 'Atribui a OS a um operador.' })
  @Patch(':id/assign')
  assign(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignServiceOrderDto,
    @ActiveUserId() userId: string,
  ) {
    return this.orders.assign(id, dto, userId);
  }

  @ApiOperation({
    summary:
      'Atribui (ou troca) o ativo que atenderá a OS. O ativo é travado como IN_USE.',
  })
  @Patch(':id/asset')
  assignAsset(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignAssetDto,
    @ActiveUserId() userId: string,
  ) {
    return this.orders.assignAsset(id, dto.assetId, userId);
  }

  @ApiOperation({
    summary: 'Libera o ativo da OS, devolvendo-o para AVAILABLE.',
  })
  @Delete(':id/asset')
  releaseAsset(
    @Param('id', ParseUUIDPipe) id: string,
    @ActiveUserId() userId: string,
  ) {
    return this.orders.releaseAsset(id, userId);
  }

  @ApiOperation({
    summary: 'Executa uma transição de status validada pelo workflow.',
  })
  @Patch(':id/transition')
  transition(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TransitionServiceOrderDto,
    @ActiveUserId() userId: string,
  ) {
    return this.orders.transition(id, dto, userId);
  }
}
