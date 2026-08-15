import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';

import { Prisma } from '@prisma/client';
import { endOfYear, startOfYear } from 'date-fns';

import { GeocodeQueue } from 'src/queues/geocode.queue';
import { MailQueue } from 'src/queues/mail.queue';
import { PrismaService } from 'src/shared/database/prisma.service';
import { RequestsRepository } from 'src/shared/database/repositories/requests.repositories';
import { DomainEventBus } from 'src/shared/events/event-bus.service';
import { DomainEventName } from 'src/shared/events/domain-events';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { getActivityRules } from 'src/shared/utils/get-activity-rules';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { CreateRequestDto } from './dto/create-request.dto';
import { UpdateRequestDto } from './dto/update-request.dto';
import { Status } from './entities/Status';
import { AbuseReportResult } from './types/requests.types';

@Injectable()
export class RequestsService {
  constructor(
    private readonly requestsRepo: RequestsRepository,
    private readonly auditLogsService: AuditLogsService,
    private readonly geocodeQueue: GeocodeQueue,
    private mailQueue: MailQueue,
    private readonly prismaService: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly events: DomainEventBus,
  ) {}

  async create(userId: string, createRequestDto: CreateRequestDto, req?: any) {
    const protocol = this.generateProtocol();

    const request = await this.requestsRepo.create({
      data: {
        tenantId: this.tenantContext.tenantId,
        accountId: userId,
        protocol,
        ...createRequestDto,

        latitude: null,
        longitude: null,
        addressFormatted: null,
        geocodeStatus: 'PENDING',
        insideCity: null,
      },
    });

    await this.auditLogsService.create({
      actorAccountId: userId,
      entityId: request.id,
      action: 'CREATE_REQUEST',
      entity: 'Request',
      ip: req?.ip,
      userAgent: req?.headers['user-agent'],
      after: request,
    });

    // enfileira geocode
    await this.geocodeQueue.enqueue(
      request.id,
      request.address,
      request.tenantId,
    );

    if (request.email) {
      const rules = getActivityRules(request.activity);

      await this.mailQueue.sendNewRequestEmail({
        to: request.email,
        name: request.name,
        protocol: request.protocol,
        activity: request.activity,
        rules,
        // The queue crosses the ALS boundary, so the tenant travels in the payload.
        tenantId: request.tenantId,
      });
    }

    await this.events.publish(DomainEventName.RequestCreated, {
      requestId: request.id,
      protocol: request.protocol,
      public: false,
    });

    return {
      id: request.id,
      protocol: request.protocol,
      status: request.status,
      priority: request.priority,
      address: request.address,
      geocodeStatus: request.geocodeStatus, // PENDING
      insideCity: request.insideCity, // null
      location: null,
    };
  }

  async createPublic(createRequestDto: CreateRequestDto, req?: any) {
    const protocol = this.generateProtocol();

    const request = await this.requestsRepo.create({
      data: {
        tenantId: this.tenantContext.tenantId,
        protocol,
        ...createRequestDto,

        latitude: null,
        longitude: null,
        addressFormatted: null,
        geocodeStatus: 'PENDING',
        insideCity: null,
      },
    });

    await this.auditLogsService.create({
      actorAccountId: null,
      entityId: request.id,
      action: 'CREATE_PUBLIC_REQUEST',
      entity: 'Request',
      ip: req?.ip,
      userAgent: req?.headers['user-agent'],
      after: request,
    });

    await this.geocodeQueue.enqueue(
      request.id,
      request.address,
      request.tenantId,
    );

    if (request.email) {
      const rules = getActivityRules(request.activity);

      // console.log('Enviando email de nova solicitação para: ', request.email);

      await this.mailQueue.sendNewRequestEmail({
        to: request.email,
        name: request.name,
        protocol: request.protocol,
        activity: request.activity,
        rules,
        // The queue crosses the ALS boundary, so the tenant travels in the payload.
        tenantId: request.tenantId,
      });
    }

    await this.events.publish(DomainEventName.RequestCreated, {
      requestId: request.id,
      protocol: request.protocol,
      public: true,
    });

    return {
      id: request.id,
      protocol: request.protocol,
      status: request.status,
      priority: request.priority,
      address: request.address,
      geocodeStatus: request.geocodeStatus,
      insideCity: request.insideCity,
      location: null,
    };
  }

  async findAll(
    accountId: string,
    filters: {
      startDate?: string;
      endDate?: string;
      status?: Status;
      accountId?: string | null;
      page: number;
      limit: number;
    },
  ) {
    const start = filters.startDate ? new Date(filters.startDate) : undefined;

    const end = filters.endDate ? new Date(filters.endDate) : undefined;
    if (end) end.setHours(23, 59, 59, 999);

    // const where = {
    //   orderDate: {
    //     gte: start,
    //     lt: end,
    //   },
    //   status: filters.status,
    //   accountId: filters.accountId,
    //   isActive: true,
    // };

    const where: any = {
      isActive: true,
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.accountId !== undefined
        ? { accountId: filters.accountId }
        : {}),
      ...(start || end
        ? {
            orderDate: {
              ...(start ? { gte: start } : {}),
              ...(end ? { lte: end } : {}),
            },
          }
        : {}),
    };

    const [data, totalCount] = await Promise.all([
      this.requestsRepo.findMany({
        where,
        skip: (filters.page - 1) * filters.limit,
        take: filters.limit,
        orderBy: { createdAt: 'desc' },
      }),

      this.requestsRepo.count({ where }),
    ]);

    return { data, totalCount };
  }

  findAllByUserId(accountId: string) {
    return this.requestsRepo.findMany({
      where: { accountId, isActive: true },
    });
  }

  async findByProtocol(protocolCode: string) {
    const request = await this.requestsRepo.findFirst({
      where: { protocol: protocolCode, isActive: true },
    });

    if (!request) {
      throw new NotFoundException(
        'Protocolo não encontrado, por favor tente outro ou crie uma nova solicitação.',
      );
    }

    return request;
  }

  findAllByStatusRequested() {
    return this.requestsRepo.findMany({
      where: { status: 'REQUESTED', isActive: true },
    });
  }

  findAllRequestsByUser() {
    return this.requestsRepo.findMany({
      where: {
        accountId: null,
        isActive: true,
      },
    });
  }

  async findDeliveredForMap() {
    const rows = await this.requestsRepo.findMany({
      where: {
        status: 'DELIVERED',
        isActive: true,
        latitude: { not: null },
        longitude: { not: null },
        geocodeStatus: 'DONE',
      },
      select: {
        id: true,
        protocol: true,
        addressFormatted: true,
        address: true,
        latitude: true,
        longitude: true,
        deliveryDate: true,
        activity: true,
        priority: true,
        name: true,
        contact: true,
      },
      orderBy: { deliveryDate: 'desc' },
    });

    // Devolve em formato “map-friendly”
    return rows.map((r) => ({
      id: r.id,
      protocol: r.protocol,
      title: r.addressFormatted ?? r.address,
      lat: r.latitude,
      lng: r.longitude,
      deliveryDate: r.deliveryDate,
      activity: r.activity,
      priority: r.priority,
    }));
  }

  async getAnalytics(filters: {
    startDate?: string;
    endDate?: string;
    bucket: 'day' | 'week' | 'month';
  }) {
    const start = filters.startDate ? new Date(filters.startDate) : undefined;
    const end = filters.endDate ? new Date(filters.endDate) : undefined;

    // Raw queries below are not intercepted by the tenant-scope extension,
    // so the tenant must be applied manually.
    const tenantId = this.tenantContext.tenantId;

    const where: any = {
      isActive: true,
      ...(start || end
        ? {
            createdAt: {
              ...(start ? { gte: start } : {}),
              ...(end ? { lt: end } : {}),
            },
          }
        : {}),
    };

    // Summary
    const [total, byStatus, byPriority, byActivity] = await Promise.all([
      this.requestsRepo.count({ where }),
      this.prismaService.client.request.groupBy({
        by: ['status'],
        where,
        _count: { _all: true },
      }),
      this.prismaService.client.request.groupBy({
        by: ['priority'],
        where,
        _count: { _all: true },
      }),
      this.prismaService.client.request.groupBy({
        by: ['activity'],
        where,
        _count: { _all: true },
      }),
    ]);

    const statusMap = new Map<string, number>(
      byStatus.map((x) => [x.status, x._count._all]),
    );
    const open =
      (statusMap.get('REQUESTED') ?? 0) +
      (statusMap.get('UNDER_REVIEW') ?? 0) +
      (statusMap.get('APPROVED') ?? 0);

    const delivered = statusMap.get('DELIVERED') ?? 0;
    const completed = statusMap.get('COMPLETED') ?? 0;
    const cancelled = statusMap.get('CANCELLED') ?? 0;

    // Série temporal (Postgres)
    // const bucketSql =
    //   filters.bucket === 'month'
    //     ? 'month'
    //     : filters.bucket === 'week'
    //       ? 'week'
    //       : 'day';

    const bucketSql =
      filters.bucket === 'month'
        ? Prisma.sql`'month'`
        : filters.bucket === 'week'
          ? Prisma.sql`'week'`
          : Prisma.sql`'day'`;

    //   SELECT
    const timeSeries = await this.prismaService.$queryRaw<
      Array<{ date: string; created: number; delivered: number }>
    >(Prisma.sql`
      SELECT
        to_char(date_trunc(${bucketSql}, "created_at"), 'YYYY-MM-DD') AS "date",
        COUNT(*)::int AS "created",
        COUNT(*) FILTER (WHERE "status" = 'DELIVERED')::int AS "delivered"
      FROM "requests"
      WHERE "is_active" = true
      AND "tenant_id" = ${tenantId}::uuid
      ${start ? Prisma.sql`AND "created_at" >= ${start}` : Prisma.empty}
      ${end ? Prisma.sql`AND "created_at" < ${end}` : Prisma.empty}
      GROUP BY 1
      ORDER BY 1 ASC
    `);

    // SLA médio (em horas)
    const sla = await this.prismaService.$queryRaw<
      Array<{
        avg_to_deliver_hours: number | null;
        avg_to_complete_hours: number | null;
      }>
    >(Prisma.sql`
      SELECT
        AVG(EXTRACT(EPOCH FROM ("delivery_date" - "order_date")) / 3600.0) AS "avg_to_deliver_hours",
        AVG(EXTRACT(EPOCH FROM ("completion_date" - "order_date")) / 3600.0) AS "avg_to_complete_hours"
      FROM "requests"
      WHERE "is_active" = true
        AND "tenant_id" = ${tenantId}::uuid
        AND "order_date" IS NOT NULL
        ${start ? Prisma.sql`AND "created_at" >= ${start}` : Prisma.empty}
        ${end ? Prisma.sql`AND "created_at" < ${end}` : Prisma.empty}
    `);

    return {
      summary: { total, open, delivered, completed, cancelled },
      byStatus: byStatus.map((x) => ({
        status: x.status,
        count: x._count._all,
      })),
      byPriority: byPriority.map((x) => ({
        priority: x.priority,
        count: x._count._all,
      })),
      byActivity: byActivity.map((x) => ({
        activity: x.activity,
        count: x._count._all,
      })),
      timeSeries,
      sla: {
        avgToDeliverHours: sla[0]?.avg_to_deliver_hours ?? null,
        avgToCompleteHours: sla[0]?.avg_to_complete_hours ?? null,
      },
    };
  }

  async getAbuseReport(year: number): Promise<AbuseReportResult> {
    const start = startOfYear(new Date(year, 0, 1));
    const end = endOfYear(new Date(year, 0, 1));
    const ignoredStatuses = ['CANCELLED', 'UNDER_REVIEW'];

    // Agrupamentos
    const suspiciousCPFs = await this.prismaService.client.request.groupBy({
      by: ['cpf'],
      where: {
        orderDate: { gte: start, lte: end },
        status: { notIn: ignoredStatuses as any[] },
      },
      _count: { id: true },
      having: { cpf: { _count: { gt: 6 } } },
    });

    const suspiciousAddresses = await this.prismaService.client.request.groupBy(
      {
        by: ['addressFormatted'],
        where: {
          orderDate: { gte: start, lte: end },
          status: { notIn: ignoredStatuses as any[] },
          addressFormatted: { not: null },
        },
        _count: { id: true },
        having: { addressFormatted: { _count: { gt: 4 } } },
      },
    );

    // Detalhamentos
    const [cpfDetails, addressDetails] = await Promise.all([
      this.requestsRepo.findMany({
        where: {
          cpf: { in: suspiciousCPFs.map((s) => s.cpf) },
          orderDate: { gte: start, lte: end },
          isActive: true,
        },
        include: { account: { select: { name: true, email: true } } },
        orderBy: { orderDate: 'desc' },
      }),
      this.requestsRepo.findMany({
        where: {
          addressFormatted: {
            in: suspiciousAddresses.map((s) => s.addressFormatted!),
          },
          orderDate: { gte: start, lte: end },
          isActive: true,
        },
        include: { account: { select: { name: true, email: true } } },
        orderBy: { orderDate: 'desc' },
      }),
    ]);

    return {
      rankingCpf: suspiciousCPFs
        .map((s) => ({
          cpf: s.cpf,
          total: s._count.id,
          requests: cpfDetails.filter((r) => r.cpf === s.cpf) as any,
        }))
        .sort((a, b) => b.total - a.total),

      rankingAddress: suspiciousAddresses
        .map((s) => ({
          address: s.addressFormatted!,
          total: s._count.id,
          requests: addressDetails.filter(
            (r) => r.addressFormatted === s.addressFormatted,
          ) as any,
        }))
        .sort((a, b) => b.total - a.total),
    };
  }

  async listApprovedRequests(ids?: string[]) {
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

  // Novo método para buscar por IDs
  async findManyByIds(accountId: string, ids: string[]) {
    return this.requestsRepo.findMany({
      where: {
        id: { in: ids },
        isActive: true,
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

  async aproveRequest(accountId: string, requestId: string) {
    const request = await this.requestsRepo.findUnique({
      where: { id: requestId, isActive: true },
    });

    if (!request) {
      throw new NotFoundException('Solicitação não encontrada');
    }

    if (request.status === 'CANCELLED') {
      throw new BadRequestException(
        'Não é possível aprovar uma solicitação que foi cancelada',
      );
    }

    if (request.status === 'APPROVED') {
      throw new BadRequestException('Solicitação já está aprovada');
    }

    // return this.requestsRepo.updateStatus(requestId, Status.APPROVED);
    return this.requestsRepo.update({
      where: { id: requestId, isActive: true },
      data: { status: 'APPROVED', updatedAt: new Date() },
    });
  }

  async update(
    accountId: string,
    requestId: string,
    updateRequestDto: UpdateRequestDto,
    req?: any,
  ) {
    const before = await this.requestsRepo.findUnique({
      where: { id: requestId, isActive: true },
    });

    const after = await this.requestsRepo.update({
      where: { id: requestId, isActive: true },
      data: {
        ...updateRequestDto,
        deliveryDate:
          updateRequestDto.status === 'DELIVERED'
            ? new Date()
            : (before?.deliveryDate ?? null),
        completionDate:
          updateRequestDto.status === 'COMPLETED'
            ? new Date()
            : (before?.completionDate ?? null),
        updatedAt: new Date(),
      },
    });

    await this.auditLogsService.create({
      actorAccountId: accountId,
      entityId: requestId,
      action: 'UPDATE',
      entity: 'Request',
      before,
      after,
      ip: req?.ip,
      userAgent: req?.headers['user-agent'],
    });

    return after;
  }

  async softDelete(accountId: string, requestId: string, req?: any) {
    const before = await this.requestsRepo.findUnique({
      where: { id: requestId, isActive: true },
    });

    const after = await this.requestsRepo.update({
      where: { id: requestId, isActive: true },
      data: {
        isActive: false,
        updatedAt: new Date(),
      },
    });

    await this.auditLogsService.create({
      actorAccountId: accountId,
      entityId: requestId,
      action: 'SOFT_DELETE',
      entity: 'Request',
      before,
      after,
      ip: req?.ip,
      userAgent: req?.headers['user-agent'],
    });

    return { 204: 'No Content' };
  }

  remove(id: number) {
    return `This action removes a #${id} request`;
  }

  private generateProtocol(): string {
    const alphabet = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ';
    const bytes = randomBytes(6);
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += alphabet[bytes[i] % alphabet.length];
    }
    return `REQ${code}`;
  }
}
