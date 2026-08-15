import { escapeHtml } from './escape-html';

export type ServiceOrderEmailVariant = 'CREATED' | 'COMPLETED' | 'CANCELLED';

export interface ServiceOrderEmailData {
  variant: ServiceOrderEmailVariant;
  name: string;
  protocol: string;
  serviceName: string;
  statusUrl: string;
  /** Tenant logo (EmailBrandingService). Omitted when there is none to show. */
  logoUrl?: string | null;
  /** Prefeitura signing the message. */
  orgName?: string;
  /** Dumpster services only. */
  activity?: string | null;
  /** Usage guidance, shown on opening of a dumpster order. */
  rules?: string[];
  /** Why the order was cancelled — required by the CANCELLED variant. */
  reason?: string | null;
}

const ACTIVITY_LABELS: Record<string, string> = {
  CLEANING: 'Limpeza',
  TREE: 'Árvores',
  CONSTRUCTION: 'Construção',
  GROUND: 'Terra',
};

const COPY: Record<
  ServiceOrderEmailVariant,
  { subject: string; title: string; lead: string; accent: string }
> = {
  CREATED: {
    subject: 'Solicitação registrada',
    title: 'Solicitação registrada com sucesso',
    lead: 'Recebemos sua solicitação e ela foi registrada em nosso sistema.',
    accent: '#2563eb',
  },
  COMPLETED: {
    subject: 'Atendimento concluído',
    title: 'Seu atendimento foi concluído',
    lead: 'O serviço solicitado foi concluído. Obrigado por utilizar nossos canais de atendimento.',
    accent: '#16a34a',
  },
  CANCELLED: {
    subject: 'Solicitação cancelada',
    title: 'Sua solicitação foi cancelada',
    lead: 'Informamos que sua solicitação foi cancelada.',
    accent: '#dc2626',
  },
};

export function serviceOrderEmailSubject(
  variant: ServiceOrderEmailVariant,
  protocol: string,
): string {
  return `${COPY[variant].subject} - Protocolo ${protocol}`;
}

/**
 * Transactional email for the service-order lifecycle: opening, completion and
 * cancellation. One template with three variants keeps the layout consistent while
 * the copy, accent colour and extra blocks change per event.
 */
export function buildServiceOrderEmail({
  variant,
  name,
  protocol,
  serviceName,
  statusUrl,
  logoUrl,
  orgName = 'Prefeitura Municipal',
  activity,
  rules,
  reason,
}: ServiceOrderEmailData): string {
  const copy = COPY[variant];

  // No logo configured: drop the block entirely. An <img> with an empty src renders
  // as a broken-image icon in most clients, which looks worse than no logo at all.
  const logoBlock = logoUrl
    ? `
  <tr>
  <td align="center" style="padding-bottom:20px;">
  <img src="${logoUrl}" width="120" alt="${escapeHtml(orgName)}" />
  </td>
  </tr>`
    : '';

  const activityRow = activity
    ? `
  <tr>
  <td style="font-size:14px;padding-top:6px;">
  Atividade: <strong>${ACTIVITY_LABELS[activity] ?? 'Outro'}</strong>
  </td>
  </tr>`
    : '';

  const reasonBlock =
    variant === 'CANCELLED'
      ? `
  <tr>
  <td style="padding-top:25px;">
  <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
  <tr>
  <td style="background:#FEF2F2;border-left:4px solid #dc2626;padding:14px;">
  <p style="margin:0 0 8px 0;font-size:15px;font-weight:bold;color:#991B1B;">
  Motivo do cancelamento
  </p>
  <p style="margin:0;font-size:14px;color:#444;line-height:22px;">
  ${reason || 'Não informado.'}
  </p>
  </td>
  </tr>
  </table>
  </td>
  </tr>`
      : '';

  const rulesBlock =
    variant === 'CREATED' && rules?.length
      ? `
  <tr>
  <td style="padding:30px 0;">
  <hr style="border:none;border-top:1px solid #e5e7eb;" />
  </td>
  </tr>
  <tr>
  <td>
  <h3 style="margin:0 0 10px 0;font-size:18px;color:#111;">
  Orientações para utilização da caçamba
  </h3>
  <ul style="padding-left:18px;color:#444;font-size:14px;line-height:22px;">
  ${rules.map((rule) => `<li style="margin-bottom:6px;">${rule}</li>`).join('')}
  </ul>
  </td>
  </tr>`
      : '';

  return `
  <!DOCTYPE html>
  <html>
  <head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${copy.subject}</title>
  </head>

  <body style="margin:0;padding:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;">

  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;padding:40px 0;">
  <tr>
  <td align="center">

  <table width="520" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:8px;padding:40px;">

  ${logoBlock}

  <tr>
  <td align="center" style="padding-bottom:10px;">
  <h2 style="margin:0;color:#111;font-size:22px;">${copy.title}</h2>
  </td>
  </tr>

  <tr>
  <td style="color:#444;font-size:14px;line-height:22px;">
  Olá <strong>${name}</strong>,
  <br/><br/>
  ${copy.lead}
  </td>
  </tr>

  <!-- CARD PROTOCOLO -->
  <tr>
  <td style="padding-top:25px;">

  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;border-radius:8px;text-align:center;padding:20px;">

  <tr>
  <td style="font-size:12px;color:#666;">PROTOCOLO</td>
  </tr>

  <tr>
  <td style="font-size:22px;font-weight:bold;letter-spacing:2px;">${protocol}</td>
  </tr>

  <tr>
  <td style="font-size:14px;padding-top:6px;">
  Serviço: <strong>${serviceName}</strong>
  </td>
  </tr>
  ${activityRow}

  </table>

  </td>
  </tr>
  ${reasonBlock}

  <!-- BOTÃO -->
  <tr>
  <td align="center" style="padding-top:30px;">
  <a href="${statusUrl}" style="background:${copy.accent};color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:6px;font-size:14px;display:inline-block;">
  Consultar status da solicitação
  </a>
  </td>
  </tr>
  ${rulesBlock}

  <!-- FOOTER -->
  <tr>
  <td style="padding-top:30px;text-align:center;font-size:12px;color:#777;">
  ${escapeHtml(orgName)} • Sistema de Solicitações Urbanas
  <br/><br/>
  Este é um e-mail automático. Não responda esta mensagem.
  </td>
  </tr>

  </table>

  </td>
  </tr>
  </table>

  </body>
  </html>
`;
}
