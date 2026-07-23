import * as ExcelJS from 'exceljs';

export interface RequestExcelRow {
  protocol?: string | null;
  orderDate?: Date | string | null;
  deliveryDate?: Date | string | null;
  completionDate?: Date | string | null;
  addressFormatted?: string | null;
  cpf?: string | null;
  name?: string | null;
  contact?: string | null;
  activity?: string | null;
  status?: string | null;
  priority?: string | null;
  description?: string | null;
}

const ACTIVITY_LABELS: Record<string, string> = {
  TREE: 'Árvore',
  CONSTRUCTION: 'Construção',
  GROUND: 'Terra',
  CLEANING: 'Limpeza',
};

const STATUS_LABELS: Record<string, string> = {
  REQUESTED: 'Solicitado',
  UNDER_REVIEW: 'Em Análise',
  APPROVED: 'Aprovado',
  DELIVERED: 'Entregue',
  COMPLETED: 'Finalizado',
  CANCELLED: 'Cancelado',
};

/**
 * Single source of truth for the requests spreadsheet. Returns the workbook as a
 * Buffer so it can be streamed to an HTTP response or uploaded to S3.
 */
export async function buildRequestsExcel(
  requests: RequestExcelRow[],
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('Solicitações');

  worksheet.columns = [
    { header: 'PROTOCOLO', key: 'protocol', width: 20 },
    { header: 'DATA PEDIDO', key: 'orderDate', width: 20 },
    { header: 'DATA ENTREGA', key: 'deliveryDate', width: 20 },
    { header: 'DATA FINALIZAÇÃO', key: 'completionDate', width: 20 },
    { header: 'ENDEREÇO', key: 'addressFormatted', width: 40 },
    { header: 'CPF', key: 'cpf', width: 20 },
    { header: 'NOME', key: 'name', width: 30 },
    { header: 'CONTATO', key: 'contact', width: 20 },
    { header: 'ACTIVIDADE', key: 'activity', width: 25 },
    { header: 'STATUS', key: 'status', width: 25 },
    { header: 'PRIORIDADE', key: 'priority', width: 25 },
    { header: 'DESCRIÇÃO', key: 'description', width: 40 },
  ];

  requests.forEach((r) => {
    worksheet.addRow({
      protocol: r.protocol || '-',
      orderDate: r.orderDate || '-',
      deliveryDate: r.deliveryDate || '-',
      completionDate: r.completionDate || '-',
      addressFormatted: r.addressFormatted || '-',
      cpf: r.cpf || '-',
      name: r.name || '-',
      contact: r.contact || '-',
      activity: ACTIVITY_LABELS[r.activity ?? ''] || '-',
      status: STATUS_LABELS[r.status ?? ''] || '-',
      priority: r.priority === 'HIGH' ? 'Alta' : 'Baixa',
      description: r.description || '-',
    });
  });

  worksheet.getRow(1).font = { bold: true };
  worksheet.columns.forEach((column) => {
    column.alignment = { vertical: 'middle', horizontal: 'left' };
  });

  const arrayBuffer = await workbook.xlsx.writeBuffer();

  return Buffer.from(arrayBuffer);
}
