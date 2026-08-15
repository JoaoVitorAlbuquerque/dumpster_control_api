import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';

import { AuditLogsService } from './audit-logs.service';
import { ListAuditLogsDto } from './dto/list-audit-logs.dto';
import { Roles } from 'src/shared/decorators/Roles';

/**
 * Read-only by design. Audit entries are written from within the services that perform
 * the audited operation, never over HTTP: an endpoint that lets an ADMIN forge or erase
 * entries would let the audited party edit their own trail, which is the one thing an
 * audit log must not allow.
 */
@ApiTags('Audit Logs')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('audit-logs')
export class AuditLogsController {
  constructor(private readonly auditLogsService: AuditLogsService) {}

  @Get()
  @ApiOperation({
    summary:
      'Lista os registros de auditoria do tenant, do mais recente ao mais antigo.',
  })
  findAll(@Query() query: ListAuditLogsDto) {
    return this.auditLogsService.findAll(query);
  }
}
