import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role, WorkflowStateCategory } from '@prisma/client';
import { Response } from 'express';

import { ActiveUserId } from 'src/shared/decorators/ActiveUserId';
import { Roles } from 'src/shared/decorators/Roles';
import { buildServiceOrdersAbuseExcel } from 'src/shared/reports/build-service-orders-abuse-excel';
import { ServiceOrderAbuseQueryDto } from './dto/service-order-abuse.dto';
import { ServiceOrderAnalyticsQueryDto } from './dto/service-order-analytics.dto';
import {
  OpenDivergenceDto,
  ResolveDivergenceDto,
} from './dto/service-order-divergence.dto';
import {
  AssignAssetDto,
  AssignServiceOrderDto,
  CreateServiceOrderDto,
  TransitionServiceOrderDto,
} from './dto/service-order.dto';
import { ServiceOrderDivergencesService } from './service-order-divergences.service';
import { ServiceOrdersAbuseService } from './service-orders-abuse.service';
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
    private readonly abuse: ServiceOrdersAbuseService,
    private readonly divergences: ServiceOrderDivergencesService,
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

  @ApiOperation({
    summary:
      'Relatório de reincidência/abuso: quem abre OS muito acima do normal, por CPF, endereço, telefone e e-mail.',
    description:
      'Sinaliza por volume no período e por rajada (N aberturas dentro de uma janela de horas). Os limites são configuráveis por query string.',
  })
  // Declared before ':id' so "abuse" is not parsed as a UUID param.
  @Get('abuse')
  abuseReport(@Query() query: ServiceOrderAbuseQueryDto) {
    return this.abuse.getAbuseReport(query);
  }

  @ApiOperation({
    summary: 'Exporta o relatório de abuso em Excel (mesmos filtros).',
  })
  @Get('abuse/export')
  @Header(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  )
  async exportAbuseReport(
    @Query() query: ServiceOrderAbuseQueryDto,
    @Res() res: Response,
  ) {
    const report = await this.abuse.getAbuseReport(query);
    const excel = await buildServiceOrdersAbuseExcel(report);
    const suffix = report.period.year ?? 'periodo';

    res.setHeader(
      'Content-Disposition',
      `attachment; filename=abuso-ordens-servico-${suffix}.xlsx`,
    );
    res.send(excel);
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
    description:
      'Retorna 409 quando há divergência aberta. Transições para categoria CANCELLED passam mesmo assim, e encerram as divergências abertas.',
  })
  @Patch(':id/transition')
  transition(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TransitionServiceOrderDto,
    @ActiveUserId() userId: string,
  ) {
    return this.orders.transition(id, dto, userId);
  }

  @ApiOperation({
    summary: 'Lista as divergências da OS, com a duração de cada uma.',
  })
  @Get(':id/divergences')
  findDivergences(@Param('id', ParseUUIDPipe) id: string) {
    return this.divergences.findForOrder(id);
  }

  @ApiOperation({
    summary:
      'Sinaliza uma divergência, bloqueando a OS até que seja resolvida.',
  })
  @Post(':id/divergences')
  openDivergence(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: OpenDivergenceDto,
    @ActiveUserId() userId: string,
  ) {
    return this.divergences.open(id, dto, userId);
  }

  @ApiOperation({ summary: 'Resolve a divergência e destrava a OS.' })
  @Patch(':id/divergences/:divergenceId/resolve')
  resolveDivergence(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('divergenceId', ParseUUIDPipe) divergenceId: string,
    @Body() dto: ResolveDivergenceDto,
    @ActiveUserId() userId: string,
  ) {
    return this.divergences.resolve(id, divergenceId, dto, userId);
  }
}
