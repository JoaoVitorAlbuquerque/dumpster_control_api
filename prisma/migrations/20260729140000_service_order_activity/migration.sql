-- Dumpster services collect what the dumpster will be used for (cleaning, tree,
-- construction, ground). Nullable: only dumpster-backed services fill it in.
-- The enum type is "activities" (Activity is @@map'ed in the Prisma schema).
ALTER TABLE "service_orders" ADD COLUMN     "activity" "activities";
