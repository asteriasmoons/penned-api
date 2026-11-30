import {createHash} from 'node:crypto';
import {ActionError, assertJSON, fail, record, resourceID, type Definition, type Invocation, type JSONValue, type Values} from './types.js';
import {composedActions} from './composed.js';
import {actionInputValues} from './input-values.js';

export interface Operation {operationId: string; method: string; path: string; pathParameters: string[]; nativeOnly?: boolean}
export interface Request {operationID: string; method: string; path: string; query: Values; body?: Values; idempotencyKey?: string; context: Invocation['context']; signal: AbortSignal}
export interface APITransport {request(request: Request): Promise<JSONValue>}
export type APIExtension = (parameters: Values, invocation: Invocation, transport: APITransport) => Promise<JSONValue>;

export class APIActions {
  private readonly operations: Map<string, Operation>;
  private readonly extensions: Record<string, APIExtension>;
  constructor(operations: Operation[], private readonly transport: APITransport, extensions: Record<string, APIExtension> = {}) {
    this.operations = new Map(operations.map(o => [o.operationId, o]));
    this.extensions = {...composedActions(operations), ...extensions};
  }
  available(action: Definition): boolean {return action.availability !== 'unavailable' && (!!this.extensions[action.id] || !!action.apiBinding && this.operations.has(action.apiBinding.operationID));}
  async execute(action: Definition, parameters: Values, invocation: Invocation): Promise<JSONValue> {
    parameters = actionInputValues(action, parameters);
    if (action.availability === 'unavailable') return fail('action_unavailable_by_decision');
    if (this.extensions[action.id]) return this.extensions[action.id](parameters, invocation, this.transport);
    const binding = action.apiBinding;
    if (!binding) throw new ActionError('api_extension_required', invocation.stepID);
    const operation = this.operations.get(binding.operationID) ?? fail('unknown_operation');
    const used = new Set<string>();
    const path = operation.path.replace(/\{([^}]+)\}/g, (_, key: string) => {
      const parameter = binding.path[key]; if (!parameter) return fail('missing_path_mapping');
      const id = resourceID(parameters[parameter]); used.add(key);
      if (['.', '..'].includes(id) || /[\u0000-\u001f\u007f]/.test(id)) return fail('invalid_path_parameter');
      return encodeURIComponent(id);
    });
    if (operation.pathParameters.some(p => !used.has(p))) return fail('missing_path_mapping');
    const read = ['GET', 'HEAD'].includes(operation.method);
    const raw = parameters[binding.parameters] ?? Object.fromEntries(action.configuration.filter(f => !Object.values(binding.path).includes(f.id) && f.id !== 'body' && f.id !== 'query' && parameters[f.id] !== undefined).map(f => [f.id, parameters[f.id]]));
    if (!record(raw)) return fail('invalid_api_parameters');
    const payload = {...raw, ...binding.defaults} as Values;
    assertJSON(payload);
    if (action.id === 'documents.content') payload.fields = 'id,tipTapJSON,revision';
    // Bounded opaque key accepted by the existing 128-character API contract.
    const key = createHash('sha256').update(invocation.idempotencyKey).digest('hex');
    const response = await this.transport.request({operationID: operation.operationId, method: operation.method, path,
      query: read ? payload : {}, ...(read ? {} : {body: payload, idempotencyKey: key}), context: invocation.context, signal: invocation.signal});
    assertJSON(response);
    return record(response) && Object.hasOwn(response, 'data') ? response.data as JSONValue : response;
  }
}

export interface FetchAPIOptions {baseURL: string; credential(invocation: Request): Promise<string>; authorizeSpace(request: Request): Promise<void>}
export function accountSessionTransport(options: FetchAPIOptions): APITransport {
  const base = new URL(options.baseURL);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || base.pathname !== '/') fail('invalid_api_origin');
  return {async request(request) {
    await options.authorizeSpace(request);
    const url = new URL(request.path, base);
    if (url.origin !== base.origin || !url.pathname.startsWith('/v1/')) fail('invalid_api_path');
    for (const [key, value] of Object.entries(request.query)) {
      if (value === null || typeof value === 'object') fail('invalid_query_value');
      url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = {Authorization: 'Bearer ' + await options.credential(request)};
    if (request.body) headers['Content-Type'] = 'application/json';
    if (request.idempotencyKey) headers['Idempotency-Key'] = request.idempotencyKey;
    const response = await fetch(url, {method: request.method, headers, redirect: 'error', signal: request.signal, ...(request.body ? {body: JSON.stringify(request.body)} : {})});
    const limit = 1048576, reader = response.body?.getReader(), chunks: Uint8Array[] = []; let bytes = 0;
    if (reader) {
      try {for (;;) {const part = await reader.read(); if (part.done) break; bytes += part.value.byteLength; if (bytes > limit) {await reader.cancel(); fail('response_too_large');} chunks.push(part.value);}}
      finally {reader.releaseLock();}
    }
    const payload: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
    if (!response.ok) {
      const code = record(payload) && record(payload.error) && typeof payload.error.code === 'string' ? payload.error.code : response.status === 429 ? 'rate_limited' : response.status >= 500 ? 'temporarily_unavailable' : 'api_request_failed';
      throw new ActionError(code);
    }
    assertJSON(payload); return payload;
  }};
}
