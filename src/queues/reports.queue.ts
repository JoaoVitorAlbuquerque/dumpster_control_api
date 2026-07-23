import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { ReportType } from '@prisma/client';
import { Queue } from 'bullmq';

export interface ReportJobData {
  reportId: string;
  type: ReportType;
  filters: Record<string, any> | null;
  tenantId: string;
}

@Injectable()
export class ReportsQueue {
  constructor(@InjectQueue('reports') private readonly queue: Queue) {}

  enqueue(data: ReportJobData) {
    return this.queue.add('generate-report', data, {
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
    });
  }
}
