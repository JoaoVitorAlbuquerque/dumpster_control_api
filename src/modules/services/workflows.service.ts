import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Role, WorkflowStateCategory } from '@prisma/client';

import { PrismaService } from 'src/shared/database/prisma.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { CreateWorkflowDto } from './dto/workflow.dto';

const STAFF: Role[] = [Role.ADMIN, Role.OPERATOR];

/** Default configurable workflow provisioned per tenant on first use. */
const DEFAULT_WORKFLOW: CreateWorkflowDto = {
  name: 'Fluxo padrão',
  isDefault: true,
  states: [
    {
      key: 'solicitacao',
      name: 'Solicitação',
      order: 0,
      isInitial: true,
      category: WorkflowStateCategory.OPEN,
    },
    {
      key: 'triagem',
      name: 'Triagem',
      order: 1,
      category: WorkflowStateCategory.OPEN,
    },
    {
      key: 'aprovacao',
      name: 'Aprovação',
      order: 2,
      category: WorkflowStateCategory.OPEN,
    },
    {
      key: 'agendamento',
      name: 'Agendamento',
      order: 3,
      category: WorkflowStateCategory.IN_PROGRESS,
    },
    {
      key: 'execucao',
      name: 'Execução',
      order: 4,
      category: WorkflowStateCategory.IN_PROGRESS,
    },
    {
      key: 'finalizacao',
      name: 'Finalização',
      order: 5,
      isFinal: true,
      category: WorkflowStateCategory.DONE,
    },
    {
      key: 'cancelado',
      name: 'Cancelado',
      order: 6,
      isFinal: true,
      category: WorkflowStateCategory.CANCELLED,
    },
  ],
  transitions: [
    { fromKey: 'solicitacao', toKey: 'triagem', allowedRoles: STAFF },
    { fromKey: 'triagem', toKey: 'aprovacao', allowedRoles: STAFF },
    { fromKey: 'aprovacao', toKey: 'agendamento', allowedRoles: STAFF },
    { fromKey: 'agendamento', toKey: 'execucao', allowedRoles: STAFF },
    { fromKey: 'execucao', toKey: 'finalizacao', allowedRoles: STAFF },
    { fromKey: 'solicitacao', toKey: 'cancelado', allowedRoles: STAFF },
    { fromKey: 'triagem', toKey: 'cancelado', allowedRoles: STAFF },
    { fromKey: 'aprovacao', toKey: 'cancelado', allowedRoles: STAFF },
    { fromKey: 'agendamento', toKey: 'cancelado', allowedRoles: STAFF },
    { fromKey: 'execucao', toKey: 'cancelado', allowedRoles: STAFF },
  ],
};

@Injectable()
export class WorkflowsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async create(dto: CreateWorkflowDto) {
    const initials = dto.states.filter((s) => s.isInitial);
    if (initials.length !== 1) {
      throw new BadRequestException(
        'Workflow must have exactly one initial state.',
      );
    }
    if (!dto.states.some((s) => s.isFinal)) {
      throw new BadRequestException(
        'Workflow must have at least one final state.',
      );
    }

    const tenantId = this.tenantContext.tenantId;

    let workflow;
    try {
      workflow = await this.prisma.client.serviceWorkflow.create({
        data: { tenantId, name: dto.name, isDefault: dto.isDefault ?? false },
      });
    } catch (error: any) {
      if (error?.code === 'P2002') {
        throw new ConflictException(
          'A workflow with this name already exists.',
        );
      }
      throw error;
    }

    const keyToId = new Map<string, string>();
    for (const s of dto.states) {
      const state = await this.prisma.client.workflowState.create({
        data: {
          tenantId,
          workflowId: workflow.id,
          name: s.name,
          order: s.order,
          isInitial: s.isInitial ?? false,
          isFinal: s.isFinal ?? false,
          category: s.category ?? WorkflowStateCategory.OPEN,
        },
      });
      keyToId.set(s.key, state.id);
    }

    for (const t of dto.transitions) {
      const fromStateId = keyToId.get(t.fromKey);
      const toStateId = keyToId.get(t.toKey);
      if (!fromStateId || !toStateId) {
        throw new BadRequestException(
          `Transition references an unknown state key: ${t.fromKey} -> ${t.toKey}`,
        );
      }
      await this.prisma.client.workflowTransition.create({
        data: {
          tenantId,
          workflowId: workflow.id,
          fromStateId,
          toStateId,
          allowedRoles: t.allowedRoles ?? [],
        },
      });
    }

    return this.findOne(workflow.id);
  }

  findAll() {
    return this.prisma.client.serviceWorkflow.findMany({
      include: { states: { orderBy: { order: 'asc' } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(id: string) {
    const workflow = await this.prisma.client.serviceWorkflow.findUnique({
      where: { id },
      include: {
        states: { orderBy: { order: 'asc' } },
        transitions: true,
      },
    });

    if (!workflow) {
      throw new NotFoundException('Workflow not found.');
    }

    return workflow;
  }

  /** Returns the tenant's default workflow id, creating it on first use. */
  async ensureDefaultWorkflowId(): Promise<string> {
    const existing = await this.prisma.client.serviceWorkflow.findFirst({
      where: { isDefault: true },
    });

    if (existing) {
      return existing.id;
    }

    const created = await this.create(DEFAULT_WORKFLOW);
    return created.id;
  }
}
