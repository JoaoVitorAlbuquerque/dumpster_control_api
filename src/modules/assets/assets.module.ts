import { Module } from '@nestjs/common';

import { AssetCategoriesController } from './asset-categories.controller';
import { AssetCategoriesService } from './asset-categories.service';
import { AssetsController } from './assets.controller';
import { AssetsService } from './assets.service';

@Module({
  controllers: [AssetsController, AssetCategoriesController],
  providers: [AssetsService, AssetCategoriesService],
  // ServicesModule resolves assignable assets for a service order.
  exports: [AssetsService],
})
export class AssetsModule {}
