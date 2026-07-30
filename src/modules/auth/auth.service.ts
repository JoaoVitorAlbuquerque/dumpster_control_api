import { createHash, randomBytes, randomUUID } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Role } from '@prisma/client';

import { compare, hash } from 'bcryptjs';
import Redis from 'ioredis';

import { MailQueue } from 'src/queues/mail.queue';
import { env } from 'src/shared/config/env';
import { PrismaService } from 'src/shared/database/prisma.service';
import { AccountsRepository } from 'src/shared/database/repositories/accounts.repositories';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { SigninDto } from './dto/sign-in.dto';
import { SignupDto } from './dto/sign-up.dto';

const redis = new Redis({
  host: env.redisHost,
  port: Number(env.redisPort),
  password: env.redisPassword,
});

interface TokenAccount {
  id: string;
  tenantId: string;
  role: Role;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly accountsRepo: AccountsRepository,
    private readonly jwtService: JwtService,
    private mailQueue: MailQueue,
    private readonly tenantContext: TenantContextService,
    private readonly prisma: PrismaService,
  ) {}

  async signin(signinDto: SigninDto) {
    const { email, password } = signinDto;

    this.requireTenant();

    const account = await this.accountsRepo.findFirst({
      where: { email },
    });

    if (!account) {
      throw new UnauthorizedException('Invalid credentials.');
    }

    if (!account.isActive || !account.passwordInitializedAt) {
      throw new UnauthorizedException('Invalid credentials.');
    }

    const isPasswordValid = await compare(password, account.password);

    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid credentials.');
    }

    return this.issueTokens(account);
  }

  async signup(signupDto: SignupDto) {
    const { name, cpf, email, password } = signupDto;

    const tenantId = this.requireTenant();

    const emailTaken = await this.accountsRepo.findFirst({
      where: { email },
      select: { id: true },
    });

    if (emailTaken) {
      throw new ConflictException('This email is already in use.');
    }

    const hashedPassword = await hash(password, 12);

    // Public self-registration always creates a citizen. Elevated roles are
    // provisioned by an admin (or the tenant onboarding flow).
    const account = await this.accountsRepo.create({
      data: {
        tenantId,
        name,
        cpf,
        email,
        password: hashedPassword,
        passwordInitializedAt: new Date(),
        role: Role.USER,
      },
    });

    await this.mailQueue.sendWelcomeEmail({
      to: account.email,
      name: account.name,
    });

    return this.issueTokens(account);
  }

  async refresh(refreshToken: string) {
    const tokenHash = this.hashToken(refreshToken);

    // RefreshToken lookups use the base (unscoped) client: tokenHash is globally
    // unique, so no tenant context is required to resolve it.
    const record = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
    });

    if (
      !record ||
      record.revokedAt ||
      record.expiresAt.getTime() < Date.now()
    ) {
      throw new UnauthorizedException('Invalid or expired refresh token.');
    }

    const account = await this.prisma.account.findUnique({
      where: { id: record.accountId },
    });

    if (!account || !account.isActive) {
      throw new UnauthorizedException('Invalid or expired refresh token.');
    }

    // Rotation: the presented token is single-use.
    await this.prisma.refreshToken.update({
      where: { id: record.id },
      data: { revokedAt: new Date() },
    });

    return this.issueTokens(account);
  }

  async logout(refreshToken: string) {
    const tokenHash = this.hashToken(refreshToken);

    await this.prisma.refreshToken.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    return { ok: true };
  }

  async forgotPassword(email: string) {
    this.requireTenant();

    const user = await this.accountsRepo.findFirst({ where: { email } });
    // sempre retorna ok pra não vazar se existe ou não
    if (!user) return { ok: true };

    const jti = randomUUID();

    const token = this.jwtService.sign(
      { email: user.email, tenantId: user.tenantId, jti },
      {
        secret: env.jwtResetSecret,
        expiresIn: env.jwtResetExpiresIn as any,
        subject: String(user.id),
      },
    );

    // salva jti no redis por 15min
    const ttlSeconds = 15 * 60;
    await redis.set(`pwdreset:${jti}`, '1', 'EX', ttlSeconds);

    const link = `${env.frontUrl}/reset-password?token=${encodeURIComponent(token)}`;

    await this.mailQueue.sendPasswordResetEmail({
      to: user.email,
      name: user.name,
      link,
    });

    return { ok: true };
  }

  async resetPassword(token: string, newPassword: string) {
    let payload: { jti: string; sub: string; tenantId: string };

    try {
      payload = await this.jwtService.verifyAsync(token, {
        secret: env.jwtResetSecret,
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired reset token.');
    }

    const userId = payload.sub;
    const jti = payload.jti;

    // Scope the update to the tenant carried by the reset token.
    this.tenantContext.set({ tenantId: payload.tenantId });

    // one-time use
    const exists = await redis.get(`pwdreset:${jti}`);
    if (!exists) {
      throw new UnauthorizedException(
        'Reset token is invalid, expired or already used.',
      );
    }

    await redis.del(`pwdreset:${jti}`);

    const passwordHash = await hash(newPassword, 12);
    await this.accountsRepo.update({
      where: { id: userId },
      data: { password: passwordHash, passwordInitializedAt: new Date() },
    });

    // Revoke all sessions so the user must log in again.
    await this.prisma.refreshToken.updateMany({
      where: { accountId: userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    return { ok: true };
  }

  async acceptInvite(token: string, newPassword: string) {
    let payload: {
      sub: string;
      tenantId: string;
      jti: string;
      purpose: string;
    };

    try {
      payload = await this.jwtService.verifyAsync(token, {
        secret: env.jwtResetSecret,
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired invite.');
    }

    if (
      payload.purpose !== 'account-invite' ||
      !payload.tenantId ||
      payload.tenantId !== this.tenantContext.tenantId
    ) {
      throw new UnauthorizedException('Invalid or expired invite.');
    }

    const inviteKey = `account-invite:${payload.sub}`;
    const expectedJtiHash = await redis.get(inviteKey);
    const presentedJtiHash = this.hashToken(payload.jti);

    if (!expectedJtiHash || expectedJtiHash !== presentedJtiHash) {
      throw new UnauthorizedException(
        'Invite is invalid, expired or already used.',
      );
    }

    const account = await this.prisma.client.account.findFirst({
      where: {
        id: payload.sub,
        isActive: true,
        passwordInitializedAt: null,
      },
      select: { id: true },
    });

    if (!account) {
      throw new UnauthorizedException(
        'Invite is invalid, expired or already used.',
      );
    }

    const password = await hash(newPassword, 12);
    await this.prisma.client.account.update({
      where: { id: account.id },
      data: { password, passwordInitializedAt: new Date() },
    });
    await redis.del(inviteKey);

    return { ok: true };
  }

  private requireTenant(): string {
    const tenantId = this.tenantContext.tenantId;

    if (!tenantId) {
      throw new BadRequestException(
        'Tenant is required. Provide a valid "x-tenant" header.',
      );
    }

    return tenantId;
  }

  private async issueTokens(account: TokenAccount) {
    const accessToken = await this.generateAccessToken(account);
    const refreshToken = await this.createRefreshToken(account);

    return { accessToken, refreshToken };
  }

  private generateAccessToken(account: TokenAccount) {
    return this.jwtService.signAsync(
      {
        sub: account.id,
        tenantId: account.tenantId,
        role: account.role,
      },
      { expiresIn: env.jwtAccessExpiresIn as any },
    );
  }

  private async createRefreshToken(account: TokenAccount): Promise<string> {
    const raw = randomBytes(48).toString('hex');
    const tokenHash = this.hashToken(raw);
    const expiresAt = new Date(
      Date.now() + this.parseDuration(env.jwtRefreshExpiresIn),
    );

    await this.prisma.refreshToken.create({
      data: {
        tenantId: account.tenantId,
        accountId: account.id,
        tokenHash,
        expiresAt,
      },
    });

    return raw;
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private parseDuration(value: string): number {
    const match = /^(\d+)([smhd])$/.exec(value.trim());

    if (!match) {
      return 7 * 24 * 60 * 60 * 1000;
    }

    const amount = Number(match[1]);
    const unit = match[2];
    const multipliers: Record<string, number> = {
      s: 1000,
      m: 60 * 1000,
      h: 60 * 60 * 1000,
      d: 24 * 60 * 60 * 1000,
    };

    return amount * multipliers[unit];
  }
}
