-- CreateEnum
CREATE TYPE "MaintenanceType" AS ENUM ('PREVENTIVE', 'CORRECTIVE', 'INSPECTION');

-- CreateEnum
CREATE TYPE "MaintenanceStatus" AS ENUM ('SCHEDULED', 'IN_PROGRESS', 'DONE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ExpenseCategory" AS ENUM ('LICENSING', 'INSURANCE', 'FINE', 'TIRES', 'TAX', 'DEPRECIATION', 'OTHER');

-- CreateEnum
CREATE TYPE "MeterKind" AS ENUM ('ODOMETER', 'HOUR_METER');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AssetEventType" ADD VALUE 'MAINTENANCE_STARTED';
ALTER TYPE "AssetEventType" ADD VALUE 'MAINTENANCE_FINISHED';
ALTER TYPE "AssetEventType" ADD VALUE 'FUELED';

-- CreateTable
CREATE TABLE "maintenance_plans" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "asset_id" UUID,
    "category_id" UUID,
    "type" "MaintenanceType" NOT NULL DEFAULT 'PREVENTIVE',
    "every_km" INTEGER,
    "every_hours" INTEGER,
    "every_days" INTEGER,
    "estimated_cost" DECIMAL(12,2),
    "description" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "maintenance_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "asset_maintenances" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "plan_id" UUID,
    "service_order_id" UUID,
    "type" "MaintenanceType" NOT NULL,
    "status" "MaintenanceStatus" NOT NULL DEFAULT 'SCHEDULED',
    "title" TEXT NOT NULL,
    "description" TEXT,
    "scheduled_for" TIMESTAMP(3),
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "downtime_hours" DECIMAL(10,2),
    "meter_reading" INTEGER,
    "meter_kind" "MeterKind",
    "parts_cost" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "labor_cost" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "supplier" TEXT,
    "invoice_number" TEXT,
    "cancel_reason" TEXT,
    "opened_by_id" UUID,
    "closed_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "asset_maintenances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "asset_fuelings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "filled_at" TIMESTAMP(3) NOT NULL,
    "liters" DECIMAL(10,3) NOT NULL,
    "price_per_liter" DECIMAL(10,3) NOT NULL,
    "total_cost" DECIMAL(12,2) NOT NULL,
    "fuel_type" TEXT,
    "meter_reading" INTEGER NOT NULL,
    "meter_kind" "MeterKind" NOT NULL,
    "full_tank" BOOLEAN NOT NULL DEFAULT true,
    "supplier" TEXT,
    "driver_id" UUID,
    "note" TEXT,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "asset_fuelings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "asset_expenses" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "category" "ExpenseCategory" NOT NULL,
    "description" TEXT,
    "amount" DECIMAL(12,2) NOT NULL,
    "incurred_at" TIMESTAMP(3) NOT NULL,
    "due_date" TIMESTAMP(3),
    "supplier" TEXT,
    "document_number" TEXT,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "asset_expenses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "maintenance_plans_tenant_id_idx" ON "maintenance_plans"("tenant_id");

-- CreateIndex
CREATE INDEX "maintenance_plans_tenant_id_asset_id_idx" ON "maintenance_plans"("tenant_id", "asset_id");

-- CreateIndex
CREATE INDEX "asset_maintenances_tenant_id_asset_id_idx" ON "asset_maintenances"("tenant_id", "asset_id");

-- CreateIndex
CREATE INDEX "asset_maintenances_tenant_id_status_idx" ON "asset_maintenances"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "asset_maintenances_tenant_id_scheduled_for_idx" ON "asset_maintenances"("tenant_id", "scheduled_for");

-- CreateIndex
CREATE INDEX "asset_fuelings_tenant_id_asset_id_filled_at_idx" ON "asset_fuelings"("tenant_id", "asset_id", "filled_at");

-- CreateIndex
CREATE INDEX "asset_expenses_tenant_id_asset_id_incurred_at_idx" ON "asset_expenses"("tenant_id", "asset_id", "incurred_at");

-- AddForeignKey
ALTER TABLE "maintenance_plans" ADD CONSTRAINT "maintenance_plans_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_plans" ADD CONSTRAINT "maintenance_plans_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_plans" ADD CONSTRAINT "maintenance_plans_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "asset_categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_maintenances" ADD CONSTRAINT "asset_maintenances_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_maintenances" ADD CONSTRAINT "asset_maintenances_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_maintenances" ADD CONSTRAINT "asset_maintenances_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "maintenance_plans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_fuelings" ADD CONSTRAINT "asset_fuelings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_fuelings" ADD CONSTRAINT "asset_fuelings_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_expenses" ADD CONSTRAINT "asset_expenses_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_expenses" ADD CONSTRAINT "asset_expenses_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

