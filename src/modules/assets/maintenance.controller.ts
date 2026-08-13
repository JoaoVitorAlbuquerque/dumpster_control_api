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
import { Role } from '@prisma/client';

import { ActiveUserId } from 'src/shared/decorators/ActiveUserId';
import { Roles } from 'src/shared/decorators/Roles';
import {
  CreateMaintenancePlanDto,
  MaintenancePlanDueQueryDto,
  UpdateMaintenancePlanDto,
} from './dto/maintenance-plan.dto';
import {
  CancelMaintenanceDto,
  CreateMaintenanceDto,
  FinishMaintenanceDto,
  MaintenanceFiltersDto,
  UpdateMaintenanceDto,
} from './dto/maintenance.dto';
import { MaintenancePlanService } from './maintenance-plan.service';
import { MaintenanceService } from './maintenance.service';

@ApiTags('Maintenance')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.OPERATOR)
@Controller('maintenances')
export class MaintenanceController {
  constructor(private readonly maintenance: MaintenanceService) {}

  @ApiOperation({ summary: 'Abre uma manutenção (preventiva ou corretiva).' })
  @Post()
  create(@Body() dto: CreateMaintenanceDto, @ActiveUserId() userId: string) {
    return this.maintenance.create(dto, userId);
  }

  @ApiOperation({ summary: 'Lista manutenções com filtros e paginação.' })
  @Get()
  findAll(@Query() filters: MaintenanceFiltersDto) {
    return this.maintenance.findAll(filters);
  }

  @ApiOperation({ summary: 'Detalha uma manutenção.' })
  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.maintenance.findOne(id);
  }

  @ApiOperation({ summary: 'Edita agendamento, descrição ou custos.' })
  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateMaintenanceDto,
  ) {
    return this.maintenance.update(id, dto);
  }

  @ApiOperation({
    summary:
      'Inicia a manutenção e trava o ativo em MAINTENANCE. Devolve 409 (citando a OS) se o ativo estiver em uso.',
  })
  @Post(':id/start')
  start(
    @Param('id', ParseUUIDPipe) id: string,
    @ActiveUserId() userId: string,
  ) {
    return this.maintenance.start(id, userId);
  }

  @ApiOperation({
    summary:
      'Finaliza: grava custos, calcula a indisponibilidade e devolve o ativo para AVAILABLE.',
  })
  @Post(':id/finish')
  finish(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: FinishMaintenanceDto,
    @ActiveUserId() userId: string,
  ) {
    return this.maintenance.finish(id, dto, userId);
  }

  @ApiOperation({ summary: 'Cancela a manutenção (motivo obrigatório).' })
  @Post(':id/cancel')
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelMaintenanceDto,
    @ActiveUserId() userId: string,
  ) {
    return this.maintenance.cancel(id, dto, userId);
  }
}

@ApiTags('Maintenance')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.OPERATOR)
@Controller('maintenance-plans')
export class MaintenancePlanController {
  constructor(private readonly plans: MaintenancePlanService) {}

  @ApiOperation({
    summary: 'Cria um plano preventivo (por ativo ou categoria).',
  })
  @Post()
  create(@Body() dto: CreateMaintenancePlanDto) {
    return this.plans.create(dto);
  }

  @ApiOperation({ summary: 'Lista os planos ativos.' })
  @Get()
  findAll(
    @Query('assetId') assetId?: string,
    @Query('categoryId') categoryId?: string,
  ) {
    return this.plans.findAll({ assetId, categoryId });
  }

  @ApiOperation({
    summary:
      'Painel de preventivas: o que está vencido (DUE), a vencer (SOON) ou em dia (OK).',
  })
  // Declared before ':id' so "due" is not parsed as a UUID param.
  @Get('due')
  listDue(@Query() query: MaintenancePlanDueQueryDto) {
    return this.plans.listDue(query);
  }

  @ApiOperation({ summary: 'Detalha um plano.' })
  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.plans.findOne(id);
  }

  @ApiOperation({ summary: 'Edita um plano.' })
  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateMaintenancePlanDto,
  ) {
    return this.plans.update(id, dto);
  }

  @ApiOperation({ summary: 'Desativa um plano.' })
  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.plans.remove(id);
  }
}
