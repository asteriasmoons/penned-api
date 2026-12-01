import {ActionError, assertJSON, fail, record, type JSONValue, type Values, type Host, type Invocation, type Attachment} from './types.js';

// Resolve {{name}} tokens in attachment content/settings against the execution scope.
function tokenValue(name: string, inputs: Values, variables: Values): string {
  const n = name.trim();
  let direct: JSONValue | undefined;
  if (n.startsWith('input.')) direct = inputs[n.slice(6)];
  else if (n.startsWith('variable.')) direct = variables[n.slice(9)];
  else direct = Object.hasOwn(inputs, n) ? inputs[n] : variables[n];
  if (direct === undefined || direct === null) return '';
  return typeof direct === 'string' ? direct : typeof direct === 'object' ? JSON.stringify(direct) : String(direct);
}
function resolveTokens(text: string, inputs: Values, variables: Values): string {
  if (!text.includes('{{')) return text;
  return text.replace(/\{\{([^}]+)\}\}/g, (_, name) => tokenValue(String(name), inputs, variables));
}
function textNodes(text: string): JSONValue[] {
  if (!text) return [];
  const parts = text.split('\n'); const nodes: JSONValue[] = [];
  parts.forEach((p, i) => { if (i > 0) nodes.push({type: 'hardBreak'}); if (p) nodes.push({type: 'text', text: p}); });
  return nodes;
}
function paragraphNodes(text: string): JSONValue[] {
  const lines = text === '' ? [''] : text.split('\n');
  return lines.map(line => ({type: 'paragraph', content: line ? [{type: 'text', text: line}] : []}));
}
function resolveNodeTokens(node: JSONValue, inputs: Values, variables: Values): JSONValue {
  if (Array.isArray(node)) return node.map(n => resolveNodeTokens(n, inputs, variables));
  if (!record(node)) return node;
  const n: Values = {...(node as Values)};
  if (n.type === 'text' && typeof n.text === 'string') n.text = resolveTokens(n.text, inputs, variables);
  if (Array.isArray(n.content)) n.content = (n.content as JSONValue[]).map(c => resolveNodeTokens(c, inputs, variables));
  return n;
}
// ── Shortcut fragment expansion ────────────────────────────────────────────
// A Shortcut field / Content Attachment is a ProseMirror document fragment that
// may contain two shortcut-only inline nodes: `magicVariable` (resolves to a
// value) and `attachmentRef` (expands into a nested attachment's full block
// structure). Both resolve recursively; block-level refs are hoisted out of the
// paragraph that held the pill so the result is schema-valid.
const TEXT_BLOCKS = new Set(['paragraph', 'heading', 'caption']);

function docContent(doc: JSONValue): JSONValue[] {
  if (record(doc) && Array.isArray((doc as Values).content)) return (doc as Values).content as JSONValue[];
  if (record(doc) && typeof (doc as Values).type === 'string') return [doc];
  return [];
}

async function resolveMagicText(node: Values, scope: Scope, host: Host, invocation: Invocation): Promise<string> {
  const ref = record(node.attrs) ? (node.attrs as Values).ref : undefined;
  if (ref === undefined || ref === null) return '';
  const resolved = await resolve(ref as JSONValue, scope, host, invocation);
  return resolved == null ? '' : typeof resolved === 'string' ? resolved
    : typeof resolved === 'object' ? JSON.stringify(resolved) : String(resolved);
}

async function expandAttachmentRef(node: Values, scope: Scope, host: Host, invocation: Invocation, depth: number): Promise<JSONValue[]> {
  const id = record(node.attrs) && typeof (node.attrs as Values).attachmentId === 'string'
    ? (node.attrs as Values).attachmentId as string : '';
  const att = (scope.attachments ?? []).find(a => a.id === id);
  if (!att) return [];
  return expandAttachment(att, scope, host, invocation, depth + 1);
}

async function resolveInline(inline: JSONValue[], block: Values, scope: Scope, host: Host, invocation: Invocation, depth: number): Promise<JSONValue[]> {
  const result: JSONValue[] = [];
  let buffer: JSONValue[] = [];
  const base: Values = {...block}; delete base.content;
  const flush = () => { result.push({...base, content: buffer}); buffer = []; };
  for (const raw of inline) {
    if (!record(raw)) { buffer.push(raw); continue; }
    const n = raw as Values;
    if (n.type === 'magicVariable') {
      const text = await resolveMagicText(n, scope, host, invocation);
      if (text) buffer.push({type: 'text', text});
    } else if (n.type === 'attachmentRef') {
      const blocks = await expandAttachmentRef(n, scope, host, invocation, depth);
      if (buffer.length) flush();
      result.push(...blocks);
    } else buffer.push(n);
  }
  if (buffer.length || result.length === 0) flush();
  return result;
}

async function expandBlocks(content: JSONValue[], scope: Scope, host: Host, invocation: Invocation, depth: number): Promise<JSONValue[]> {
  if (depth > 32) return [];
  const out: JSONValue[] = [];
  for (const raw of content) {
    if (!record(raw)) { out.push(raw); continue; }
    const node = raw as Values;
    const type = typeof node.type === 'string' ? node.type : '';
    if (type === 'attachmentRef') { out.push(...await expandAttachmentRef(node, scope, host, invocation, depth)); continue; }
    if (type === 'magicVariable') { out.push(...paragraphNodes(await resolveMagicText(node, scope, host, invocation))); continue; }
    const inline = Array.isArray(node.content) ? node.content as JSONValue[] : null;
    if (inline && TEXT_BLOCKS.has(type)) out.push(...await resolveInline(inline, node, scope, host, invocation, depth));
    else if (inline) out.push({...node, content: await expandBlocks(inline, scope, host, invocation, depth + 1)});
    else out.push(node);
  }
  return out;
}

async function expandAttachment(att: Attachment, scope: Scope, host: Host, invocation: Invocation, depth: number): Promise<JSONValue[]> {
  // Nested attachments owned by this attachment are resolvable within its content.
  const children = (att as Attachment & {children?: Attachment[]}).children ?? [];
  const childScope: Scope = {...scope, attachments: [...children, ...(scope.attachments ?? [])]};
  if (att.content !== undefined && record(att.content)) {
    return expandBlocks(docContent(att.content as JSONValue), childScope, host, invocation, depth);
  }
  return [await legacyAttachmentNode(att, scope, host, invocation)];
}

async function legacyAttachmentNode(att: Attachment, scope: Scope, host: Host, invocation: Invocation): Promise<JSONValue> {
  // Legacy text-based attachment (blockType + text + settings).
  const text = resolveTokens(att.text ?? '', scope.inputs, scope.variables);
  const settings = att.settings ?? {};
  const attrs: Values = {};
  for (const [k, val] of Object.entries(settings)) {
    if (k === 'checked' || k === 'start') continue;
    if (val !== null && typeof val === 'object') attrs[k] = await resolve(val as JSONValue, scope, host, invocation);
    else attrs[k] = typeof val === 'string' ? resolveTokens(val, scope.inputs, scope.variables) : val;
  }
  const node: Values = {type: att.blockType};
  if (Object.keys(attrs).length) node.attrs = attrs;
  switch (att.blockType) {
    case 'paragraph': case 'heading': node.content = textNodes(text); break;
    case 'blockquote': case 'plainCallout': case 'iconCallout': case 'toggleItem': case 'gridCard': node.content = paragraphNodes(text); break;
    case 'bulletList': case 'orderedList': {
      const lines = text === '' ? [''] : text.split('\n');
      node.content = lines.map(line => ({type: 'listItem', content: [{type: 'paragraph', content: line ? [{type: 'text', text: line}] : []}]}));
      if (att.blockType === 'orderedList' && settings.start !== undefined) node.attrs = {...attrs, start: settings.start};
      break;
    }
    case 'taskList': {
      const checked = settings.checked === true;
      const lines = text === '' ? [''] : text.split('\n');
      node.content = lines.map(line => ({type: 'taskItem', attrs: {checked}, content: [{type: 'paragraph', content: line ? [{type: 'text', text: line}] : []}]}));
      break;
    }
    case 'codeBlock': node.content = text ? [{type: 'text', text}] : []; break;
    case 'mermaidDiagram': node.attrs = {...attrs, source: text}; break;
    case 'divider': break;
    default: node.content = paragraphNodes(text);
  }
  return node;
}
// The block nodes a content reference resolves to — either serialized from the
// chosen attachments, or a paragraph per line of inline plain text.
export async function attachmentNodes(v: Values, scope: Scope, host: Host, invocation: Invocation): Promise<JSONValue[]> {
  const list = scope.attachments ?? [];
  // Attachments chosen by id: expand each attachment's content fragment to blocks.
  if (Array.isArray(v.ids)) {
    const out: JSONValue[] = [];
    for (const id of (v.ids as JSONValue[]).map(String)) {
      const att = list.find(a => a.id === id);
      if (att) out.push(...await expandAttachment(att, scope, host, invocation, 0));
    }
    return out;
  }
  // Inline content fragment (a rich field composed in the editor): expand it.
  if (v.content !== undefined && record(v.content)) {
    return expandBlocks(docContent(v.content as JSONValue), scope, host, invocation, 0);
  }
  // Legacy inline text / template value.
  let inline = '';
  if (v.content !== undefined) {
    const r = await resolve(v.content, scope, host, invocation);
    inline = r == null ? '' : typeof r === 'string' ? r : typeof r === 'object' ? JSON.stringify(r) : String(r);
  } else if (typeof v.text === 'string') {
    inline = resolveTokens(v.text, scope.inputs, scope.variables);
  }
  return inline ? paragraphNodes(inline) : [];
}
// Shape the resolved nodes to what the action's content parameter expects:
// a whole document, a single block node, or ordered insertion edits.
export async function attachmentContent(v: Values, scope: Scope, host: Host, invocation: Invocation): Promise<JSONValue> {
  const nodes = await attachmentNodes(v, scope, host, invocation);
  const shape = typeof v.shape === 'string' ? v.shape : 'doc';
  if (shape === 'node') return nodes[0] ?? {type: 'paragraph'};
  if (shape === 'blocks') return nodes.map((node, i) => ({kind: 'insert', index: i, parentID: null, node}));
  return {type: 'doc', content: nodes.length ? nodes : [{type: 'paragraph'}]};
}

export function atPath(value: JSONValue, path: JSONValue | undefined): JSONValue {
  if (path === undefined || path === null || path === '') return value;
  const keys = Array.isArray(path) ? path : typeof path === 'string' ? path.split('.') : fail('invalid_path');
  let current: JSONValue = value;
  for (const key of keys) {
    if (typeof key !== 'string' && typeof key !== 'number') fail('invalid_path');
    if (['__proto__', 'constructor', 'prototype'].includes(String(key))) fail('unsafe_path');
    if (!current || typeof current !== 'object' || !Object.hasOwn(current, key)) fail('missing_value');
    current = (current as Record<string, JSONValue>)[String(key)];
  }
  return current;
}
export function canonical(value: JSONValue): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (record(value)) return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
export function compare(left: JSONValue, operator: string, right: JSONValue): boolean {
  switch (operator) {
    case 'eq': return canonical(left) === canonical(right);
    case 'ne': return canonical(left) !== canonical(right);
    case 'exists': return left !== null;
    case 'contains': return typeof left === 'string' && typeof right === 'string' ? left.includes(right) : Array.isArray(left) && left.some(v => canonical(v) === canonical(right));
    case 'gt': case 'gte': case 'lt': case 'lte': {
      if (!((typeof left === 'number' && typeof right === 'number') || (typeof left === 'string' && typeof right === 'string'))) fail('incompatible_comparison');
      if (operator === 'gt') return left > right;
      if (operator === 'gte') return left >= right;
      if (operator === 'lt') return left < right;
      return left <= right;
    }
    default: return fail('invalid_comparison');
  }
}
export function condition(value: JSONValue, item?: JSONValue): boolean {
  if (typeof value === 'boolean') return value;
  if (!record(value)) return fail('invalid_condition');
  if (value.operator === 'all' || value.operator === 'any') {
    if (!Array.isArray(value.conditions)) return fail('invalid_condition');
    return value.operator === 'all' ? value.conditions.every(v => condition(v, item)) : value.conditions.some(v => condition(v, item));
  }
  if (value.operator === 'not') return !condition(value.condition, item);
  const left = item !== undefined && value.path !== undefined ? atPath(item, value.path) : value.left;
  if (left === undefined || typeof value.operator !== 'string') return fail('invalid_condition');
  return compare(left, value.operator, value.right ?? null);
}
export interface Scope {inputs: Values; variables: Values; outputs: Record<string, Values>; item?: JSONValue; index?: number; attachments?: Attachment[]}
export async function resolve(value: JSONValue, scope: Scope, host: Host, invocation: Invocation, depth = 0): Promise<JSONValue> {
  if (depth > 64) return fail('expression_too_deep');
  if (Array.isArray(value)) return Promise.all(value.map(v => resolve(v, scope, host, invocation, depth + 1)));
  if (!record(value)) return value;
  const v = value as Values;
  if (v.$source !== undefined) {
    let result: JSONValue | undefined;
    switch (v.$source) {
      case 'literal': if (v.value === undefined) return fail('missing_literal'); return v.value;
      case 'attachment': return await attachmentContent(v, scope, host, invocation);
      case 'template': {
        // Inline magic-variable text: parts are literal strings interleaved with
        // nested $source objects (what the picker emits). Each resolves to a string
        // and the pieces concatenate. Users never see brackets or identifiers.
        if (!Array.isArray(v.parts)) return fail('invalid_template');
        const pieces: string[] = [];
        for (const part of v.parts as JSONValue[]) {
          if (typeof part === 'string') { pieces.push(part); continue; }
          const r = await resolve(part, scope, host, invocation, depth + 1);
          pieces.push(r === null || r === undefined ? '' : typeof r === 'string' ? r : typeof r === 'object' ? JSON.stringify(r) : String(r));
        }
        return pieces.join('');
      }
      case 'input': result = scope.inputs[String(v.name)]; break;
      case 'variable': result = scope.variables[String(v.name)]; break;
      case 'output': result = scope.outputs[String(v.stepID)]?.[String(v.output ?? 'result')]; break;
      case 'context': result = (invocation.context as unknown as Values)[String(v.name)]; break;
      case 'system':
        if (v.name === 'date') result = (host.now?.() ?? new Date()).toISOString();
        else if (v.name === 'executionID') result = invocation.executionID;
        else return fail('unknown_system_value');
        break;
      case 'item': result = scope.item; break;
      case 'index': result = scope.index; break;
      case 'property': if (!host.property) return fail('property_adapter_unavailable'); result = await host.property(v, invocation); break;
      case 'expression': {
        const args = await resolve(v.args ?? [], scope, host, invocation, depth + 1);
        if (!Array.isArray(args) || args.some(a => typeof a !== 'number')) return fail('invalid_expression');
        const a = args as number[];
        if (a.length !== 2) return fail('invalid_expression');
        const operations: Record<string, () => number> = {'+': () => a[0] + a[1], '-': () => a[0] - a[1], '*': () => a[0] * a[1], '/': () => a[0] / a[1], '%': () => a[0] % a[1], '**': () => a[0] ** a[1]};
        const operation = operations[String(v.operator)];
        if (!operation) return fail('invalid_expression');
        result = operation(); break;
      }
      default: return fail('unknown_value_source');
    }
    if (result === undefined) {
      if (Object.hasOwn(v, 'fallback')) return v.fallback;
      throw new ActionError('missing_value', invocation.stepID);
    }
    assertJSON(result);
    return atPath(result, v.path);
  }
  const entries = await Promise.all(Object.entries(v).map(async ([k, val]) => [k, await resolve(val, scope, host, invocation, depth + 1)] as const));
  return Object.fromEntries(entries);
}

export function validateReferences(value: JSONValue, available: Set<string>, looping: boolean): void {
  if (Array.isArray(value)) {value.forEach(v => validateReferences(v, available, looping)); return;}
  if (!record(value)) return;
  if (value.$source === 'literal') return;
  if (value.$source === 'output' && !available.has(String(value.stepID))) fail('invalid_output_reference');
  if (['item', 'index'].includes(String(value.$source)) && !looping) fail('loop_value_out_of_scope');
  Object.values(value).forEach(v => validateReferences(v, available, looping));
}
