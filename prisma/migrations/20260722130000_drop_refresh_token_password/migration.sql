-- The refresh_tokens.password column was erroneous (a refresh token must not store a
-- password). The table has no rows, so dropping it is safe.
ALTER TABLE "refresh_tokens" DROP COLUMN "password";
