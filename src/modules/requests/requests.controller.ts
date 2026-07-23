import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  ParseUUIDPipe,
  Req,
  Query,
  Res,
  Header,
} from '@nestjs/common';
import { Response } from 'express';

import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';

import { RequestsService } from './requests.service';
import { CreateRequestDto } from './dto/create-request.dto';
import { UpdateRequestDto } from './dto/update-request.dto';
import { ActiveUserId } from 'src/shared/decorators/ActiveUserId';
import { IsPublic } from 'src/shared/decorators/IsPublic';
import { Roles } from 'src/shared/decorators/Roles';
import { Status } from './entities/Status';
import { generateExcelRequestsReport } from 'src/shared/utils/excel-requests-report';
import { buildRequestsPdf } from 'src/shared/reports/build-requests-pdf';
import { buildRequestsExcel } from 'src/shared/reports/build-requests-excel';

const STAFF_ROLES = [Role.ADMIN, Role.OPERATOR] as const;

@ApiTags('Requests')
@ApiBearerAuth()
@Controller('requests')
export class RequestsController {
  constructor(private readonly requestsService: RequestsService) {}

  @Post()
  create(
    @ActiveUserId() userId: string,
    @Body() createRequestDto: CreateRequestDto,
    @Req() req?: any,
  ) {
    return this.requestsService.create(userId, createRequestDto, req);
  }

  @IsPublic()
  @Post('public')
  createPublic(@Body() createRequestDto: CreateRequestDto, @Req() req?: any) {
    return this.requestsService.createPublic(createRequestDto, req);
  }

  @Roles(...STAFF_ROLES)
  @Get()
  findAll(
    @ActiveUserId() userId: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('status') status?: Status,
    @Query('accountId') accountId?: string,
    @Query('page') page = '1',
    @Query('limit') limit = '10',
  ) {
    const parsedAccountId =
      accountId === 'null' || accountId === '' ? null : accountId;

    return this.requestsService.findAll(userId, {
      startDate,
      endDate,
      status,
      accountId: parsedAccountId,
      page: parseInt(page),
      limit: parseInt(limit),
    });
  }

  @Get('accountId')
  findAllByUserId(@ActiveUserId() accountId: string) {
    return this.requestsService.findAllByUserId(accountId);
  }

  @IsPublic()
  @Get(':protocol/protocol')
  findByProtocol(@Param('protocol') protocolCode: string) {
    return this.requestsService.findByProtocol(protocolCode);
  }

  @Roles(...STAFF_ROLES)
  @Get('status/requested')
  findAllByStatusRequested() {
    return this.requestsService.findAllByStatusRequested();
  }

  @Roles(...STAFF_ROLES)
  @Get('user/requests')
  findAllRequestsByUser() {
    return this.requestsService.findAllRequestsByUser();
  }

  @Roles(...STAFF_ROLES)
  @Get('map/delivered')
  findDeliveredForMap() {
    return this.requestsService.findDeliveredForMap();
  }

  @Roles(...STAFF_ROLES)
  @Get('analytics')
  findAnalytics(
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('bucket') bucket: 'day' | 'week' | 'month' = 'day',
  ) {
    return this.requestsService.getAnalytics({ startDate, endDate, bucket });
  }

  @Roles(...STAFF_ROLES)
  @Get('abuse')
  async getAbuseReportData(@Query('year') queryYear?: string) {
    const year = queryYear ? parseInt(queryYear, 10) : new Date().getFullYear();
    return await this.requestsService.getAbuseReport(year);
  }

  @Roles(...STAFF_ROLES)
  @Get('abuse/export')
  async exportAbuseReport(
    @Res() res: Response,
    @Query('year') queryYear?: string,
  ) {
    const year = queryYear ? parseInt(queryYear, 10) : new Date().getFullYear();

    // Busca os dados através do serviço
    const reportData = await this.requestsService.getAbuseReport(year);

    // Delega a montagem e envio para o utilitário
    await generateExcelRequestsReport(reportData, res, year);
  }

  @Roles(...STAFF_ROLES)
  @Get('approved/pdf')
  @Header('Content-Type', 'application/pdf')
  @Header('Content-Disposition', 'attachment; filename="requests.pdf"')
  async generateApprovedRequestsPdf(
    @Res() res: Response,
    @Query('ids') ids?: string,
  ) {
    const idList = ids ? ids.split(',') : undefined;

    const approvedRequests =
      await this.requestsService.listApprovedRequests(idList);

    const pdf = await buildRequestsPdf(approvedRequests);

    res.send(pdf);
  }

  @Roles(...STAFF_ROLES)
  @Get('export/excel')
  @Header(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  )
  @Header(
    'Content-Disposition',
    'attachment; filename=relatorio-solicitacoes.xlsx',
  )
  async exportRequestsExcel(
    @Res() res: Response,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('status') status?: Status,
  ) {
    const { data } = await this.requestsService.findAll(null, {
      startDate,
      endDate,
      status,
      accountId: undefined,
      page: 1,
      limit: 100000,
    });

    const excel = await buildRequestsExcel(data);

    res.send(excel);
  }

  @Roles(...STAFF_ROLES)
  @Get('export/pdf')
  @Header('Content-Type', 'application/pdf')
  async generateSelectedRequestsPdf(
    @ActiveUserId() userId: string,
    @Query('ids') ids: string,
    @Res() res: Response,
  ) {
    const idList = ids ? ids.split(',') : [];
    const requests = await this.requestsService.findManyByIds(userId, idList);

    const pdf = await buildRequestsPdf(requests);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename=relatorio.pdf');
    res.send(pdf);
  }

  @Roles(...STAFF_ROLES)
  @Patch(':requestId')
  update(
    @ActiveUserId() accountId: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Body() updateRequestDto: UpdateRequestDto,
    @Req() req?: any,
  ) {
    return this.requestsService.update(
      accountId,
      requestId,
      updateRequestDto,
      req,
    );
  }

  @Roles(...STAFF_ROLES)
  @Patch(':requestId/soft-delete')
  softDelete(
    @ActiveUserId() accountId: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Req() req?: any,
  ) {
    return this.requestsService.softDelete(accountId, requestId, req);
  }

  @Roles(Role.ADMIN)
  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.requestsService.remove(+id);
  }
}
