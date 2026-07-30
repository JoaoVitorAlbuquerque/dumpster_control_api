import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { hash } from 'bcryptjs';

import { PrismaService } from 'src/shared/database/prisma.service';
import { AccountsRepository } from 'src/shared/database/repositories/accounts.repositories';
import { CreateTenantDto } from './dto/create-tenant.dto';
import { UpdateTenantDto } from './dto/update-tenant.dto';

@Injectable()
export class TenantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accountsRepo: AccountsRepository,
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
        config: (dto.config as Prisma.InputJsonValue) ?? Prisma.JsonNull,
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

    return { tenant, admin };
  }

  findAll() {
    return this.prisma.tenant.findMany({
      where: { deletedAt: null },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(id: string) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id } });

    if (!tenant) {
      throw new NotFoundException('Tenant not found.');
    }

    return tenant;
  }

  async update(id: string, dto: UpdateTenantDto) {
    await this.findOne(id);

    return this.prisma.tenant.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.cnpj !== undefined ? { cnpj: dto.cnpj } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        ...(dto.config !== undefined
          ? { config: dto.config as Prisma.InputJsonValue }
          : {}),
      },
    });
  }

  async deactivate(id: string) {
    await this.findOne(id);

    await this.prisma.tenant.update({
      where: { id },
      data: { isActive: false, deletedAt: new Date() },
    });

    return { ok: true };
  }
}
