import { Module } from '@nestjs/common';

import { QueuesModule } from 'src/queues/queues.module';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

@Module({
  imports: [QueuesModule],
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
