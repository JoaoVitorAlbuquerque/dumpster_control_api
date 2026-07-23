import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';

import { ActiveUserId } from 'src/shared/decorators/ActiveUserId';
import { Roles } from 'src/shared/decorators/Roles';
import { CreateReportDto } from './dto/create-report.dto';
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
      'Consulta o status do relatório; quando pronto, retorna a URL de download (pre-signed).',
  })
  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.reportsService.findOne(id);
  }
}
