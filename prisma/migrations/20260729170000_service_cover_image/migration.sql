-- Optional cover image for a service, shown in the citizen portal. The object lives
-- under the bucket's "public/" prefix (the only prefix CloudFront can reach) and is
-- served through the CDN, so no pre-signed URL is involved.
ALTER TABLE "services" ADD COLUMN     "image_key" TEXT,
ADD COLUMN     "image_content_type" TEXT;
