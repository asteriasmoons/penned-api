import {ActionError, assertJSON, fail, record, type JSONValue, type Values, type Host, type Invocation} from './types.js';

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
export interface Scope {inputs: Values; variables: Values; outputs: Record<string, Values>; item?: JSONValue; index?: number}
export async function resolve(value: JSONValue, scope: Scope, host: Host, invocation: Invocation, depth = 0): Promise<JSONValue> {
  if (depth > 64) return fail('expression_too_deep');
  if (Array.isArray(value)) return Promise.all(value.map(v => resolve(v, scope, host, invocation, depth + 1)));
  if (!record(value)) return value;
  const v = value as Values;
  if (v.$source !== undefined) {
    let result: JSONValue | undefined;
    switch (v.$source) {
      case 'literal': if (v.value === undefined) return fail('missing_literal'); return v.value;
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
