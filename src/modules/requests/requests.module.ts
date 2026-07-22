import { Module } from '@nestjs/common';
import { RequestsService } from './requests.service';
import { RequestsController } from './requests.controller';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { QueuesModule } from 'src/queues/queues.module';

@Module({
  imports: [QueuesModule],
  controllers: [RequestsController],
  providers: [RequestsService, AuditLogsService],
})
export class RequestsModule {}
