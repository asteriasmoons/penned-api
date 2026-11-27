-- Read-only pre-commit/reconciliation checks. Each result must be empty.
-- These checks describe the transactional contract; no live data is touched by generation.
SELECT e."documentID" FROM "collectionEntries" e
JOIN collections c ON c.id=e."collectionID"
JOIN documents d ON d.id=e."documentID"
JOIN documents p ON p.id=c."documentID"
WHERE d."parentDocumentID" IS DISTINCT FROM c."documentID" OR d."spaceID"<>p."spaceID";

SELECT v."documentID",v."fieldID" FROM "collectionValues" v
JOIN "collectionEntries" e ON e."documentID"=v."documentID"
JOIN "collectionFields" f ON f.id=v."fieldID"
WHERE e."collectionID"<>f."collectionID";

SELECT c.id FROM collections c LEFT JOIN "collectionViews" v ON v.id=c."activeViewID"
WHERE v.id IS NULL OR v."collectionID"<>c.id;

SELECT t.id FROM templates t JOIN documents d ON d.id=t."rootDocumentID"
WHERE d."templateID" IS DISTINCT FROM t.id
AND NOT(d."templateID" IS NULL AND t.id='template-mode-'||d.id);

SELECT c.id FROM api_connections c JOIN spaces s ON s.id=c."spaceID"
JOIN libraries l ON l.id=s."libraryID" WHERE c."ownerKey"<>l."ownerKey";

SELECT c.device_id FROM device_sync_checkpoints c JOIN devices d ON d.id=c.device_id
JOIN libraries l ON l.id=c.library_id WHERE d.owner_key<>l."ownerKey";

SELECT o."occurrenceID" FROM "documentTagOccurrences" o
JOIN "documentTagRecords" t ON t.id=o."tagID"
JOIN documents d ON d.id=o."documentID" WHERE t."spaceID"<>d."spaceID";

SELECT r."documentID",r."blockID" FROM "documentTaskReferences" r
JOIN "documentTasks" t ON t.id=r."taskID"
JOIN documents d ON d.id=r."documentID" JOIN documents p ON p.id=t."documentID"
JOIN spaces s ON s.id=d."spaceID" JOIN spaces q ON q.id=p."spaceID"
WHERE s."libraryID"<>q."libraryID";

WITH RECURSIVE walk(id,parent,path,cycle) AS (
 SELECT id,"parentDocumentID",ARRAY[id],false FROM documents WHERE "parentDocumentID" IS NOT NULL
 UNION ALL SELECT p.id,p."parentDocumentID",w.path||p.id,p.id=ANY(w.path)
 FROM walk w JOIN documents p ON p.id=w.parent WHERE NOT w.cycle
) SELECT id FROM walk WHERE cycle;

WITH RECURSIVE walk(id,parent,path,cycle) AS (
 SELECT id,"parentFolderID",ARRAY[id],false FROM folders WHERE "parentFolderID" IS NOT NULL
 UNION ALL SELECT p.id,p."parentFolderID",w.path||p.id,p.id=ANY(w.path)
 FROM walk w JOIN folders p ON p.id=w.parent WHERE NOT w.cycle
) SELECT id FROM walk WHERE cycle;
