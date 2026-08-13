import { Injectable, NotFoundException } from '@nestjs/common';
import { ExpenseCategory, Prisma } from '@prisma/client';

import { PrismaService } from 'src/shared/database/prisma.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { CreateExpenseDto, UpdateExpenseDto } from './dto/fueling.dto';

/**
 * Costs that are neither a repair nor fuel — licensing, insurance, fines, tyres.
 * They are what separates "quanto gastei consertando" from the real cost of owning
 * the asset.
 */
@Injectable()
export class AssetExpenseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async create(assetId: string, dto: CreateExpenseDto, userId?: string) {
    await this.assertAsset(assetId);

    const expense = await this.prisma.client.assetExpense.create({
      data: {
        tenantId: this.tenantContext.tenantId,
        assetId,
        category: dto.category,
        amount: dto.amount,
        incurredAt: new Date(dto.incurredAt),
        description: dto.description ?? null,
        dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
        supplier: dto.supplier ?? null,
        documentNumber: dto.documentNumber ?? null,
        createdById: userId ?? null,
      },
    });

    return this.present(expense);
  }

  async findAll(
    assetId: string,
    filters: {
      category?: ExpenseCategory;
      startDate?: string;
      endDate?: string;
    } = {},
  ) {
    await this.assertAsset(assetId);

    const where: Prisma.AssetExpenseWhereInput = {
      assetId,
      ...(filters.category ? { category: filters.category } : {}),
      ...(filters.startDate || filters.endDate
        ? {
            incurredAt: {
              ...(filters.startDate
                ? { gte: new Date(filters.startDate) }
                : {}),
              ...(filters.endDate ? { lt: new Date(filters.endDate) } : {}),
            },
          }
        : {}),
    };

    const rows = await this.prisma.client.assetExpense.findMany({
      where,
      orderBy: { incurredAt: 'desc' },
    });

    return rows.map((row) => this.present(row));
  }

  async update(assetId: string, expenseId: string, dto: UpdateExpenseDto) {
    await this.load(assetId, expenseId);

    const updated = await this.prisma.client.assetExpense.update({
      where: { id: expenseId },
      data: {
        ...(dto.category !== undefined ? { category: dto.category } : {}),
        ...(dto.amount !== undefined ? { amount: dto.amount } : {}),
        ...(dto.incurredAt !== undefined
          ? { incurredAt: new Date(dto.incurredAt) }
          : {}),
        ...(dto.description !== undefined
          ? { description: dto.description }
          : {}),
        ...(dto.dueDate !== undefined
          ? { dueDate: dto.dueDate ? new Date(dto.dueDate) : null }
          : {}),
        ...(dto.supplier !== undefined ? { supplier: dto.supplier } : {}),
        ...(dto.documentNumber !== undefined
          ? { documentNumber: dto.documentNumber }
          : {}),
      },
    });

    return this.present(updated);
  }

  async remove(assetId: string, expenseId: string) {
    await this.load(assetId, expenseId);

    await this.prisma.client.assetExpense.delete({ where: { id: expenseId } });

    return { ok: true };
  }

  private async load(assetId: string, expenseId: string) {
    const expense = await this.prisma.client.assetExpense.findFirst({
      where: { id: expenseId, assetId },
    });

    if (!expense) {
      throw new NotFoundException('Despesa não encontrada.');
    }

    return expense;
  }

  private async assertAsset(assetId: string) {
    const asset = await this.prisma.client.asset.findFirst({
      where: { id: assetId, deletedAt: null },
      select: { id: true },
    });

    if (!asset) {
      throw new NotFoundException('Ativo não encontrado.');
    }
  }

  private present(expense: any) {
    return { ...expense, amount: Number(expense.amount) };
  }
}
