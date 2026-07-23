import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, ReportType } from '@prisma/client';

import { ReportsQueue } from 'src/queues/reports.queue';
import { PrismaService } from 'src/shared/database/prisma.service';
import { StorageService } from 'src/shared/storage/storage.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reportsQueue: ReportsQueue,
    private readonly storage: StorageService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async request(
    type: ReportType,
    filters: Record<string, any> | undefined,
    userId?: string,
  ) {
    const tenantId = this.tenantContext.tenantId;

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

  async findOne(id: string) {
    const report = await this.prisma.client.report.findUnique({
      where: { id },
    });

    if (!report) {
      throw new NotFoundException('Report not found.');
    }

    let downloadUrl: string | undefined;

    if (report.status === 'DONE' && report.storageKey) {
      downloadUrl = await this.storage.getDownloadUrl(
        report.storageKey,
        report.filename ?? undefined,
      );
    }

    return {
      id: report.id,
      type: report.type,
      status: report.status,
      filename: report.filename,
      error: report.error,
      createdAt: report.createdAt,
      updatedAt: report.updatedAt,
      downloadUrl,
    };
  }
}
