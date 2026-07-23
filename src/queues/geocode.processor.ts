import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { endOfYear, startOfYear } from 'date-fns';
import { PrismaService } from 'src/shared/database/prisma.service';
import { RequestsRepository } from 'src/shared/database/repositories/requests.repositories';
import { CityGeoService } from 'src/shared/geo/city-geo.service';
import { MapboxService } from 'src/shared/mapbox/mapbox.service';
import { MetricsService } from 'src/shared/observability/metrics.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { MailQueue } from './mail.queue';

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

  async process(
    job: Job<{ requestId: string; address: string; tenantId: string }>,
  ) {
    const { tenantId } = job.data;

    // Jobs carry their tenant explicitly; run the work inside that tenant's
    // context so repository writes are correctly scoped.
    return this.tenantContext.run({ tenantId }, () => this.handle(job));
  }

  private async handle(
    job: Job<{ requestId: string; address: string; tenantId: string }>,
  ) {
    const { requestId, address, tenantId } = job.data;

    try {
      const geo = await this.mapbox.geocode(address);
      const polygons = await this.resolveTenantPolygons(tenantId);
      const insideCity = this.cityGeo.isInsideCity(geo.lng, geo.lat, polygons);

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

      console.log('Geocode processed for request:', requestId);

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

  /** Loads the tenant's city boundary from its config, falling back to the default. */
  private async resolveTenantPolygons(
    tenantId: string,
  ): Promise<any[] | undefined> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { config: true },
    });

    const cityGeoJson = (tenant?.config as any)?.cityGeoJson;

    return cityGeoJson
      ? CityGeoService.extractPolygons(cityGeoJson)
      : undefined;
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
      // await this.resend.emails.send({
      //   from: 'sistema@suaprefeitura.gov.br',
      //   to: 'admin_fiscalizacao@suaprefeitura.gov.br',
      //   subject: '⚠️ ALERTA: Abuso de Solicitação de Caçamba',
      //   html: `<ul>${alertReasons.map((r) => `<li>${r}</li>`).join('')}</ul>`,
      // });
      await this.mailQueue.sendAlertAbuseRequestEmail({
        alertReasons,
      });
    }
  } // Será removido quando o módulo de alerta for implementado
}
