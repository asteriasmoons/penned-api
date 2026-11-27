# Penned database migrations

## Initial schema candidate

The first migration, deployment/migrations/0001_initial_schema.sql, preserves
the existing reviewed schema's SQL body, including content and account tables,
ownership constraints, attachments, conflict archives, sync ledger, change
capture, and infrastructure bookkeeping. Only the outer review transaction
wrapper and review header were removed. This is not approval to execute it.
The manifest records both the source review checksum and the candidate checksum.

The first installation requires a dedicated, empty Penned PostgreSQL database.
There is no import of existing user records in this migration. No CloudKit
migration or sync cutover is performed by schema setup. Connect remains gated.

## Execution contract

The production CLI requires a verified release profile and approved migration
manifest before connecting. The CLI acquires a session-level advisory lock;
the migration core checks the ordered checksummed history and executes missing
migrations and their history entries in one transaction. Any error rolls back
the pending changes. The first schema installation refuses a nonempty public
schema. The worker's check-only command never creates tables or applies SQL. Its bounded schema wait retries while the backend applies the initial migration, avoiding concurrent startup failures.

Never run the review SQL or manually run the candidate against production.
Do not edit an applied migration. Use a new increasing migration number for
future schema changes. Do not reset the migration ledger to force reapplication.
A failed rollout is resolved by rollback of the uncommitted transaction or an
explicitly reviewed forward migration; recovery of committed production changes
requires an approved restoration plan.

## Verification gates

The new tests cover byte-equivalent schema body, checksum and manifest ordering,
transaction-control rejection, first installation, reapplication, integrity
checks, mismatched history, failed SQL rollback and refusal of nonempty schemas.
The tests use disposable embedded PostgreSQL only. A rollback-only rehearsal on the actual Railway PostgreSQL 18.7 server installed the complete initial schema, executed the integrity queries, confirmed 71 tables and 22 triggers and rolled back to an empty public schema. Actual multi-device sync, concurrency under load and backup/restore remain separate verification gates.
No deployment or database connection is authorized by adding this file.

Status: Node 22.23.5 build and all 65 backend tests passed. Review CI passed. PostgreSQL 18.7 initial schema rehearsal passed with no committed DDL. Production migration approval remains false. The bootstrap profile is available for a separately approved infrastructure-only first release; native accounts, sync, migration, background jobs and Connect stay disabled.
