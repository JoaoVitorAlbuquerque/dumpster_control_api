import { Module } from '@nestjs/common';

import { AssetsModule } from 'src/modules/assets/assets.module';
import { QueuesModule } from 'src/queues/queues.module';
import { PublicServiceOrdersController } from './public-service-orders.controller';
import { ServiceOrderDivergencesService } from './service-order-divergences.service';
import { ServiceOrdersAbuseService } from './service-orders-abuse.service';
import { ServiceOrdersAnalyticsService } from './service-orders-analytics.service';
import { ServiceOrdersController } from './service-orders.controller';
import { ServiceOrdersService } from './service-orders.service';
import { ServicesController } from './services.controller';
import { ServicesService } from './services.service';
import { WorkflowsController } from './workflows.controller';
import { WorkflowsService } from './workflows.service';

@Module({
  // QueuesModule provides GeocodeQueue (address resolution for service orders);
  // AssetsModule provides AssetsService (assignable assets for an order).
  imports: [QueuesModule, AssetsModule],
  controllers: [
    WorkflowsController,
    ServicesController,
    ServiceOrdersController,
    PublicServiceOrdersController,
  ],
  providers: [
    WorkflowsService,
    ServicesService,
    ServiceOrdersService,
    ServiceOrdersAnalyticsService,
    ServiceOrdersAbuseService,
    ServiceOrderDivergencesService,
  ],
})
export class ServicesModule {}
