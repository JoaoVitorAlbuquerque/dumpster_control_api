import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';

import { ActiveUserId } from 'src/shared/decorators/ActiveUserId';
import { Roles } from 'src/shared/decorators/Roles';
import { CreateReportDto } from './dto/create-report.dto';
import { ReportFiltersDto } from './dto/report-filters.dto';
import { ReportsService } from './reports.service';

@ApiTags('Reports')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.OPERATOR)
@Controller('reports')
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @ApiOperation({
    summary: 'Solicita a geração assíncrona de um relatório (PDF/Excel).',
  })
  @HttpCode(HttpStatus.ACCEPTED)
  @Post()
  create(@Body() dto: CreateReportDto, @ActiveUserId() userId: string) {
    return this.reportsService.request(dto.type, dto.filters, userId);
  }

  @ApiOperation({
    summary:
      'Lista os relatórios da prefeitura atual (filtros + paginação). Use esta rota em vez de guardar ids no cliente.',
  })
  @Get()
  findAll(@Query() filters: ReportFiltersDto) {
    return this.reportsService.findAll(filters);
  }

  @ApiOperation({
    summary:
      'Consulta o status do relatório; quando pronto, retorna a URL de download (pre-signed).',
  })
  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.reportsService.findOne(id);
  }

  @ApiOperation({
    summary:
      'URL pre-signed para baixar o arquivo. Gerada na hora do clique, então não expira numa lista aberta há muito tempo.',
  })
  @Get(':id/download-url')
  getDownloadUrl(@Param('id', ParseUUIDPipe) id: string) {
    return this.reportsService.getDownloadUrl(id);
  }

  @ApiOperation({
    summary:
      'Exclui o relatório e o arquivo no S3. Devolve 409 enquanto ele ainda está sendo gerado.',
  })
  @HttpCode(HttpStatus.OK)
  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.reportsService.remove(id);
  }
}
