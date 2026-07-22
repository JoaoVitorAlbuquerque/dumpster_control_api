import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';

import { AccountsModule } from './modules/accounts/accounts.module';
import { DatabaseModule } from './shared/database/database.module';
import { AuthModule } from './modules/auth/auth.module';
import { AuthGuard } from './modules/auth/auth.guard';
import { RequestsModule } from './modules/requests/requests.module';
import { AuditLogsModule } from './modules/audit-logs/audit-logs.module';
import { TenantsModule } from './modules/tenants/tenants.module';
import { QueuesModule } from './queues/queues.module';
import { RolesGuard } from './shared/guards/roles.guard';
import { TenantContextMiddleware } from './shared/tenant/tenant-context.middleware';

@Module({
  imports: [
    AccountsModule,
    DatabaseModule,
    AuthModule,
    RequestsModule,
    AuditLogsModule,
    TenantsModule,
    QueuesModule,
  ],
  controllers: [],
  providers: [
    TenantContextMiddleware,
    // AuthGuard must run before RolesGuard so that request.role is populated.
    {
      provide: APP_GUARD,
      useClass: AuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(TenantContextMiddleware).forRoutes('*');
  }
}
