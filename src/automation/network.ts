import {lookup} from 'node:dns/promises';
import {request} from 'node:https';
import ipaddr from 'ipaddr.js';
import {ActionError, assertJSON, fail, record, type Definition, type Invocation, type JSONValue, type Values} from './types.js';

export interface NetworkPolicy {
  authorize(url: URL, invocation: Invocation): Promise<void>;
  credential(reference: string, invocation: Invocation): Promise<Record<string, string>>;
  maxResponseBytes?: number;
}
export function networkActions(policy: NetworkPolicy) {
  return async function execute(_action: Definition, p: Values, invocation: Invocation): Promise<JSONValue> {
    const url = new URL(String(p.url));
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || url.hash) return fail('network_destination_denied');
    await policy.authorize(url, invocation);
    for (const [k, v] of Object.entries(p.query ?? {})) {if (v === null || typeof v === 'object') return fail('invalid_query_value'); url.searchParams.set(k, String(v));}
    const headers: Record<string, string> = {};
    const forbidden = new Set(['authorization', 'proxy-authorization', 'cookie', 'host', 'content-length', 'connection', 'transfer-encoding']);
    for (const [key, val] of Object.entries(p.headers ?? {})) {
      if (forbidden.has(key.toLowerCase()) || typeof val !== 'string' || /[\r\n]/.test(key + val)) return fail('unsafe_request_header');
      headers[key] = val;
    }
    // Pin a verified public address for the actual connection, not only a preflight DNS check.
    const addresses = await lookup(url.hostname.replace(/^\[|\]$/g, ''), {all: true});
    if (!addresses.length || addresses.some(a => ipaddr.process(a.address).range() !== 'unicast')) return fail('network_destination_denied');
    if (p.credential !== undefined) {
      if (!record(p.credential) || typeof p.credential.id !== 'string' || Object.keys(p.credential).some(k => k !== 'id')) return fail('invalid_credential_reference');
      Object.assign(headers, await policy.credential(p.credential.id, invocation));
    }
    const method = String(p.method ?? 'GET');
    if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return fail('invalid_http_method');
    const body = p.body === undefined ? undefined : typeof p.body === 'string' ? p.body : JSON.stringify(p.body);
    if (body && ['GET', 'HEAD'].includes(method)) return fail('unexpected_http_body');
    if (body && Buffer.byteLength(body) > 1048576) return fail('request_too_large');
    if (body && typeof p.body !== 'string' && !Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';
    const timeout = Number(p.timeoutMS ?? 30000), limit = policy.maxResponseBytes ?? 1048576;
    if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 120000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 10485760) return fail('invalid_network_limit');
    if (invocation.signal.aborted) throw new ActionError('cancelled');
    return new Promise<JSONValue>((accept, reject) => {
      const address = addresses[0];
      const req = request(url, {method, headers, signal: invocation.signal,
        lookup: (_hostname, options, callback) => {
          if (typeof options === 'object' && options.all) callback(null, [address]);
          else callback(null, address.address, address.family);
        }}, response => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400) {response.resume(); reject(new ActionError('network_redirect_denied')); return;}
        const chunks: Buffer[] = []; let bytes = 0;
        response.on('data', (chunk: Buffer) => {bytes += chunk.length; if (bytes > limit) req.destroy(new ActionError('response_too_large')); else chunks.push(chunk);});
        response.on('error', () => reject(new ActionError('network_response_failed')));
        response.on('end', () => {
          try {
            const buffer = Buffer.concat(chunks), raw = buffer.toString('utf8');
            const value = p.responseType === 'bytes' ? {encoding: 'base64', data: buffer.toString('base64'), bytes} : p.responseType === 'text' ? raw : raw ? JSON.parse(raw) : null;
            const safeHeaders = Object.fromEntries(Object.entries(response.headers).filter(([k]) => !['set-cookie', 'authorization', 'proxy-authorization'].includes(k)).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : v ?? '']));
            const result = {status, headers: safeHeaders, body: value}; assertJSON(result, limit + 65536); accept(result);
          } catch {reject(new ActionError('invalid_network_response'));}
        });
      });
      const timer = setTimeout(() => req.destroy(new ActionError('network_timeout')), timeout);
      req.once('close', () => clearTimeout(timer));
      req.on('error', error => reject(error instanceof ActionError ? error : new ActionError(invocation.signal.aborted ? 'cancelled' : 'network_request_failed')));
      if (body) req.write(body); req.end();
    });
  };
}
