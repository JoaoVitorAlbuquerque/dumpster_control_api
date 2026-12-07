# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Multi-tenant SaaS API for municipal asset/service management (NestJS 10 + Prisma 5 +
PostgreSQL + BullMQ/Redis). One deployment serves many prefeituras (municipalities); each
is a `Tenant` row and data must never cross tenants.

This directory (`api/`) is the git repository. It sits inside a monorepo-style folder
that also holds `../frontend/` and `../infra/` (AWS CDK), with CI workflows at
`../.github/` — those live **outside** the git repo, so changes there are not versioned
by this repo.

## Commands

```bash
yarn start:dev                 # watch mode
yarn build                     # nest build (excludes *.spec.ts via tsconfig.build.json)
yarn lint                      # eslint --fix
yarn test                      # jest (all suites)
yarn test path/to/file.spec.ts # single file
yarn test -t "partial name"    # single test by name
yarn test:e2e                  # test/*.e2e-spec.ts (separate jest config; unit specs live beside source in src/)
```

Prisma:

```bash
npx prisma migrate status
npx prisma migrate deploy      # apply pending migrations
npx prisma generate            # after any schema change
```

Local infra runs as containers: PostgreSQL `dumpsters` @ 5432, Redis @ 6379.
`docker compose up --build` brings up postgres + redis + api (migrations run as a
one-shot service first).

### Gotchas

- **`prisma generate` fails with `EPERM` while `yarn start:dev` is running** — the dev
  server holds the query-engine DLL. Stop it first (ask the user before killing their
  process).
- **Tests hit the real database** from `.env`. They create a throwaway `Tenant` in
  `beforeAll` and delete it in `afterAll` (cascade cleans up). Postgres and Redis must be
  up.
- After changing the schema, run `generate` before `build` or TS will error on the stale
  client types.
- **`generated/prisma/` is a stale leftover, not the client in use.** The generator's
  `output` is commented out, so the client lives in `node_modules/@prisma/client`; nothing
  imports `generated/`. Don't edit it or import from it.
- **`tsconfig.build.json` must keep `"include": ["src/**/*"]`.** Any `.ts` at the repo root
  (e.g. `prisma.config.ts`) otherwise becomes part of the build, TS infers the project root
  as `rootDir`, and the entrypoint moves to `dist/src/main.js` — `node dist/main` (the
  Docker `CMD`, `start:prod`) then dies with `Cannot find module '/app/dist/main'`.
- `README.md` is the untouched Nest starter boilerplate — this file and `docs/` are the real
  documentation (`docs/adr/` holds architecture decisions, e.g. the AWS CDK choice).

### Writing migrations

`prisma migrate dev` is interactive and fails here. Generate the SQL, then hand-write the
migration file:

```bash
npx prisma migrate diff --from-url "$DATABASE_URL" \
  --to-schema-datamodel prisma/schema.prisma --script
```

Review the output before saving it to `prisma/migrations/<timestamp>_<name>/migration.sql`
and applying with `migrate deploy`. **`diff` renders column renames as `DROP` + `ADD`,
which loses data** — replace those with `ALTER TABLE ... RENAME COLUMN`.

## Architecture

### Tenant isolation (the load-bearing invariant)

Isolation is enforced at the Prisma layer, not by query discipline:

- `src/shared/tenant/tenant-context.service.ts` — request context on Node's
  `AsyncLocalStorage` (`tenantId`, `userId`, `role`, `correlationId`).
  `TenantContextMiddleware` seeds it; `AuthGuard` populates it from the JWT.
- `src/shared/database/prisma-tenant-scope.extension.ts` — a Prisma client extension that
  injects `tenantId` into `where` (reads/updates/deletes) or `data` (creates) for every
  model listed in `SCOPED_MODELS`. Accessing a scoped model with no tenant in context
  throws.

Consequences to respect:

1. **Use `prisma.client.*` for tenant data.** `PrismaService` extends `PrismaClient`, so
   `prisma.account` (base client) is *unscoped* and bypasses isolation. The `client`
   getter returns the extended, scoped client. The base client is correct only for
   globally-unique lookups (e.g. `refreshToken` by `tokenHash`, `tenant` itself).
2. **Adding a model with `tenantId` means adding it to `SCOPED_MODELS`** — otherwise it
   silently leaks across tenants.
3. **Raw queries (`$queryRaw`) are NOT intercepted** — add `AND "tenant_id" = ...`
   manually (see `requests.service.ts` `getAnalytics`).
4. **Nested writes** need `tenantId` passed explicitly on the child (see how
   `assets.service.ts` creates the `vehicle`/`machine`/`dumpster` extension rows).
5. `SUPER_ADMIN` bypasses scoping (`shouldBypassScope`).

### Auth, roles, public routes

JWT carries `{ sub, tenantId, role }`. Global guards run in order (declared in
`app.module.ts`): **Throttler → Auth → Roles**.

- `@IsPublic()` skips authentication. Public routes resolve the tenant from the
  **`x-tenant` header** (tenant slug) in `AuthGuard.resolvePublicTenant`.
- `@Roles(...)` is the allowlist; roles are `SUPER_ADMIN | ADMIN | OPERATOR | USER`.
- Refresh tokens are SHA-256 hashed, single-use and rotating.

### Async work (BullMQ)

Queues `mail`, `geocode`, `reports` in `src/queues/`. **The ALS context does not survive
the queue** — jobs carry `tenantId` in their payload and processors re-establish it:

```ts
return this.tenantContext.run({ tenantId }, () => this.handle(job));
```

Report generation is request → 202 + row in `Report` → worker builds the file → S3 →
client polls `GET /reports/:id` for a pre-signed `downloadUrl`.

Geocoding follows the same shape: the client posts only a typed `address`; a job resolves
it via Mapbox and fills `addressFormatted`, coordinates, `geocodeStatus` and `insideCity`.
Both `Request` and `ServiceOrder` use this flow.

The city and its polygon come from `Tenant.config`, whose shape is declared in
`src/modules/tenants/tenant-config.ts` (`cityName`, `state`, `cityGeoJson`,
`cityBoundary`, `branding`). Two rules around it:

- **Never assign `config` wholesale** — go through `mergeTenantConfig`. A partial write
  used to wipe the city boundary.
- **`insideCity` is `boolean | null`.** `null` means the tenant has no boundary
  configured, so the check was not performed. There used to be a bundled
  `city.geojson` fallback (Moreira Sales) that silently validated every tenant against
  one municipality; it is gone. `CityGeoService` caches the parsed polygon per tenant
  and is `@Global` for that reason — a second instance would serve a stale boundary.

Boundaries are set at onboarding by `CityBoundaryService`: `IbgeService` pulls the
official mesh (`servicodados.ibge.gov.br`), the polygon is simplified for the hot path
and the pristine file is archived in the private bucket.

### Domain notes that are easy to get wrong

- **Asset "kind" vs "category" are different things.** `Asset.kind` (enum
  `DUMPSTER | VEHICLE | MACHINE | EQUIPMENT`) is structural — it decides which 1:1
  extension table holds the specific attributes. `AssetCategory` is a tenant-defined
  taxonomy that **also carries `kind`**, so it is always narrower. `Service.group` is
  unrelated: a free-text UI label.
- **Workflows are configurable per tenant/service**, not a fixed status enum.
  `ServiceOrder` transitions are validated against `WorkflowTransition` rows (including
  `allowedRoles`). Logic that keys off "status" should key off the state's **category**
  (`OPEN | IN_PROGRESS | DONE | CANCELLED`), which is what the map and asset-release rules
  do. A default workflow is auto-seeded per tenant on first service creation.
- **Step durations are derived, never stored.** `ServiceOrderEvent` already records every
  transition, so the event log *is* the timeline; `buildOrderTiming`
  (`services/service-order-timeline.ts`) turns it into per-step hours. A `durationHours`
  column would be a second source of truth and would need a backfill — this way orders
  created before the feature already have their times. It is a pure function on purpose:
  only `CREATED`/`TRANSITION` open a step (other event types carry no state), a final
  state reports `elapsedHours: null` rather than `0`, and divergence time is reported
  beside the step, never subtracted from it.
- **An open `ServiceOrderDivergence` blocks transitions with a 409** — except into a
  `CANCELLED` state, which passes and auto-resolves the open ones. Without that exception
  an unsolvable divergence would trap the order forever, and a divergence left open on a
  dead order would accrue blocked hours indefinitely. `resolvedAt IS NULL` is the only
  definition of "open"; there is deliberately no parallel `status` column.
- **Assets are locked to one order at a time.** Assignment uses a conditional
  `updateMany({ where: { status: 'AVAILABLE' } })` as a compare-and-swap and 409s on
  contention. Reaching a final state releases the asset but keeps `assetId` on the order
  as history. **`MaintenanceService.start` uses the same lock** for the same reason — an
  asset cannot be in the workshop and in the field at once. Both go through
  `openServiceOrderStateIds()` (`assets/open-service-orders.ts`) to decide whether an
  order still counts as open; keep that single definition.
- **Meters only move forward.** `AssetVehicle.odometer` / `AssetMachine.hourMeter` are
  advanced by fuel entries and by closing a maintenance. A reading lower than the current
  one is a 400, not a silent write: one mistyped digit corrupts every consumption figure
  that follows.
- **Fuel is only for `VEHICLE` and `MACHINE`** (`assets/tracks-fuel.ts`, mirroring
  `requires-activity.ts`). Consumption (`kmPerLiter`) is computed **only between two
  full tanks** — with a partial fill the litres burned are unknown, so the value is
  `null` rather than a plausible lie.
- **Money is `Decimal` in the database.** Adding two Prisma `Decimal`s with `+`
  concatenates strings. Aggregate with `_sum` and cross into `number` at the boundary
  (`AssetCostsService` does this consistently).
- **Date filters are days in Brasília time, not the server's.** `startOfDay`/`endOfDay`
  (`shared/utils/day-bounds.ts`) read a bare `YYYY-MM-DD` as UTC−3, because the API runs
  in UTC and an order opened at 22:00 local would otherwise fall into the next day and
  vanish from "up to day N". `endDate` is inclusive. The service-order list
  (`ListServiceOrdersQueryDto`), the "today" PDF and its worker all go through it.
- **Service-order PDFs have one query.** `service-orders-pdf.query.ts` feeds both the
  sync endpoints (`export/pdf`, `today/pdf`) and the `SERVICE_ORDERS_PDF` report worker,
  so a PDF means the same rows either way. The async report *requires* `filters.ids`
  (refused with 400 in `ReportsService`) — without it the worker would render the whole
  table. "Do dia" means opened today (`createdAt`); `scheduledFor` on an order is unused.
  On PDF routes set `Content-Type` inside the handler, not with `@Header`, which would
  also label the 400 JSON as a PDF.
- Storage (S3) is **fail-closed**: the app boots without credentials and
  `StorageService` throws only when actually used. Uploads use pre-signed PUT + a confirm
  call; the file never passes through the API.
- **`AuditLog.entityId` is polymorphic** — `entity` names the table — so it carries no
  foreign key. It used to reference `requests`, which made every audit of an `Account`
  fail *after* the account had committed. Do not add one back.
  `AuditLogsService.create` takes an optional transaction client: privilege changes pass
  it so the operation and its audit entry commit together (`AccountsService`). External
  side effects (invite email, Redis) stay outside that transaction. `tenantId` and
  `actorRole` come from the request context, never from the caller, and audit entries are
  never written or deleted over HTTP — `/audit-logs` is read-only.

### Observability

Structured JSON logs with a `correlationId` per request (`AppLogger`), Prometheus metrics
at `GET /metrics`, liveness/readiness at `GET /health` and `/health/ready`. Domain events
go through `DomainEventBus` (in-process `EventEmitter2`); `ExternalEventPublisher` is the
seam for EventBridge and is currently a no-op. Publishing events must never throw.

## Conventions

- Swagger at `/docs`; annotate controllers with `@ApiTags`/`@ApiOperation` and DTOs with
  `@ApiProperty`. It is the contract the frontend consumes — see
  `docs/frontend-integration.md`, which must be updated when endpoints or payloads change.
- **Declare static routes before parameterized ones** (`@Get('map')` before `@Get(':id')`),
  otherwise `ParseUUIDPipe` rejects the literal segment.
- Config comes from `src/shared/config/env.ts` (validated at boot, fails fast). Add new
  vars there *and* to `.env.example`.
- `tsconfig` is deliberately permissive (`strictNullChecks: false`, `noImplicitAny: false`).
  **Do not enable `esModuleInterop`** — it breaks the `import * as` usage of pdfkit/exceljs.
  Related: `helmet` needs a default import, `compression` needs `import * as`.
- The global `ValidationPipe` runs with `whitelist` + `transform` + implicit conversion:
  a DTO property without a `class-validator` decorator is silently stripped from the body,
  so every new field needs one.
- Soft deletes (`deletedAt` / `isActive`) are the norm; queries filter them explicitly.
- Comments explain *why*, not *what*. Match the surrounding density.

## Working agreements

- Do not commit or push unless explicitly asked.
- Validate a change with: `yarn build` → `yarn test` → `yarn lint` → bootstrap smoke test
  (a throwaway `ts-node` script that creates the `AppModule` and calls `init()`, which
  catches DI wiring errors that unit tests miss) → `npx prisma migrate status`.
