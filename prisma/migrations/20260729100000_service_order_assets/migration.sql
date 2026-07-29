-- Assets on service orders.
--
-- 1) A service declares which AssetCategory it consumes (the category already
--    carries `kind`, so this also constrains the asset type) and whether an asset
--    is mandatory before execution.
-- 2) A service order points at the asset serving it.
-- 3) `services.category` (a free-text UI label) is RENAMED to `group_name` to end
--    the collision with the asset category. Renamed, not dropped+added, so the
--    existing labels are preserved.

-- AlterEnum
ALTER TYPE "AssetEventType" ADD VALUE 'ASSIGNED';
ALTER TYPE "AssetEventType" ADD VALUE 'RELEASED';

-- AlterEnum
ALTER TYPE "ServiceOrderEventType" ADD VALUE 'ASSET_ASSIGNED';
ALTER TYPE "ServiceOrderEventType" ADD VALUE 'ASSET_RELEASED';

-- AlterTable
ALTER TABLE "service_orders" ADD COLUMN     "asset_id" UUID;

-- AlterTable: preserve existing labels instead of dropping the column.
ALTER TABLE "services" RENAME COLUMN "category" TO "group_name";
ALTER TABLE "services" ADD COLUMN     "asset_category_id" UUID,
ADD COLUMN     "requires_asset" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "service_orders_tenant_id_asset_id_idx" ON "service_orders"("tenant_id", "asset_id");

-- AddForeignKey
ALTER TABLE "services" ADD CONSTRAINT "services_asset_category_id_fkey" FOREIGN KEY ("asset_category_id") REFERENCES "asset_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;
