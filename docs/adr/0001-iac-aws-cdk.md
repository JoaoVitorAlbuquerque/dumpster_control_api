# ADR 0001 — Infrastructure as Code with AWS CDK; core topology without Aurora

- Status: Accepted
- Date: 2026-07-23
- Deciders: Platform team

## Context

The multi-tenant municipal platform (NestJS monolith + BullMQ workers) must run on
reproducible, versioned AWS infrastructure. We need an IaC tool and an initial
production topology that is secure and operable, without paying for capabilities the
current scale does not yet require.

Two decisions are recorded here:

1. **Which IaC tool** — AWS CDK vs. Serverless Framework vs. Terraform.
2. **The initial data tier** — Aurora PostgreSQL vs. a single RDS PostgreSQL instance.

## Decision

### IaC: AWS CDK (TypeScript)

- **Same language as the app.** The team already writes TypeScript; constructs, types
  and refactors carry over, lowering the cost of ownership versus HCL/YAML.
- **High-level constructs.** `ecs-patterns.ApplicationLoadBalancedFargateService` and
  the RDS/S3/ECR L2 constructs encode sane defaults (security groups, IAM, health
  checks), so the core stack stays small and readable.
- **Fit for a container-first architecture.** Serverless Framework is optimised for
  Lambda-centric apps; our core is a long-lived Fargate service with persistent BullMQ
  workers (see the hybrid Fargate/Lambda ADR in the migration plan). CDK models both
  containers and (later) event-driven Lambda in one tool.
- **Native CloudFormation.** Drift detection, rollbacks and change sets come for free;
  no external state store to secure (unlike Terraform).

Trade-off: CDK synthesises CloudFormation, inheriting its limits (stack resource caps,
occasionally slow updates). Acceptable at this scale; revisit if stacks grow large.

### Data tier: single RDS PostgreSQL now, Aurora later

Aurora PostgreSQL is deferred **by explicit product decision** until the platform
reaches a larger scale. Until then a single `db.t4g.micro` RDS PostgreSQL instance
(encrypted, 7-day backups, storage autoscaling) is provisioned.

Rationale:

- **Cost.** Aurora's minimum footprint and I/O pricing are hard to justify at low,
  bursty municipal traffic.
- **Simplicity.** One instance is enough for current load; no reader endpoints or
  cluster semantics to operate yet.
- **Clean migration path.** The app connects via a single `DATABASE_URL` secret, so
  moving to Aurora later is an infra-only change (swap the construct, re-point the
  secret) with no application code impact.

## Consequences

- The core CDK stack (`infra/`) provisions: VPC (2 AZ, 1 NAT), RDS PostgreSQL,
  ElastiCache Redis, S3, ECR and an ALB-fronted ECS Fargate service, with all
  credentials in Secrets Manager.
- Out of scope for this phase (added when the need is real, avoiding premature
  complexity): CloudFront + WAF at the edge, EventBridge/SQS + Lambda consumers,
  OpenTelemetry tracing, and the Aurora migration.
- Single points of failure to revisit at scale: 1 NAT gateway, single-AZ RDS, single
  Redis node.
- TLS termination: the ALB currently serves HTTP; add an ACM certificate + HTTPS
  listener before go-live.
