# Penned Railway deployment — review only

## Approved architecture
One production environment, no staging, no development environment or PR environments. One backend service, one private worker service, one private PostgreSQL instance, private attachment bucket, separate private encrypted backup bucket. Railway Buckets are credential-protected S3 resources accessed over HTTPS, not Railway private-network endpoints. No additional always-on compute service. Single replica per compute service initially; set CPU/RAM and spend limits manually after reviewing current Railway plan, actual workload and budget. Do not invent domain names, repo, branch, project IDs, region or account settings.

## Prepare the release
1. Stage 12 must produce verified build/test results, approved schema migrations, lockfile, hashes, and separate native/Connect release approval. The generated review SQL is intentionally rolled back and not deployable; never run it against production. Do not simply replace ROLLBACK with COMMIT.
2. Review the new Railway Infrastructure as Code authoring template. It is a guarded review template, not a linked project. Use Railway's current IaC reference; new services should not rely on legacy railway.json. Select the actual project and bucket region with the owner. No configuration has been applied.
3. Create only the approved services during the authorized deployment phase. Use private Postgres DATABASE_URL and private service communication. Use bucket credential references; no raw secrets in GitHub or checked-in config. Use distinct credentials for the backup bucket; only worker receives backup secrets. Verify pg_dump/pg_restore client major is at least the actual server major before enabling backups; choose matching package/image if the Railpack default does not suffice.
4. Set real custom domains only when the owner explicitly supplies them. Do not generate a Railway public domain as a substitute. No public TCP proxy for Postgres or worker. Only the backend is intended for HTTPS ingress. Docs pages are served by a same-origin backend path or a trusted reverse proxy chosen later. Confirm TLS and DNS before activation.
5. Set approved variables from the per-service examples and release profile. For native release activate account, sync, verified migration, backups and monitoring; keep Connect, key management, public routes, webhook delivery, public docs and playground disabled. For Connect later activate only individually verified routes and matching policies. Native migration may be turned off after cutover. Account login and native sync require the separately verified auth/provider configuration.
6. Connect the generated backend repository and owner-selected branch to both compute services. Enable GitHub autodeploy and Wait for CI. Copy the prepared GitHub workflow into the actual backend repo only after authorization. No approval prompt per ordinary commit once connected; the checked-in release manifest and CI gate must pass, and database pre-deploy runs are serialized. Worker checks schema before startup; if a simultaneous deployment reaches the worker before the backend migration, it must fail rather than use incompatible schema. Redeploy it after the migration if needed.
7. Backend pre-deploy uses the reviewed migration manifest and hash-verified release; worker pre-deploy is read-only schema validation. First deploy both with verified gates, verify readiness, then open HTTPS traffic and native application cutover as separately authorized. Database migration execution is never part of application startup.

## Rollback
Use compatible application rollback only when schema history and approved release hash match. Do not assume rollback undoes data changes. Preserve old application builds and verified backups, leave CloudKit intact until protected migration is verified, and keep native SQLite outboxes. A schema rollback requires its own reviewed recovery plan. Use the backup restoration runbook, never overwrite the active database by default.

## Current boundaries
No provider resources created, secrets collected, DNS records changed, GitHub connected or deployed. Configuration and scripts require Stage 12 runtime verification and explicit first deployment authorization. Automated GitHub deployments apply to the eventual generated backend repository, not the Python builder or Penned app repository.

## Phase 3 confirmed targets

GitHub: asteriasmoons/penned-api, main (observed default branch).
Railway: new Hobby project, production only.
Approved backend origin: https://api.penned.im.
No documentation subdomain assigned. No domain/DNS or Railway project provisioned.
Railway review configuration remains in deployment/railway/railway.review.ts until
explicit setup. No public service, credentials or production migrations are active.
CI review validation can pass for the disabled artifact; pre-deploy always requires
an approved complete source/migration hash manifest. This prevents review work from
being confused with authorization to deploy. All source changes since Stage 12
require local regression verification before approval.
