import { randomUUID } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { AssetsService } from 'src/modules/assets/assets.service';
import { PrismaService } from 'src/shared/database/prisma.service';
import { StorageService } from 'src/shared/storage/storage.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import {
  ConfirmServiceImageDto,
  CreateServiceDto,
  ServiceImageUploadUrlDto,
  UpdateServiceDto,
} from './dto/service.dto';
import { requiresActivity } from './requires-activity';
import { WorkflowsService } from './workflows.service';

@Injectable()
export class ServicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workflows: WorkflowsService,
    private readonly tenantContext: TenantContextService,
    private readonly assets: AssetsService,
    private readonly storage: StorageService,
  ) {}

  async create(dto: CreateServiceDto) {
    const workflowId =
      dto.workflowId ?? (await this.workflows.ensureDefaultWorkflowId());

    // Ensures the workflow exists and belongs to the tenant.
    await this.workflows.findOne(workflowId);

    if (dto.assetCategoryId) {
      await this.ensureAssetCategory(dto.assetCategoryId);
    }

    try {
      return await this.prisma.client.service.create({
        data: {
          tenantId: this.tenantContext.tenantId,
          workflowId,
          code: dto.code,
          name: dto.name,
          description: dto.description ?? null,
          group: dto.group ?? null,
          assetCategoryId: dto.assetCategoryId ?? null,
          requiresAsset: dto.requiresAsset ?? false,
          allowsCitizenRequest: dto.allowsCitizenRequest ?? false,
        },
      });
    } catch (error: any) {
      if (error?.code === 'P2002') {
        throw new ConflictException('A service with this code already exists.');
      }
      throw error;
    }
  }

  async findAll() {
    const services = await this.prisma.client.service.findMany({
      where: { deletedAt: null },
      include: {
        assetCategory: { select: { id: true, name: true, kind: true } },
      },
      orderBy: { name: 'asc' },
    });

    return Promise.all(
      services.map(async (s) => ({
        ...s,
        requiresActivity: requiresActivity(s.assetCategory?.kind),
        imageUrl: await this.imageUrl(s.imageKey),
      })),
    );
  }

  async findOne(id: string) {
    const service = await this.prisma.client.service.findFirst({
      where: { id, deletedAt: null },
      include: {
        workflow: { include: { states: { orderBy: { order: 'asc' } } } },
        assetCategory: true,
      },
    });

    if (!service) {
      throw new NotFoundException('Service not found.');
    }

    return {
      ...service,
      requiresActivity: requiresActivity(service.assetCategory?.kind),
      imageUrl: await this.imageUrl(service.imageKey),
    };
  }

  async update(id: string, dto: UpdateServiceDto) {
    await this.findOne(id);

    if (dto.assetCategoryId) {
      await this.ensureAssetCategory(dto.assetCategoryId);
    }

    return this.prisma.client.service.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description }
          : {}),
        ...(dto.group !== undefined ? { group: dto.group } : {}),
        ...(dto.assetCategoryId !== undefined
          ? { assetCategoryId: dto.assetCategoryId }
          : {}),
        ...(dto.requiresAsset !== undefined
          ? { requiresAsset: dto.requiresAsset }
          : {}),
        ...(dto.allowsCitizenRequest !== undefined
          ? { allowsCitizenRequest: dto.allowsCitizenRequest }
          : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
  }

  async remove(id: string) {
    await this.findOne(id);
    await this.prisma.client.service.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false },
    });
    return { ok: true };
  }

  /**
   * Assets that can currently serve this service. The service owns the rule (which
   * asset category it consumes), so the client does not have to know the mapping
   * nor fetch the whole asset list.
   */
  async listAvailableAssets(serviceId: string) {
    const service = await this.findOne(serviceId);

    return this.assets.findAvailable(service.assetCategoryId ?? undefined);
  }

  /** Public catalog: services a citizen may request. */
  async listCitizenServices() {
    const services = await this.prisma.client.service.findMany({
      where: { deletedAt: null, isActive: true, allowsCitizenRequest: true },
      select: {
        id: true,
        name: true,
        description: true,
        group: true,
        imageKey: true,
        assetCategory: { select: { kind: true } },
      },
      orderBy: { name: 'asc' },
    });

    // The citizen form needs the cover image and whether to render the activity
    // select; the storage key itself is an implementation detail.
    return Promise.all(
      services.map(async ({ assetCategory, imageKey, ...s }) => ({
        ...s,
        requiresActivity: requiresActivity(assetCategory?.kind),
        imageUrl: await this.imageUrl(imageKey),
      })),
    );
  }

  // ---- Cover image ----

  /**
   * Pre-signed PUT so the browser uploads the cover straight to S3. Mirrors the
   * asset-attachment flow: the file never passes through the API.
   */
  async requestImageUploadUrl(id: string, dto: ServiceImageUploadUrlDto) {
    await this.findOne(id);

    if (!dto.contentType.startsWith('image/')) {
      throw new BadRequestException('The cover must be an image.');
    }

    const tenantId = this.tenantContext.tenantId;
    const safeName = dto.filename.replace(/[^\w.\-]/g, '_');
    const storageKey = `tenants/${tenantId}/services/${id}/${randomUUID()}-${safeName}`;

    const uploadUrl = await this.storage.getPublicUploadUrl(
      storageKey,
      dto.contentType,
    );

    return { uploadUrl, storageKey };
  }

  /** Records the uploaded cover, discarding the previous one. */
  async confirmImage(id: string, dto: ConfirmServiceImageDto) {
    const service = await this.findOne(id);

    const updated = await this.prisma.client.service.update({
      where: { id },
      data: {
        imageKey: dto.storageKey,
        imageContentType: dto.contentType,
      },
    });

    await this.removeStoredImage(service.imageKey, dto.storageKey);

    return {
      ...updated,
      imageUrl: await this.storage.getPublicFileUrl(dto.storageKey),
    };
  }

  async removeImage(id: string) {
    const service = await this.findOne(id);

    if (!service.imageKey) {
      throw new NotFoundException('This service has no cover image.');
    }

    await this.prisma.client.service.update({
      where: { id },
      data: { imageKey: null, imageContentType: null },
    });

    await this.removeStoredImage(service.imageKey);

    return { ok: true };
  }

  /**
   * Deletes the previous object so replaced covers do not pile up. Best-effort: the
   * database is the source of truth, an orphan object must not fail the request.
   */
  private async removeStoredImage(key?: string | null, replacedBy?: string) {
    if (!key || key === replacedBy) {
      return;
    }

    try {
      await this.storage.deletePublicObject(key);
    } catch {
      // Ignored on purpose.
    }
  }

  /** Public, cacheable CDN URL for the cover (undefined when there is none). */
  private imageUrl(key?: string | null): Promise<string> | undefined {
    return key ? this.storage.getPublicFileUrl(key) : undefined;
  }

  /** Guards against pointing a service at a category from another tenant. */
  private async ensureAssetCategory(assetCategoryId: string) {
    const category = await this.prisma.client.assetCategory.findFirst({
      where: { id: assetCategoryId },
      select: { id: true },
    });

    if (!category) {
      throw new NotFoundException('Asset category not found.');
    }
  }
}
