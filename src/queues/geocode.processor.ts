import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { endOfYear, startOfYear } from 'date-fns';
import { PrismaService } from 'src/shared/database/prisma.service';
import { RequestsRepository } from 'src/shared/database/repositories/requests.repositories';
import { CityGeoService } from 'src/shared/geo/city-geo.service';
import { MapboxService } from 'src/shared/mapbox/mapbox.service';
import { MetricsService } from 'src/shared/observability/metrics.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { GEOCODE_SERVICE_ORDER_JOB, GeocodeJobData } from './geocode.queue';
import { MailQueue } from './mail.queue';

/** Legacy request jobs carried `requestId`; new ones carry `targetId`. */
type GeocodeJob = Job<GeocodeJobData & { requestId?: string }>;

@Processor('geocode')
export class GeocodeProcessor extends WorkerHost {
  constructor(
    private readonly requestsRepo: RequestsRepository,
    private readonly mapbox: MapboxService,
    private readonly cityGeo: CityGeoService,
    private mailQueue: MailQueue,
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly metrics: MetricsService,
  ) {
    super();
  }

  @OnWorkerEvent('completed')
  onCompleted() {
    this.metrics.recordQueueJob('geocode', 'completed');
  }

  @OnWorkerEvent('failed')
  onFailed() {
    this.metrics.recordQueueJob('geocode', 'failed');
  }

  async process(job: GeocodeJob) {
    const { tenantId } = job.data;

    // Jobs carry their tenant explicitly; run the work inside that tenant's
    // context so repository writes are correctly scoped.
    return this.tenantContext.run({ tenantId }, () =>
      job.name === GEOCODE_SERVICE_ORDER_JOB
        ? this.handleServiceOrder(job)
        : this.handleRequest(job),
    );
  }

  /**
   * Resolves the address through Mapbox and validates it against the tenant's city
   * boundary. Shared by both job types.
   *
   * `insideCity` comes back `null` when the tenant has no boundary configured — the
   * check simply was not performed, which is different from "outside the city".
   */
  private async resolveLocation(address: string, tenantId: string) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { config: true },
    });

    const config = (tenant?.config ?? {}) as Record<string, any>;
    // Cached per tenant: this runs once per geocoded address.
    const polygons = await this.cityGeo.getTenantPolygons(tenantId);
    const geo = await this.mapbox.geocode(address, {
      city: config.cityName,
      state: config.state,
      proximity: CityGeoService.centerOf(polygons),
      isInsideCity: (lng, lat) => this.cityGeo.isInsideCity(lng, lat, polygons),
    });

    return {
      geo,
      insideCity: this.cityGeo.isInsideCity(geo.lng, geo.lat, polygons),
    };
  }

  private async handleRequest(job: GeocodeJob) {
    const { address, tenantId } = job.data;
    const requestId = job.data.targetId ?? job.data.requestId!;

    try {
      const { geo, insideCity } = await this.resolveLocation(address, tenantId);

      const updatedRequest = await this.requestsRepo.update({
        where: { id: requestId },
        data: {
          latitude: geo.lat,
          longitude: geo.lng,
          addressFormatted: geo.formatted,
          geocodeStatus: 'DONE',
          geocodeProvider: 'MAPBOX',
          geocodeRelevance: geo.relevance ?? undefined,
          geocodedAt: new Date(),
          geocodeError: null,
          insideCity,
        },
      });

      if (updatedRequest.addressFormatted) {
        this.checkAbuseAndAlert(
          updatedRequest.cpf,
          updatedRequest.addressFormatted,
        ).catch((err) => {
          console.error(
            `Falha no envio do alerta de abuso (Request ${requestId}):`,
            err,
          );
        });
      }

      return { ok: true };
    } catch (e: any) {
      await this.requestsRepo.update({
        where: { id: requestId },
        data: {
          geocodeStatus: 'FAILED',
          geocodeError: e?.message ?? 'Geocode failed',
        },
      });
      throw e;
    }
  }

  private async handleServiceOrder(job: GeocodeJob) {
    const { targetId, address, tenantId } = job.data;

    try {
      const { geo, insideCity } = await this.resolveLocation(address, tenantId);

      await this.prisma.client.serviceOrder.update({
        where: { id: targetId },
        data: {
          latitude: geo.lat,
          longitude: geo.lng,
          addressFormatted: geo.formatted,
          geocodeStatus: 'DONE',
          geocodeProvider: 'MAPBOX',
          geocodeRelevance: geo.relevance ?? undefined,
          geocodedAt: new Date(),
          geocodeError: null,
          insideCity,
        },
      });

      return { ok: true };
    } catch (e: any) {
      await this.prisma.client.serviceOrder.update({
        where: { id: targetId },
        data: {
          geocodeStatus: 'FAILED',
          geocodeError: e?.message ?? 'Geocode failed',
        },
      });
      throw e;
    }
  }

  private async checkAbuseAndAlert(cpf: string, addressFormatted: string) {
    const start = startOfYear(new Date());
    const end = endOfYear(new Date());

    const [cpfCount, addressCount] = await Promise.all([
      this.requestsRepo.count({
        where: {
          cpf,
          orderDate: { gte: start, lte: end },
          status: { notIn: ['CANCELLED'] },
        },
      }),
      this.requestsRepo.count({
        where: {
          addressFormatted,
          orderDate: { gte: start, lte: end },
          status: { notIn: ['CANCELLED'] },
        },
      }),
    ]);

    const alertReasons = [];
    if (cpfCount >= 6)
      alertReasons.push(
        `O CPF <b>${cpf}</b> atingiu ${cpfCount} solicitações neste ano (limite: 6).`,
      );
    if (addressCount >= 4)
      alertReasons.push(
        `O endereço <b>${addressFormatted}</b> recebeu ${addressCount} caçambas neste ano (limite: 4).`,
      );

    if (alertReasons.length > 0) {
      await this.mailQueue.sendAlertAbuseRequestEmail({
        alertReasons,
      });
    }
  } // Será removido quando o módulo de alerta for implementado
}
