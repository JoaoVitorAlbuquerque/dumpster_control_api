import { Module } from '@nestjs/common';

import { IbgeModule } from 'src/shared/ibge/ibge.module';
import { CityBoundaryService } from './city-boundary.service';
import { PublicTenantController } from './public-tenant.controller';
import { TenantsController } from './tenants.controller';
import { TenantsService } from './tenants.service';

@Module({
  // IbgeModule provides the official municipal boundaries used at onboarding.
  imports: [IbgeModule],
  controllers: [TenantsController, PublicTenantController],
  providers: [TenantsService, CityBoundaryService],
})
export class TenantsModule {}
