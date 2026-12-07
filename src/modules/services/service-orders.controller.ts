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
import {
  ListServiceOrdersQueryDto,
  TodayServiceOrdersPdfQueryDto,
} from './dto/list-service-orders.dto';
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
import { parseIdList } from './service-orders-pdf.query';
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

  @ApiOperation({
    summary: 'Lista ordens de serviço (filtros + paginação).',
    description:
      'Filtros no servidor: serviço, estado, operador (`assignedToId=null` = sem operador) e período por `createdAt` (`startDate`/`endDate`, ambos inclusivos).',
  })
  @Get()
  findAll(@Query() query: ListServiceOrdersQueryDto) {
    return this.orders.findAll({
      serviceId: query.serviceId,
      stateId: query.stateId,
      assignedToId: query.assignedToId,
      startDate: query.startDate,
      endDate: query.endDate,
      page: query.page ?? 1,
      limit: query.limit ?? 20,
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

  @ApiOperation({
    summary: 'PDF das ordens de serviço selecionadas (`?ids=a,b,c`).',
    description:
      'Equivale a `GET /requests/export/pdf`. Responde 400 sem ids, com ids que não são UUID ou com mais de 500.',
  })
  // Declared before ':id' so "export" is not parsed as a UUID param.
  @Get('export/pdf')
  async exportSelectedPdf(@Query('ids') ids: string, @Res() res: Response) {
    const pdf = await this.orders.buildSelectedPdf(parseIdList(ids));

    // Set here, not with @Header: that would also stamp error responses (400) as PDF.
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename=ordens-de-servico.pdf',
    );
    res.send(pdf);
  }

  @ApiOperation({
    summary: 'PDF das ordens de serviço abertas hoje ("Pedidos do dia").',
    description:
      'Equivale a `GET /requests/approved/pdf`. "Do dia" = `createdAt` dentro de hoje (horário de Brasília). `ids` restringe a uma seleção dentro do dia; `serviceId`, `stateId` e `assignedToId` (ou `null`) estreitam ainda mais.',
  })
  // Declared before ':id' so "today" is not parsed as a UUID param.
  @Get('today/pdf')
  async todayPdf(
    @Query() query: TodayServiceOrdersPdfQueryDto,
    @Res() res: Response,
  ) {
    const pdf = await this.orders.buildTodayPdf({
      ids: query.ids ? parseIdList(query.ids) : undefined,
      serviceId: query.serviceId,
      stateId: query.stateId,
      assignedToId: query.assignedToId,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename=ordens-de-servico-do-dia.pdf',
    );
    res.send(pdf);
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
