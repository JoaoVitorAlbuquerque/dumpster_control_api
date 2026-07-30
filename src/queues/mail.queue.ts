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
  }) {
    return this.queue.add('new-request', data, { attempts: 3 });
  }

  sendAlertAbuseRequestEmail(data: { alertReasons: string[] }) {
    return this.queue.add('alert-abuse-request', data, { attempts: 3 });
  }
}
