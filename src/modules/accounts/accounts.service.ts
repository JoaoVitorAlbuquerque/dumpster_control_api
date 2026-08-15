import { createHash, randomBytes, randomUUID } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma, Role } from '@prisma/client';
import { hash } from 'bcryptjs';
import Redis from 'ioredis';

import { MailQueue } from 'src/queues/mail.queue';
import { env } from 'src/shared/config/env';
import { PrismaService } from 'src/shared/database/prisma.service';
import { AccountsRepository } from 'src/shared/database/repositories/accounts.repositories';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { CreateAccountDto } from './dto/create-account.dto';
import { AccountOptionContext, ListAccountsDto } from './dto/list-accounts.dto';
import { UpdateAccountDto } from './dto/update-account.dto';

const SAFE_ACCOUNT_SELECT = {
  id: true,
  name: true,
  email: true,
  role: true,
  isActive: true,
  passwordInitializedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

const MANAGEABLE_ROLES = new Set<Role>([Role.ADMIN, Role.OPERATOR, Role.USER]);

const redis = new Redis({
  host: env.redisHost,
  port: Number(env.redisPort),
  password: env.redisPassword,
});

@Injectable()
export class AccountsService {
  constructor(
    private readonly accountsRepo: AccountsRepository,
    private readonly auditLogsService: AuditLogsService,
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly jwtService: JwtService,
    private readonly mailQueue: MailQueue,
  ) {}

  async getUserById(userId: string) {
    const account = await this.accountsRepo.findUnique({
      where: { id: userId },
      select: { id: true, name: true, email: true, role: true },
    });

    if (!account) {
      throw new NotFoundException('Account not found.');
    }

    return account;
  }

  async findAll(query: ListAccountsDto) {
    this.requireTenantAdmin();

    const where: Prisma.AccountWhereInput = {
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' } },
              { email: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
      ...(query.role ? { role: query.role } : {}),
      ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
    };

    const [rows, totalCount] = await Promise.all([
      this.prisma.client.account.findMany({
        where,
        select: SAFE_ACCOUNT_SELECT,
        orderBy: { name: 'asc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.client.account.count({ where }),
    ]);

    return {
      data: rows.map((account) => this.toSafeAccount(account)),
      totalCount,
    };
  }

  async getOptions(context: AccountOptionContext) {
    this.requireTenantStaff();

    const roles =
      context === AccountOptionContext.SERVICE_ORDER_ASSIGNEE
        ? [Role.OPERATOR]
        : [Role.ADMIN, Role.OPERATOR];

    return this.prisma.client.account.findMany({
      where: { isActive: true, role: { in: roles } },
      select: { id: true, name: true, role: true },
      orderBy: { name: 'asc' },
    });
  }

  async create(userId: string, dto: CreateAccountDto, req?: any) {
    this.requireTenantAdmin();
    this.assertManageableRole(dto.role);

    const password = await hash(randomBytes(48).toString('hex'), 12);

    let account;
    try {
      // Creating an account grants privileges, so the audit entry is part of the
      // operation: if it cannot be recorded, the account must not exist. Keeping both
      // in one transaction also means a failed attempt leaves nothing behind — the
      // admin can simply retry instead of hitting "email already exists".
      account = await this.prisma.client.$transaction(async (tx) => {
        const created = await tx.account.create({
          data: {
            tenantId: this.tenantContext.tenantId,
            name: dto.name,
            cpf: dto.cpf,
            email: dto.email,
            password,
            passwordInitializedAt: null,
            role: dto.role,
          },
          select: SAFE_ACCOUNT_SELECT,
        });

        await this.auditLogsService.create(
          {
            actorAccountId: userId,
            entityId: created.id,
            action: 'CREATE',
            entity: 'Account',
            before: null,
            after: this.toSafeAccount(created),
            ip: req?.ip,
            userAgent: req?.headers['user-agent'],
          },
          tx,
        );

        return created;
      });
    } catch (error: any) {
      if (error?.code === 'P2002') {
        throw new ConflictException(
          'An account with this email or CPF already exists.',
        );
      }
      throw error;
    }

    // Outside the transaction on purpose: Redis and the mail queue are external, and
    // holding a database transaction open across them would pin a connection for the
    // round trip. A failure here leaves an account without an invite, which is what
    // "resend invite" recovers from.
    await this.sendInvite(account);

    return this.toSafeAccount(account);
  }

  async resendInvite(userId: string, accountId: string) {
    this.requireTenantAdmin();

    if (userId === accountId) {
      throw new ForbiddenException('You cannot manage your own account.');
    }

    const account = await this.prisma.client.account.findFirst({
      where: { id: accountId, isActive: true },
      select: SAFE_ACCOUNT_SELECT,
    });

    if (!account) {
      throw new NotFoundException('Account not found or inactive.');
    }

    if (account.passwordInitializedAt) {
      throw new BadRequestException(
        'This account has already initialized its password.',
      );
    }

    await this.sendInvite(account);
    return { ok: true };
  }

  async update(
    userId: string,
    accountId: string,
    dto: UpdateAccountDto,
    req?: any,
  ) {
    this.requireTenantAdmin();

    if (userId === accountId) {
      throw new ForbiddenException('You cannot manage your own account.');
    }

    if (dto.role !== undefined) {
      this.assertManageableRole(dto.role);
    }

    const before = await this.prisma.client.account.findFirst({
      where: { id: accountId },
      select: SAFE_ACCOUNT_SELECT,
    });

    if (!before) {
      throw new NotFoundException('Account not found.');
    }

    if (before.role === Role.SUPER_ADMIN) {
      throw new ForbiddenException('SUPER_ADMIN cannot be managed here.');
    }

    // Same reasoning as create: changing a role or deactivating an account is a
    // privilege change, and it commits together with its audit entry or not at all.
    const after = await this.prisma.client.$transaction(async (tx) => {
      const updated = await tx.account.update({
        where: { id: accountId },
        data: dto,
        select: SAFE_ACCOUNT_SELECT,
      });

      if (
        dto.isActive === false ||
        (dto.role !== undefined && dto.role !== before.role)
      ) {
        // Losing the old role must not leave live sessions carrying it.
        await tx.refreshToken.updateMany({
          where: { accountId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }

      await this.auditLogsService.create(
        {
          actorAccountId: userId,
          entityId: accountId,
          action: 'UPDATE',
          entity: 'Account',
          before: this.toSafeAccount(before),
          after: this.toSafeAccount(updated),
          ip: req?.ip,
          userAgent: req?.headers['user-agent'],
        },
        tx,
      );

      return updated;
    });

    return this.toSafeAccount(after);
  }

  private async sendInvite(account: {
    id: string;
    name: string;
    email: string;
  }) {
    const jti = randomUUID();
    const token = await this.jwtService.signAsync(
      {
        tenantId: this.tenantContext.tenantId,
        jti,
        purpose: 'account-invite',
      },
      {
        secret: env.jwtResetSecret,
        subject: account.id,
        expiresIn: '24h',
      },
    );

    const key = `account-invite:${account.id}`;
    await redis.set(
      key,
      createHash('sha256').update(jti).digest('hex'),
      'EX',
      86400,
    );

    const link = `${env.frontUrl}/accept-invite?token=${encodeURIComponent(token)}`;
    await this.mailQueue.sendAccountInviteEmail({
      to: account.email,
      name: account.name,
      link,
    });
  }

  private requireTenantAdmin() {
    if (
      !this.tenantContext.tenantId ||
      this.tenantContext.role !== Role.ADMIN
    ) {
      throw new ForbiddenException(
        'Only tenant administrators can manage accounts.',
      );
    }
  }

  private requireTenantStaff() {
    if (
      !this.tenantContext.tenantId ||
      !([Role.ADMIN, Role.OPERATOR] as Role[]).includes(this.tenantContext.role)
    ) {
      throw new ForbiddenException('Account options are not available.');
    }
  }

  private assertManageableRole(role: Role) {
    if (!MANAGEABLE_ROLES.has(role)) {
      throw new BadRequestException('SUPER_ADMIN cannot be managed here.');
    }
  }

  private toSafeAccount<T extends { passwordInitializedAt: Date | null }>(
    account: T,
  ) {
    const { passwordInitializedAt, ...safe } = account;
    return {
      ...safe,
      invitationPending: passwordInitializedAt == null,
    };
  }
}
