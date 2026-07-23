import { Injectable } from '@nestjs/common';
import {
  Counter,
  Histogram,
  Registry,
  collectDefaultMetrics,
} from 'prom-client';

/**
 * Prometheus metrics registry. Exposes HTTP latency/throughput, domain-event counts
 * and queue-job outcomes, scraped at `GET /metrics`. Labels are deliberately
 * low-cardinality (route templates, event names — never ids/tenantIds) to keep the
 * time-series count bounded.
 */
@Injectable()
export class MetricsService {
  readonly registry = new Registry();

  private readonly httpDuration: Histogram<string>;
  private readonly domainEvents: Counter<string>;
  private readonly queueJobs: Counter<string>;

  constructor() {
    this.registry.setDefaultLabels({ service: 'municipal-api' });
    collectDefaultMetrics({ register: this.registry });

    this.httpDuration = new Histogram({
      name: 'http_request_duration_seconds',
      help: 'HTTP request latency in seconds',
      labelNames: ['method', 'route', 'status'],
      buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [this.registry],
    });

    this.domainEvents = new Counter({
      name: 'domain_events_total',
      help: 'Domain events published, by event name',
      labelNames: ['event'],
      registers: [this.registry],
    });

    this.queueJobs = new Counter({
      name: 'queue_jobs_total',
      help: 'Queue jobs processed, by queue and outcome',
      labelNames: ['queue', 'status'],
      registers: [this.registry],
    });
  }

  recordHttp(
    method: string,
    route: string,
    status: number,
    durationSeconds: number,
  ): void {
    this.httpDuration
      .labels(method, route, String(status))
      .observe(durationSeconds);
  }

  recordDomainEvent(event: string): void {
    this.domainEvents.labels(event).inc();
  }

  recordQueueJob(queue: string, status: 'completed' | 'failed'): void {
    this.queueJobs.labels(queue, status).inc();
  }

  get contentType(): string {
    return this.registry.contentType;
  }

  metrics(): Promise<string> {
    return this.registry.metrics();
  }
}
