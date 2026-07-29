import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';

export const GEOCODE_REQUEST_JOB = 'geocode-request';
export const GEOCODE_SERVICE_ORDER_JOB = 'geocode-service-order';

export interface GeocodeJobData {
  /** Id of the row to update — a Request or a ServiceOrder, per the job name. */
  targetId: string;
  address: string;
  tenantId: string;
}

const JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential' as const, delay: 2000 },
};

@Injectable()
export class GeocodeQueue {
  constructor(@InjectQueue('geocode') private readonly queue: Queue) {}

  enqueue(requestId: string, address: string, tenantId: string) {
    return this.queue.add(
      GEOCODE_REQUEST_JOB,
      // `requestId` is kept alongside the generic `targetId` so jobs already
      // queued by the previous version still resolve after a rolling deploy.
      { targetId: requestId, requestId, address, tenantId },
      JOB_OPTIONS,
    );
  }

  enqueueServiceOrder(
    serviceOrderId: string,
    address: string,
    tenantId: string,
  ) {
    return this.queue.add(
      GEOCODE_SERVICE_ORDER_JOB,
      { targetId: serviceOrderId, address, tenantId },
      JOB_OPTIONS,
    );
  }
}
