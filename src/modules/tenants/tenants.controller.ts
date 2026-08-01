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

import { Roles } from 'src/shared/decorators/Roles';
import { IbgeService } from 'src/shared/ibge/ibge.service';
import { CityBoundaryService } from './city-boundary.service';
import { CreateTenantDto } from './dto/create-tenant.dto';
import {
  CityBoundaryUploadUrlDto,
  ConfirmCityBoundaryDto,
  ConfirmTenantLogoDto,
  ImportCityBoundaryDto,
  TenantLogoUploadUrlDto,
} from './dto/tenant-branding.dto';
import { UpdateTenantDto } from './dto/update-tenant.dto';
import { TenantsService } from './tenants.service';

@ApiTags('Tenants')
@ApiBearerAuth()
@Roles(Role.SUPER_ADMIN)
@Controller('tenants')
export class TenantsController {
  constructor(
    private readonly tenantsService: TenantsService,
    private readonly cityBoundary: CityBoundaryService,
    private readonly ibge: IbgeService,
  ) {}

  @Post()
  create(@Body() dto: CreateTenantDto) {
    return this.tenantsService.create(dto);
  }

  @Get()
  findAll() {
    return this.tenantsService.findAll();
  }

  // ---- IBGE lookups (declared before ':id' so "ibge" is not parsed as a UUID) ----

  @ApiOperation({ summary: 'UFs, para o seletor de município.' })
  @Get('ibge/states')
  listStates() {
    return this.ibge.listStates();
  }

  @ApiOperation({ summary: 'Municípios de uma UF (ex.: ?uf=PR).' })
  @Get('ibge/municipalities')
  listMunicipalities(@Query('uf') uf: string) {
    return this.ibge.listMunicipalities(uf);
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.tenantsService.findOne(id);
  }

  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateTenantDto) {
    return this.tenantsService.update(id, dto);
  }

  @Delete(':id')
  deactivate(@Param('id', ParseUUIDPipe) id: string) {
    return this.tenantsService.deactivate(id);
  }

  // ---- City boundary ----

  @ApiOperation({
    summary: 'Limite geográfico da cidade (polígono simplificado + metadados).',
  })
  @Roles(Role.ADMIN, Role.OPERATOR)
  @Get(':id/city-boundary')
  findBoundary(@Param('id', ParseUUIDPipe) id: string) {
    return this.cityBoundary.findOne(id);
  }

  @ApiOperation({
    summary:
      'Importa a malha oficial do município direto do IBGE — caminho recomendado.',
  })
  @Post(':id/city-boundary/ibge')
  importBoundary(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ImportCityBoundaryDto,
  ) {
    return this.cityBoundary.importFromIbge(id, dto.ibgeCode);
  }

  @ApiOperation({
    summary:
      'URL pre-signed para subir um .geojson customizado (limite que não é o municipal).',
  })
  @Post(':id/city-boundary/upload-url')
  requestBoundaryUploadUrl(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CityBoundaryUploadUrlDto,
  ) {
    return this.cityBoundary.requestUploadUrl(id, dto.filename);
  }

  @ApiOperation({
    summary: 'Confirma o upload: valida, simplifica e grava o limite.',
  })
  @Post(':id/city-boundary')
  confirmBoundary(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConfirmCityBoundaryDto,
  ) {
    return this.cityBoundary.confirmUpload(id, dto.storageKey);
  }

  @ApiOperation({ summary: 'Remove o limite geográfico da prefeitura.' })
  @Delete(':id/city-boundary')
  removeBoundary(@Param('id', ParseUUIDPipe) id: string) {
    return this.cityBoundary.remove(id);
  }

  // ---- Logo ----

  @ApiOperation({ summary: 'URL pre-signed para subir a logo da prefeitura.' })
  @Post(':id/logo/upload-url')
  requestLogoUploadUrl(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TenantLogoUploadUrlDto,
  ) {
    return this.tenantsService.requestLogoUploadUrl(id, dto);
  }

  @ApiOperation({ summary: 'Confirma a logo enviada.' })
  @Post(':id/logo')
  confirmLogo(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConfirmTenantLogoDto,
  ) {
    return this.tenantsService.confirmLogo(id, dto);
  }

  @ApiOperation({ summary: 'Remove a logo da prefeitura.' })
  @Delete(':id/logo')
  removeLogo(@Param('id', ParseUUIDPipe) id: string) {
    return this.tenantsService.removeLogo(id);
  }
}
