import { PrismaService } from 'src/shared/database/prisma.service';

/**
 * Workflow states that still count as "being handled" (neither DONE nor CANCELLED).
 *
 * Workflows are configurable per tenant, so "the order is still open" can only be
 * answered by the state's **category**, never by its name. Shared between the
 * assignable-assets query and the maintenance lock so the two can never disagree
 * about whether an asset is busy.
 */
export async function openServiceOrderStateIds(
  prisma: PrismaService,
): Promise<string[]> {
  const states = await prisma.client.workflowState.findMany({
    where: { category: { notIn: ['DONE', 'CANCELLED'] } },
    select: { id: true },
  });

  return states.map((state) => state.id);
}

/**
 * The open order currently holding this asset, if any. Used to tell the user *which*
 * order is blocking instead of just refusing.
 */
export async function findOpenOrderHoldingAsset(
  prisma: PrismaService,
  assetId: string,
): Promise<{ id: string; protocol: string } | null> {
  const openStateIds = await openServiceOrderStateIds(prisma);

  if (openStateIds.length === 0) {
    return null;
  }

  return prisma.client.serviceOrder.findFirst({
    where: {
      assetId,
      isActive: true,
      currentStateId: { in: openStateIds },
    },
    select: { id: true, protocol: true },
    orderBy: { createdAt: 'desc' },
  });
}
