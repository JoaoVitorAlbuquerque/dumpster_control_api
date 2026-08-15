import { Injectable } from '@nestjs/common';

import { readTenantConfig } from 'src/modules/tenants/tenant-config';
import { env } from 'src/shared/config/env';
import { PrismaService } from 'src/shared/database/prisma.service';
import { StorageService } from 'src/shared/storage/storage.service';

export interface EmailBranding {
  /** Absolute URL for the <img> in the template. */
  logoUrl: string | null;
  /** Name signed at the bottom of the message. */
  orgName: string;
}

const DEFAULT_ORG_NAME = 'Prefeitura Municipal';

/**
 * Resolves the prefeitura's identity for transactional emails.
 *
 * Resolved at **send** time, not at enqueue time: a job can be retried hours later,
 * and the branding may have changed in between. The job only carries `tenantId`.
 */
@Injectable()
export class EmailBrandingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async resolve(tenantId?: string | null): Promise<EmailBranding> {
    if (!tenantId) {
      return { logoUrl: env.logoUrl ?? null, orgName: DEFAULT_ORG_NAME };
    }

    // Base client on purpose: Tenant is not a scoped model, and the mail worker has
    // no tenant in its ALS context.
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { name: true, config: true },
    });

    if (!tenant) {
      return { logoUrl: env.logoUrl ?? null, orgName: DEFAULT_ORG_NAME };
    }

    const branding = readTenantConfig(tenant).branding;

    return {
      logoUrl: await this.resolveLogoUrl(branding?.logoKey),
      orgName: branding?.displayName || tenant.name || DEFAULT_ORG_NAME,
    };
  }

  /**
   * The tenant logo is only usable here when a CDN is configured.
   *
   * Without one, `getPublicFileUrl` falls back to a pre-signed GET that expires in
   * minutes — fine for a web page, useless in an email that may be opened next week.
   * A broken image is worse than the default logo, so the fallback wins in that case.
   */
  private async resolveLogoUrl(
    logoKey?: string | null,
  ): Promise<string | null> {
    if (!logoKey || !env.isCdnConfigured) {
      return env.logoUrl ?? null;
    }

    try {
      return await this.storage.getPublicFileUrl(logoKey);
    } catch {
      // Branding must never be the reason an email fails to go out.
      return env.logoUrl ?? null;
    }
  }
}
