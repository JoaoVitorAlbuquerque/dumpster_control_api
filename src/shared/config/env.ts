import { plainToInstance } from 'class-transformer';
import { IsNotEmpty, IsString, NotEquals, validateSync } from 'class-validator';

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
  resend: string;

  @IsString()
  @IsNotEmpty()
  mapboxToken: string;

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
}

export const env: Env = plainToInstance(Env, {
  dbURL: process.env.DATABASE_URL,
  jwtSecret: process.env.JWT_SECRET,
  resend: process.env.RESEND_API_KEY,
  mapboxToken: process.env.MAPBOX_TOKEN,
  redisHost: process.env.REDIS_HOST,
  redisPort: process.env.REDIS_PORT,
  redisPassword: process.env.REDIS_PASSWORD,
});

const errors = validateSync(env);

if (errors.length > 0) {
  throw new Error(JSON.stringify(errors, null, 2));
}
