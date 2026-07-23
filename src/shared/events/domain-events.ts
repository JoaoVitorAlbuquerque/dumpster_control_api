/**
 * Domain event catalog. Events are published through {@link DomainEventBus}, consumed
 * in-process by `@OnEvent` listeners today, and forwarded to an external bus
 * (EventBridge/SQS) once configured — see {@link ExternalEventPublisher}. Names use a
 * dotted namespace so wildcard listeners (`**`) and EventBridge detail-type routing
 * both work.
 */
export const DomainEventName = {
  RequestCreated: 'request.created',
  ServiceOrderCreated: 'service_order.created',
  ServiceOrderAssigned: 'service_order.assigned',
  ServiceOrderTransitioned: 'service_order.transitioned',
  ServiceOrderCompleted: 'service_order.completed',
  ServiceOrderRated: 'service_order.rated',
} as const;

export type DomainEventName =
  (typeof DomainEventName)[keyof typeof DomainEventName];

/** Envelope wrapping every domain event with tenant/trace metadata. */
export interface DomainEventEnvelope<T = Record<string, unknown>> {
  name: DomainEventName;
  /** Tenant that owns the event (undefined only for platform-level events). */
  tenantId?: string;
  /** Request trace id, carried from the originating HTTP request. */
  correlationId?: string;
  occurredAt: string;
  payload: T;
}

// ---- Payload contracts (kept small and serializable for the external bus) ----

export interface RequestCreatedPayload {
  requestId: string;
  protocol: string;
  public: boolean;
}

export interface ServiceOrderCreatedPayload {
  serviceOrderId: string;
  protocol: string;
  serviceId: string;
  public: boolean;
}

export interface ServiceOrderAssignedPayload {
  serviceOrderId: string;
  assignedToId: string;
}

export interface ServiceOrderTransitionedPayload {
  serviceOrderId: string;
  fromStateId: string;
  toStateId: string;
}

export interface ServiceOrderCompletedPayload {
  serviceOrderId: string;
  stateId: string;
}

export interface ServiceOrderRatedPayload {
  serviceOrderId: string;
  rating: number;
}
