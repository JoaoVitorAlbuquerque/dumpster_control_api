import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Injectable } from '@nestjs/common';

@Injectable()
export class MailQueue {
  constructor(@InjectQueue('mail') private queue: Queue) {}

  sendPasswordResetEmail(data: { to: string; name: string; link: string }) {
    return this.queue.add('password-reset', data, {
      attempts: 5,
      backoff: { type: 'exponential', delay: 2000 },
    });
  }

  sendWelcomeEmail(data: { to: string; name: string }) {
    return this.queue.add('welcome', data, { attempts: 3 });
  }

  sendAccountInviteEmail(data: { to: string; name: string; link: string }) {
    return this.queue.add('account-invite', data, {
      attempts: 5,
      backoff: { type: 'exponential', delay: 2000 },
    });
  }

  sendNewRequestEmail(data: {
    to: string;
    name: string;
    protocol: string;
    rules: string[];
    activity: string;
    /** Which prefeitura signs the message — see ServiceOrderMailData. */
    tenantId: string;
  }) {
    return this.queue.add('new-request', data, { attempts: 3 });
  }

  sendAlertAbuseRequestEmail(data: { alertReasons: string[] }) {
    return this.queue.add('alert-abuse-request', data, { attempts: 3 });
  }

  /** Service-order lifecycle: opening, completion and cancellation. */
  sendServiceOrderEmail(data: ServiceOrderMailData) {
    return this.queue.add('service-order', data, {
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
    });
  }
}

export interface ServiceOrderMailData {
  variant: 'CREATED' | 'COMPLETED' | 'CANCELLED';
  to: string;
  name: string;
  protocol: string;
  serviceName: string;
  /**
   * Which prefeitura is sending. Carried in the payload because the ALS tenant
   * context does not survive the queue — the worker resolves the logo and the
   * signature from it, at send time.
   */
  tenantId: string;
  activity?: string | null;
  rules?: string[];
  reason?: string | null;
}
