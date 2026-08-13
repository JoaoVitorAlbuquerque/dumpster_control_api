import { Module } from '@nestjs/common';

import { AssetCategoriesController } from './asset-categories.controller';
import { AssetCategoriesService } from './asset-categories.service';
import { AssetCostsService } from './asset-costs.service';
import { AssetExpenseService } from './asset-expense.service';
import { AssetsController } from './assets.controller';
import { AssetsService } from './assets.service';
import { FuelingService } from './fueling.service';
import { MaintenancePlanService } from './maintenance-plan.service';
import {
  MaintenanceController,
  MaintenancePlanController,
} from './maintenance.controller';
import { MaintenanceService } from './maintenance.service';

@Module({
  controllers: [
    AssetsController,
    AssetCategoriesController,
    MaintenanceController,
    MaintenancePlanController,
  ],
  providers: [
    AssetsService,
    AssetCategoriesService,
    MaintenanceService,
    MaintenancePlanService,
    FuelingService,
    AssetExpenseService,
    AssetCostsService,
  ],
  // ServicesModule resolves assignable assets for a service order.
  exports: [AssetsService],
})
export class AssetsModule {}
