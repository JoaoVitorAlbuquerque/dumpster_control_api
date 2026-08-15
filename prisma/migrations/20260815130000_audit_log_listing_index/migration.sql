-- `GET /audit-logs` pages through a tenant's entries newest-first. Without this index
-- every page sorts the tenant's whole history to return twenty rows.

-- CreateIndex
CREATE INDEX "audit_logs_tenant_id_created_at_idx" ON "audit_logs"("tenant_id", "created_at");
