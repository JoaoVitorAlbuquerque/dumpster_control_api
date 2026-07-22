import { randomUUID } from 'node:crypto';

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
import { AccountsRepository } from 'src/shared/database/repositories/accounts.repositories';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { SigninDto } from './dto/sign-in.dto';
import { SignupDto } from './dto/sign-up.dto';

const redis = new Redis({
  host: env.redisHost,
  port: Number(env.redisPort),
  password: env.redisPassword,
});

@Injectable()
export class AuthService {
  constructor(
    private readonly accountsRepo: AccountsRepository,
    private readonly jwtService: JwtService,
    private mailQueue: MailQueue,
    private readonly tenantContext: TenantContextService,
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

    const isPasswordValid = await compare(password, account.password);

    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid credentials.');
    }

    const accessToken = await this.generateAccessToken(account);

    return { accessToken };
  }

  async signup(signupDto: SignupDto) {
    const { name, cpf, email, password, role } = signupDto;

    const tenantId = this.requireTenant();

    const emailTaken = await this.accountsRepo.findFirst({
      where: { email },
      select: { id: true },
    });

    if (emailTaken) {
      throw new ConflictException('This email is already in use.');
    }

    const hashedPassword = await hash(password, 12);

    const account = await this.accountsRepo.create({
      data: { tenantId, name, cpf, email, password: hashedPassword, role },
    });

    const accessToken = await this.generateAccessToken(account);

    await this.mailQueue.sendWelcomeEmail({
      to: account.email,
      name: account.name,
    });

    return { accessToken };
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
        secret: process.env.JWT_RESET_SECRET,
        expiresIn: '15m',
        subject: String(user.id),
      },
    );

    // salva jti no redis por 15min
    const ttlSeconds = 15 * 60;
    await redis.set(`pwdreset:${jti}`, '1', 'EX', ttlSeconds);

    const link = `${process.env.FRONT_URL}/reset-password?token=${encodeURIComponent(token)}`;

    await this.mailQueue.sendPasswordResetEmail({
      to: user.email,
      name: user.name,
      link,
    });

    return { ok: true };
  }

  async resetPassword(token: string, newPassword: string) {
    const payload = await this.jwtService.verifyAsync<{
      jti: string;
      sub: string;
      tenantId: string;
    }>(token, {
      secret: process.env.JWT_RESET_SECRET,
    });

    const userId = payload.sub;
    const jti = payload.jti;

    // Scope the update to the tenant carried by the reset token.
    this.tenantContext.set({ tenantId: payload.tenantId });

    // one-time use
    const exists = await redis.get(`pwdreset:${jti}`);
    if (!exists) throw new Error('Token inválido/expirado ou já usado.');

    await redis.del(`pwdreset:${jti}`);

    const passwordHash = await hash(newPassword, 12);
    await this.accountsRepo.update({
      where: { id: userId },
      data: { password: passwordHash },
    });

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

  private generateAccessToken(account: {
    id: string;
    tenantId: string;
    role: Role;
  }) {
    return this.jwtService.signAsync({
      sub: account.id,
      tenantId: account.tenantId,
      role: account.role,
    });
  }
}
