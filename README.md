# Penned API

Penned's local-first native cloud backend. PostgreSQL is the cloud authority; Penned's device SQLite databases remain local-first. Private Railway Buckets store attachment bytes. A separate worker manages background jobs, sync maintenance, backups and monitoring.

## Status

Native Cloud first; Penned Connect second. This is a standalone **review candidate**, not an approved release. No public operations are enabled. No production migration has been approved. No provider credentials are included.

Target: asteriasmoons/penned-api, production only, Railway Hobby, api.penned.im. Custom documentation domain remains unassigned. Daily backup schedule; 30-day retention after restoration rehearsal and explicit pruning activation.

## Local verification

Node 22 or newer, npm. The dependency lockfile includes the verified sharp 0.35.5 security update. The test suite uses disposable embedded PostgreSQL and in-process HTTP fixtures, never actual user data. Use a dummy localhost database URL for tests; do not supply any real credentials.

- npm ci
- DATABASE_URL=postgresql://unused:unused@127.0.0.1:1/unused npm test
- node scripts/verify-ci.mjs

The SQL in database/schema.review.sql is rollback-only and exists for disposable fixtures; do not deploy it. The initial versioned migration candidate is in deployment/migrations/0001_initial_schema.sql. Disposable verification and a rollback-only rehearsal on Railway PostgreSQL 18.7 passed; it remains unapproved pending explicit initial infrastructure release approval. Review CI does not authorize deployment. The pre-deploy gate still requires a verified, hash-bound release manifest and matching feature flags, as well as approved migrations.

## Structure

- src/ — account, synchronization, resource, attachment, migration, worker, and separately gated Connect services
- database/ — review SQL, schema contracts, lifecycle and integrity checks
- tests/ — unit and disposable integration tests
- scripts/ — build-time documentation export, release validation, migration controller, CI verification
- deployment/ — release profiles, inactive approval/migration manifests, Railway review templates
- docs/ — deployment, backup/restoration and monitoring runbooks
- .github/workflows/ — CI verification, not a Railway provisioning workflow

Deployment commands are intentionally gated. Review docs/DEPLOYMENT.md before connecting any real services. Never commit production environment files, credentials, private data, backup files or decrypted recovery exports. Do not switch the native application or CloudKit during infrastructure setup.

## Documentation Publishing

See [Documentation Publishing](docs/documentation-publishing.md) for permanent public and connection-context routes, the secure access/execution separation, canonical Builder sources, all generated artifacts, regeneration commands and coverage requirements. `npm run docs:generate` uses the existing backend build to generate the documentation; it does not run tests or native builds. `npm run docs:preview` serves a local public-only preview without database or execution access. Permanent changes belong in `penned-api-builder`, then use its documentation-only refresh command. Production deployment remains subject to the existing release approval process.

## Verification limitations

The base source passed Stage 12's isolated generation, backend build, 53 backend tests and 9 engine tests. Standalone compilation and all 65 backend tests passed in an isolated copy under Node 22.23.5, including retention, release integrity, initial migration, bootstrap gating and actual image preview tests. npm audit reported zero vulnerabilities. Review CI passed and the unapproved release gate rejected deployment as intended. The 71-table initial migration passed a rollback-only rehearsal on the actual PostgreSQL 18.7 server; after rollback, the public schema contained zero tables. The bootstrap release profile permits infrastructure readiness only and still requires explicit hash-bound approval. The worker Dockerfile pins PostgreSQL client major 18, with version assertions during build. Its Railway image build, actual bucket integration, provider authentication, backup restoration, native sync and security tests remain required before Native Cloud activation.
