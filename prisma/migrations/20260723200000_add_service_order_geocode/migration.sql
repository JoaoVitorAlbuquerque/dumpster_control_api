-- Geocoding for service orders: the requester types a free-form address and the
-- geocode worker fills in the normalized address, coordinates and city validation
-- (mirrors the Request flow). Nullable/additive: existing rows stay untouched.
ALTER TABLE "service_orders" ADD COLUMN     "address_formatted" TEXT,
ADD COLUMN     "geocode_error" TEXT,
ADD COLUMN     "geocode_provider" TEXT,
ADD COLUMN     "geocode_relevance" DOUBLE PRECISION,
ADD COLUMN     "geocode_status" "GeocodeStatus",
ADD COLUMN     "geocoded_at" TIMESTAMP(3),
ADD COLUMN     "inside_city" BOOLEAN;
