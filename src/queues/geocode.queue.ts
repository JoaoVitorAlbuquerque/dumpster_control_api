import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';

@Injectable()
export class GeocodeQueue {
  constructor(@InjectQueue('geocode') private readonly queue: Queue) {}

  enqueue(requestId: string, address: string, tenantId: string) {
    return this.queue.add(
      'geocode-request',
      { requestId, address, tenantId },
      { attempts: 5, backoff: { type: 'exponential', delay: 2000 } },
    );
  }
}
