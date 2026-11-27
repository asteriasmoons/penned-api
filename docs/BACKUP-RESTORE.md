# Database and attachment backup / recovery

## Scheduled backup
The production worker checks hourly whether a verified backup is due (default interval 24 hours). PostgreSQL exports a repeatable-read snapshot; pg_dump uses that exact snapshot while the object inventory is read. A session-level advisory lock prevents physical attachment deletion through the two cleanup paths while the archive is created. Committed physical objects must be immutable and SHA-256/size must match the inventory. Each dump and object is encrypted with AES-256-GCM under a separately configured 256-bit key and unique nonce. The worker uploads encrypted bytes to a separate private backup bucket, downloads each copy, checks ciphertext and authenticated plaintext hashes and byte counts, and verifies pg_restore archive readability before publishing the completion marker. A failure never intentionally reports a verified database record. An interrupted backup can leave orphaned encrypted objects; inspect and remove only explicitly approved failed prefixes.

This is full backup, not incremental. The approved target is 30 days; automated pruning is gated until restoration rehearsal and explicit activation. Review backup storage cost before unattended operation. Backup bucket credentials and encryption key are worker-only; retain the encryption key in an independent secure recovery location. Railway storage has no automatic bucket snapshots or object locks; a separate bucket protects against ordinary live-object deletion, not workspace-wide compromise. Keep periodic offline or independently administered copies. Do not store actual secrets in source or public docs. PostgreSQL volume backups/PITR may be enabled separately if available; they do not protect attachment bytes.

The backed-up inventory covers committed physical attachment objects including retained/recovery/migration objects. Uncommitted signed upload staging bytes and provider-owned data/configuration are excluded. Pending uploads must be invalidated and retried after recovery; verify profile/avatar assets and any provider-owned publishing/catalog storage separately. No promise of recovery of an upload that had not committed before the snapshot. Database dumps contain sensitive application records and credential hashes; access to decrypted archives is privileged.

## Restore rehearsal (never in the live database)
1. Select a completed verified backup ID; obtain the backup key and credentials through the authorized recovery workflow.
2. Prepare an empty protected temporary directory on an isolated machine. With the verified generated backend code and PostgreSQL tools, use npm run backup:verify -- BACKUP_ID OUTPUT_DIRECTORY. This downloads and decrypts the dump, manifest and numbered asset files, verifying each archive. It does not write to the target database or live bucket. The current CLI imports the database pool module; supply a non-production dummy DATABASE_URL for standalone offline verification (no database connection is opened by verifyBackup). Partial exports are not verified recovery sets; remove or quarantine them securely.
3. Start an isolated disposable PostgreSQL instance and separate private recovery bucket, not a standing staging environment. Restore the dump using pg_restore --exit-on-error --single-transaction --no-owner --no-privileges into the fresh instance with verified credentials. Never target the production URL. Restore numbered files to the exact original objectKey values from the manifest, not the numbered archive paths; verify SHA-256 and byte counts after upload.
4. Run schema history, FK/graph/owner checks, row counts, sync/tombstone/cursor checks, retained object/alias/physical hash checks and actual read/write smoke tests against disposable resources. Verify all expected Spaces, documents, attachments, styles and derived indexes. Restore does not magically reconcile devices with a later cursor or preserve changes after the backup; plan full resnapshot and protect all unsent local writes.
5. Before any real recovery, approve a recovery incident plan. Keep old production DB and bucket isolated and read-only where possible, freeze writes/workers, reconcile later local edits, invalidate old native sessions, revoke/reissue restored integration credentials where necessary, clear docs sessions and expired/unfinished signed uploads, prevent replayed async operations/webhooks, reset sync cursor epoch and require verified device rebootstrap. These recovery transformations are not automated by this stage.
6. Switch production references only after approval and successful validation, keep original backup and former data sources available, resume native then Connect according to separate gates. Record measured recovery time and point. Never automatically delete old production resources.

Current verification: backup/restore code written; no backup, restore, encryption test, cloud connection or database command has run. Full restore rehearsal, physical object immutability, all recovery transformations, and client/version compatibility are required before release.

## Phase 3 retention decision

30-day daily backup retention is the approved target. BACKUP_RETENTION_DAYS=30.
The candidate contains a guarded pruning routine, using the same advisory lock as
backup creation and exact object keys in the separate backup bucket. A newer
verified backup within the freshness window must exist and pass fresh archive verification before older recovery sets are removed; failed/running backups
are not pruned. The newest verified backup is retained even when it is older
than 30 days. Interrupted pruning remains in a distinct retryable status and
removes the completion marker before archived bytes. No live attachment objects
are selected by this routine.

BACKUP_PRUNE_ENABLED=false in every review and release profile until the Stage 3
schema review, retention tests, actual bucket semantics, and successful isolated
restoration rehearsal are verified. Do not enable pruning before then. Failed
and orphaned backups require a separate approved cleanup procedure. The review
SQL includes the proposed bookkeeping fields; it is not a production migration.
