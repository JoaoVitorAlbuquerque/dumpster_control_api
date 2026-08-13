import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AssetKind, AssetStatus, ExpenseCategory, Role } from '@prisma/client';

import { ActiveUserId } from 'src/shared/decorators/ActiveUserId';
import { Roles } from 'src/shared/decorators/Roles';
import { AssetCostsService } from './asset-costs.service';
import { AssetExpenseService } from './asset-expense.service';
import { AssetsService } from './assets.service';
import {
  ConfirmAttachmentDto,
  RequestUploadUrlDto,
} from './dto/asset-attachment.dto';
import {
  AssetCostsQueryDto,
  AssetCostsRankingQueryDto,
} from './dto/asset-costs.dto';
import { CreateAssetDto } from './dto/create-asset.dto';
import {
  CreateExpenseDto,
  CreateFuelingDto,
  UpdateExpenseDto,
} from './dto/fueling.dto';
import { UpdateAssetDto } from './dto/update-asset.dto';
import { FuelingService } from './fueling.service';

@ApiTags('Assets')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.OPERATOR)
@Controller('assets')
export class AssetsController {
  constructor(
    private readonly assetsService: AssetsService,
    private readonly fuelings: FuelingService,
    private readonly expenses: AssetExpenseService,
    private readonly costs: AssetCostsService,
  ) {}

  @ApiOperation({
    summary: 'Cria um ativo (com atributos do tipo, se houver).',
  })
  @Post()
  create(@Body() dto: CreateAssetDto, @ActiveUserId() userId: string) {
    return this.assetsService.create(dto, userId);
  }

  @ApiOperation({ summary: 'Lista ativos com filtros e paginação.' })
  @Get()
  findAll(
    @Query('kind') kind?: AssetKind,
    @Query('status') status?: AssetStatus,
    @Query('categoryId') categoryId?: string,
    @Query('search') search?: string,
    @Query('page') page = '1',
    @Query('limit') limit = '20',
  ) {
    return this.assetsService.findAll({
      kind,
      status,
      categoryId,
      search,
      page: parseInt(page, 10),
      limit: parseInt(limit, 10),
    });
  }

  @ApiOperation({ summary: 'URL pre-signed para download de um anexo.' })
  @Get('attachments/:attachmentId/download-url')
  getAttachmentDownloadUrl(
    @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
  ) {
    return this.assetsService.getAttachmentDownloadUrl(attachmentId);
  }

  @ApiOperation({
    summary:
      'Ranking de custo entre ativos (total, manutenção, combustível, despesas, % de corretivas).',
  })
  // Declared before ':id' so "costs" is not parsed as a UUID param.
  @Get('costs')
  costsRanking(@Query() query: AssetCostsRankingQueryDto) {
    return this.costs.ranking(query);
  }

  @ApiOperation({
    summary: 'Ficha financeira do ativo: custo real de operação no período.',
  })
  @Get(':id/costs')
  assetCosts(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: AssetCostsQueryDto,
  ) {
    return this.costs.findForAsset(id, query);
  }

  @ApiOperation({
    summary:
      'Abastecimentos do ativo, com o consumo de cada trecho (só entre tanques cheios).',
  })
  @Get(':id/fuelings')
  listFuelings(@Param('id', ParseUUIDPipe) id: string) {
    return this.fuelings.findAll(id);
  }

  @ApiOperation({
    summary:
      'Registra um abastecimento (só VEHICLE/MACHINE) e atualiza o odômetro/horímetro.',
  })
  @Post(':id/fuelings')
  createFueling(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateFuelingDto,
    @ActiveUserId() userId: string,
  ) {
    return this.fuelings.create(id, dto, userId);
  }

  @ApiOperation({ summary: 'Remove um abastecimento lançado por engano.' })
  @Delete(':id/fuelings/:fuelingId')
  removeFueling(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('fuelingId', ParseUUIDPipe) fuelingId: string,
  ) {
    return this.fuelings.remove(id, fuelingId);
  }

  @ApiOperation({
    summary: 'Despesas do ativo (IPVA, seguro, multa, pneus...).',
  })
  @Get(':id/expenses')
  listExpenses(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('category') category?: ExpenseCategory,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.expenses.findAll(id, { category, startDate, endDate });
  }

  @ApiOperation({ summary: 'Lança uma despesa do ativo.' })
  @Post(':id/expenses')
  createExpense(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateExpenseDto,
    @ActiveUserId() userId: string,
  ) {
    return this.expenses.create(id, dto, userId);
  }

  @ApiOperation({ summary: 'Edita uma despesa.' })
  @Patch(':id/expenses/:expenseId')
  updateExpense(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('expenseId', ParseUUIDPipe) expenseId: string,
    @Body() dto: UpdateExpenseDto,
  ) {
    return this.expenses.update(id, expenseId, dto);
  }

  @ApiOperation({ summary: 'Remove uma despesa.' })
  @Delete(':id/expenses/:expenseId')
  removeExpense(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('expenseId', ParseUUIDPipe) expenseId: string,
  ) {
    return this.expenses.remove(id, expenseId);
  }

  @ApiOperation({
    summary: 'Detalha um ativo (extensões, anexos e histórico).',
  })
  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.assetsService.findOne(id);
  }

  @ApiOperation({ summary: 'Histórico de eventos do ativo.' })
  @Get(':id/events')
  listEvents(@Param('id', ParseUUIDPipe) id: string) {
    return this.assetsService.listEvents(id);
  }

  @ApiOperation({ summary: 'Lista anexos do ativo (com URLs de download).' })
  @Get(':id/attachments')
  listAttachments(@Param('id', ParseUUIDPipe) id: string) {
    return this.assetsService.listAttachments(id);
  }

  @ApiOperation({
    summary: 'Gera URL pre-signed (PUT) para upload direto de anexo ao S3.',
  })
  @Post(':id/attachments/upload-url')
  requestUploadUrl(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RequestUploadUrlDto,
  ) {
    return this.assetsService.requestUploadUrl(id, dto);
  }

  @ApiOperation({ summary: 'Confirma o upload e registra o anexo.' })
  @Post(':id/attachments')
  confirmAttachment(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConfirmAttachmentDto,
    @ActiveUserId() userId: string,
  ) {
    return this.assetsService.confirmAttachment(id, dto, userId);
  }

  @ApiOperation({
    summary: 'Atualiza um ativo (registra eventos de histórico).',
  })
  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAssetDto,
    @ActiveUserId() userId: string,
  ) {
    return this.assetsService.update(id, dto, userId);
  }

  @ApiOperation({ summary: 'Desativa (soft delete) um ativo.' })
  @HttpCode(HttpStatus.OK)
  @Delete(':id')
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @ActiveUserId() userId: string,
  ) {
    return this.assetsService.softDelete(id, userId);
  }
}
