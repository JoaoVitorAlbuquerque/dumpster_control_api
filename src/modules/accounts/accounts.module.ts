import { Module } from '@nestjs/common';
import { AccountsService } from './accounts.service';
import { AccountsController } from './accounts.controller';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { QueuesModule } from 'src/queues/queues.module';

@Module({
  imports: [QueuesModule],
  controllers: [AccountsController],
  providers: [AccountsService, AuditLogsService],
})
export class AccountsModule {}
