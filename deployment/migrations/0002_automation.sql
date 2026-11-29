-- Additive automation migration candidate. Apply through Penned's existing
-- reviewed migration workflow; this does not recreate any cloud tables.
CREATE TABLE automation_shortcuts (
  id text PRIMARY KEY,
  space_id text NOT NULL REFERENCES spaces(id),
  definition jsonb NOT NULL,
  revision bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (definition->>'id' = id),
  CHECK (definition->>'spaceID' = space_id),
  CHECK (definition->>'schemaVersion' = '1'),
  CHECK (definition->>'type' IN ('standard', 'helper'))
);
CREATE INDEX automation_shortcuts_space ON automation_shortcuts(space_id, updated_at, id);
CREATE TABLE automation_executions (
  id text PRIMARY KEY,
  shortcut_id text NOT NULL,
  space_id text NOT NULL REFERENCES spaces(id),
  principal text NOT NULL,
  authorization_hash text NOT NULL,
  request_key text NOT NULL,
  request_hash text NOT NULL,
  definition_revision bigint NOT NULL,
  state text NOT NULL CHECK (state IN ('pending','running','waitingForInput','completed','failed','cancelled','skipped')),
  result jsonb,
  cancel_requested boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(space_id, principal, request_key)
);
CREATE INDEX automation_executions_owner ON automation_executions(space_id, principal, created_at, id);
-- Definitions and run metadata are intentionally separate. Integrate new
-- resource change notifications through the existing cloud sync extension.
CREATE TABLE automation_action_receipts (
 space_id text NOT NULL REFERENCES spaces(id), principal text NOT NULL,
 request_key text NOT NULL, request_hash text NOT NULL, result jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(space_id,principal,request_key)
);
CREATE TABLE automation_credentials (
 id text PRIMARY KEY, space_id text NOT NULL REFERENCES spaces(id),
 label text NOT NULL, origin text NOT NULL, encrypted text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE automation_network_grants (
 space_id text NOT NULL REFERENCES spaces(id),principal text NOT NULL,
 shortcut_id text NOT NULL,origin text NOT NULL,
 PRIMARY KEY(space_id,principal,shortcut_id,origin)
);
CREATE TABLE automation_credential_grants (
 credential_id text NOT NULL REFERENCES automation_credentials(id) ON DELETE CASCADE,
 principal text NOT NULL,shortcut_id text NOT NULL,
 PRIMARY KEY(credential_id,principal,shortcut_id)
);

CREATE OR REPLACE FUNCTION sync_owner(t text,r jsonb,OUT library_id text,OUT space_id text,OUT category text,OUT required_categories text[])
LANGUAGE plpgsql AS $$
DECLARE doc jsonb; doc_id text; collection_id text; task_id text; ancestor_template boolean; ancestor_daily boolean;
BEGIN
 required_categories:=ARRAY[]::text[];
 CASE t
 WHEN 'automation_shortcuts' THEN space_id:=r->>'space_id';category:='shortcuts';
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

CREATE OR REPLACE FUNCTION automation_capture_shortcut() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r jsonb; lid text; sid text;
BEGIN
 r:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
 sid:=r->>'space_id'; SELECT "libraryID" INTO lid FROM spaces WHERE id=sid;
 PERFORM sync_emit(lid,sid,'automation_shortcuts',jsonb_build_object('id',r->>'id'),CASE WHEN TG_OP='DELETE' THEN NULL ELSE r END,TG_OP='DELETE',CASE WHEN TG_OP='DELETE' THEN 'deleted' WHEN TG_OP='INSERT' THEN 'created' ELSE 'updated' END,'shortcuts',ARRAY['shortcuts']);
 RETURN NULL;
END $$;
CREATE TRIGGER automation_sync_shortcut AFTER INSERT OR UPDATE OR DELETE ON automation_shortcuts FOR EACH ROW EXECUTE FUNCTION automation_capture_shortcut();
