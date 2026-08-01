import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';

import { AccountsModule } from './modules/accounts/accounts.module';
import { DatabaseModule } from './shared/database/database.module';
import { AuthModule } from './modules/auth/auth.module';
import { AuthGuard } from './modules/auth/auth.guard';
import { RequestsModule } from './modules/requests/requests.module';
import { AuditLogsModule } from './modules/audit-logs/audit-logs.module';
import { TenantsModule } from './modules/tenants/tenants.module';
import { ReportsModule } from './modules/reports/reports.module';
import { AssetsModule } from './modules/assets/assets.module';
import { ServicesModule } from './modules/services/services.module';
import { QueuesModule } from './queues/queues.module';
import { RolesGuard } from './shared/guards/roles.guard';
import { AllExceptionsFilter } from './shared/filters/all-exceptions.filter';
import { LoggingInterceptor } from './shared/interceptors/logging.interceptor';
import { MetricsInterceptor } from './shared/interceptors/metrics.interceptor';
import { ObservabilityModule } from './shared/observability/observability.module';
import { EventsModule } from './shared/events/events.module';
import { GeoModule } from './shared/geo/geo.module';
import { HealthModule } from './shared/health/health.module';
import { StorageModule } from './shared/storage/storage.module';
import { TenantContextMiddleware } from './shared/tenant/tenant-context.middleware';

@Module({
  imports: [
    ObservabilityModule,
    EventsModule,
    HealthModule,
    StorageModule,
    GeoModule,
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }]),
    AccountsModule,
    DatabaseModule,
    AuthModule,
    RequestsModule,
    AuditLogsModule,
    TenantsModule,
    ReportsModule,
    AssetsModule,
    ServicesModule,
    QueuesModule,
  ],
  controllers: [],
  providers: [
    TenantContextMiddleware,
    // Guard order matters: throttle -> authenticate -> authorize.
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useClass: AuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: LoggingInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: MetricsInterceptor,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(TenantContextMiddleware).forRoutes('*');
  }
}
