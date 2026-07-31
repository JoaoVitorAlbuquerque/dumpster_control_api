import * as ExcelJS from 'exceljs';

import type {
  AbuseRankingItem,
  ServiceOrderAbuseReport,
} from 'src/modules/services/service-orders-abuse.service';

const ACTIVITY_LABELS: Record<string, string> = {
  TREE: 'Árvore',
  CONSTRUCTION: 'Construção',
  GROUND: 'Terra',
  CLEANING: 'Limpeza',
};

const REASON_LABELS: Record<string, string> = {
  VOLUME: 'Volume no período',
  BURST: 'Rajada',
};

const date = (value: Date) => new Date(value).toLocaleString('pt-BR');

/**
 * One sheet per dimension plus a detail sheet with every flagged order — the sheets
 * are what an auditor forwards to the ouvidoria, so each ranking must stand alone.
 */
export async function buildServiceOrdersAbuseExcel(
  report: ServiceOrderAbuseReport,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();

  addRankingSheet(workbook, 'Abuso por CPF', 'CPF', report.rankingCpf);
  addRankingSheet(
    workbook,
    'Abuso por Endereço',
    'Endereço',
    report.rankingAddress,
  );
  addRankingSheet(
    workbook,
    'Abuso por Contato',
    'Telefone',
    report.rankingContact,
  );
  addRankingSheet(workbook, 'Abuso por E-mail', 'E-mail', report.rankingEmail);
  addOrdersSheet(workbook, report);

  const arrayBuffer = await workbook.xlsx.writeBuffer();

  return Buffer.from(arrayBuffer);
}

function addRankingSheet(
  workbook: ExcelJS.Workbook,
  title: string,
  keyHeader: string,
  items: AbuseRankingItem[],
) {
  const sheet = workbook.addWorksheet(title);

  sheet.columns = [
    { header: keyHeader.toUpperCase(), key: 'label', width: 45 },
    { header: 'TOTAL', key: 'total', width: 10 },
    { header: 'CANCELADAS', key: 'cancelled', width: 14 },
    { header: '% CANCELAMENTO', key: 'cancellationRate', width: 18 },
    { header: 'CPFS DISTINTOS', key: 'cpfs', width: 16 },
    { header: 'ENDEREÇOS DISTINTOS', key: 'addresses', width: 22 },
    { header: 'TELEFONES DISTINTOS', key: 'contacts', width: 22 },
    { header: 'SERVIÇOS DISTINTOS', key: 'services', width: 20 },
    { header: 'MAIOR RAJADA', key: 'maxInWindow', width: 15 },
    { header: 'PRIMEIRA', key: 'firstAt', width: 22 },
    { header: 'ÚLTIMA', key: 'lastAt', width: 22 },
    { header: 'MOTIVO', key: 'reasons', width: 30 },
    { header: 'PROTOCOLOS', key: 'protocols', width: 60 },
  ];

  items.forEach((item) => {
    sheet.addRow({
      label: item.label,
      total: item.total,
      cancelled: item.cancelled,
      cancellationRate:
        item.cancellationRate == null ? '-' : `${item.cancellationRate}%`,
      cpfs: item.distinct.cpfs,
      addresses: item.distinct.addresses,
      contacts: item.distinct.contacts,
      services: item.distinct.services,
      maxInWindow: item.maxInWindow,
      firstAt: date(item.firstAt),
      lastAt: date(item.lastAt),
      reasons: item.reasons.map((r) => REASON_LABELS[r] ?? r).join(', '),
      protocols: item.orders.map((o) => o.protocol).join(', '),
    });
  });

  style(sheet);
}

function addOrdersSheet(
  workbook: ExcelJS.Workbook,
  report: ServiceOrderAbuseReport,
) {
  const sheet = workbook.addWorksheet('Ordens sinalizadas');

  sheet.columns = [
    { header: 'PROTOCOLO', key: 'protocol', width: 18 },
    { header: 'ABERTURA', key: 'createdAt', width: 22 },
    { header: 'SOLICITANTE', key: 'requesterName', width: 30 },
    { header: 'CPF', key: 'requesterCpf', width: 20 },
    { header: 'CONTATO', key: 'requesterContact', width: 20 },
    { header: 'E-MAIL', key: 'requesterEmail', width: 30 },
    { header: 'ENDEREÇO', key: 'address', width: 45 },
    { header: 'SERVIÇO', key: 'service', width: 28 },
    { header: 'STATUS', key: 'status', width: 20 },
    { header: 'ATIVIDADE', key: 'activity', width: 16 },
    { header: 'ORIGEM', key: 'origin', width: 12 },
    { header: 'NO MUNICÍPIO', key: 'insideCity', width: 15 },
  ];

  // Deduplicated: the same order can be flagged by more than one dimension.
  const seen = new Set<string>();
  const rankings = [
    report.rankingCpf,
    report.rankingAddress,
    report.rankingContact,
    report.rankingEmail,
  ];

  for (const ranking of rankings) {
    for (const item of ranking) {
      for (const order of item.orders) {
        if (seen.has(order.id)) {
          continue;
        }
        seen.add(order.id);

        sheet.addRow({
          protocol: order.protocol,
          createdAt: date(order.createdAt),
          requesterName: order.requesterName,
          requesterCpf: order.requesterCpf || '-',
          requesterContact: order.requesterContact || '-',
          requesterEmail: order.requesterEmail || '-',
          address: order.address || '-',
          service: order.service || '-',
          status: order.status || '-',
          activity: ACTIVITY_LABELS[order.activity ?? ''] || '-',
          origin: order.origin === 'STAFF' ? 'Interna' : 'Portal',
          insideCity:
            order.insideCity == null ? '-' : order.insideCity ? 'Sim' : 'Não',
        });
      }
    }
  }

  style(sheet);
}

function style(sheet: ExcelJS.Worksheet) {
  sheet.getRow(1).font = { bold: true };
  sheet.columns.forEach((column) => {
    column.alignment = { vertical: 'middle', horizontal: 'left' };
  });
}
