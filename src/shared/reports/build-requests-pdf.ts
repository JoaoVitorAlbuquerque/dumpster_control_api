import * as fs from 'node:fs';
import * as path from 'node:path';

import * as PDFDocument from 'pdfkit';

export interface RequestPdfRow {
  addressFormatted?: string | null;
  name?: string | null;
  contact?: string | null;
  activity?: string | null;
  priority?: string | null;
  description?: string | null;
}

const ACTIVITY_LABELS: Record<string, string> = {
  TREE: 'Árvore',
  CONSTRUCTION: 'Construção',
  GROUND: 'Terra',
  CLEANING: 'Limpeza',
};

/**
 * Single source of truth for the "approved requests" PDF. Returns the rendered
 * document as a Buffer so it can be streamed to an HTTP response or uploaded to S3.
 */
export function buildRequestsPdf(requests: RequestPdfRow[]): Promise<Buffer> {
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

    const columns = [
      { label: 'ENDEREÇO', width: 200 },
      { label: 'NOME', width: 140 },
      { label: 'CONTATO', width: 100 },
      { label: 'FINALIDADE', width: 120 },
      { label: 'OBSERVAÇÃO', width: 201 },
    ];

    const drawDocumentHeader = () => {
      const logoPath = path.resolve('src/assets/logo-moreira_sales.png');

      if (fs.existsSync(logoPath)) {
        doc.image(logoPath, 40, 20, { width: 60 });
      }

      doc
        .fillColor('#111827')
        .font('Helvetica-Bold')
        .fontSize(16)
        .text('Prefeitura Municipal', 115, 25);

      doc
        .fillColor('#6b7280')
        .font('Helvetica')
        .fontSize(12)
        .text(
          'Relatório de Solicitações de Caçambas Aprovadas - Pedidos do dia',
          115,
          45,
        );

      doc
        .fontSize(10)
        .text(`Gerado em: ${new Date().toLocaleDateString('pt-BR')}`, 40, 25, {
          align: 'right',
          width: usableWidth,
        });

      y = 100;
    };

    const drawTableHeader = () => {
      let x = 40;

      doc.rect(x, y, usableWidth, 24).fill('#1f2937');
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#ffffff');

      columns.forEach((col) => {
        doc.text(col.label, x + 5, y + 7, {
          width: col.width - 10,
          align: 'left',
        });
        x += col.width;
      });

      y += 24;
    };

    drawDocumentHeader();
    drawTableHeader();

    requests.forEach((req, index) => {
      let x = 40;

      const rowValues = [
        req.addressFormatted || '-',
        req.name || '-',
        req.contact || '-',
        ACTIVITY_LABELS[req.activity ?? ''] || '-',
        req.priority === 'HIGH'
          ? `[URGENTE] ${req.description || ''}`.trim()
          : req.description || '-',
      ];

      doc.font('Helvetica').fontSize(9);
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
        doc.font('Helvetica').fontSize(9);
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
      .text(`Total de solicitações aprovadas: ${requests.length}`, 40, y);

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
