# Penned API

Penned's local-first native cloud backend. PostgreSQL is the cloud authority; Penned's device SQLite databases remain local-first. Private Railway Buckets store attachment bytes. A separate worker manages background jobs, sync maintenance, backups and monitoring.

## Status

Native Cloud first; Penned Connect second. This is a standalone **review candidate**, not an approved release. No public operations are enabled. No production migration has been approved. No provider credentials are included.

Target: asteriasmoons/penned-api, production only, Railway Hobby, api.penned.im. Custom documentation domain remains unassigned. Daily backup schedule; 30-day retention after restoration rehearsal and explicit pruning activation.

## Local verification

Node 22 or newer, npm. The checked-in dependency lockfile originates from the tested Stage 12 fixture. The test suite uses disposable embedded PostgreSQL and in-process HTTP fixtures, never actual user data. Use a dummy localhost database URL for tests; do not supply any real credentials.

- npm ci
- DATABASE_URL=postgresql://unused:unused@127.0.0.1:1/unused npm test
- node scripts/verify-ci.mjs

The SQL in database/schema.review.sql is rollback-only and exists for disposable fixtures; do not deploy it. The initial versioned migration candidate is in deployment/migrations/0001_initial_schema.sql. Disposable verification passed; it remains unapproved pending actual PostgreSQL rehearsal and release review. Review CI does not authorize deployment. The pre-deploy gate still requires a verified, hash-bound release manifest and matching feature flags, as well as approved migrations.

## Structure

- src/ — account, synchronization, resource, attachment, migration, worker, and separately gated Connect services
- database/ — review SQL, schema contracts, lifecycle and integrity checks
- tests/ — unit and disposable integration tests
- scripts/ — build-time documentation export, release validation, migration controller, CI verification
- deployment/ — release profiles, inactive approval/migration manifests, Railway review templates
- docs/ — deployment, backup/restoration and monitoring runbooks
- .github/workflows/ — CI verification, not a Railway provisioning workflow

Deployment commands are intentionally gated. Review docs/DEPLOYMENT.md before connecting any real services. Never commit production environment files, credentials, private data, backup files or decrypted recovery exports. Do not switch the native application or CloudKit during infrastructure setup.

## Verification limitations

The base source passed Stage 12's isolated generation, backend build, 53 backend tests and 9 engine tests. Standalone compilation and all 62 backend tests passed in an isolated copy, including retention, release integrity and initial migration tests. Review CI passed and the unapproved release gate rejected deployment as intended. The versioned production SQL candidate, actual PostgreSQL/Bucket integration, provider authentication, backup restore, sync and security tests remain required. This repo is not deployment-ready.
