import { randomUUID } from 'node:crypto';

import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AssetEventType, Prisma } from '@prisma/client';

import { PrismaService } from 'src/shared/database/prisma.service';
import { StorageService } from 'src/shared/storage/storage.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import {
  ConfirmAttachmentDto,
  RequestUploadUrlDto,
} from './dto/asset-attachment.dto';
import { CreateAssetDto } from './dto/create-asset.dto';
import { UpdateAssetDto } from './dto/update-asset.dto';

const EXT_INCLUDE = {
  category: true,
  responsible: {
    select: { id: true, name: true, role: true },
  },
  vehicle: true,
  machine: true,
  dumpster: true,
} as const;

export interface AssetFilters {
  kind?: string;
  status?: string;
  categoryId?: string;
  search?: string;
  page: number;
  limit: number;
}

@Injectable()
export class AssetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async create(dto: CreateAssetDto, userId?: string) {
    const tenantId = this.tenantContext.tenantId;
    const hasLocation = dto.latitude != null && dto.longitude != null;

    if (dto.responsibleId) {
      await this.validateResponsible(dto.responsibleId);
    }

    const data: any = {
      tenantId,
      kind: dto.kind,
      code: dto.code,
      name: dto.name,
      categoryId: dto.categoryId ?? null,
      status: dto.status ?? 'AVAILABLE',
      latitude: dto.latitude ?? null,
      longitude: dto.longitude ?? null,
      locationUpdatedAt: hasLocation ? new Date() : null,
      responsibleId: dto.responsibleId ?? null,
      description: dto.description ?? null,
    };

    if (dto.kind === 'VEHICLE' && dto.vehicle) {
      data.vehicle = { create: { tenantId, ...dto.vehicle } };
    }
    if (dto.kind === 'MACHINE' && dto.machine) {
      data.machine = { create: { tenantId, ...dto.machine } };
    }
    if (dto.kind === 'DUMPSTER' && dto.dumpster) {
      data.dumpster = { create: { tenantId, ...dto.dumpster } };
    }

    let asset;
    try {
      asset = await this.prisma.client.asset.create({
        data,
        include: EXT_INCLUDE,
      });
    } catch (error: any) {
      if (error?.code === 'P2002') {
        throw new ConflictException('An asset with this code already exists.');
      }
      throw error;
    }

    await this.recordEvent(
      asset.id,
      AssetEventType.CREATED,
      userId,
      null,
      this.snapshot(asset),
    );

    return asset;
  }

  async findAll(filters: AssetFilters) {
    const where: any = {
      deletedAt: null,
      ...(filters.kind ? { kind: filters.kind } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.categoryId ? { categoryId: filters.categoryId } : {}),
      ...(filters.search
        ? {
            OR: [
              { code: { contains: filters.search, mode: 'insensitive' } },
              { name: { contains: filters.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [data, totalCount] = await Promise.all([
      this.prisma.client.asset.findMany({
        where,
        include: EXT_INCLUDE,
        skip: (filters.page - 1) * filters.limit,
        take: filters.limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.client.asset.count({ where }),
    ]);

    return { data, totalCount };
  }

  /**
   * Assets that can be assigned to a service order right now: not deleted, AVAILABLE,
   * optionally restricted to a category, and not already held by another open order.
   *
   * The "held by another order" rule is a subquery inside the same asset query, so
   * this stays two round-trips regardless of how many assets exist (one to resolve
   * the open workflow states, one to fetch). `ServiceOrder.currentStateId` has no
   * relation to WorkflowState, hence the id lookup.
   */
  async findAvailable(categoryId?: string) {
    const openStateIds = await this.openServiceOrderStateIds();

    return this.prisma.client.asset.findMany({
      where: {
        deletedAt: null,
        status: 'AVAILABLE',
        // No category configured on the service => no restriction.
        ...(categoryId ? { categoryId } : {}),
        ...(openStateIds.length
          ? {
              NOT: {
                serviceOrders: {
                  some: {
                    isActive: true,
                    currentStateId: { in: openStateIds },
                  },
                },
              },
            }
          : {}),
      },
      include: EXT_INCLUDE,
      orderBy: { name: 'asc' },
    });
  }

  /** Workflow states that still count as "in progress" (not DONE nor CANCELLED). */
  private async openServiceOrderStateIds(): Promise<string[]> {
    const states = await this.prisma.client.workflowState.findMany({
      where: { category: { notIn: ['DONE', 'CANCELLED'] } },
      select: { id: true },
    });

    return states.map((s) => s.id);
  }

  async findOne(id: string) {
    const asset = await this.prisma.client.asset.findFirst({
      where: { id, deletedAt: null },
      include: {
        ...EXT_INCLUDE,
        attachments: { orderBy: { createdAt: 'desc' } },
        events: { orderBy: { createdAt: 'desc' }, take: 20 },
      },
    });

    if (!asset) {
      throw new NotFoundException('Asset not found.');
    }

    return asset;
  }

  async update(id: string, dto: UpdateAssetDto, userId?: string) {
    const before = await this.loadAsset(id);
    const tenantId = this.tenantContext.tenantId;

    if (dto.responsibleId) {
      await this.validateResponsible(dto.responsibleId);
    }

    const data: any = {};
    if (dto.code !== undefined) data.code = dto.code;
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.categoryId !== undefined) data.categoryId = dto.categoryId;
    if (dto.status !== undefined) data.status = dto.status;
    if (dto.description !== undefined) data.description = dto.description;
    if (dto.responsibleId !== undefined) data.responsibleId = dto.responsibleId;

    const locationChanged =
      (dto.latitude !== undefined &&
        dto.latitude !== this.toNumber(before.latitude)) ||
      (dto.longitude !== undefined &&
        dto.longitude !== this.toNumber(before.longitude));

    if (dto.latitude !== undefined) data.latitude = dto.latitude;
    if (dto.longitude !== undefined) data.longitude = dto.longitude;
    if (locationChanged) data.locationUpdatedAt = new Date();

    if (before.kind === 'VEHICLE' && dto.vehicle) {
      data.vehicle = {
        upsert: {
          create: { tenantId, ...dto.vehicle },
          update: { ...dto.vehicle },
        },
      };
    }
    if (before.kind === 'MACHINE' && dto.machine) {
      data.machine = {
        upsert: {
          create: { tenantId, ...dto.machine },
          update: { ...dto.machine },
        },
      };
    }
    if (before.kind === 'DUMPSTER' && dto.dumpster) {
      data.dumpster = {
        upsert: {
          create: { tenantId, ...dto.dumpster },
          update: { ...dto.dumpster },
        },
      };
    }

    let updated;
    try {
      updated = await this.prisma.client.asset.update({
        where: { id },
        data,
        include: EXT_INCLUDE,
      });
    } catch (error: any) {
      if (error?.code === 'P2002') {
        throw new ConflictException('An asset with this code already exists.');
      }
      throw error;
    }

    if (dto.status !== undefined && dto.status !== before.status) {
      await this.recordEvent(
        id,
        AssetEventType.STATUS_CHANGED,
        userId,
        { status: before.status },
        { status: updated.status },
      );
    }
    if (locationChanged) {
      await this.recordEvent(
        id,
        AssetEventType.MOVED,
        userId,
        {
          latitude: this.toNumber(before.latitude),
          longitude: this.toNumber(before.longitude),
        },
        {
          latitude: this.toNumber(updated.latitude),
          longitude: this.toNumber(updated.longitude),
        },
      );
    }
    if (
      dto.responsibleId !== undefined &&
      dto.responsibleId !== before.responsibleId
    ) {
      await this.recordEvent(
        id,
        AssetEventType.RESPONSIBLE_CHANGED,
        userId,
        { responsibleId: before.responsibleId },
        { responsibleId: updated.responsibleId },
      );
    }

    await this.recordEvent(
      id,
      AssetEventType.UPDATED,
      userId,
      this.snapshot(before),
      this.snapshot(updated),
    );

    return updated;
  }

  async softDelete(id: string, userId?: string) {
    const before = await this.loadAsset(id);

    await this.prisma.client.asset.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false, status: 'INACTIVE' },
    });

    await this.recordEvent(
      id,
      AssetEventType.STATUS_CHANGED,
      userId,
      { status: before.status, isActive: true },
      { status: 'INACTIVE', isActive: false },
    );

    return { ok: true };
  }

  async listEvents(id: string) {
    await this.loadAsset(id);

    return this.prisma.client.assetEvent.findMany({
      where: { assetId: id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  async requestUploadUrl(assetId: string, dto: RequestUploadUrlDto) {
    await this.loadAsset(assetId);

    const tenantId = this.tenantContext.tenantId;
    const safeName = dto.filename.replace(/[^\w.\-]/g, '_');
    const storageKey = `tenants/${tenantId}/assets/${assetId}/${randomUUID()}-${safeName}`;

    const uploadUrl = await this.storage.getUploadUrl(
      storageKey,
      dto.contentType,
    );

    return { uploadUrl, storageKey };
  }

  async confirmAttachment(
    assetId: string,
    dto: ConfirmAttachmentDto,
    userId?: string,
  ) {
    await this.loadAsset(assetId);

    const attachment = await this.prisma.client.assetAttachment.create({
      data: {
        tenantId: this.tenantContext.tenantId,
        assetId,
        kind: dto.kind,
        storageKey: dto.storageKey,
        filename: dto.filename,
        contentType: dto.contentType,
        size: dto.size ?? null,
        uploadedById: userId ?? null,
      },
    });

    await this.recordEvent(
      assetId,
      AssetEventType.ATTACHMENT_ADDED,
      userId,
      null,
      { attachmentId: attachment.id, filename: attachment.filename },
    );

    return attachment;
  }

  async listAttachments(assetId: string) {
    await this.loadAsset(assetId);

    const rows = await this.prisma.client.assetAttachment.findMany({
      where: { assetId },
      orderBy: { createdAt: 'desc' },
    });

    return Promise.all(
      rows.map(async (row) => ({
        ...row,
        downloadUrl: await this.storage.getDownloadUrl(
          row.storageKey,
          row.filename,
        ),
      })),
    );
  }

  async getAttachmentDownloadUrl(attachmentId: string) {
    const attachment = await this.prisma.client.assetAttachment.findUnique({
      where: { id: attachmentId },
    });

    if (!attachment) {
      throw new NotFoundException('Attachment not found.');
    }

    const downloadUrl = await this.storage.getDownloadUrl(
      attachment.storageKey,
      attachment.filename,
    );

    return { downloadUrl };
  }

  private async loadAsset(id: string) {
    const asset = await this.prisma.client.asset.findFirst({
      where: { id, deletedAt: null },
      include: EXT_INCLUDE,
    });

    if (!asset) {
      throw new NotFoundException('Asset not found.');
    }

    return asset;
  }

  private async validateResponsible(responsibleId: string) {
    const responsible = await this.prisma.client.account.findFirst({
      where: {
        id: responsibleId,
        isActive: true,
        role: { in: ['ADMIN', 'OPERATOR'] },
      },
      select: { id: true },
    });

    if (!responsible) {
      throw new NotFoundException(
        'Active ADMIN or OPERATOR responsible account not found.',
      );
    }
  }

  private recordEvent(
    assetId: string,
    type: AssetEventType,
    userId: string | undefined,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
  ) {
    return this.prisma.client.assetEvent.create({
      data: {
        tenantId: this.tenantContext.tenantId,
        assetId,
        type,
        actorAccountId: userId ?? null,
        before: (before as Prisma.InputJsonValue) ?? Prisma.JsonNull,
        after: (after as Prisma.InputJsonValue) ?? Prisma.JsonNull,
      },
    });
  }

  private snapshot(asset: any): Record<string, unknown> {
    return {
      code: asset.code,
      name: asset.name,
      kind: asset.kind,
      status: asset.status,
      categoryId: asset.categoryId,
      responsibleId: asset.responsibleId,
      latitude: this.toNumber(asset.latitude),
      longitude: this.toNumber(asset.longitude),
      description: asset.description,
    };
  }

  private toNumber(value: unknown): number | null {
    return value != null ? Number(value) : null;
  }
}
