import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Injectable, InternalServerErrorException } from '@nestjs/common';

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
    if (!env.isStorageConfigured) {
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

  private ensureConfigured(): S3Client {
    if (!this.client) {
      throw new InternalServerErrorException(
        'Object storage (S3) is not configured. Set S3_BUCKET and related env vars.',
      );
    }

    return this.client;
  }
}
