import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { IsPublic } from 'src/shared/decorators/IsPublic';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { TenantsService } from './tenants.service';

@ApiTags('Citizen Portal')
@IsPublic()
@Controller('public')
export class PublicTenantController {
  constructor(
    private readonly tenants: TenantsService,
    private readonly tenantContext: TenantContextService,
  ) {}

  @ApiOperation({
    summary:
      'Identidade da prefeitura para o portal do cidadão (requer x-tenant).',
  })
  @Get('tenant')
  profile() {
    // AuthGuard.resolvePublicTenant already turned the x-tenant slug into the id.
    return this.tenants.findPublicProfile(this.tenantContext.tenantId);
  }
}
