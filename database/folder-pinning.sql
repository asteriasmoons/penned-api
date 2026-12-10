-- Additive native folder preference. Public API fields are unchanged.
ALTER TABLE folders ADD COLUMN IF NOT EXISTS "pinnedDocumentIDsJSON" text;
