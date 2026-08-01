import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';

import { env } from 'src/shared/config/env';

/**
 * Thin wrapper over S3 (or any S3-compatible endpoint). Object storage is optional at
 * boot: when unconfigured the service throws a clear error only when actually used,
 * so the rest of the app runs without S3 credentials during development.
 */
@Injectable()
export class StorageService {
  private readonly client: S3Client | null;

  constructor() {
    // The two buckets are configured independently, so the client is built when
    // either one is present.
    if (!env.isStorageConfigured && !env.isPublicStorageConfigured) {
      this.client = null;
      return;
    }

    this.client = new S3Client({
      region: env.s3Region,
      forcePathStyle: env.s3ForcePathStyle,
      ...(env.s3Endpoint ? { endpoint: env.s3Endpoint } : {}),
      ...(env.s3AccessKeyId && env.s3SecretAccessKey
        ? {
            credentials: {
              accessKeyId: env.s3AccessKeyId,
              secretAccessKey: env.s3SecretAccessKey,
            },
          }
        : {}),
    });
  }

  get isConfigured(): boolean {
    return this.client !== null;
  }

  async putObject(
    key: string,
    body: Buffer,
    contentType: string,
  ): Promise<void> {
    const client = this.ensureConfigured();

    await client.send(
      new PutObjectCommand({
        Bucket: env.s3Bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  /** Pre-signed PUT URL for direct browser-to-S3 upload. */
  async getUploadUrl(key: string, contentType: string): Promise<string> {
    const client = this.ensureConfigured();

    const command = new PutObjectCommand({
      Bucket: env.s3Bucket,
      Key: key,
      ContentType: contentType,
    });

    return getSignedUrl(client, command, {
      expiresIn: env.s3PresignExpiresSeconds,
    });
  }

  /**
   * Reads an object into memory. Used when the API has to inspect a file the browser
   * uploaded straight to S3 (e.g. validating a city-boundary GeoJSON).
   *
   * The size cap is not optional: the caller knows the key but not what was actually
   * uploaded, and buffering an arbitrarily large object would take the process down.
   */
  async getObjectBuffer(
    key: string,
    maxBytes = 10 * 1024 * 1024,
  ): Promise<Buffer> {
    const client = this.ensureConfigured();

    const response = await client.send(
      new GetObjectCommand({ Bucket: env.s3Bucket, Key: key }),
    );

    // ContentLength lets us bail before transferring anything.
    if (response.ContentLength && response.ContentLength > maxBytes) {
      throw new BadRequestException(
        `File is too large (limit: ${Math.floor(maxBytes / 1024)} KB).`,
      );
    }

    const chunks: Buffer[] = [];
    let size = 0;

    for await (const chunk of response.Body as AsyncIterable<Uint8Array>) {
      size += chunk.length;

      // A missing/lying ContentLength must not get past the cap either.
      if (size > maxBytes) {
        throw new BadRequestException(
          `File is too large (limit: ${Math.floor(maxBytes / 1024)} KB).`,
        );
      }

      chunks.push(Buffer.from(chunk));
    }

    return Buffer.concat(chunks);
  }

  /** Pre-signed GET URL, valid for env.s3PresignExpiresSeconds. */
  async getDownloadUrl(key: string, filename?: string): Promise<string> {
    const client = this.ensureConfigured();

    const command = new GetObjectCommand({
      Bucket: env.s3Bucket,
      Key: key,
      ...(filename
        ? { ResponseContentDisposition: `attachment; filename="${filename}"` }
        : {}),
    });

    return getSignedUrl(client, command, {
      expiresIn: env.s3PresignExpiresSeconds,
    });
  }

  async deleteObject(key: string): Promise<void> {
    const client = this.ensureConfigured();

    await client.send(
      new DeleteObjectCommand({ Bucket: env.s3Bucket, Key: key }),
    );
  }

  // ---- Public assets (CDN-backed) ----
  //
  // A separate bucket holds non-confidential files (service cover images). It is
  // just as private as the main one — only CloudFront can read it, through OAC —
  // but the objects are served by the CDN, so reads need no pre-signed URL and
  // cost no S3 egress.

  get isPublicStorageConfigured(): boolean {
    return this.client !== null && env.isPublicStorageConfigured;
  }

  /** Pre-signed PUT for uploading a public asset straight from the browser. */
  async getPublicUploadUrl(key: string, contentType: string): Promise<string> {
    const client = this.ensureConfigured();

    const command = new PutObjectCommand({
      Bucket: this.ensurePublicBucket(),
      Key: key,
      ContentType: contentType,
    });

    return getSignedUrl(client, command, {
      expiresIn: env.s3PresignExpiresSeconds,
    });
  }

  /**
   * Stable, cacheable URL for a public asset. Falls back to a pre-signed GET when
   * no CDN is configured (local development), so the flow works either way.
   */
  async getPublicFileUrl(key: string): Promise<string> {
    if (env.isCdnConfigured) {
      return `https://${env.cdnDomainName}/${key}`;
    }

    const client = this.ensureConfigured();

    return getSignedUrl(
      client,
      new GetObjectCommand({ Bucket: this.ensurePublicBucket(), Key: key }),
      { expiresIn: env.s3PresignExpiresSeconds },
    );
  }

  async deletePublicObject(key: string): Promise<void> {
    const client = this.ensureConfigured();

    await client.send(
      new DeleteObjectCommand({
        Bucket: this.ensurePublicBucket(),
        Key: key,
      }),
    );
  }

  private ensurePublicBucket(): string {
    if (!env.s3PublicBucket) {
      throw new InternalServerErrorException(
        'Public asset storage is not configured. Set S3_PUBLIC_BUCKET (and CDN_DOMAIN_NAME).',
      );
    }

    return env.s3PublicBucket;
  }

  private ensureConfigured(): S3Client {
    if (!this.client) {
      throw new InternalServerErrorException(
        'Object storage (S3) is not configured. Set S3_BUCKET and related env vars.',
      );
    }

    return this.client;
  }
}
