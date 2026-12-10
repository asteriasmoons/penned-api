-- REVIEW ONLY: incomplete migration and authorization contracts. DO NOT DEPLOY.

BEGIN;

CREATE TABLE "libraries" (
  "id" text NOT NULL,
  "ownerKey" text NOT NULL,
  "cloudAccountID" text,
  "syncEnabled" boolean NOT NULL DEFAULT true,
  "createdAt" timestamptz NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE "spaces" (
  "id" text NOT NULL,
  "libraryID" text NOT NULL,
  "title" text NOT NULL,
  "spaceDescription" text,
  "icon" text,
  "iconImageData" bytea,
  "isArchived" boolean NOT NULL DEFAULT false,
  "createdAt" timestamptz NOT NULL,
  "updatedAt" timestamptz NOT NULL,
  "sortOrder" double precision NOT NULL DEFAULT 0,
  PRIMARY KEY ("id")
);

CREATE TABLE "folders" (
  "id" text NOT NULL,
  "spaceID" text NOT NULL,
  "parentFolderID" text,
  "title" text NOT NULL,
  "icon" text,
  "iconColorHex" text,
  "pinnedDocumentIDsJSON" text,
  "createdAt" timestamptz NOT NULL,
  "updatedAt" timestamptz NOT NULL,
  "sortOrder" double precision NOT NULL DEFAULT 0,
  PRIMARY KEY ("id")
);

CREATE TABLE "templates" (
  "id" text NOT NULL,
  "spaceID" text NOT NULL,
  "title" text NOT NULL,
  "templateDescription" text NOT NULL,
  "icon" text,
  "tipTapJSON" jsonb NOT NULL,
  "category" text NOT NULL,
  "isBuiltIn" boolean NOT NULL,
  "createdAt" timestamptz NOT NULL,
  "updatedAt" timestamptz NOT NULL,
  "rootDocumentID" text,
  PRIMARY KEY ("id")
);

CREATE TABLE "documents" (
  "id" text NOT NULL,
  "title" text NOT NULL,
  "subtitle" text,
  "icon" text,
  "cover" text,
  "appearanceJSON" jsonb,
  "tipTapJSON" jsonb NOT NULL,
  "plainText" text NOT NULL DEFAULT '',
  "previewText" text NOT NULL DEFAULT '',
  "spaceID" text NOT NULL,
  "folderID" text,
  "parentDocumentID" text,
  "isFavorite" boolean NOT NULL DEFAULT false,
  "isArchived" boolean NOT NULL DEFAULT false,
  "isTrashed" boolean NOT NULL DEFAULT false,
  "trashedAt" timestamptz,
  "createdAt" timestamptz NOT NULL,
  "updatedAt" timestamptz NOT NULL,
  "lastOpenedAt" timestamptz,
  "revision" bigint NOT NULL DEFAULT 1,
  "documentSchemaVersion" bigint NOT NULL DEFAULT 1,
  "wordCount" bigint NOT NULL DEFAULT 0,
  "characterCount" bigint NOT NULL DEFAULT 0,
  "estimatedReadingMinutes" bigint NOT NULL DEFAULT 0,
  "sortOrder" double precision NOT NULL DEFAULT 0,
  "templateOriginID" text,
  "templateID" text,
  "trashBatchID" text,
  "cardStyleJSON" jsonb,
  "dailyNoteDate" text,
  PRIMARY KEY ("id")
);

CREATE TABLE "documentSnapshots" (
  "id" text NOT NULL,
  "documentID" text NOT NULL,
  "tipTapJSON" jsonb NOT NULL,
  "createdAt" timestamptz NOT NULL,
  "revision" bigint NOT NULL,
  "reason" text NOT NULL,
  "isAutomatic" boolean NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE "attachments" (
  "id" text NOT NULL,
  "documentID" text NOT NULL,
  "originalFileName" text NOT NULL,
  "storedFileName" text NOT NULL,
  "relativePath" text NOT NULL,
  "mimeType" text,
  "uti" text,
  "fileSize" bigint NOT NULL,
  "thumbnailRelativePath" text,
  "createdAt" timestamptz NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE "documentStyles" (
  "id" text NOT NULL,
  "libraryID" text NOT NULL,
  "title" text NOT NULL,
  "styleJSON" jsonb NOT NULL,
  "fingerprint" text NOT NULL,
  "createdAt" timestamptz NOT NULL,
  "updatedAt" timestamptz NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE "collections" (
  "id" text NOT NULL,
  "documentID" text NOT NULL,
  "name" text NOT NULL,
  "activeViewID" text NOT NULL,
  "createdAt" timestamptz NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE "collectionFields" (
  "id" text NOT NULL,
  "collectionID" text NOT NULL,
  "name" text NOT NULL,
  "kind" text NOT NULL,
  "configurationJSON" jsonb NOT NULL,
  "position" bigint NOT NULL,
  "icon" text NOT NULL DEFAULT '',
  PRIMARY KEY ("id")
);

CREATE TABLE "collectionViews" (
  "id" text NOT NULL,
  "collectionID" text NOT NULL,
  "name" text NOT NULL,
  "kind" text NOT NULL,
  "configurationJSON" jsonb NOT NULL,
  "position" bigint NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE "collectionEntries" (
  "documentID" text NOT NULL,
  "collectionID" text NOT NULL,
  "position" bigint NOT NULL,
  PRIMARY KEY ("documentID")
);

CREATE TABLE "collectionValues" (
  "documentID" text NOT NULL,
  "fieldID" text NOT NULL,
  "valueJSON" jsonb NOT NULL,
  PRIMARY KEY ("documentID", "fieldID")
);

CREATE TABLE "documentTasks" (
  "id" text NOT NULL,
  "documentID" text NOT NULL,
  "blockID" text NOT NULL,
  "metadataJSON" jsonb NOT NULL,
  "checked" boolean NOT NULL,
  "scheduledAt" double precision,
  "recurring" boolean NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE "taskCompletions" (
  "id" text NOT NULL,
  "taskID" text NOT NULL,
  "scheduledAt" double precision,
  "completedAt" double precision NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE "dailyNoteSettings" (
  "spaceID" text NOT NULL,
  "templateID" text,
  PRIMARY KEY ("spaceID")
);

CREATE TABLE "calendarEventNotes" (
  "id" text NOT NULL,
  "documentID" text NOT NULL,
  "spaceID" text NOT NULL,
  "eventKey" text NOT NULL,
  "calendarID" text NOT NULL,
  "sourceID" text NOT NULL,
  "localID" text NOT NULL,
  "externalID" text,
  "occurrenceKey" text NOT NULL,
  "createdAt" timestamptz NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE "librarySpaceDefaults" (
  "libraryID" text NOT NULL,
  "spaceID" text,
  PRIMARY KEY ("libraryID")
);

CREATE TABLE "documentTaskReferences" (
  "documentID" text NOT NULL,
  "blockID" text NOT NULL,
  "taskID" text NOT NULL,
  PRIMARY KEY ("documentID", "blockID")
);

CREATE TABLE "documentTagRecords" (
  "id" text NOT NULL,
  "spaceID" text NOT NULL,
  "name" text NOT NULL,
  "normalizedName" text NOT NULL,
  "createdAt" timestamptz NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE "taggedBlocks" (
  "documentID" text NOT NULL,
  "blockID" text NOT NULL,
  "ordinal" bigint NOT NULL,
  "runsJSON" jsonb NOT NULL,
  PRIMARY KEY ("documentID", "blockID")
);

CREATE TABLE "documentTagOccurrences" (
  "documentID" text NOT NULL,
  "blockID" text NOT NULL,
  "occurrenceID" text NOT NULL,
  "tagID" text NOT NULL,
  PRIMARY KEY ("documentID", "occurrenceID")
);

ALTER TABLE "spaces" ADD FOREIGN KEY ("libraryID") REFERENCES "libraries" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "spaces" ("libraryID");

ALTER TABLE "documentStyles" ADD FOREIGN KEY ("libraryID") REFERENCES "libraries" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "documentStyles" ("libraryID");

ALTER TABLE "folders" ADD FOREIGN KEY ("spaceID") REFERENCES "spaces" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "folders" ("spaceID");

ALTER TABLE "templates" ADD FOREIGN KEY ("spaceID") REFERENCES "spaces" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "templates" ("spaceID");

ALTER TABLE "documents" ADD FOREIGN KEY ("spaceID") REFERENCES "spaces" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "documents" ("spaceID");

ALTER TABLE "folders" ADD FOREIGN KEY ("parentFolderID") REFERENCES "folders" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "folders" ("parentFolderID");

ALTER TABLE "documents" ADD FOREIGN KEY ("folderID") REFERENCES "folders" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "documents" ("folderID");

ALTER TABLE "documents" ADD FOREIGN KEY ("parentDocumentID") REFERENCES "documents" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "documents" ("parentDocumentID");

ALTER TABLE "documents" ADD FOREIGN KEY ("templateID") REFERENCES "templates" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "documents" ("templateID");

ALTER TABLE "documents" ADD FOREIGN KEY ("templateOriginID") REFERENCES "templates" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "documents" ("templateOriginID");

ALTER TABLE "templates" ADD FOREIGN KEY ("rootDocumentID") REFERENCES "documents" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "templates" ("rootDocumentID");

ALTER TABLE "documentSnapshots" ADD FOREIGN KEY ("documentID") REFERENCES "documents" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "documentSnapshots" ("documentID");

ALTER TABLE "attachments" ADD FOREIGN KEY ("documentID") REFERENCES "documents" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "attachments" ("documentID");

ALTER TABLE "collections" ADD FOREIGN KEY ("documentID") REFERENCES "documents" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "collections" ("documentID");

ALTER TABLE "collectionFields" ADD FOREIGN KEY ("collectionID") REFERENCES "collections" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "collectionFields" ("collectionID");

ALTER TABLE "collectionViews" ADD FOREIGN KEY ("collectionID") REFERENCES "collections" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "collectionViews" ("collectionID");

ALTER TABLE "collectionEntries" ADD FOREIGN KEY ("collectionID") REFERENCES "collections" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "collectionEntries" ("collectionID");

ALTER TABLE "collectionEntries" ADD FOREIGN KEY ("documentID") REFERENCES "documents" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "collectionEntries" ("documentID");

ALTER TABLE "collectionValues" ADD FOREIGN KEY ("documentID") REFERENCES "collectionEntries" ("documentID") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "collectionValues" ("documentID");

ALTER TABLE "collectionValues" ADD FOREIGN KEY ("fieldID") REFERENCES "collectionFields" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "collectionValues" ("fieldID");

ALTER TABLE "documentTasks" ADD FOREIGN KEY ("documentID") REFERENCES "documents" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "documentTasks" ("documentID");

ALTER TABLE "taskCompletions" ADD FOREIGN KEY ("taskID") REFERENCES "documentTasks" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "taskCompletions" ("taskID");

ALTER TABLE "dailyNoteSettings" ADD FOREIGN KEY ("spaceID") REFERENCES "spaces" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "dailyNoteSettings" ("spaceID");

ALTER TABLE "dailyNoteSettings" ADD FOREIGN KEY ("templateID") REFERENCES "templates" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "dailyNoteSettings" ("templateID");

ALTER TABLE "calendarEventNotes" ADD FOREIGN KEY ("documentID") REFERENCES "documents" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "calendarEventNotes" ("documentID");

ALTER TABLE "librarySpaceDefaults" ADD FOREIGN KEY ("libraryID") REFERENCES "libraries" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "librarySpaceDefaults" ("libraryID");

ALTER TABLE "librarySpaceDefaults" ADD FOREIGN KEY ("spaceID") REFERENCES "spaces" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "librarySpaceDefaults" ("spaceID");

ALTER TABLE "documentTaskReferences" ADD FOREIGN KEY ("documentID") REFERENCES "documents" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "documentTaskReferences" ("documentID");

ALTER TABLE "documentTaskReferences" ADD FOREIGN KEY ("taskID") REFERENCES "documentTasks" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "documentTaskReferences" ("taskID");

ALTER TABLE "documentTagRecords" ADD FOREIGN KEY ("spaceID") REFERENCES "spaces" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "documentTagRecords" ("spaceID");

ALTER TABLE "taggedBlocks" ADD FOREIGN KEY ("documentID") REFERENCES "documents" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "taggedBlocks" ("documentID");

ALTER TABLE "documentTagOccurrences" ADD FOREIGN KEY ("tagID") REFERENCES "documentTagRecords" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "documentTagOccurrences" ("tagID");

ALTER TABLE "calendarEventNotes" ADD FOREIGN KEY ("spaceID") REFERENCES "spaces" ("id") DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON "calendarEventNotes" ("spaceID");

ALTER TABLE "documentTasks" ADD UNIQUE ("documentID","blockID");

ALTER TABLE "calendarEventNotes" ADD UNIQUE ("documentID"), ADD UNIQUE ("spaceID","eventKey");

ALTER TABLE "documentTagRecords" ADD UNIQUE ("spaceID","normalizedName");

ALTER TABLE "documentTagOccurrences" ADD FOREIGN KEY ("documentID","blockID") REFERENCES "taggedBlocks" ("documentID","blockID") DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "documents" ADD CHECK ("parentDocumentID" IS NULL OR "parentDocumentID" <> id);

ALTER TABLE "folders" ADD CHECK ("parentFolderID" IS NULL OR "parentFolderID" <> id);

ALTER TABLE "documents" ADD UNIQUE (id,"spaceID");

ALTER TABLE "folders" ADD UNIQUE (id,"spaceID");

ALTER TABLE "templates" ADD UNIQUE (id,"spaceID");

ALTER TABLE "spaces" ADD UNIQUE (id,"libraryID");

ALTER TABLE "documents" ADD FOREIGN KEY ("parentDocumentID","spaceID") REFERENCES "documents" (id,"spaceID") DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "documents" ADD FOREIGN KEY ("folderID","spaceID") REFERENCES "folders" (id,"spaceID") DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "documents" ADD FOREIGN KEY ("templateID","spaceID") REFERENCES "templates" (id,"spaceID") DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "folders" ADD FOREIGN KEY ("parentFolderID","spaceID") REFERENCES "folders" (id,"spaceID") DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "templates" ADD FOREIGN KEY ("rootDocumentID","spaceID") REFERENCES "documents" (id,"spaceID") DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "dailyNoteSettings" ADD FOREIGN KEY ("templateID","spaceID") REFERENCES "templates" (id,"spaceID") DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "calendarEventNotes" ADD FOREIGN KEY ("documentID","spaceID") REFERENCES "documents" (id,"spaceID") DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "librarySpaceDefaults" ADD FOREIGN KEY ("spaceID","libraryID") REFERENCES "spaces" (id,"libraryID") DEFERRABLE INITIALLY DEFERRED;

CREATE UNIQUE INDEX ON "libraries" ("ownerKey");

CREATE UNIQUE INDEX ON "documents" ("spaceID", "dailyNoteDate") WHERE "dailyNoteDate" IS NOT NULL AND NOT "isTrashed";

CREATE INDEX ON "documents" USING GIN (to_tsvector('english', coalesce("title", '') || ' ' || coalesce("subtitle", '') || ' ' || "plainText" || ' ' || "previewText"));

-- Cloud-only records. No credentials or object contents are stored in these tables.
CREATE TABLE accounts (
 owner_key text PRIMARY KEY REFERENCES libraries("ownerKey") DEFERRABLE INITIALLY DEFERRED,
 display_name text, email text, avatar_object_key text,
 purchase_token uuid NOT NULL UNIQUE,
 preferences jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(preferences)='object'),
 status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','deleting','disabled')),
 deletion_requested_at timestamptz, purge_after timestamptz,
 CHECK((status='deleting' AND deletion_requested_at IS NOT NULL AND purge_after IS NOT NULL) OR (status<>'deleting' AND deletion_requested_at IS NULL AND purge_after IS NULL)),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE account_identities (
 provider text NOT NULL CHECK(provider IN ('apple','supabase')),
 issuer text NOT NULL, subject text NOT NULL,
 owner_key text NOT NULL REFERENCES accounts(owner_key),
 PRIMARY KEY(provider,issuer,subject), UNIQUE(owner_key)
);
CREATE TABLE devices (
 id text PRIMARY KEY, owner_key text NOT NULL REFERENCES accounts(owner_key),
 name text, platform text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 last_seen_at timestamptz, revoked_at timestamptz, UNIQUE(id,owner_key)
);
CREATE TABLE account_sessions (
 id text PRIMARY KEY, owner_key text NOT NULL REFERENCES accounts(owner_key),
 device_id text NOT NULL, token_digest text NOT NULL UNIQUE CHECK(token_digest ~ '^[0-9a-f]{64}$'),
 expires_at timestamptz NOT NULL, revoked_at timestamptz,
 refresh_digest text NOT NULL UNIQUE CHECK(refresh_digest ~ '^[0-9a-f]{64}$'),
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(device_id,owner_key) REFERENCES devices(id,owner_key)
);
CREATE TABLE apple_login_challenges (
 id text PRIMARY KEY, nonce_digest text NOT NULL UNIQUE,
 expires_at timestamptz NOT NULL, consumed_at timestamptz
);
CREATE TABLE account_entitlements (
 owner_key text NOT NULL REFERENCES accounts(owner_key), entitlement text NOT NULL,
 provider text NOT NULL, verified_at timestamptz NOT NULL, expires_at timestamptz,
 PRIMARY KEY(owner_key,entitlement)
);
CREATE TABLE app_store_transactions (
 environment text NOT NULL, original_transaction_id text NOT NULL,
 owner_key text NOT NULL REFERENCES accounts(owner_key), product_id text NOT NULL,
 transaction_id text NOT NULL, signed_at timestamptz NOT NULL,
 expires_at timestamptz, revoked_at timestamptz,
 PRIMARY KEY(environment,original_transaction_id)
);
CREATE TABLE storage_allowances (
 owner_key text PRIMARY KEY REFERENCES accounts(owner_key),
 attachment_bytes bigint CHECK(attachment_bytes>=0),
 snapshot_count bigint CHECK(snapshot_count>=0)
);
CREATE TABLE storage_objects (
 library_id text NOT NULL REFERENCES libraries(id), object_key text NOT NULL UNIQUE,
 relative_path text NOT NULL, byte_count bigint NOT NULL CHECK(byte_count>=0),
 sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),
 content_type text, state text NOT NULL CHECK(state IN ('pending','ready','deleting')),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(library_id,relative_path)
);
-- Recoverable collection field snapshots include relational values, not just document JSON.
CREATE TABLE collection_field_history (
 id text PRIMARY KEY, collection_id text NOT NULL REFERENCES collections(id), field_id text NOT NULL,
 field_json jsonb NOT NULL, values_json jsonb NOT NULL, views_json jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), restored_at timestamptz,
 CHECK(jsonb_typeof(field_json)='object' AND jsonb_typeof(values_json)='array' AND jsonb_typeof(views_json)='array')
);
CREATE INDEX ON collection_field_history(collection_id,created_at);
CREATE TABLE migration_runs (
 id text PRIMARY KEY, library_id text NOT NULL REFERENCES libraries(id),
 source text NOT NULL CHECK(source IN ('sqlite','cloudkit')),
 state text NOT NULL CHECK(state IN ('pending','importing','verifying','complete','failed')),
 checkpoint jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(),
 completed_at timestamptz, error_code text
);
CREATE TABLE migration_records (
 run_id text NOT NULL REFERENCES migration_runs(id), resource text NOT NULL,
 record_key jsonb NOT NULL, source_digest text NOT NULL,
 state text NOT NULL CHECK(state IN ('pending','imported','verified','conflict','failed')),
 PRIMARY KEY(run_id,resource,record_key)
);
CREATE TABLE device_sync_checkpoints (
 library_id text NOT NULL REFERENCES libraries(id), device_id text NOT NULL REFERENCES devices(id),
 cursor bigint NOT NULL DEFAULT 0 CHECK(cursor>=0), updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(library_id,device_id)
);
CREATE INDEX documents_trash_expiry ON documents ("trashedAt") WHERE "isTrashed";
CREATE VIEW expired_document_trash AS
 SELECT id,"spaceID","trashBatchID" FROM documents
 WHERE "isTrashed" AND "trashedAt" <= now() - interval '30 days';



CREATE TABLE api_connections (
 id text PRIMARY KEY, "spaceID" text NOT NULL REFERENCES spaces(id),
 "ownerKey" text NOT NULL REFERENCES accounts(owner_key),
 name text NOT NULL, description text,
 created_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz
);
CREATE TABLE api_keys (
 id text PRIMARY KEY, connection_id text NOT NULL REFERENCES api_connections(id),
 name text NOT NULL, masked_prefix text NOT NULL,
 permissions jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(permissions)='object'),
 last_used_at timestamptz,
 digest text NOT NULL UNIQUE CHECK(digest ~ '^[0-9a-f]{64}$'),
 created_at timestamptz NOT NULL DEFAULT now(), rotated_at timestamptz, revoked_at timestamptz
);
CREATE INDEX ON api_keys(connection_id);
CREATE INDEX ON api_connections("spaceID","ownerKey");
CREATE TABLE api_account_limits (
 owner_key text PRIMARY KEY REFERENCES accounts(owner_key),
 connections_per_space bigint CHECK(connections_per_space>=0),
 keys_per_connection bigint CHECK(keys_per_connection>=0),
 requests_per_minute bigint CHECK(requests_per_minute>=0)
);
CREATE TABLE api_rate_windows (
 owner_key text NOT NULL REFERENCES accounts(owner_key),
 window_start timestamptz NOT NULL, admitted bigint NOT NULL DEFAULT 0 CHECK(admitted>=0),
 PRIMARY KEY(owner_key,window_start)
);
CREATE TABLE api_key_usage_daily (
 key_id text NOT NULL REFERENCES api_keys(id), day date NOT NULL,
 total bigint NOT NULL DEFAULT 0, successful bigint NOT NULL DEFAULT 0, failed bigint NOT NULL DEFAULT 0,
 CHECK(total>=0 AND successful>=0 AND failed>=0 AND successful+failed<=total),
 PRIMARY KEY(key_id,day)
);



CREATE TABLE sync_heads (
 library_id text PRIMARY KEY REFERENCES libraries(id),
 cursor bigint NOT NULL DEFAULT 0 CHECK(cursor>=0),
 retained_after bigint NOT NULL DEFAULT 0 CHECK(retained_after>=0 AND retained_after<=cursor)
);
CREATE TABLE sync_changes (
 library_id text NOT NULL REFERENCES libraries(id),
 cursor bigint NOT NULL CHECK(cursor>0),
 transaction_id bigint NOT NULL,
 native_visible boolean NOT NULL DEFAULT true,
 resource text NOT NULL, record_key jsonb NOT NULL,
 revision bigint NOT NULL CHECK(revision>0), deleted boolean NOT NULL,
 payload jsonb, space_id text, category text, required_categories text[] NOT NULL DEFAULT '{}',
 event_kind text NOT NULL CHECK(event_kind IN ('created','updated','deleted')),
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp(), edit_source text NOT NULL DEFAULT 'server',
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(library_id,cursor),
 CHECK((deleted AND payload IS NULL) OR (NOT deleted AND payload IS NOT NULL))
);
CREATE INDEX ON sync_changes(library_id,space_id,cursor);
CREATE INDEX ON sync_changes(library_id,created_at,cursor);
CREATE TABLE sync_records (
 library_id text NOT NULL REFERENCES libraries(id),
 resource text NOT NULL, record_key jsonb NOT NULL,
 revision bigint NOT NULL CHECK(revision>0), deleted boolean NOT NULL,
 payload jsonb, space_id text, category text, required_categories text[] NOT NULL DEFAULT '{}',
 cursor bigint NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),edit_source text NOT NULL DEFAULT 'server',
 PRIMARY KEY(library_id,resource,record_key)
);
CREATE TABLE sync_mutations (
 library_id text NOT NULL REFERENCES libraries(id),
 device_id text NOT NULL REFERENCES devices(id), mutation_id text NOT NULL,
 request_digest text NOT NULL, result jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(library_id,device_id,mutation_id)
);
CREATE TABLE sync_device_state (
 library_id text NOT NULL REFERENCES libraries(id), device_id text NOT NULL REFERENCES devices(id),
 acknowledged_cursor bigint NOT NULL DEFAULT 0, delivered_cursor bigint NOT NULL DEFAULT 0,
 initialized boolean NOT NULL DEFAULT false, last_success_at timestamptz,
 last_snapshot_id text, last_snapshot_cursor bigint,
 paused boolean NOT NULL DEFAULT false, preferences jsonb NOT NULL DEFAULT '{}',
 diagnostics jsonb NOT NULL DEFAULT '{}', updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(library_id,device_id), CHECK(acknowledged_cursor<=delivered_cursor)
);
CREATE TABLE sync_snapshots (
 id text PRIMARY KEY, library_id text NOT NULL REFERENCES libraries(id), device_id text NOT NULL REFERENCES devices(id),
 cursor bigint NOT NULL, item_count bigint NOT NULL DEFAULT 0, delivered_count bigint NOT NULL DEFAULT 0,
 expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sync_snapshot_items (
 snapshot_id text NOT NULL REFERENCES sync_snapshots(id) ON DELETE CASCADE,
 ordinal bigint NOT NULL, resource text NOT NULL, record_key jsonb NOT NULL,
 revision bigint NOT NULL, payload jsonb NOT NULL, changed_at timestamptz NOT NULL,edit_source text NOT NULL, PRIMARY KEY(snapshot_id,ordinal)
);
CREATE TABLE sync_device_errors (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, library_id text NOT NULL REFERENCES libraries(id),
 device_id text NOT NULL REFERENCES devices(id), code text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE webhook_subscriptions (
 id text PRIMARY KEY, library_id text NOT NULL REFERENCES libraries(id), space_id text NOT NULL REFERENCES spaces(id),
 connection_id text NOT NULL REFERENCES api_connections(id), key_id text NOT NULL REFERENCES api_keys(id),
 destination text NOT NULL, categories text[] NOT NULL, encrypted_secret text NOT NULL,
 enabled boolean NOT NULL DEFAULT true, revision bigint NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz
);
CREATE INDEX ON webhook_subscriptions(library_id,space_id) WHERE enabled AND revoked_at IS NULL;
CREATE TABLE webhook_deliveries (
 subscription_id text NOT NULL REFERENCES webhook_subscriptions(id), library_id text NOT NULL,
 cursor bigint NOT NULL, event jsonb NOT NULL, subscription_revision bigint NOT NULL, status text NOT NULL DEFAULT 'pending'
 CHECK(status IN ('pending','processing','delivered','failed','cancelled')),
 attempts integer NOT NULL DEFAULT 0, available_at timestamptz NOT NULL DEFAULT now(),
 claim_token text, lease_until timestamptz, last_error text, delivered_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(subscription_id,cursor)
);
CREATE INDEX ON webhook_deliveries(status,available_at,lease_until);
CREATE TABLE sync_operation_state (
 library_id text NOT NULL REFERENCES libraries(id),device_id text NOT NULL REFERENCES devices(id),mutation_id text NOT NULL,
 status text NOT NULL CHECK(status IN ('applied','failed','conflict','superseded')),attempts integer NOT NULL DEFAULT 1,
 last_error text,updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(library_id,device_id,mutation_id)
);
CREATE TABLE sync_asset_transfers (
 library_id text NOT NULL REFERENCES libraries(id),device_id text NOT NULL REFERENCES devices(id),id text NOT NULL,
 direction text NOT NULL CHECK(direction IN ('upload','download')),request_digest text NOT NULL,
 status text NOT NULL CHECK(status IN ('pending','failed','completed')),attempts integer NOT NULL DEFAULT 1,
 result jsonb,last_error text,updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(library_id,device_id,id)
);
CREATE TABLE sync_bootstrapped_libraries (
 library_id text PRIMARY KEY REFERENCES libraries(id),seeded_at timestamptz NOT NULL DEFAULT now()
);
-- Internal recovery records have no automatic expiry and no external API access.
CREATE TABLE sync_conflict_archive (
 library_id text NOT NULL REFERENCES libraries(id),device_id text NOT NULL REFERENCES devices(id),mutation_id text NOT NULL,
 changed_at timestamptz NOT NULL,intent jsonb NOT NULL,current_versions jsonb NOT NULL,reason text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(library_id,device_id,mutation_id)
);
CREATE TABLE sync_conflict_versions (
 library_id text NOT NULL REFERENCES libraries(id),resource text NOT NULL,record_key jsonb NOT NULL,revision bigint NOT NULL,
 payload jsonb,deleted boolean NOT NULL,changed_at timestamptz NOT NULL,edit_source text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(library_id,resource,record_key,revision)
);
CREATE TABLE sync_conflict_assets (
 library_id text NOT NULL,relative_path text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(library_id,relative_path),FOREIGN KEY(library_id,relative_path) REFERENCES storage_objects(library_id,relative_path)
);


-- Stage 5: API execution records. No credentials or raw secrets.
CREATE TABLE api_idempotency (
 key_id text NOT NULL REFERENCES api_keys(id),
 operation_id text NOT NULL, request_key text NOT NULL,
 request_hash text NOT NULL, grant_hash text NOT NULL,
 response_json jsonb, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(key_id,operation_id,request_key)
);
CREATE TABLE api_operations (
 id text PRIMARY KEY, key_id text NOT NULL REFERENCES api_keys(id),
 connection_id text NOT NULL REFERENCES api_connections(id), space_id text NOT NULL REFERENCES spaces(id),
 operation_id text NOT NULL, request_json jsonb NOT NULL, grant_hash text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','completed','failed')),
 result_json jsonb, error_code text, created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(), lease_until timestamptz,
 claim_token text, attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0)
);
CREATE INDEX ON api_operations(status,lease_until,created_at);


-- Stage 6 storage schema, emitted only when the user later runs the builder.
-- Alias paths remain native-compatible and independent; physical object keys may be shared.
ALTER TABLE storage_objects DROP CONSTRAINT storage_objects_object_key_key;
CREATE TABLE attachment_physical_objects (
 object_key text PRIMARY KEY,
 library_id text NOT NULL REFERENCES libraries(id),
 sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),
 byte_count bigint NOT NULL CHECK(byte_count>=0),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(library_id,sha256), UNIQUE(library_id,object_key)
);
ALTER TABLE storage_objects ADD FOREIGN KEY(library_id,object_key)
 REFERENCES attachment_physical_objects(library_id,object_key) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX ON storage_objects(library_id,object_key);
CREATE TABLE attachment_asset_owners (
 library_id text NOT NULL, relative_path text NOT NULL,
 space_id text NOT NULL REFERENCES spaces(id),
 document_id text REFERENCES documents(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
 PRIMARY KEY(library_id,relative_path),
 FOREIGN KEY(library_id,relative_path) REFERENCES storage_objects(library_id,relative_path) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE attachment_lifecycle (
 attachment_id text PRIMARY KEY REFERENCES attachments(id) DEFERRABLE INITIALLY DEFERRED,
 revision bigint NOT NULL DEFAULT 1 CHECK(revision>0),
 deleted_at timestamptz,
 recovery_until timestamptz,
 saved_references jsonb NOT NULL DEFAULT '[]',
 media_json jsonb,
 preview_status text NOT NULL DEFAULT 'pending' CHECK(preview_status IN ('pending','ready','unsupported','failed'))
);
CREATE TABLE attachment_retained_paths (
 library_id text NOT NULL, relative_path text NOT NULL, retain_until timestamptz NOT NULL,
 PRIMARY KEY(library_id,relative_path),
 FOREIGN KEY(library_id,relative_path) REFERENCES storage_objects(library_id,relative_path) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE attachment_upload_sessions (
 id text PRIMARY KEY, library_id text NOT NULL REFERENCES libraries(id),
 space_id text NOT NULL REFERENCES spaces(id), document_id text NOT NULL REFERENCES documents(id),
 key_id text NOT NULL REFERENCES api_keys(id), connection_id text NOT NULL REFERENCES api_connections(id),
 staging_key text NOT NULL UNIQUE, filename text NOT NULL, mime_type text,
 expected_bytes bigint NOT NULL CHECK(expected_bytes>=0), expected_sha256 text NOT NULL CHECK(expected_sha256 ~ '^[0-9a-f]{64}$'),
 replacement_id text REFERENCES attachments(id), expected_revision text,
 expires_at timestamptz NOT NULL, completed_at timestamptz, result_id text,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON attachment_upload_sessions(library_id,expires_at) WHERE completed_at IS NULL;
CREATE TABLE attachment_object_deletions (
 object_key text PRIMARY KEY, queued_at timestamptz NOT NULL DEFAULT now(),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0)
);


-- Staging is private to the authenticated account. Retained until committed/account cleanup.
CREATE TABLE library_migrations(
 library_id text NOT NULL REFERENCES libraries(id),id text NOT NULL,device_id text NOT NULL REFERENCES devices(id),
 expected jsonb NOT NULL,kind text NOT NULL CHECK(kind IN ('legacy','transaction')),status text NOT NULL DEFAULT 'staging' CHECK(status IN ('staging','committed')),
 receipt jsonb,created_at timestamptz NOT NULL DEFAULT now(),committed_at timestamptz,
 PRIMARY KEY(library_id,id)
);
CREATE TABLE library_migration_rows(
 library_id text NOT NULL,migration_id text NOT NULL,record_name text NOT NULL,encoded bytea NOT NULL,
 PRIMARY KEY(library_id,migration_id,record_name),
 FOREIGN KEY(library_id,migration_id) REFERENCES library_migrations(library_id,id) ON DELETE CASCADE
);
CREATE TABLE library_migration_assets(
 library_id text NOT NULL,migration_id text NOT NULL,path text NOT NULL,encoded bytea NOT NULL,
 object_key text NOT NULL,sha256 text NOT NULL,byte_count bigint NOT NULL CHECK(byte_count>=0),
 PRIMARY KEY(library_id,migration_id,path),
 FOREIGN KEY(library_id,migration_id) REFERENCES library_migrations(library_id,id) ON DELETE CASCADE,
 FOREIGN KEY(library_id,object_key) REFERENCES attachment_physical_objects(library_id,object_key)
);
CREATE TABLE sync_device_rebindings(
 library_id text NOT NULL REFERENCES libraries(id),old_device_id text NOT NULL REFERENCES devices(id),new_device_id text NOT NULL REFERENCES devices(id),
 rebound_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(library_id,old_device_id),
 CHECK(old_device_id<>new_device_id)
);


-- Documentation sessions never carry integration API or native-session authority.
CREATE TABLE connect_doc_views (
 id text PRIMARY KEY,
 library_id text NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
 device_id text NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
 connection_id text NOT NULL REFERENCES api_connections(id) ON DELETE CASCADE,
 key_id text NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
 key_digest text NOT NULL,
 execution_enabled boolean NOT NULL DEFAULT false,
 ticket_digest text NOT NULL UNIQUE,
 ticket_until timestamptz NOT NULL,
 browser_digest text UNIQUE,
 browser_until timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((browser_digest IS NULL) = (browser_until IS NULL))
);
CREATE INDEX ON connect_doc_views(library_id,created_at);


-- Infrastructure bookkeeping contains no document content.
CREATE TABLE infrastructure_heartbeat (
 name text PRIMARY KEY,
 status text NOT NULL CHECK(status IN ('ok','error')),
 checked_at timestamptz NOT NULL,
 last_success_at timestamptz,
 elapsed_ms bigint NOT NULL CHECK(elapsed_ms>=0)
);
CREATE TABLE infrastructure_backups (
 id text PRIMARY KEY,
 started_at timestamptz NOT NULL DEFAULT now(),
 completed_at timestamptz,
 manifest_key text,
 status text NOT NULL CHECK(status IN ('running','verified','failed','pruning','pruned')),
 object_count bigint,
 total_bytes bigint,
 prune_started_at timestamptz,
 pruned_at timestamptz
);


-- Installed after the attachment schema. Transactional change capture for all synchronized records.
CREATE OR REPLACE FUNCTION sync_owner(t text,r jsonb,OUT library_id text,OUT space_id text,OUT category text,OUT required_categories text[])
LANGUAGE plpgsql AS $$
DECLARE doc jsonb; doc_id text; collection_id text; task_id text; ancestor_template boolean; ancestor_daily boolean;
BEGIN
 required_categories:=ARRAY[]::text[];
 CASE t
 WHEN 'spaces' THEN library_id:=r->>'libraryID';space_id:=r->>'id';
 WHEN 'librarySpaceDefaults' THEN library_id:=r->>'libraryID';
 WHEN 'documentStyles' THEN library_id:=r->>'libraryID';category:='styles';
 WHEN 'folders' THEN space_id:=r->>'spaceID';category:='folders';
 WHEN 'templates' THEN space_id:=r->>'spaceID';category:='templates';
 WHEN 'dailyNoteSettings' THEN space_id:=r->>'spaceID';category:='daily_notes';
 WHEN 'documents' THEN doc:=r;
 WHEN 'collectionFields','collectionViews' THEN
   collection_id:=r->>'collectionID';
   SELECT c."documentID" INTO doc_id FROM collections c WHERE c.id=collection_id;
   category:='collections';
 WHEN 'taskCompletions' THEN
   task_id:=r->>'taskID';
   SELECT tsk."documentID" INTO doc_id FROM "documentTasks" tsk WHERE tsk.id=task_id;
   category:='tasks';
 WHEN 'documentTagRecords' THEN space_id:=r->>'spaceID'; -- only document-scoped tag occurrences emit external events
 ELSE
   doc_id:=r->>'documentID';
   category:=CASE
     WHEN t IN ('attachments','attachmentLifecycle') THEN 'attachments'
     WHEN t IN ('collections','collectionEntries','collectionValues') THEN 'collections'
     WHEN t IN ('documentTasks','documentTaskReferences') THEN 'tasks'
     WHEN t IN ('documentTagOccurrences','taggedBlocks') THEN 'tags'
     ELSE NULL END;
 END CASE;
 IF doc IS NULL AND doc_id IS NOT NULL THEN
  SELECT to_jsonb(d) INTO doc FROM documents d WHERE d.id=doc_id;
 END IF;
 IF doc IS NOT NULL THEN
  space_id:=doc->>'spaceID';
  -- A descendant inherits the daily-note/template visibility of its ancestors.
  WITH RECURSIVE parents(id,parent_id,is_template,is_daily) AS (
   SELECT d.id,d."parentDocumentID",d."templateID" IS NOT NULL,d."dailyNoteDate" IS NOT NULL FROM documents d WHERE d.id=doc->>'parentDocumentID' AND d."spaceID"=space_id
   UNION SELECT p.id,p."parentDocumentID",p."templateID" IS NOT NULL,p."dailyNoteDate" IS NOT NULL FROM documents p JOIN parents c ON p.id=c.parent_id WHERE p."spaceID"=space_id
  ) SELECT coalesce(bool_or(is_template),false),coalesce(bool_or(is_daily),false) INTO ancestor_template,ancestor_daily FROM parents;
  ancestor_template:=ancestor_template OR doc->>'templateID' IS NOT NULL;
  ancestor_daily:=ancestor_daily OR doc->>'dailyNoteDate' IS NOT NULL;
  IF t='documents' THEN
   category:=CASE WHEN ancestor_template THEN 'templates' WHEN ancestor_daily THEN 'daily_notes' ELSE 'documents' END;
  END IF;
  IF category IS NOT NULL THEN
   required_categories:=ARRAY['documents'];
   IF ancestor_template THEN required_categories:=array_append(required_categories,'templates'); END IF;
   IF ancestor_daily THEN required_categories:=array_append(required_categories,'daily_notes'); END IF;
  END IF;
 END IF;
 IF category IN ('daily_notes','tasks','collections','attachments') AND NOT 'documents'=ANY(required_categories) THEN required_categories:=array_append(required_categories,'documents'); END IF;
 IF category='tags' THEN required_categories:=required_categories||ARRAY['documents','blocks','tags']; END IF;
 IF library_id IS NULL AND space_id IS NOT NULL THEN SELECT s."libraryID" INTO library_id FROM spaces s WHERE s.id=space_id; END IF;
END $$;

-- Preserve only storage paths belonging to this Library and actually present in the archived data.
CREATE OR REPLACE FUNCTION sync_pin_conflict_assets(lid text,document jsonb) RETURNS void LANGUAGE sql AS $$
 INSERT INTO sync_conflict_assets(library_id,relative_path)
 SELECT DISTINCT o.library_id,o.relative_path
 FROM jsonb_path_query(document,'$.** ? (@.type() == "string")') AS strings(value)
 JOIN storage_objects o ON o.library_id=lid AND o.relative_path=(strings.value #>> '{}')
 ON CONFLICT DO NOTHING;
$$;

CREATE OR REPLACE FUNCTION sync_emit(lid text,sid text,resource_name text,key_json jsonb,row_json jsonb,is_deleted boolean,event_type text,cat text,requirements text[],keep_record boolean DEFAULT true,baseline boolean DEFAULT false)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE next_cursor bigint; next_revision bigint; entry jsonb; edit_at timestamptz; source text; previous sync_records%ROWTYPE;
BEGIN
 IF lid IS NULL THEN RAISE EXCEPTION 'sync ownership missing for %',resource_name; END IF;
 -- Same advisory lock as the resource services, so commit order cannot overtake cursor order.
 PERFORM pg_advisory_xact_lock(hashtextextended('resource:'||lid,0));
 INSERT INTO sync_heads(library_id) VALUES(lid) ON CONFLICT DO NOTHING;
 UPDATE sync_heads SET cursor=cursor+1 WHERE library_id=lid RETURNING cursor INTO next_cursor;
 -- A per-record ledger revision is monotonic even for tables lacking a native revision field.
 IF keep_record THEN
  SELECT revision+1 INTO next_revision FROM sync_records WHERE library_id=lid AND resource=resource_name AND record_key=key_json;
 ELSE
  next_revision:=next_cursor;
 END IF;
 next_revision:=coalesce(next_revision,1);
 edit_at:=coalesce(nullif(current_setting('penned.edit_time',true),'')::timestamptz,clock_timestamp());
 source:=coalesce(nullif(current_setting('penned.edit_source',true),''),'server');
 IF baseline AND row_json->>'updatedAt' IS NOT NULL THEN
  edit_at:=least((row_json->>'updatedAt')::timestamptz,clock_timestamp());
 END IF;
 IF keep_record THEN
  SELECT * INTO previous FROM sync_records WHERE library_id=lid AND resource=resource_name AND record_key=key_json;
  IF FOUND THEN
   -- Derived writes must never regress the timestamp of a previously newer record.
   IF previous.changed_at>edit_at THEN edit_at:=previous.changed_at;source:=previous.edit_source; END IF;
   IF current_setting('penned.archive_conflict',true)='on' AND previous.payload IS DISTINCT FROM row_json THEN
    INSERT INTO sync_conflict_versions(library_id,resource,record_key,revision,payload,deleted,changed_at,edit_source)
    VALUES(lid,resource_name,key_json,previous.revision,previous.payload,previous.deleted,previous.changed_at,previous.edit_source) ON CONFLICT DO NOTHING;
    PERFORM sync_pin_conflict_assets(lid,previous.payload);
   END IF;
  END IF;
 END IF;
 INSERT INTO sync_changes(library_id,cursor,transaction_id,resource,record_key,revision,deleted,payload,space_id,category,required_categories,event_kind,native_visible,changed_at,edit_source)
 VALUES(lid,next_cursor,txid_current(),resource_name,key_json,next_revision,is_deleted,CASE WHEN is_deleted THEN NULL ELSE row_json END,sid,cat,requirements,event_type,keep_record,edit_at,source);
 IF keep_record THEN
  INSERT INTO sync_records(library_id,resource,record_key,revision,deleted,payload,space_id,category,required_categories,cursor,changed_at,edit_source)
  VALUES(lid,resource_name,key_json,next_revision,is_deleted,CASE WHEN is_deleted THEN NULL ELSE row_json END,sid,cat,requirements,next_cursor,edit_at,source)
  ON CONFLICT(library_id,resource,record_key) DO UPDATE SET revision=excluded.revision,deleted=excluded.deleted,payload=excluded.payload,space_id=excluded.space_id,category=excluded.category,required_categories=excluded.required_categories,cursor=excluded.cursor,updated_at=now(),changed_at=excluded.changed_at,edit_source=excluded.edit_source;
 END IF;
 IF NOT baseline AND cat IS NOT NULL AND (sid IS NOT NULL OR cat='styles') THEN
  entry:=jsonb_build_object('resource',resource_name,'category',cat,'key',key_json,'revision',next_revision::text,'event',event_type,'occurredAt',now(),'spaceID',sid,'requiredCategories',requirements);
  INSERT INTO webhook_deliveries(subscription_id,library_id,cursor,event,subscription_revision)
  SELECT w.id,lid,next_cursor,entry||jsonb_build_object('spaceID',w.space_id),w.revision FROM webhook_subscriptions w
   JOIN api_keys k ON k.id=w.key_id AND k.connection_id=w.connection_id
   JOIN api_connections c ON c.id=w.connection_id AND c."spaceID"=w.space_id
   JOIN libraries l ON l.id=lid JOIN accounts a ON a.owner_key=l."ownerKey"
  WHERE w.library_id=lid AND (w.space_id=sid OR (sid IS NULL AND cat='styles')) AND w.enabled AND w.revoked_at IS NULL
   AND k.revoked_at IS NULL AND c.revoked_at IS NULL AND a.status='active' AND c."ownerKey"=l."ownerKey"
   AND cat=ANY(w.categories) AND k.permissions->>cat IN ('read','read_write')
   AND NOT EXISTS(SELECT 1 FROM unnest(requirements) AS needed(name) WHERE coalesce(k.permissions->>needed.name,'') NOT IN ('read','read_write'));
 END IF;
 -- PostgreSQL delivers NOTIFY only after commit. No document bytes are carried.
 PERFORM pg_notify('penned_sync',lid);
 RETURN next_cursor;
END $$;

CREATE OR REPLACE FUNCTION sync_block_nodes(root jsonb)
RETURNS TABLE(block_id text,node jsonb) LANGUAGE sql IMMUTABLE AS $$
 WITH RECURSIVE nodes(n) AS (
  SELECT root UNION ALL SELECT child.value FROM nodes CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(n->'content')='array' THEN n->'content' ELSE '[]'::jsonb END) child
 ) SELECT n->'attrs'->>'id',n FROM nodes WHERE n->>'type' NOT IN ('doc','text') AND n->'attrs'->>'id' IS NOT NULL
$$;
CREATE OR REPLACE FUNCTION sync_capture_row() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE before_row jsonb; after_row jsonb; key_json jsonb; old_owner record; new_owner record; kind text; block record; requirements text[]; old_hidden boolean:=false; new_hidden boolean:=false;
BEGIN
 before_row:=CASE WHEN TG_OP='INSERT' THEN NULL ELSE to_jsonb(OLD) END;
 after_row:=CASE WHEN TG_OP='DELETE' THEN NULL ELSE to_jsonb(NEW) END;
 IF before_row IS NOT NULL AND before_row=after_row THEN RETURN NEW; END IF;
 SELECT jsonb_object_agg(k,coalesce(after_row,before_row)->k) INTO key_json FROM unnest(TG_ARGV) AS x(k);
 IF before_row IS NOT NULL THEN SELECT * INTO old_owner FROM sync_owner(TG_TABLE_NAME,before_row); END IF;
 IF after_row IS NOT NULL THEN SELECT * INTO new_owner FROM sync_owner(TG_TABLE_NAME,after_row); END IF;
 IF before_row IS NOT NULL AND after_row IS NOT NULL THEN
  IF old_owner.library_id IS DISTINCT FROM new_owner.library_id THEN RAISE EXCEPTION 'cross-library resource transfer requires explicit migration'; END IF;
  IF EXISTS(SELECT 1 FROM unnest(TG_ARGV) AS x(k) WHERE before_row->k IS DISTINCT FROM after_row->k) THEN RAISE EXCEPTION 'sync record identity is immutable'; END IF;
 END IF;
 IF TG_TABLE_NAME='documents' THEN
  old_hidden:=coalesce((before_row->>'isTrashed')::boolean,false) OR coalesce((before_row->>'isArchived')::boolean,false);
  new_hidden:=coalesce((after_row->>'isTrashed')::boolean,false) OR coalesce((after_row->>'isArchived')::boolean,false);
 END IF;
 IF TG_OP='DELETE' THEN
  PERFORM sync_emit(old_owner.library_id,old_owner.space_id,TG_TABLE_NAME,key_json,NULL,true,'deleted',CASE WHEN old_hidden THEN NULL ELSE old_owner.category END,old_owner.required_categories);
 ELSE
  kind:=CASE WHEN TG_OP='INSERT' THEN 'created' ELSE 'updated' END;
  IF TG_OP='UPDATE' THEN
   IF old_owner.space_id IS DISTINCT FROM new_owner.space_id OR old_owner.category IS DISTINCT FROM new_owner.category THEN
    PERFORM sync_emit(old_owner.library_id,old_owner.space_id,TG_TABLE_NAME,key_json,NULL,true,'deleted',old_owner.category,old_owner.required_categories);
    kind:='created';
   END IF;
  END IF;
  -- Trash remains a recoverable native row, not a permanent tombstone. External
  -- readers see removal or reappearance rather than an inaccessible ordinary update.
  IF new_hidden AND TG_OP='UPDATE' AND NOT old_hidden THEN
   PERFORM sync_emit(new_owner.library_id,new_owner.space_id,TG_TABLE_NAME,key_json,after_row,false,'deleted',old_owner.category,old_owner.required_categories);
  ELSE
   IF old_hidden AND NOT new_hidden THEN kind:='created'; END IF;
   PERFORM sync_emit(new_owner.library_id,new_owner.space_id,TG_TABLE_NAME,key_json,after_row,false,kind,CASE WHEN new_hidden THEN NULL ELSE new_owner.category END,new_owner.required_categories);
  END IF;
 END IF;
 IF TG_TABLE_NAME='documents' THEN
  IF TG_OP='DELETE' THEN requirements:=old_owner.required_categories||ARRAY['blocks']; ELSE requirements:=new_owner.required_categories||ARRAY['blocks']; END IF;
  FOR block IN SELECT coalesce(a.block_id,b.block_id) AS id,a.node AS old_node,b.node AS new_node
    FROM sync_block_nodes(CASE WHEN old_hidden THEN NULL ELSE before_row->'tipTapJSON' END) a FULL JOIN sync_block_nodes(CASE WHEN new_hidden THEN NULL ELSE after_row->'tipTapJSON' END) b USING(block_id)
    WHERE a.node IS DISTINCT FROM b.node
  LOOP
   IF TG_OP='DELETE' THEN
    PERFORM sync_emit(old_owner.library_id,old_owner.space_id,'blocks',jsonb_build_object('documentID',before_row->>'id','id',block.id),NULL,true,'deleted','blocks',requirements,false);
   ELSE
    PERFORM sync_emit(new_owner.library_id,new_owner.space_id,'blocks',jsonb_build_object('documentID',after_row->>'id','id',block.id),CASE WHEN block.new_node IS NULL THEN NULL ELSE '{}'::jsonb END,block.new_node IS NULL,CASE WHEN block.new_node IS NULL THEN 'deleted' WHEN block.old_node IS NULL THEN 'created' ELSE 'updated' END,'blocks',requirements,false);
   END IF;
  END LOOP;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;

CREATE OR REPLACE FUNCTION sync_capture_attachment_lifecycle() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE record_json jsonb; owner_info record; kind text;
BEGIN
 -- Actual physical record deletion is captured by attachments DELETE; do not duplicate tombstones.
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 IF TG_OP='UPDATE' AND OLD.revision=NEW.revision AND OLD.deleted_at IS NOT DISTINCT FROM NEW.deleted_at AND OLD.preview_status=NEW.preview_status THEN RETURN NEW; END IF;
 SELECT to_jsonb(a)||jsonb_build_object('attachmentRevision',NEW.revision::text,'deletedAt',NEW.deleted_at,'previewStatus',NEW.preview_status,'media',NEW.media_json) INTO record_json FROM attachments a WHERE a.id=NEW.attachment_id;
 IF record_json IS NULL THEN RAISE EXCEPTION 'attachment lifecycle without record'; END IF;
 SELECT * INTO owner_info FROM sync_owner('attachments',record_json);
 kind:=CASE WHEN NEW.deleted_at IS NOT NULL THEN 'deleted' ELSE 'updated' END;
 IF TG_OP='UPDATE' THEN IF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL THEN kind:='created'; END IF; END IF;
 PERFORM sync_emit(owner_info.library_id,owner_info.space_id,'attachments',jsonb_build_object('id',NEW.attachment_id),record_json,false,kind,owner_info.category,owner_info.required_categories);
 RETURN NEW;
END $$;
CREATE TRIGGER sync_attachment_lifecycle AFTER INSERT OR UPDATE OR DELETE ON attachment_lifecycle FOR EACH ROW EXECUTE FUNCTION sync_capture_attachment_lifecycle();

-- Baseline population is idempotent and only imports existing authorized rows absent from the ledger.
-- It never emits webhook events for historical records, and does not overwrite tombstones.
CREATE OR REPLACE FUNCTION sync_seed_library(lid text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE t text; row_json jsonb; k jsonb; owner_info record; keys text[]; seeded bigint:=0;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('resource:'||lid,0));
 IF EXISTS(SELECT 1 FROM sync_bootstrapped_libraries WHERE library_id=lid) THEN RETURN 0; END IF;
 INSERT INTO sync_heads(library_id) VALUES(lid) ON CONFLICT DO NOTHING;
 FOREACH t IN ARRAY ARRAY['spaces','librarySpaceDefaults','folders','templates','documents','documentSnapshots','attachments','documentStyles','collections','collectionFields','collectionViews','collectionEntries','collectionValues','documentTasks','taskCompletions','dailyNoteSettings','calendarEventNotes','documentTaskReferences','documentTagRecords','taggedBlocks','documentTagOccurrences']
 LOOP
  keys:=CASE t WHEN 'librarySpaceDefaults' THEN ARRAY['libraryID'] WHEN 'dailyNoteSettings' THEN ARRAY['spaceID'] WHEN 'collectionEntries' THEN ARRAY['documentID'] WHEN 'collectionValues' THEN ARRAY['documentID','fieldID'] WHEN 'documentTaskReferences' THEN ARRAY['documentID','blockID'] WHEN 'taggedBlocks' THEN ARRAY['documentID','blockID'] WHEN 'documentTagOccurrences' THEN ARRAY['documentID','occurrenceID'] ELSE ARRAY['id'] END;
  -- Static table allowlist above. Derive ownership for each candidate in SQL before returning it.
  FOR row_json IN EXECUTE format('SELECT to_jsonb(r) FROM %I r CROSS JOIN LATERAL sync_owner(%L,to_jsonb(r)) o WHERE o.library_id=$1',t,t) USING lid
  LOOP
   IF t='attachments' THEN
    row_json:=row_json||coalesce((SELECT jsonb_build_object('attachmentRevision',l.revision::text,'deletedAt',l.deleted_at,'previewStatus',l.preview_status,'media',l.media_json) FROM attachment_lifecycle l WHERE l.attachment_id=row_json->>'id'),'{}'::jsonb);
   END IF;
   SELECT jsonb_object_agg(x,row_json->x) INTO k FROM unnest(keys) x;
   IF NOT EXISTS(SELECT 1 FROM sync_records WHERE library_id=lid AND resource=t AND record_key=k) THEN
    SELECT * INTO owner_info FROM sync_owner(t,row_json);
    PERFORM sync_emit(lid,owner_info.space_id,t,k,row_json,false,'created',owner_info.category,owner_info.required_categories,true,true);
    seeded:=seeded+1;
   END IF;
  END LOOP;
 END LOOP;
 INSERT INTO sync_bootstrapped_libraries(library_id) VALUES(lid) ON CONFLICT DO NOTHING;
 RETURN seeded;
END $$;


CREATE TRIGGER sync_capture AFTER INSERT OR UPDATE OR DELETE ON "attachments" FOR EACH ROW EXECUTE FUNCTION sync_capture_row('id');

CREATE TRIGGER sync_capture AFTER INSERT OR UPDATE OR DELETE ON "calendarEventNotes" FOR EACH ROW EXECUTE FUNCTION sync_capture_row('id');

CREATE TRIGGER sync_capture AFTER INSERT OR UPDATE OR DELETE ON "collectionEntries" FOR EACH ROW EXECUTE FUNCTION sync_capture_row('documentID');

CREATE TRIGGER sync_capture AFTER INSERT OR UPDATE OR DELETE ON "collectionFields" FOR EACH ROW EXECUTE FUNCTION sync_capture_row('id');

CREATE TRIGGER sync_capture AFTER INSERT OR UPDATE OR DELETE ON "collectionValues" FOR EACH ROW EXECUTE FUNCTION sync_capture_row('documentID', 'fieldID');

CREATE TRIGGER sync_capture AFTER INSERT OR UPDATE OR DELETE ON "collectionViews" FOR EACH ROW EXECUTE FUNCTION sync_capture_row('id');

CREATE TRIGGER sync_capture AFTER INSERT OR UPDATE OR DELETE ON "collections" FOR EACH ROW EXECUTE FUNCTION sync_capture_row('id');

CREATE TRIGGER sync_capture AFTER INSERT OR UPDATE OR DELETE ON "dailyNoteSettings" FOR EACH ROW EXECUTE FUNCTION sync_capture_row('spaceID');

CREATE TRIGGER sync_capture AFTER INSERT OR UPDATE OR DELETE ON "documentSnapshots" FOR EACH ROW EXECUTE FUNCTION sync_capture_row('id');

CREATE TRIGGER sync_capture AFTER INSERT OR UPDATE OR DELETE ON "documentStyles" FOR EACH ROW EXECUTE FUNCTION sync_capture_row('id');

CREATE TRIGGER sync_capture AFTER INSERT OR UPDATE OR DELETE ON "documentTagOccurrences" FOR EACH ROW EXECUTE FUNCTION sync_capture_row('documentID', 'occurrenceID');

CREATE TRIGGER sync_capture AFTER INSERT OR UPDATE OR DELETE ON "documentTagRecords" FOR EACH ROW EXECUTE FUNCTION sync_capture_row('id');

CREATE TRIGGER sync_capture AFTER INSERT OR UPDATE OR DELETE ON "documentTaskReferences" FOR EACH ROW EXECUTE FUNCTION sync_capture_row('documentID', 'blockID');

CREATE TRIGGER sync_capture AFTER INSERT OR UPDATE OR DELETE ON "documentTasks" FOR EACH ROW EXECUTE FUNCTION sync_capture_row('id');

CREATE TRIGGER sync_capture AFTER INSERT OR UPDATE OR DELETE ON "documents" FOR EACH ROW EXECUTE FUNCTION sync_capture_row('id');

CREATE TRIGGER sync_capture AFTER INSERT OR UPDATE OR DELETE ON "folders" FOR EACH ROW EXECUTE FUNCTION sync_capture_row('id');

CREATE TRIGGER sync_capture AFTER INSERT OR UPDATE OR DELETE ON "librarySpaceDefaults" FOR EACH ROW EXECUTE FUNCTION sync_capture_row('libraryID');

CREATE TRIGGER sync_capture AFTER INSERT OR UPDATE OR DELETE ON "spaces" FOR EACH ROW EXECUTE FUNCTION sync_capture_row('id');

CREATE TRIGGER sync_capture AFTER INSERT OR UPDATE OR DELETE ON "taggedBlocks" FOR EACH ROW EXECUTE FUNCTION sync_capture_row('documentID', 'blockID');

CREATE TRIGGER sync_capture AFTER INSERT OR UPDATE OR DELETE ON "taskCompletions" FOR EACH ROW EXECUTE FUNCTION sync_capture_row('id');

CREATE TRIGGER sync_capture AFTER INSERT OR UPDATE OR DELETE ON "templates" FOR EACH ROW EXECUTE FUNCTION sync_capture_row('id');

ROLLBACK;
