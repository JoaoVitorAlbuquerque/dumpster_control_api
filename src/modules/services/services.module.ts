import { Module } from '@nestjs/common';

import { QueuesModule } from 'src/queues/queues.module';
import { PublicServiceOrdersController } from './public-service-orders.controller';
import { ServiceOrdersController } from './service-orders.controller';
import { ServiceOrdersService } from './service-orders.service';
import { ServicesController } from './services.controller';
import { ServicesService } from './services.service';
import { WorkflowsController } from './workflows.controller';
import { WorkflowsService } from './workflows.service';

@Module({
  // QueuesModule provides GeocodeQueue (address resolution for service orders).
  imports: [QueuesModule],
  controllers: [
    WorkflowsController,
    ServicesController,
    ServiceOrdersController,
    PublicServiceOrdersController,
  ],
  providers: [WorkflowsService, ServicesService, ServiceOrdersService],
})
export class ServicesModule {}
