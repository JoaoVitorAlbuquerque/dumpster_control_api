import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Role } from '@prisma/client';
import { Request } from 'express';
import { env } from 'src/shared/config/env';
import { IS_PUBLIC_KEY } from 'src/shared/decorators/IsPublic';
import { PrismaService } from 'src/shared/database/prisma.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';

interface AccessTokenPayload {
  sub: string;
  tenantId: string;
  role: Role;
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private jwtService: JwtService,
    private reflector: Reflector,
    private readonly tenantContext: TenantContextService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getClass(),
      context.getHandler(),
    ]);

    const request = context.switchToHttp().getRequest();

    if (isPublic) {
      // Public routes are not authenticated, so the tenant is resolved from the
      // "x-tenant" header (the frontend knows which municipality it is serving).
      await this.resolvePublicTenant(request);
      return true;
    }

    const token = this.extractTokenFromHeader(request);

    if (!token) {
      throw new UnauthorizedException();
    }

    try {
      const payload = await this.jwtService.verifyAsync<AccessTokenPayload>(
        token,
        {
          secret: env.jwtSecret,
        },
      );

      // Tokens issued before multi-tenancy have no tenantId and are rejected.
      if (!payload.tenantId) {
        throw new UnauthorizedException();
      }

      request['userId'] = payload.sub;
      request['tenantId'] = payload.tenantId;
      request['role'] = payload.role;

      this.tenantContext.set({
        userId: payload.sub,
        tenantId: payload.tenantId,
        role: payload.role,
      });
    } catch {
      throw new UnauthorizedException();
    }

    return true;
  }

  private async resolvePublicTenant(request: Request): Promise<void> {
    const header = request.headers['x-tenant'];
    const slug = Array.isArray(header) ? header[0] : header;

    if (!slug) {
      return;
    }

    const tenant = await this.prisma.tenant.findUnique({
      where: { slug },
      select: { id: true, isActive: true },
    });

    if (!tenant || !tenant.isActive) {
      throw new BadRequestException('Invalid or inactive tenant.');
    }

    request['tenantId'] = tenant.id;
    this.tenantContext.set({ tenantId: tenant.id });
  }

  private extractTokenFromHeader(request: Request): string | undefined {
    const [type, token] = request.headers.authorization?.split(' ') ?? [];

    return type === 'Bearer' ? token : undefined;
  }
}
