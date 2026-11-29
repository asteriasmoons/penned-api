import {createHash, randomUUID} from 'node:crypto';
import type {FastifyInstance, FastifyRequest} from 'fastify';
import {ActionEngine} from './runtime.js';
import {canonical} from './values.js';
import {requireSpace, ShortcutRepository, type Transaction} from './repository.js';
import {ActionError, assertJSON, fail, record, type Context, type ExecutionResult, type Host, type Registry, type Shortcut, type Values} from './types.js';

export interface Principal {context: Context; id: string; authorizationHash: string; readDefinitions?: boolean}
export type Access = 'read' | 'write' | 'execute' | 'executionRead' | 'cancel';
export interface ServiceOptions {
  registry: Registry; repository: ShortcutRepository; transaction: Transaction;
  authenticate(request: FastifyRequest, access: Access): Promise<Principal>;
  host(principal: Principal): Host;
  authorizeExecution?(principal: Principal, shortcut: Shortcut): Promise<void>;
  redactHistoryOutputs?(outputs: Values, principal: Principal): Values;
}
export class ShortcutService {
  private readonly engines = new Map<string, ActionEngine>();
  constructor(private readonly options: ServiceOptions) {}
  async execute(principal: Principal, shortcutID: string, inputs: Values, requestKey: string): Promise<ExecutionResult> {
    if (!principal.id || typeof principal.authorizationHash !== 'string' || !principal.authorizationHash || principal.authorizationHash.length > 512) fail('invalid_principal');
    if (!/^[!-~]{1,128}$/.test(requestKey)) fail('invalid_idempotency_key');
    assertJSON(inputs);
    const shortcut = await this.options.repository.get(principal.context, shortcutID);
    await this.options.authorizeExecution?.(principal, shortcut);
    const hash = createHash('sha256').update(canonical({shortcutID, inputs})).digest('hex'), id = randomUUID();
    const receipt = await this.options.transaction(async db => {
      await requireSpace(db, principal.context);
      const inserted = await db.query(`INSERT INTO automation_executions(id,shortcut_id,space_id,principal,request_key,request_hash,definition_revision,authorization_hash,state) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'pending') ON CONFLICT(space_id,principal,request_key) DO NOTHING RETURNING *`, [id, shortcutID, principal.context.spaceID, principal.id, requestKey, hash, shortcut.revision, principal.authorizationHash]);
      const row = inserted.rows[0] ?? (await db.query('SELECT * FROM automation_executions WHERE space_id=$1 AND principal=$2 AND request_key=$3', [principal.context.spaceID, principal.id, requestKey])).rows[0];
      if (row.request_hash !== hash || row.authorization_hash !== principal.authorizationHash) fail('idempotency_key_conflict');
      return {row, created: !!inserted.rowCount};
    });
    if (!receipt.created) {
      if (receipt.row.result) return receipt.row.result;
      throw new ActionError('execution_already_submitted');
    }
    const baseHost = this.options.host(principal);
    const engine = new ActionEngine(this.options.registry, {
      supports: action => baseHost.supports(action),
      confirm: (action, invocation) => baseHost.confirm(action, invocation),
      api: (action, parameters, invocation) => baseHost.api(action, parameters, invocation),
      native: (action, parameters, invocation) => baseHost.native(action, parameters, invocation),
      network: (action, parameters, invocation) => baseHost.network(action, parameters, invocation),
      loadShortcut: (id, context, signal) => baseHost.loadShortcut(id, context, signal),
      loadButton: (documentID, blockID, context, signal) => baseHost.loadButton(documentID, blockID, context, signal),
      ...(baseHost.property ? {property: (reference: Values, invocation: Parameters<Host['authorize']>[1]) => baseHost.property!(reference, invocation)} : {}),
      ...(baseHost.progress ? {progress: (event: Parameters<NonNullable<Host['progress']>>[0]) => baseHost.progress!(event)} : {}),
      ...(baseHost.now ? {now: () => baseHost.now!()} : {}),
      ...(baseHost.random ? {random: () => baseHost.random!()} : {}),
      authorize: async (action, invocation) => {
        const cancelled = await this.options.transaction(async db => {
          await requireSpace(db, principal.context);
          const row = (await db.query('SELECT cancel_requested FROM automation_executions WHERE id=$1 AND space_id=$2 AND principal=$3', [id, principal.context.spaceID, principal.id])).rows[0];
          if (!row) fail('execution_not_found'); return row.cancel_requested;
        });
        if (cancelled) throw new ActionError('cancelled');
        await baseHost.authorize(action, invocation);
      },
    });
    this.engines.set(id, engine);
    try {
      await this.options.transaction(async db => {await requireSpace(db, principal.context); await db.query("UPDATE automation_executions SET state='running',updated_at=now() WHERE id=$1", [id]);});
      const result = await engine.run(shortcut, inputs, principal.context, {executionID: id});
      await this.options.transaction(async db => {
        await requireSpace(db, principal.context);
        // History opt-in applies to outputs, not to the durable completion receipt.
        const outputs = shortcut.settings.historyEnabled && this.options.redactHistoryOutputs ? this.options.redactHistoryOutputs(result.outputs, principal) : {};
        assertJSON(outputs);
        const stored = {...result, outputs};
        await db.query('UPDATE automation_executions SET state=$2,result=$3::jsonb,updated_at=now() WHERE id=$1', [id, result.state, JSON.stringify(stored)]);
      });
      return result;
    } catch (error) {
      const code = error instanceof ActionError ? error.code : 'execution_failed';
      await this.options.transaction(async db => {
        await requireSpace(db, principal.context);
        await db.query("UPDATE automation_executions SET state='failed',result=$2::jsonb,updated_at=now() WHERE id=$1 AND state IN ('pending','running','waitingForInput')", [id, JSON.stringify({executionID: id, shortcutID, state: 'failed', outputs: {}, error: {code}})]);
      });
      throw error;
    } finally {this.engines.delete(id);}
  }
  async status(principal: Principal, id: string): Promise<Values> {
    return this.options.transaction(async db => {
      await requireSpace(db, principal.context);
      const row = (await db.query('SELECT id,shortcut_id,state,result,cancel_requested,created_at,updated_at FROM automation_executions WHERE id=$1 AND space_id=$2 AND principal=$3 AND authorization_hash=$4', [id, principal.context.spaceID, principal.id, principal.authorizationHash])).rows[0];
      if (!row) fail('execution_not_found');
      if (['pending', 'running', 'waitingForInput'].includes(row.state) && !this.engines.has(id) && Date.now() - new Date(row.updated_at).getTime() > 600000) {
        row.state = 'failed';
        row.result = {executionID: id, shortcutID: row.shortcut_id, state: 'failed', outputs: {}, error: {code: 'execution_interrupted'}};
        await db.query("UPDATE automation_executions SET state='failed',result=$2::jsonb,updated_at=now() WHERE id=$1 AND state IN ('pending','running','waitingForInput')", [id, JSON.stringify(row.result)]);
      }
      return {id: row.id, shortcutID: row.shortcut_id, state: row.state, result: row.result ?? null, cancelRequested: row.cancel_requested, createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString()};
    });
  }
  async cancel(principal: Principal, id: string): Promise<void> {
    await this.options.transaction(async db => {
      await requireSpace(db, principal.context);
      const r = await db.query("UPDATE automation_executions SET cancel_requested=true,updated_at=now() WHERE id=$1 AND space_id=$2 AND principal=$3 AND state IN ('pending','running','waitingForInput') RETURNING id", [id, principal.context.spaceID, principal.id]);
      if (!r.rowCount) fail('execution_not_cancellable');
    });
    this.engines.get(id)?.cancel(id);
  }
  compatibility(principal: Principal, shortcut: Shortcut) {return new ActionEngine(this.options.registry, this.options.host(principal)).compatibility(shortcut, principal.context);}
}

export function registerShortcutRoutes(app: FastifyInstance, options: ServiceOptions, prefix = '/v1'): ShortcutService {
  const service = new ShortcutService(options), repository = options.repository;
  const writeResult = (p: Principal, s: Shortcut) => p.readDefinitions === true ? s : {id: s.id, revision: s.revision, spaceID: s.spaceID};
  const routes = [
    ['GET', '/shortcuts', 'read', async (p: Principal, req: FastifyRequest) => {
      const q = (req.query ?? {}) as Record<string, string>;
      if (Object.keys(q).some(k => !['query', 'type', 'favorite', 'folderID', 'cursor', 'limit'].includes(k)) || Object.values(q).some(v => typeof v !== 'string')) fail('invalid_query');
      if (q.type && !['standard', 'helper'].includes(q.type) || q.favorite && !['true', 'false'].includes(q.favorite)) fail('invalid_query');
      return repository.list(p.context, {...q, type: q.type as 'standard' | 'helper' | undefined, favorite: q.favorite === undefined ? undefined : q.favorite === 'true', limit: q.limit === undefined ? undefined : Number(q.limit)});
    }],
    ['POST', '/shortcuts', 'write', async (p: Principal, req: FastifyRequest) => writeResult(p, await repository.save(p.context, req.body as Shortcut, null))],
    ['GET', '/shortcuts/:id', 'read', async (p: Principal, _req: FastifyRequest, id: string) => repository.get(p.context, id)],
    ['PATCH', '/shortcuts/:id', 'write', async (p: Principal, req: FastifyRequest, id: string) => {
      const definition = req.body as Shortcut; if (definition?.id !== id) fail('shortcut_id_mismatch');
      const revision = req.headers['if-match']; if (typeof revision !== 'string') fail('revision_required'); return writeResult(p, await repository.save(p.context, definition, revision.replace(/^"|"$/g, '')));
    }],
    ['DELETE', '/shortcuts/:id', 'write', async (p: Principal, req: FastifyRequest, id: string) => {const revision = req.headers['if-match']; if (typeof revision !== 'string') fail('revision_required'); await repository.delete(p.context, id, revision.replace(/^"|"$/g, '')); return {id, deleted: true};}],
    ['POST', '/shortcuts/:id/duplicate', 'write', async (p: Principal, req: FastifyRequest, id: string) => {
      const reader = await options.authenticate(req, 'read');
      if (reader.id !== p.id || reader.context.accountID !== p.context.accountID || reader.context.spaceID !== p.context.spaceID || reader.authorizationHash !== p.authorizationHash) fail('principal_mismatch');
      return writeResult(p, await repository.duplicate(p.context, id));
    }],
    ['GET', '/shortcuts/:id/inputs', 'read', async (p: Principal, _req: FastifyRequest, id: string) => (await repository.get(p.context, id)).inputs],
    ['GET', '/shortcuts/:id/outputs', 'read', async (p: Principal, _req: FastifyRequest, id: string) => (await repository.get(p.context, id)).outputs],
    ['GET', '/shortcuts/:id/compatibility', 'read', async (p: Principal, _req: FastifyRequest, id: string) => service.compatibility(p, await repository.get(p.context, id))],
    ['POST', '/shortcuts/:id/execute', 'execute', async (p: Principal, req: FastifyRequest, id: string) => {
      const key = req.headers['idempotency-key']; if (typeof key !== 'string') fail('idempotency_key_required');
      if (!record(req.body) || !record(req.body.inputs) || Object.keys(req.body).some(k => k !== 'inputs')) fail('invalid_execution_input');
      const result = await service.execute(p, id, req.body.inputs as Values, key);
      return p.readDefinitions === true ? result : {...result, outputs: {}};
    }],
    ['GET', '/shortcut-executions/:id', 'executionRead', async (p: Principal, _req: FastifyRequest, id: string) => service.status(p, id)],
    ['GET', '/shortcut-executions/:id/results', 'executionRead', async (p: Principal, _req: FastifyRequest, id: string) => service.status(p, id)],
    ['POST', '/shortcut-executions/:id/cancel', 'cancel', async (p: Principal, _req: FastifyRequest, id: string) => {await service.cancel(p, id); return {id, cancelRequested: true};}],
  ] as const;
  for (const [method, path, access, run] of routes) {
    app.route({method, url: prefix + path, handler: async (req, reply) => {
      try {
        const principal = await options.authenticate(req, access);
        const params = req.params as Record<string, string>;
        const data = await run(principal, req, params.id);
        reply.header('Cache-Control', 'private, no-store'); return {data};
      } catch (error) {
        if (!(error instanceof ActionError)) throw error;
        const status = error.code.includes('not_found') ? 404 : error.code.includes('revision') || error.code.includes('conflict') || error.code.includes('submitted') ? 409 : error.code.includes('denied') || error.code.includes('unavailable') ? 403 : 422;
        return reply.code(status).send({error: {code: error.code, requestId: req.id}});
      }
    }});
  }
  return service;
}
