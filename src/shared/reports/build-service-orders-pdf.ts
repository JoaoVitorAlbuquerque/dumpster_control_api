import * as PDFDocument from 'pdfkit';

export interface ServiceOrderPdfRow {
  protocol?: string | null;
  createdAt?: Date | string | null;
  address?: string | null;
  addressFormatted?: string | null;
  requesterName?: string | null;
  requesterContact?: string | null;
  serviceName?: string | null;
  stateName?: string | null;
  assignedToName?: string | null;
  activity?: string | null;
  priority?: string | null;
  description?: string | null;
}

export interface ServiceOrdersPdfOptions {
  /** Heading: the prefeitura's own name, never a hard-coded one. */
  organization: string;
  /** Second line, e.g. "Ordens de serviço do dia". */
  subtitle: string;
}

const ACTIVITY_LABELS: Record<string, string> = {
  TREE: 'Árvore',
  CONSTRUCTION: 'Construção',
  GROUND: 'Terra',
  CLEANING: 'Limpeza',
};

const dateFormatter = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
});

function formatDate(value?: Date | string | null): string {
  return value ? dateFormatter.format(new Date(value)) : '-';
}

/**
 * Service-order counterpart of `buildRequestsPdf`: same landscape A4 table, header
 * and paging, with the columns an order carries. Returns a Buffer so it can be sent
 * straight to the HTTP response or uploaded to S3 by the report worker.
 */
export function buildServiceOrdersPdf(
  orders: ServiceOrderPdfRow[],
  options: ServiceOrdersPdfOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      layout: 'landscape',
      size: 'A4',
      margin: 40,
      bufferPages: true,
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const usableWidth = 761;
    let y = 40;

    // Widths add up to `usableWidth`.
    const columns = [
      { label: 'PROTOCOLO', width: 70 },
      { label: 'ABERTURA', width: 55 },
      { label: 'ENDEREÇO', width: 150 },
      { label: 'SOLICITANTE', width: 100 },
      { label: 'CONTATO', width: 75 },
      { label: 'SERVIÇO', width: 80 },
      { label: 'STATUS', width: 70 },
      { label: 'OPERADOR', width: 75 },
      { label: 'OBSERVAÇÃO', width: 86 },
    ];

    const drawDocumentHeader = () => {
      doc
        .fillColor('#111827')
        .font('Helvetica-Bold')
        .fontSize(16)
        .text(options.organization, 40, 25, { width: usableWidth - 120 });

      doc
        .fillColor('#6b7280')
        .font('Helvetica')
        .fontSize(12)
        .text(options.subtitle, 40, 48, { width: usableWidth - 120 });

      doc.fontSize(10).text(`Gerado em: ${formatDate(new Date())}`, 40, 25, {
        align: 'right',
        width: usableWidth,
      });

      y = 80;
    };

    const drawTableHeader = () => {
      let x = 40;

      doc.rect(x, y, usableWidth, 24).fill('#1f2937');
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#ffffff');

      columns.forEach((col) => {
        doc.text(col.label, x + 5, y + 8, {
          width: col.width - 10,
          align: 'left',
        });
        x += col.width;
      });

      y += 24;
    };

    drawDocumentHeader();
    drawTableHeader();

    orders.forEach((order, index) => {
      let x = 40;

      const activity = ACTIVITY_LABELS[order.activity ?? ''];
      const notes = [
        order.priority === 'HIGH' ? '[URGENTE]' : null,
        activity ? `Finalidade: ${activity}.` : null,
        order.description,
      ]
        .filter(Boolean)
        .join(' ');

      const rowValues = [
        order.protocol || '-',
        formatDate(order.createdAt),
        order.addressFormatted || order.address || '-',
        order.requesterName || '-',
        order.requesterContact || '-',
        order.serviceName || '-',
        order.stateName || '-',
        order.assignedToName || 'Sem operador',
        notes || '-',
      ];

      doc.font('Helvetica').fontSize(8);
      let rowHeight = 0;

      columns.forEach((col, i) => {
        const h = doc.heightOfString(rowValues[i], { width: col.width - 10 });
        if (h > rowHeight) rowHeight = h;
      });

      const padding = 12;
      rowHeight += padding;

      if (y + rowHeight > doc.page.height - 50) {
        doc.addPage();
        y = 40;
        drawTableHeader();
        doc.font('Helvetica').fontSize(8);
      }

      if (index % 2 === 0) {
        doc.rect(x, y, usableWidth, rowHeight).fill('#f9fafb');
      }

      doc.fillColor('#374151');

      columns.forEach((col, i) => {
        doc.text(rowValues[i], x + 5, y + padding / 2, {
          width: col.width - 10,
          align: 'left',
        });
        x += col.width;
      });

      doc
        .moveTo(40, y + rowHeight)
        .lineTo(40 + usableWidth, y + rowHeight)
        .lineWidth(0.5)
        .strokeColor('#e5e7eb')
        .stroke();

      y += rowHeight;
    });

    if (y + 40 > doc.page.height - 50) {
      doc.addPage();
      y = 40;
    }

    y += 15;
    doc
      .font('Helvetica-Bold')
      .fontSize(10)
      .fillColor('#111827')
      .text(`Total de ordens de serviço: ${orders.length}`, 40, y);

    const pages = doc.bufferedPageRange();

    for (let i = 0; i < pages.count; i++) {
      doc.switchToPage(i);
      doc
        .font('Helvetica')
        .fontSize(8)
        .fillColor('#9ca3af')
        .text(`Página ${i + 1} de ${pages.count}`, 40, doc.page.height - 30, {
          align: 'center',
          width: usableWidth,
        });
    }

    doc.end();
  });
}
