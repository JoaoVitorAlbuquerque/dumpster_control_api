-- Divergences: an explicit blocker raised by the crew on a service order. While one is
-- open the order cannot move to the next state. Step durations themselves are NOT stored
-- — they are derived from `service_order_events`, which already records every transition.

-- AlterEnum
ALTER TYPE "ServiceOrderEventType" ADD VALUE 'DIVERGENCE_OPENED';
ALTER TYPE "ServiceOrderEventType" ADD VALUE 'DIVERGENCE_RESOLVED';

-- CreateTable
CREATE TABLE "service_order_divergences" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "service_order_id" UUID NOT NULL,
    "state_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "resolution" TEXT,
    "opened_by_id" UUID,
    "resolved_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMP(3),

    CONSTRAINT "service_order_divergences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "service_order_divergences_tenant_id_service_order_id_idx" ON "service_order_divergences"("tenant_id", "service_order_id");

-- `resolved_at IS NULL` is the "open" state, and the transition guard reads it on every
-- state change.
-- CreateIndex
CREATE INDEX "service_order_divergences_tenant_id_resolved_at_idx" ON "service_order_divergences"("tenant_id", "resolved_at");

-- AddForeignKey
ALTER TABLE "service_order_divergences" ADD CONSTRAINT "service_order_divergences_service_order_id_fkey" FOREIGN KEY ("service_order_id") REFERENCES "service_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_order_divergences" ADD CONSTRAINT "service_order_divergences_state_id_fkey" FOREIGN KEY ("state_id") REFERENCES "workflow_states"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_order_divergences" ADD CONSTRAINT "service_order_divergences_opened_by_id_fkey" FOREIGN KEY ("opened_by_id") REFERENCES "accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_order_divergences" ADD CONSTRAINT "service_order_divergences_resolved_by_id_fkey" FOREIGN KEY ("resolved_by_id") REFERENCES "accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
