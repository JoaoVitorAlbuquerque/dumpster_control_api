import { buildRequestsExcel } from './build-requests-excel';
import { buildRequestsPdf } from './build-requests-pdf';

describe('report builders', () => {
  const rows = [
    {
      protocol: 'REQ1',
      addressFormatted: 'Rua A',
      name: 'Fulano',
      contact: '999',
      activity: 'CLEANING',
      priority: 'HIGH',
      status: 'APPROVED',
      description: 'teste',
    },
  ];

  it('buildRequestsPdf returns a valid PDF buffer', async () => {
    const pdf = await buildRequestsPdf(rows);

    expect(Buffer.isBuffer(pdf)).toBe(true);
    expect(pdf.length).toBeGreaterThan(0);
    // PDF files start with "%PDF".
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('buildRequestsExcel returns a valid XLSX buffer', async () => {
    const xlsx = await buildRequestsExcel(rows);

    expect(Buffer.isBuffer(xlsx)).toBe(true);
    expect(xlsx.length).toBeGreaterThan(0);
    // XLSX is a zip archive, which starts with "PK".
    expect(xlsx.subarray(0, 2).toString()).toBe('PK');
  });
});
