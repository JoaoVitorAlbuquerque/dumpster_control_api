import { Module } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { JwtModule } from '@nestjs/jwt';
import { env } from 'src/shared/config/env';
import { QueuesModule } from 'src/queues/queues.module';

@Module({
  imports: [
    JwtModule.register({
      global: true,
      secret: env.jwtSecret,
      signOptions: { expiresIn: env.jwtAccessExpiresIn as any },
    }),
    QueuesModule,
  ],
  controllers: [AuthController],
  providers: [AuthService],
})
export class AuthModule {}
