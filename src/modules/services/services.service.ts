import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from 'src/shared/database/prisma.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { CreateServiceDto, UpdateServiceDto } from './dto/service.dto';
import { WorkflowsService } from './workflows.service';

@Injectable()
export class ServicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workflows: WorkflowsService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async create(dto: CreateServiceDto) {
    const workflowId =
      dto.workflowId ?? (await this.workflows.ensureDefaultWorkflowId());

    // Ensures the workflow exists and belongs to the tenant.
    await this.workflows.findOne(workflowId);

    try {
      return await this.prisma.client.service.create({
        data: {
          tenantId: this.tenantContext.tenantId,
          workflowId,
          code: dto.code,
          name: dto.name,
          description: dto.description ?? null,
          category: dto.category ?? null,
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

  findAll() {
    return this.prisma.client.service.findMany({
      where: { deletedAt: null },
      orderBy: { name: 'asc' },
    });
  }

  async findOne(id: string) {
    const service = await this.prisma.client.service.findFirst({
      where: { id, deletedAt: null },
      include: {
        workflow: { include: { states: { orderBy: { order: 'asc' } } } },
      },
    });

    if (!service) {
      throw new NotFoundException('Service not found.');
    }

    return service;
  }

  async update(id: string, dto: UpdateServiceDto) {
    await this.findOne(id);

    return this.prisma.client.service.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description }
          : {}),
        ...(dto.category !== undefined ? { category: dto.category } : {}),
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

  /** Public catalog: services a citizen may request. */
  listCitizenServices() {
    return this.prisma.client.service.findMany({
      where: { deletedAt: null, isActive: true, allowsCitizenRequest: true },
      select: { id: true, name: true, description: true, category: true },
      orderBy: { name: 'asc' },
    });
  }
}
