import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {ActionError, assertJSON, fail, record, type Context, type JSONValue, type Registry, type Shortcut, type Step, type Values} from './types.js';
import {validateShortcut} from './runtime.js';

export type Transaction = <T>(work: (db: PoolClient) => Promise<T>) => Promise<T>;
export type Changed = (db: PoolClient, spaceID: string, id: string, operation: 'save' | 'delete') => Promise<void>;
export async function requireSpace(db: PoolClient, context: Pick<Context, 'accountID' | 'spaceID'>): Promise<void> {
  const row = await db.query('SELECT s.id FROM spaces s JOIN libraries l ON l.id=s."libraryID" JOIN accounts a ON a.owner_key=l."ownerKey" WHERE s.id=$1 AND l."ownerKey"=$2 AND a.status=\'active\' AND NOT s."isArchived" FOR SHARE OF s,l,a', [context.spaceID, context.accountID]);
  if (!row.rowCount) fail('space_unavailable');
}
function shortcut(row: {definition: Shortcut; revision: string}): Shortcut {return {...row.definition, revision: String(row.revision)};}
export class ShortcutRepository {
  constructor(private readonly transaction: Transaction, private readonly registry: Registry, private readonly changed: Changed) {}
  async list(context: Context, options: {query?: string; type?: 'standard' | 'helper'; favorite?: boolean; folderID?: string; cursor?: string; limit?: number} = {}): Promise<{data: Shortcut[]; nextCursor: string | null}> {
    const limit = options.limit ?? 50; if (!Number.isInteger(limit) || limit < 1 || limit > 100) fail('invalid_limit');
    return this.transaction(async db => {
      await requireSpace(db, context);
      const result = await db.query(`SELECT definition,revision FROM automation_shortcuts WHERE space_id=$1 AND ($2::text IS NULL OR id>$2) AND ($3::text IS NULL OR definition->>'type'=$3) AND ($4::boolean IS NULL OR (definition->>'favorite')::boolean=$4) AND ($5::text IS NULL OR definition->>'folderID'=$5) AND ($6::text IS NULL OR position(lower($6) in lower(definition->>'name'))>0) ORDER BY id LIMIT $7`, [context.spaceID, options.cursor ?? null, options.type ?? null, options.favorite ?? null, options.folderID ?? null, options.query ?? null, limit + 1]);
      const rows = result.rows.slice(0, limit).map(shortcut); return {data: rows, nextCursor: result.rows.length > limit ? rows.at(-1)?.id ?? null : null};
    });
  }
  async get(context: Context, id: string): Promise<Shortcut> {
    return this.transaction(async db => {await requireSpace(db, context); const r = await db.query('SELECT definition,revision FROM automation_shortcuts WHERE id=$1 AND space_id=$2', [id, context.spaceID]); if (!r.rowCount) fail('shortcut_not_found'); return shortcut(r.rows[0]);});
  }
  async save(context: Context, definition: Shortcut, expectedRevision: string | null): Promise<Shortcut> {
    validateShortcut(definition, this.registry);
    if (definition.spaceID !== context.spaceID) fail('space_mismatch');
    return this.transaction(async db => {
      await requireSpace(db, context);
      const d = structuredClone(definition); d.updatedAt = new Date().toISOString();
      if (expectedRevision === null) {
        d.revision = '1'; d.createdAt = d.updatedAt;
        const inserted = await db.query('INSERT INTO automation_shortcuts(id,space_id,definition) VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING RETURNING id', [d.id, context.spaceID, JSON.stringify(d)]);
        if (!inserted.rowCount) fail('shortcut_exists');
      } else {
        if (!/^[1-9][0-9]*$/.test(expectedRevision)) fail('invalid_revision');
        const r = await db.query('UPDATE automation_shortcuts SET definition=jsonb_set($3::jsonb,\'{createdAt}\',to_jsonb(definition->>\'createdAt\')),revision=revision+1,updated_at=now() WHERE id=$1 AND space_id=$2 AND revision=$4::bigint RETURNING revision,created_at', [d.id, context.spaceID, JSON.stringify(d), expectedRevision]);
        if (!r.rowCount) fail('stale_revision'); d.revision = String(r.rows[0].revision); d.createdAt = new Date(r.rows[0].created_at).toISOString();
      }
      await this.changed(db, context.spaceID, d.id, 'save'); return d;
    });
  }
  async delete(context: Context, id: string, expectedRevision: string): Promise<void> {
    if (!/^[1-9][0-9]*$/.test(expectedRevision)) fail('invalid_revision');
    await this.transaction(async db => {await requireSpace(db, context); const r = await db.query('DELETE FROM automation_shortcuts WHERE id=$1 AND space_id=$2 AND revision=$3::bigint RETURNING id', [id, context.spaceID, expectedRevision]); if (!r.rowCount) fail('stale_revision'); await this.changed(db, context.spaceID, id, 'delete');});
  }
  async duplicate(context: Context, id: string): Promise<Shortcut> {return this.save(context, duplicateShortcut(await this.get(context, id)), null);}
}

export function dependencies(shortcut: Shortcut): string[] {
  const ids = new Set<string>();
  const visit = (steps: Step[]) => {for (const s of steps) {
    if (['control.helper', 'control.shortcut'].includes(s.actionID)) {
      const ref = s.parameters.shortcutID;
      if (typeof ref === 'string') ids.add(ref);
      else if (record(ref) && ref.$source === 'literal' && typeof ref.value === 'string') ids.add(ref.value);
    }
    visit(s.body ?? []); visit(s.otherwise ?? []);
  }};
  visit(shortcut.steps); return [...ids].sort();
}
export function duplicateShortcut(original: Shortcut, id: string = randomUUID()): Shortcut {
  const result = structuredClone(original), mapping = new Map<string, string>();
  const visit = (steps: Step[]) => {for (const step of steps) {mapping.set(step.id, randomUUID()); visit(step.body ?? []); visit(step.otherwise ?? []);}};
  visit(result.steps);
  const remap = (value: JSONValue): JSONValue => {
    if (Array.isArray(value)) return value.map(remap);
    if (!record(value) || value.$source === 'literal') return value;
    const r = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, remap(v)])) as Values;
    if (r.$source === 'output' && typeof r.stepID === 'string') r.stepID = mapping.get(r.stepID) ?? r.stepID;
    return r;
  };
  const rewrite = (steps: Step[]) => {for (const s of steps) {s.id = mapping.get(s.id)!; s.parameters = remap(s.parameters) as Values; rewrite(s.body ?? []); rewrite(s.otherwise ?? []);}};
  rewrite(result.steps); result.outputBindings = remap(result.outputBindings) as Values;
  result.id = id; result.name += ' Copy'; result.revision = '1'; result.createdAt = result.updatedAt = new Date().toISOString(); return result;
}
export interface ShortcutPackage {format: 'penned-shortcuts'; version: 1; rootID: string; shortcuts: Shortcut[]}
export async function exportPackage(root: Shortcut, load: (id: string) => Promise<Shortcut>): Promise<ShortcutPackage> {
  const included = new Map<string, Shortcut>(), visiting = new Set<string>();
  const visit = async (s: Shortcut) => {
    if (visiting.has(s.id)) fail('circular_dependency');
    if (included.has(s.id)) return;
    if (s.spaceID !== root.spaceID) fail('space_mismatch');
    if (included.size + visiting.size >= 128) fail('dependency_limit_exceeded');
    visiting.add(s.id); for (const id of dependencies(s)) await visit(await load(id)); visiting.delete(s.id); included.set(s.id, s);
  };
  await visit(root); return {format: 'penned-shortcuts', version: 1, rootID: root.id, shortcuts: [...included.values()].map(s => structuredClone(s))};
}
export function importPackage(raw: unknown, spaceID: string, registry: Registry): {rootID: string; shortcuts: Shortcut[]; unresolvedResourceReferences: boolean; credentialsRequireAuthorization: true} {
  assertJSON(raw, 8388608);
  if (!record(raw) || raw.format !== 'penned-shortcuts' || raw.version !== 1 || !Array.isArray(raw.shortcuts) || raw.shortcuts.length > 128 || typeof raw.rootID !== 'string') return fail('invalid_shortcut_package');
  const source = raw.shortcuts as unknown as Shortcut[], ids = new Map<string, string>();
  for (const s of source) {validateShortcut(s, registry); if (ids.has(s.id)) fail('duplicate_shortcut'); ids.set(s.id, randomUUID());}
  if (!ids.has(raw.rootID)) return fail('missing_package_root');
  const shortcuts = source.map(s => {
    const copy = duplicateShortcut(s, ids.get(s.id)); copy.name = s.name; copy.spaceID = spaceID; copy.settings.trust = 'untrusted';
    copy.settings.allowsExternalExecution = false; copy.settings.allowDestructive = false; copy.settings.allowsAppleShortcuts = false;
    const visit = (steps: Step[]) => {for (const step of steps) {
      if (['control.helper', 'control.shortcut'].includes(step.actionID)) {
        const ref = step.parameters.shortcutID;
        if (typeof ref === 'string') step.parameters.shortcutID = ids.get(ref) ?? fail('missing_dependency');
        else if (record(ref) && ref.$source === 'literal' && typeof ref.value === 'string') ref.value = ids.get(ref.value) ?? fail('missing_dependency');
      }
      visit(step.body ?? []); visit(step.otherwise ?? []);
    }};
    visit(copy.steps); return copy;
  });
  // Resource and credential references are not silently rebound to the importing user's data.
  return {rootID: ids.get(raw.rootID)!, shortcuts, unresolvedResourceReferences: true, credentialsRequireAuthorization: true};
}
