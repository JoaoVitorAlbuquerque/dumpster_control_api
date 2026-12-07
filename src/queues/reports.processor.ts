import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';

import {
  fetchServiceOrderPdfRows,
  getOrganizationName,
  selectionWhere,
} from 'src/modules/services/service-orders-pdf.query';
import { PrismaService } from 'src/shared/database/prisma.service';
import { RequestsRepository } from 'src/shared/database/repositories/requests.repositories';
import { MetricsService } from 'src/shared/observability/metrics.service';
import { buildRequestsExcel } from 'src/shared/reports/build-requests-excel';
import { buildRequestsPdf } from 'src/shared/reports/build-requests-pdf';
import { buildServiceOrdersPdf } from 'src/shared/reports/build-service-orders-pdf';
import { StorageService } from 'src/shared/storage/storage.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { ReportJobData } from './reports.queue';

const EXCEL_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * Generates heavy reports off the HTTP request path: renders the file, uploads it to
 * S3 and records the storage key. Runs inside the job's tenant context so all reads
 * and status writes are tenant-scoped.
 */
@Processor('reports')
export class ReportsProcessor extends WorkerHost {
  constructor(
    private readonly requestsRepo: RequestsRepository,
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly tenantContext: TenantContextService,
    private readonly metrics: MetricsService,
  ) {
    super();
  }

  @OnWorkerEvent('completed')
  onCompleted() {
    this.metrics.recordQueueJob('reports', 'completed');
  }

  @OnWorkerEvent('failed')
  onFailed() {
    this.metrics.recordQueueJob('reports', 'failed');
  }

  async process(job: Job<ReportJobData>) {
    return this.tenantContext.run({ tenantId: job.data.tenantId }, () =>
      this.handle(job),
    );
  }

  private async handle(job: Job<ReportJobData>) {
    const { reportId, type, filters, tenantId } = job.data;

    try {
      await this.prisma.client.report.update({
        where: { id: reportId },
        data: { status: 'PROCESSING' },
      });

      let buffer: Buffer;
      let filename: string;
      let contentType: string;

      if (type === 'APPROVED_PDF') {
        const rows = await this.fetchApproved(filters?.ids);
        buffer = await buildRequestsPdf(rows);
        filename = `relatorio-aprovados-${reportId}.pdf`;
        contentType = 'application/pdf';
      } else if (type === 'SERVICE_ORDERS_PDF') {
        // Same query and layout as GET /service-orders/export/pdf.
        const rows = await fetchServiceOrderPdfRows(
          this.prisma,
          selectionWhere(filters?.ids ?? []),
        );
        buffer = await buildServiceOrdersPdf(rows, {
          organization: await getOrganizationName(this.prisma, tenantId),
          subtitle: 'Relatório de Ordens de Serviço - Selecionadas',
        });
        filename = `ordens-de-servico-${reportId}.pdf`;
        contentType = 'application/pdf';
      } else {
        const rows = await this.fetchRequests(filters);
        buffer = await buildRequestsExcel(rows);
        filename = `solicitacoes-${reportId}.xlsx`;
        contentType = EXCEL_CONTENT_TYPE;
      }

      const key = `tenants/${tenantId}/reports/${reportId}/${filename}`;
      await this.storage.putObject(key, buffer, contentType);

      await this.prisma.client.report.update({
        where: { id: reportId },
        data: { status: 'DONE', storageKey: key, filename },
      });

      return { ok: true };
    } catch (error: any) {
      await this.prisma.client.report.update({
        where: { id: reportId },
        data: {
          status: 'FAILED',
          error: error?.message ?? 'Report generation failed',
        },
      });
      throw error;
    }
  }

  private fetchApproved(ids?: string[]) {
    return this.requestsRepo.findMany({
      where: {
        status: 'APPROVED',
        isActive: true,
        ...(ids && ids.length > 0 ? { id: { in: ids } } : {}),
      },
      orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        protocol: true,
        addressFormatted: true,
        activity: true,
        priority: true,
        name: true,
        contact: true,
        description: true,
      },
    });
  }

  private fetchRequests(filters: Record<string, any> | null) {
    const start = filters?.startDate ? new Date(filters.startDate) : undefined;
    const end = filters?.endDate ? new Date(filters.endDate) : undefined;
    if (end) end.setHours(23, 59, 59, 999);

    const where: any = {
      isActive: true,
      ...(filters?.status ? { status: filters.status } : {}),
      ...(start || end
        ? {
            orderDate: {
              ...(start ? { gte: start } : {}),
              ...(end ? { lte: end } : {}),
            },
          }
        : {}),
    };

    return this.requestsRepo.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });
  }
}
