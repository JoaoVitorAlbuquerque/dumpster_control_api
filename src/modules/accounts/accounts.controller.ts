import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Role } from '@prisma/client';

import { ActiveUserId } from 'src/shared/decorators/ActiveUserId';
import { Roles } from 'src/shared/decorators/Roles';
import { AccountsService } from './accounts.service';
import { CreateAccountDto } from './dto/create-account.dto';
import {
  AccountOptionsDto,
  ListAccountsDto,
} from './dto/list-accounts.dto';
import { UpdateAccountDto } from './dto/update-account.dto';

@ApiTags('Accounts')
@ApiBearerAuth()
@Controller('accounts')
export class AccountsController {
  constructor(private readonly accountsService: AccountsService) {}

  @ApiOperation({ summary: 'Dados seguros da conta autenticada.' })
  @Get('me')
  me(@ActiveUserId() userId: string) {
    return this.accountsService.getUserById(userId);
  }

  @ApiOperation({
    summary: 'Opções mínimas de contas para campos de associação.',
  })
  @Roles(Role.ADMIN, Role.OPERATOR)
  @Get('options')
  options(@Query() query: AccountOptionsDto) {
    return this.accountsService.getOptions(query.context);
  }

  @ApiOperation({ summary: 'Lista administrativa de usuários do tenant.' })
  @Roles(Role.ADMIN)
  @Get()
  findAll(@Query() query: ListAccountsDto) {
    return this.accountsService.findAll(query);
  }

  @ApiOperation({ summary: 'Cria usuário e envia convite para definir senha.' })
  @Roles(Role.ADMIN)
  @Post()
  create(
    @ActiveUserId() userId: string,
    @Body() dto: CreateAccountDto,
    @Req() req?: any,
  ) {
    return this.accountsService.create(userId, dto, req);
  }

  @ApiOperation({ summary: 'Reenvia convite pendente do usuário.' })
  @Roles(Role.ADMIN)
  @Post(':accountId/resend-invite')
  resendInvite(
    @ActiveUserId() userId: string,
    @Param('accountId', ParseUUIDPipe) accountId: string,
  ) {
    return this.accountsService.resendInvite(userId, accountId);
  }

  @ApiOperation({ summary: 'Atualiza nome, papel ou status do usuário.' })
  @Roles(Role.ADMIN)
  @Patch(':accountId')
  update(
    @ActiveUserId() userId: string,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() dto: UpdateAccountDto,
    @Req() req?: any,
  ) {
    return this.accountsService.update(userId, accountId, dto, req);
  }
}
