import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { IsPublic } from 'src/shared/decorators/IsPublic';
import {
  PublicCreateServiceOrderDto,
  RateServiceOrderDto,
} from './dto/service-order.dto';
import { ServiceOrdersService } from './service-orders.service';
import { ServicesService } from './services.service';

@ApiTags('Citizen Portal')
@IsPublic()
@Controller('public')
export class PublicServiceOrdersController {
  constructor(
    private readonly orders: ServiceOrdersService,
    private readonly services: ServicesService,
  ) {}

  @ApiOperation({
    summary: 'Catálogo de serviços disponíveis ao cidadão (requer x-tenant).',
  })
  @Get('services')
  listServices() {
    return this.services.listCitizenServices();
  }

  @ApiOperation({
    summary: 'Cidadão abre uma solicitação de serviço (requer x-tenant).',
  })
  @Post('service-orders')
  create(@Body() dto: PublicCreateServiceOrderDto) {
    return this.orders.createPublic(dto);
  }

  @ApiOperation({ summary: 'Consulta o andamento por protocolo.' })
  @Get('service-orders/:protocol')
  findByProtocol(@Param('protocol') protocol: string) {
    return this.orders.findByProtocol(protocol);
  }

  @ApiOperation({ summary: 'Avalia o atendimento após a finalização.' })
  @Post('service-orders/:protocol/rating')
  rate(
    @Param('protocol') protocol: string,
    @Body() dto: RateServiceOrderDto,
  ) {
    return this.orders.rate(protocol, dto);
  }
}
