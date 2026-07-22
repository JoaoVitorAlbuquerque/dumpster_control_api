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

  get isProduction(): boolean {
    return this.nodeEnv === 'production';
  }

  get corsOrigins(): string[] {
    const raw = this.corsOriginsRaw ?? this.frontUrl;

    return raw
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);
  }
}

export const env: Env = plainToInstance(Env, {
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
  frontUrl: process.env.FRONT_URL,
  corsOriginsRaw: process.env.CORS_ORIGINS,
  nodeEnv: process.env.NODE_ENV,
  port: process.env.PORT,
  redisHost: process.env.REDIS_HOST,
  redisPort: process.env.REDIS_PORT,
  redisPassword: process.env.REDIS_PASSWORD,
}, { exposeUnsetFields: false });

const errors = validateSync(env, { skipMissingProperties: false });

if (errors.length > 0) {
  throw new Error(JSON.stringify(errors, null, 2));
}
