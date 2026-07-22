-- Multi-tenant foundation: introduces Tenant, adds tenant_id to all business tables,
-- backfills existing rows to a default tenant, and switches global uniques to per-tenant.

-- AlterEnum: platform-level role
ALTER TYPE "role" ADD VALUE 'SUPER_ADMIN' BEFORE 'ADMIN';

-- CreateTable
CREATE TABLE "tenants" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "cnpj" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "config" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "tenants_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "tenants_slug_key" ON "tenants"("slug");

-- Seed reserved platform tenant (hosts SUPER_ADMIN) and the default tenant for existing data
INSERT INTO "tenants" ("id", "slug", "name", "is_active", "created_at", "updated_at")
VALUES
    ('00000000-0000-0000-0000-000000000000', 'platform', 'Plataforma', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    ('00000000-0000-0000-0000-000000000001', 'moreira-sales', 'Prefeitura de Moreira Sales', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

-- accounts: add tenant_id (nullable -> backfill -> not null)
ALTER TABLE "accounts" ADD COLUMN "tenant_id" UUID;
UPDATE "accounts" SET "tenant_id" = '00000000-0000-0000-0000-000000000001';
ALTER TABLE "accounts" ALTER COLUMN "tenant_id" SET NOT NULL;

-- refresh_tokens
ALTER TABLE "refresh_tokens" ADD COLUMN "tenant_id" UUID;
UPDATE "refresh_tokens" SET "tenant_id" = '00000000-0000-0000-0000-000000000001';
ALTER TABLE "refresh_tokens" ALTER COLUMN "tenant_id" SET NOT NULL;

-- requests
ALTER TABLE "requests" ADD COLUMN "tenant_id" UUID;
UPDATE "requests" SET "tenant_id" = '00000000-0000-0000-0000-000000000001';
ALTER TABLE "requests" ALTER COLUMN "tenant_id" SET NOT NULL;

-- audit_logs
ALTER TABLE "audit_logs" ADD COLUMN "tenant_id" UUID;
UPDATE "audit_logs" SET "tenant_id" = '00000000-0000-0000-0000-000000000001';
ALTER TABLE "audit_logs" ALTER COLUMN "tenant_id" SET NOT NULL;

-- Drop global uniques/indexes replaced by per-tenant ones
DROP INDEX "accounts_email_key";
DROP INDEX "accounts_cpf_key";
DROP INDEX "requests_protocol_key";
DROP INDEX "requests_cpf_idx";
DROP INDEX "requests_status_idx";
DROP INDEX "requests_priority_idx";

-- accounts: per-tenant uniques + index
CREATE INDEX "accounts_tenant_id_idx" ON "accounts"("tenant_id");
CREATE UNIQUE INDEX "accounts_tenant_id_email_key" ON "accounts"("tenant_id", "email");
CREATE UNIQUE INDEX "accounts_tenant_id_cpf_key" ON "accounts"("tenant_id", "cpf");

-- refresh_tokens: index
CREATE INDEX "refresh_tokens_tenant_id_idx" ON "refresh_tokens"("tenant_id");

-- requests: per-tenant unique + indexes
CREATE UNIQUE INDEX "requests_tenant_id_protocol_key" ON "requests"("tenant_id", "protocol");
CREATE INDEX "requests_tenant_id_idx" ON "requests"("tenant_id");
CREATE INDEX "requests_tenant_id_status_idx" ON "requests"("tenant_id", "status");
CREATE INDEX "requests_tenant_id_priority_idx" ON "requests"("tenant_id", "priority");
CREATE INDEX "requests_tenant_id_cpf_idx" ON "requests"("tenant_id", "cpf");

-- audit_logs: indexes
CREATE INDEX "audit_logs_tenant_id_idx" ON "audit_logs"("tenant_id");
CREATE INDEX "audit_logs_tenant_id_entity_idx" ON "audit_logs"("tenant_id", "entity");

-- Foreign keys
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "requests" ADD CONSTRAINT "requests_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
