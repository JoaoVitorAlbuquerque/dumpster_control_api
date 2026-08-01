import { randomUUID } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Role, Tenant } from '@prisma/client';
import { hash } from 'bcryptjs';

import { PrismaService } from 'src/shared/database/prisma.service';
import { AccountsRepository } from 'src/shared/database/repositories/accounts.repositories';
import { StorageService } from 'src/shared/storage/storage.service';
import { CreateTenantDto } from './dto/create-tenant.dto';
import {
  ConfirmTenantLogoDto,
  TenantLogoUploadUrlDto,
} from './dto/tenant-branding.dto';
import { UpdateTenantDto } from './dto/update-tenant.dto';
import {
  mergeTenantConfig,
  readTenantConfig,
  toConfigInput,
} from './tenant-config';

@Injectable()
export class TenantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accountsRepo: AccountsRepository,
    private readonly storage: StorageService,
  ) {}

  async create(dto: CreateTenantDto) {
    const existing = await this.prisma.tenant.findUnique({
      where: { slug: dto.slug },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException('A tenant with this slug already exists.');
    }

    const hashedPassword = await hash(dto.adminPassword, 12);

    const tenant = await this.prisma.tenant.create({
      data: {
        slug: dto.slug,
        name: dto.name,
        cnpj: dto.cnpj,
        config: toConfigInput(mergeTenantConfig(null, dto.config ?? {})),
      },
    });

    // The caller is SUPER_ADMIN, whose context bypasses tenant scoping, so the
    // explicit tenantId below places the admin inside the new tenant.
    const admin = await this.accountsRepo.create({
      data: {
        tenantId: tenant.id,
        name: dto.adminName,
        email: dto.adminEmail,
        cpf: dto.adminCpf,
        password: hashedPassword,
        passwordInitializedAt: new Date(),
        role: Role.ADMIN,
      },
      select: { id: true, name: true, email: true, role: true },
    });

    return { tenant: await this.present(tenant), admin };
  }

  async findAll() {
    const tenants = await this.prisma.tenant.findMany({
      where: { deletedAt: null },
      orderBy: { createdAt: 'desc' },
    });

    return Promise.all(tenants.map((tenant) => this.present(tenant)));
  }

  async findOne(id: string) {
    return this.present(await this.loadTenant(id));
  }

  async update(id: string, dto: UpdateTenantDto) {
    const tenant = await this.loadTenant(id);

    // `config` is merged, never replaced: a PATCH meant for the branding must not
    // take the city boundary down with it.
    const patch = {
      ...(dto.config ?? {}),
      ...(dto.displayName !== undefined || dto.primaryColor !== undefined
        ? {
            branding: {
              ...(dto.displayName !== undefined
                ? { displayName: dto.displayName }
                : {}),
              ...(dto.primaryColor !== undefined
                ? { primaryColor: dto.primaryColor }
                : {}),
            },
          }
        : {}),
    };

    const updated = await this.prisma.tenant.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.cnpj !== undefined ? { cnpj: dto.cnpj } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        ...(Object.keys(patch).length
          ? { config: toConfigInput(mergeTenantConfig(tenant.config, patch)) }
          : {}),
      },
    });

    return this.present(updated);
  }

  async deactivate(id: string) {
    await this.loadTenant(id);

    await this.prisma.tenant.update({
      where: { id },
      data: { isActive: false, deletedAt: new Date() },
    });

    return { ok: true };
  }

  // ---- Branding ----

  /**
   * Pre-signed PUT for the prefeitura's logo. Goes to the public/CDN bucket (unlike
   * the city boundary, which is an archive nobody's browser needs).
   */
  async requestLogoUploadUrl(id: string, dto: TenantLogoUploadUrlDto) {
    await this.loadTenant(id);

    if (!dto.contentType.startsWith('image/')) {
      throw new BadRequestException('A logo deve ser uma imagem.');
    }

    const safeName = dto.filename.replace(/[^\w.\-]/g, '_');
    const storageKey = `tenants/${id}/branding/${randomUUID()}-${safeName}`;

    const uploadUrl = await this.storage.getPublicUploadUrl(
      storageKey,
      dto.contentType,
    );

    return { uploadUrl, storageKey };
  }

  async confirmLogo(id: string, dto: ConfirmTenantLogoDto) {
    const tenant = await this.loadTenant(id);
    const previous = readTenantConfig(tenant).branding?.logoKey;

    if (!dto.storageKey.startsWith(`tenants/${id}/branding/`)) {
      throw new BadRequestException(
        'storageKey não pertence a esta prefeitura.',
      );
    }

    const updated = await this.prisma.tenant.update({
      where: { id },
      data: {
        config: toConfigInput(
          mergeTenantConfig(tenant.config, {
            branding: {
              logoKey: dto.storageKey,
              logoContentType: dto.contentType,
            },
          }),
        ),
      },
    });

    if (previous && previous !== dto.storageKey) {
      await this.removeStoredLogo(previous);
    }

    return this.present(updated);
  }

  async removeLogo(id: string) {
    const tenant = await this.loadTenant(id);
    const branding = readTenantConfig(tenant).branding;

    if (!branding?.logoKey) {
      throw new NotFoundException('Esta prefeitura não tem logo.');
    }

    const updated = await this.prisma.tenant.update({
      where: { id },
      data: {
        config: toConfigInput(
          mergeTenantConfig(tenant.config, {
            branding: {
              ...branding,
              logoKey: undefined,
              logoContentType: undefined,
            },
          }),
        ),
      },
    });

    await this.removeStoredLogo(branding.logoKey);

    return this.present(updated);
  }

  /** Branding surface for the citizen portal — public route, so nothing else. */
  async findPublicProfile(id: string) {
    const tenant = await this.loadTenant(id);
    const config = readTenantConfig(tenant);

    return {
      slug: tenant.slug,
      name: tenant.name,
      displayName: config.branding?.displayName ?? tenant.name,
      logoUrl: await this.logoUrl(config.branding?.logoKey),
      primaryColor: config.branding?.primaryColor ?? null,
      cityName: config.cityName ?? null,
      state: config.state ?? null,
    };
  }

  // ---- helpers ----

  /**
   * Adds the CDN logo URL and hides the raw storage key, the same contract the
   * service covers use.
   */
  private async present(tenant: Tenant) {
    const config = readTenantConfig(tenant);

    return {
      ...tenant,
      logoUrl: await this.logoUrl(config.branding?.logoKey),
      // A boundary can be tens of KB; the list/detail views only need to know it is
      // there. Fetch the polygon itself from GET /tenants/:id/city-boundary.
      hasCityBoundary: !!config.cityGeoJson,
    };
  }

  private logoUrl(key?: string | null): Promise<string> | undefined {
    return key ? this.storage.getPublicFileUrl(key) : undefined;
  }

  private async removeStoredLogo(key: string) {
    try {
      await this.storage.deletePublicObject(key);
    } catch {
      // Ignored on purpose: a stale object must not fail the request.
    }
  }

  private async loadTenant(id: string) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id } });

    if (!tenant) {
      throw new NotFoundException('Tenant not found.');
    }

    return tenant;
  }
}
