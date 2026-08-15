import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { Resend } from 'resend';
import { env } from 'src/shared/config/env';
import { buildRequestEmail } from 'src/shared/emails/build-request-email';
import {
  buildServiceOrderEmail,
  serviceOrderEmailSubject,
} from 'src/shared/emails/build-service-order-email';
import { EmailBrandingService } from 'src/shared/emails/email-branding.service';
import { MetricsService } from 'src/shared/observability/metrics.service';
import { ServiceOrderMailData } from './mail.queue';

@Processor('mail')
export class MailProcessor extends WorkerHost {
  private resend = new Resend(env.resend);

  constructor(
    private readonly metrics: MetricsService,
    private readonly branding: EmailBrandingService,
  ) {
    super();
  }

  @OnWorkerEvent('completed')
  onCompleted() {
    this.metrics.recordQueueJob('mail', 'completed');
  }

  @OnWorkerEvent('failed')
  onFailed() {
    this.metrics.recordQueueJob('mail', 'failed');
  }

  // private transporter = nodemailer.createTransport({
  //   host: process.env.SMTP_HOST,
  //   port: Number(process.env.SMTP_PORT),
  //   secure: Number(process.env.SMTP_PORT) === 465,
  //   auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  // });

  async process(job: Job) {
    try {
      const from = env.emailFrom;

      if (!from) throw new Error('EMAIL_FROM não configurado');
      if (!env.resend) throw new Error('RESEND_API_KEY não configurado');

      if (job.name === 'password-reset') {
        const { to, name, link } = job.data;

        await this.resend.emails.send({
          from,
          to,
          subject: 'Redefinição de senha',
          html: `
            <p>Olá, ${name}.</p>
            <p>Para redefinir sua senha, clique no link abaixo (válido por 15 minutos):</p>
            <p><a href="${link}">${link}</a></p>
            <p>Se você não solicitou, ignore este e-mail.</p>
          `,
        });
      }

      if (job.name === 'welcome') {
        const { to, name } = job.data;
        await this.resend.emails.send({
          from,
          to,
          subject: 'Bem-vindo',
          html: `<p>Olá, ${name}! Sua conta foi criada com sucesso.</p>`,
        });
      }

      if (job.name === 'account-invite') {
        const { to, name, link } = job.data;
        await this.resend.emails.send({
          from,
          to,
          subject: 'Convite para acessar a plataforma',
          html: `
            <p>Olá, ${name}.</p>
            <p>Sua conta foi criada. Defina sua senha pelo link abaixo, válido por 24 horas:</p>
            <p><a href="${link}">${link}</a></p>
            <p>Se você não esperava este convite, ignore este e-mail.</p>
          `,
        });
      }

      if (job.name === 'new-request') {
        const { to, name, protocol, activity, rules, tenantId } = job.data;
        const branding = await this.branding.resolve(tenantId);

        const html = buildRequestEmail({
          name,
          protocol,
          activity,
          rules,
          statusUrl: `${env.frontUrl}/consult-protocol`,
          logoUrl: branding.logoUrl,
          orgName: branding.orgName,
        });

        await this.resend.emails.send({
          from,
          to,
          subject: `Solicitação registrada - Protocolo ${protocol}`,
          html,
        });
      }

      if (job.name === 'service-order') {
        const {
          variant,
          to,
          name,
          protocol,
          serviceName,
          tenantId,
          activity,
          rules,
          reason,
        } = job.data as ServiceOrderMailData;

        const branding = await this.branding.resolve(tenantId);

        await this.resend.emails.send({
          from,
          to,
          subject: serviceOrderEmailSubject(variant, protocol),
          html: buildServiceOrderEmail({
            variant,
            name,
            protocol,
            serviceName,
            activity,
            rules,
            reason,
            statusUrl: `${env.frontUrl}/portal/protocolo/${protocol}`,
            logoUrl: branding.logoUrl,
            orgName: branding.orgName,
          }),
        });
      }

      if (job.name === 'alert-abuse-request') {
        const { alertReasons } = job.data;
        await this.resend.emails.send({
          from,
          to: env.emailTo || from,
          subject: '⚠️ ALERTA: Abuso de Solicitação de Caçamba',
          html: `
            <h2>Alerta Automático de Fiscalização</h2>
            <p>O sistema detectou uma nova solicitação que ultrapassa os limites anuais permitidos:</p>
            <ul>
              ${alertReasons.map((r) => `<li>${r}</li>`).join('')}
            </ul>
            <p>Por favor, acesse o painel administrativo para avaliar se a solicitação deve ser aprovada, cancelada ou se uma multa deve ser emitida.</p>
          `,
        });
      }

      console.log(`Email job "${job.name}" processado para ${job.data.to}`);
      return { ok: true };
    } catch (error) {
      console.error(
        `Falha no job "${job.name}":`,
        error?.message,
        error?.response?.data,
      );
      throw error; // importante: relançar para o BullMQ registrar a falha e retentar
    }
  }
}
