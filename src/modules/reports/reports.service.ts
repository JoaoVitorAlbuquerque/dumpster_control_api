import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Report, ReportType } from '@prisma/client';

import { MAX_PDF_IDS } from 'src/modules/services/service-orders-pdf.query';
import { ReportsQueue } from 'src/queues/reports.queue';
import { PrismaService } from 'src/shared/database/prisma.service';
import { AppLogger } from 'src/shared/observability/app-logger.service';
import { StorageService } from 'src/shared/storage/storage.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { ReportFiltersDto } from './dto/report-filters.dto';

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reportsQueue: ReportsQueue,
    private readonly storage: StorageService,
    private readonly tenantContext: TenantContextService,
    private readonly logger: AppLogger,
  ) {}

  async request(
    type: ReportType,
    filters: Record<string, any> | undefined,
    userId?: string,
  ) {
    const tenantId = this.tenantContext.tenantId;

    this.assertValidFilters(type, filters);

    const report = await this.prisma.client.report.create({
      data: {
        tenantId,
        type,
        status: 'PENDING',
        requestedById: userId ?? null,
        filters: filters ? (filters as Prisma.InputJsonValue) : Prisma.JsonNull,
      },
    });

    await this.reportsQueue.enqueue({
      reportId: report.id,
      type,
      filters: filters ?? null,
      tenantId,
    });

    return { id: report.id, type: report.type, status: report.status };
  }

  /**
   * Reports of the current tenant. This is what lets the client stop remembering
   * report ids locally: a cached id from another prefeitura is invisible here, so
   * switching tenants can no longer try to load a report that is not its own.
   */
  async findAll(filters: ReportFiltersDto) {
    const page = filters.page ?? 1;
    const limit = filters.limit ?? 20;

    const where: Prisma.ReportWhereInput = {
      ...(filters.type ? { type: filters.type } : {}),
      ...(filters.status ? { status: filters.status } : {}),
    };

    const [rows, totalCount] = await Promise.all([
      this.prisma.client.report.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.client.report.count({ where }),
    ]);

    // No pre-signed URL here: signing a link per row would hand out short-lived
    // credentials for files nobody asked to download yet. The client asks for one
    // when the user actually clicks (GET /reports/:id/download-url).
    return { data: rows.map((row) => this.present(row)), totalCount };
  }

  async findOne(id: string) {
    const report = await this.load(id);

    let downloadUrl: string | undefined;

    if (report.status === 'DONE' && report.storageKey) {
      downloadUrl = await this.storage.getDownloadUrl(
        report.storageKey,
        report.filename ?? undefined,
      );
    }

    return { ...this.present(report), downloadUrl };
  }

  /** Fresh pre-signed URL, generated at click time so it does not expire in a list. */
  async getDownloadUrl(id: string) {
    const report = await this.load(id);

    if (report.status !== 'DONE' || !report.storageKey) {
      throw new NotFoundException(
        report.status === 'FAILED'
          ? 'Este relatório falhou e não tem arquivo para baixar.'
          : 'Este relatório ainda está sendo gerado.',
      );
    }

    const downloadUrl = await this.storage.getDownloadUrl(
      report.storageKey,
      report.filename ?? undefined,
    );

    return { downloadUrl, filename: report.filename };
  }

  /**
   * Removes the report and its file. Deleting while the worker is still generating
   * would let it upload the file *after* the row is gone, leaving an object in S3
   * that nothing points to — hence the 409.
   */
  async remove(id: string) {
    const report = await this.load(id);

    if (report.status === 'PENDING' || report.status === 'PROCESSING') {
      throw new ConflictException(
        'O relatório ainda está sendo gerado. Aguarde a conclusão para excluí-lo.',
      );
    }

    await this.prisma.client.report.delete({ where: { id } });

    // The row is the source of truth, so it goes first. A blob that survives is a
    // storage leak, not a broken screen — but it is logged so it can be swept.
    if (report.storageKey) {
      try {
        await this.storage.deleteObject(report.storageKey);
      } catch (error: any) {
        this.logger.error('report.file.delete.failed', {
          reportId: id,
          storageKey: report.storageKey,
          error: error?.message,
        });
      }
    }

    return { ok: true };
  }

  // ---- helpers ----

  /**
   * SERVICE_ORDERS_PDF is always a selection. Without `ids` the worker would render
   * every order of the tenant, so a missing or malformed list is refused up front
   * instead of becoming a job that fails (or succeeds with the wrong content).
   */
  private assertValidFilters(
    type: ReportType,
    filters: Record<string, any> | undefined,
  ) {
    if (type !== 'SERVICE_ORDERS_PDF') {
      return;
    }

    const ids = filters?.ids;
    const isUuid = (id: unknown) =>
      typeof id === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id,
      );

    if (!Array.isArray(ids) || ids.length === 0 || !ids.every(isUuid)) {
      throw new BadRequestException(
        'SERVICE_ORDERS_PDF requires filters.ids: a non-empty array of service order ids.',
      );
    }

    if (ids.length > MAX_PDF_IDS) {
      throw new BadRequestException(
        `Selecione no máximo ${MAX_PDF_IDS} ordens de serviço por relatório.`,
      );
    }
  }

  /**
   * Tenant-scoped by the Prisma extension: a report from another prefeitura simply
   * does not resolve, which is exactly the 404 the client should get.
   */
  private async load(id: string) {
    const report = await this.prisma.client.report.findUnique({
      where: { id },
    });

    if (!report) {
      throw new NotFoundException('Report not found.');
    }

    return report;
  }

  /** `storageKey` is internal — the client never needs the raw S3 path. */
  private present(report: Report) {
    return {
      id: report.id,
      type: report.type,
      status: report.status,
      filename: report.filename,
      error: report.error,
      hasFile: report.status === 'DONE' && !!report.storageKey,
      requestedById: report.requestedById,
      filters: report.filters,
      createdAt: report.createdAt,
      updatedAt: report.updatedAt,
    };
  }
}
