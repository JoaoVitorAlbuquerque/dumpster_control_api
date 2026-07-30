import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Role, WorkflowStateCategory } from '@prisma/client';

import { PrismaService } from 'src/shared/database/prisma.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import {
  CreateWorkflowDto,
  UpdateWorkflowDto,
  WorkflowStateDto,
} from './dto/workflow.dto';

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
    this.assertValidStates(dto.states);

    const tenantId = this.tenantContext.tenantId;

    let workflow;
    try {
      workflow = await this.prisma.client.serviceWorkflow.create({
        data: { tenantId, name: dto.name, isDefault: dto.isDefault ?? false },
      });
    } catch (error: any) {
      throw this.asFriendlyError(error);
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

  /**
   * Rewrites a workflow: name, states (including their order) and transitions.
   *
   * States are matched by `id`, so renaming or reordering never breaks orders that
   * are sitting in them. States left out of the payload are deleted — refused while
   * an open order still points at them. Transitions carry no external references, so
   * they are simply replaced wholesale.
   */
  async update(id: string, dto: UpdateWorkflowDto) {
    const workflow = await this.findOne(id);

    // The graph is edited as a whole: a state removal has to be reflected in the
    // transitions, so accepting one without the other would leave dangling edges.
    if ((dto.states && !dto.transitions) || (!dto.states && dto.transitions)) {
      throw new BadRequestException(
        'States and transitions must be sent together.',
      );
    }

    if (!dto.states) {
      return this.renameOnly(id, dto.name);
    }

    this.assertValidStates(dto.states);

    const existingById = new Map(workflow.states.map((s) => [s.id, s]));
    const incomingIds = new Set<string>();

    for (const state of dto.states) {
      if (!state.id) continue;

      if (!existingById.has(state.id)) {
        throw new BadRequestException(
          `State ${state.id} does not belong to this workflow.`,
        );
      }
      incomingIds.add(state.id);
    }

    const removed = workflow.states.filter((s) => !incomingIds.has(s.id));
    await this.assertStatesAreNotInUse(removed);

    const tenantId = this.tenantContext.tenantId;

    try {
      await this.prisma.client.$transaction(async (tx) => {
        if (dto.name !== undefined) {
          await tx.serviceWorkflow.update({
            where: { id },
            data: { name: dto.name },
          });
        }

        // Edges reference states, so they go first.
        await tx.workflowTransition.deleteMany({ where: { workflowId: id } });

        if (removed.length) {
          await tx.workflowState.deleteMany({
            where: { id: { in: removed.map((s) => s.id) } },
          });
        }

        const keyToId = new Map<string, string>();

        for (const state of dto.states!) {
          const data = {
            name: state.name,
            order: state.order,
            isInitial: state.isInitial ?? false,
            isFinal: state.isFinal ?? false,
            category: state.category ?? WorkflowStateCategory.OPEN,
          };

          if (state.id) {
            await tx.workflowState.update({ where: { id: state.id }, data });
            keyToId.set(state.key, state.id);
          } else {
            const created = await tx.workflowState.create({
              data: { tenantId, workflowId: id, ...data },
            });
            keyToId.set(state.key, created.id);
          }
        }

        for (const t of dto.transitions!) {
          const fromStateId = keyToId.get(t.fromKey);
          const toStateId = keyToId.get(t.toKey);

          if (!fromStateId || !toStateId) {
            throw new BadRequestException(
              `Transition references an unknown state key: ${t.fromKey} -> ${t.toKey}`,
            );
          }

          await tx.workflowTransition.create({
            data: {
              tenantId,
              workflowId: id,
              fromStateId,
              toStateId,
              allowedRoles: t.allowedRoles ?? [],
            },
          });
        }
      });
    } catch (error: any) {
      throw this.asFriendlyError(error);
    }

    return this.findOne(id);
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

  // ---- helpers ----

  /** A workflow is only usable with one entry point and at least one exit. */
  private assertValidStates(states: WorkflowStateDto[]) {
    if (states.filter((s) => s.isInitial).length !== 1) {
      throw new BadRequestException(
        'Workflow must have exactly one initial state.',
      );
    }

    if (!states.some((s) => s.isFinal)) {
      throw new BadRequestException(
        'Workflow must have at least one final state.',
      );
    }

    const duplicateKey = states.find(
      (s, i) => states.findIndex((o) => o.key === s.key) !== i,
    );
    if (duplicateKey) {
      throw new BadRequestException(
        `Duplicated state key: ${duplicateKey.key}`,
      );
    }
  }

  private async renameOnly(id: string, name?: string) {
    if (name === undefined) {
      return this.findOne(id);
    }

    try {
      await this.prisma.client.serviceWorkflow.update({
        where: { id },
        data: { name },
      });
    } catch (error: any) {
      throw this.asFriendlyError(error);
    }

    return this.findOne(id);
  }

  /**
   * Removing a state that an open order currently sits in would orphan that order,
   * leaving it with no valid transitions. Historical references in the order timeline
   * are tolerated (they simply render without a state name).
   */
  private async assertStatesAreNotInUse(
    states: { id: string; name: string }[],
  ) {
    if (!states.length) {
      return;
    }

    const ids = states.map((s) => s.id);
    const busy = await this.prisma.client.serviceOrder.findMany({
      where: { currentStateId: { in: ids }, isActive: true },
      select: { currentStateId: true },
      distinct: ['currentStateId'],
    });

    if (busy.length) {
      const names = states
        .filter((s) => busy.some((b) => b.currentStateId === s.id))
        .map((s) => s.name)
        .join(', ');

      throw new ConflictException(
        `Cannot remove states still in use by open service orders: ${names}.`,
      );
    }
  }

  private asFriendlyError(error: any) {
    if (error?.code === 'P2002') {
      // Either the workflow name or two states sharing a name in this workflow.
      return new ConflictException(
        'A workflow or state with this name already exists.',
      );
    }

    return error;
  }
}
