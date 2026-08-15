-- `audit_logs.entity_id` is polymorphic (the `entity` column names the table it points
-- at), so it cannot carry a foreign key: this one referenced `requests` only, and every
-- audit of an Account failed with a constraint violation. `ON DELETE SET NULL` was wrong
-- for a second reason — deleting a row erased the pointer of the very log recording it.

-- DropForeignKey
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_entity_id_fkey";

-- CreateIndex
CREATE INDEX "audit_logs_tenant_id_entity_entity_id_idx" ON "audit_logs"("tenant_id", "entity", "entity_id");
