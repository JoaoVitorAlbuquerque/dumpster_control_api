ALTER TABLE "accounts"
ADD COLUMN "password_initialized_at" TIMESTAMP(3);

UPDATE "accounts"
SET "password_initialized_at" = "created_at";
