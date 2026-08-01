import { Global, Module } from '@nestjs/common';

import { CityGeoService } from './city-geo.service';

/**
 * Global on purpose: `CityGeoService` caches the parsed boundary per tenant, and a
 * second instance would keep serving a stale polygon after the boundary is changed.
 * One instance, one cache.
 */
@Global()
@Module({
  providers: [CityGeoService],
  exports: [CityGeoService],
})
export class GeoModule {}
