import 'dotenv/config';

import { plainToInstance } from 'class-transformer';
import {
  IsNotEmpty,
  IsOptional,
  IsString,
  NotEquals,
  validateSync,
} from 'class-validator';

class Env {
  @IsString()
  @IsNotEmpty()
  dbURL: string;

  @IsString()
  @IsNotEmpty()
  @NotEquals('unsecure_jwt_secret')
  jwtSecret: string;

  @IsString()
  @IsNotEmpty()
  jwtRefreshSecret: string;

  @IsString()
  @IsNotEmpty()
  jwtResetSecret: string;

  @IsString()
  @IsOptional()
  jwtAccessExpiresIn: string = '15m';

  @IsString()
  @IsOptional()
  jwtRefreshExpiresIn: string = '7d';

  @IsString()
  @IsOptional()
  jwtResetExpiresIn: string = '15m';

  @IsString()
  @IsNotEmpty()
  resend: string;

  @IsString()
  @IsNotEmpty()
  mapboxToken: string;

  @IsString()
  @IsOptional()
  emailFrom: string = 'onboarding@resend.dev';

  @IsString()
  @IsOptional()
  emailTo?: string;

  /**
   * Logo used in transactional emails when the tenant has none of its own.
   * Per-tenant branding wins — see EmailBrandingService.
   */
  @IsString()
  @IsOptional()
  logoUrl?: string;

  @IsString()
  @IsOptional()
  frontUrl: string = 'http://localhost:5173';

  // Comma-separated CORS allowlist. Falls back to frontUrl when unset.
  @IsString()
  @IsOptional()
  corsOriginsRaw?: string;

  @IsString()
  @IsOptional()
  nodeEnv: string = 'development';

  @IsString()
  @IsOptional()
  port: string = '3000';

  // Redis
  @IsString()
  @IsNotEmpty()
  redisHost: string;

  @IsString()
  @IsNotEmpty()
  redisPort: string;

  @IsString()
  @IsNotEmpty()
  redisPassword: string;

  // S3 / object storage (optional so the app boots without it; StorageService
  // throws a clear error only when used unconfigured).
  @IsString()
  @IsOptional()
  s3Bucket?: string;

  @IsString()
  @IsOptional()
  s3Region: string = 'us-east-1';

  @IsString()
  @IsOptional()
  s3Endpoint?: string;

  @IsString()
  @IsOptional()
  s3AccessKeyId?: string;

  @IsString()
  @IsOptional()
  s3SecretAccessKey?: string;

  @IsString()
  @IsOptional()
  s3ForcePathStyleRaw?: string;

  @IsString()
  @IsOptional()
  s3PresignExpiresIn: string = '900';

  // Dedicated bucket for non-confidential assets served through the CDN (service
  // cover images). It is still private: only CloudFront reads it, via OAC.
  @IsString()
  @IsOptional()
  s3PublicBucket?: string;

  // CloudFront domain in front of the bucket above (e.g. d111.cloudfront.net or a
  // custom domain). Without it, those URLs fall back to short-lived pre-signed links.
  @IsString()
  @IsOptional()
  cdnDomainName?: string;

  // Domain-event fan-out. When an external bus is named (EventBridge in Phase 7),
  // the ExternalEventPublisher forwards domain events to it; otherwise events stay
  // in-process (EventEmitter only). Kept optional so the app boots without it.
  @IsString()
  @IsOptional()
  eventBusName?: string;

  get isProduction(): boolean {
    return this.nodeEnv === 'production';
  }

  get isStorageConfigured(): boolean {
    return !!this.s3Bucket;
  }

  get isExternalEventBusConfigured(): boolean {
    return !!this.eventBusName;
  }

  get isPublicStorageConfigured(): boolean {
    return !!this.s3PublicBucket;
  }

  get isCdnConfigured(): boolean {
    return !!this.cdnDomainName;
  }

  get s3ForcePathStyle(): boolean {
    return this.s3ForcePathStyleRaw === 'true';
  }

  get s3PresignExpiresSeconds(): number {
    const parsed = Number(this.s3PresignExpiresIn);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 900;
  }

  get corsOrigins(): string[] {
    const raw = this.corsOriginsRaw ?? this.frontUrl;

    return raw
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);
  }
}

export const env: Env = plainToInstance(
  Env,
  {
    dbURL: process.env.DATABASE_URL,
    jwtSecret: process.env.JWT_SECRET,
    jwtRefreshSecret: process.env.JWT_REFRESH_SECRET,
    jwtResetSecret: process.env.JWT_RESET_SECRET,
    jwtAccessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN,
    jwtRefreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN,
    jwtResetExpiresIn: process.env.JWT_RESET_EXPIRES_IN,
    resend: process.env.RESEND_API_KEY,
    mapboxToken: process.env.MAPBOX_TOKEN,
    emailFrom: process.env.EMAIL_FROM,
    emailTo: process.env.EMAIL_TO,
    logoUrl: process.env.LOGO_URL,
    frontUrl: process.env.FRONT_URL,
    corsOriginsRaw: process.env.CORS_ORIGINS,
    nodeEnv: process.env.NODE_ENV,
    port: process.env.PORT,
    redisHost: process.env.REDIS_HOST,
    redisPort: process.env.REDIS_PORT,
    redisPassword: process.env.REDIS_PASSWORD,
    s3Bucket: process.env.S3_BUCKET,
    s3Region: process.env.S3_REGION,
    s3Endpoint: process.env.S3_ENDPOINT,
    s3AccessKeyId: process.env.S3_ACCESS_KEY_ID,
    s3SecretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
    s3ForcePathStyleRaw: process.env.S3_FORCE_PATH_STYLE,
    s3PresignExpiresIn: process.env.S3_PRESIGN_EXPIRES,
    eventBusName: process.env.EVENT_BUS_NAME,
    s3PublicBucket: process.env.S3_PUBLIC_BUCKET,
    cdnDomainName: process.env.CDN_DOMAIN_NAME,
  },
  { exposeUnsetFields: false },
);

// `target`/`value` are hidden on purpose: the default error dumps the whole config
// (JWT secrets, API keys, Redis password) into the deploy logs.
const errors = validateSync(env, {
  skipMissingProperties: false,
  validationError: { target: false, value: false },
});

if (errors.length > 0) {
  const details = errors
    .map(
      (e) => `${e.property}: ${Object.values(e.constraints ?? {}).join('; ')}`,
    )
    .join('\n');

  throw new Error(`Invalid environment configuration:\n${details}`);
}
