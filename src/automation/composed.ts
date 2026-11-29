import {createHash} from 'node:crypto';
import {ActionError, fail, record, resourceID, type JSONValue, type Values} from './types.js';
import type {APIExtension, Operation} from './api.js';
import {condition, canonical} from './values.js';

export function composedActions(operations: Operation[]): Record<string, APIExtension> {
  const byID = new Map(operations.map(o => [o.operationId, o]));
  const entries: Record<string, APIExtension> = {};
  const names = ['blocks.append', 'blocks.prepend', 'blocks.clear', 'blocks.properties', 'blocks.appearance', 'properties.get', 'properties.set', 'properties.clear', 'properties.increment', 'properties.decrement', 'properties.toggle', 'properties.append', 'properties.remove', 'properties.find', 'properties.definitions', 'tasks.toggle', 'tasks.count', 'tasks.completeAll', 'tasks.reset', 'organization.findSpaces', 'documents.export'];
  for (const name of names) entries[name] = async (p, invocation, transport) => {
    let ordinal = 0;
    const call = async (operationID: string, pathValues: Record<string, string> = {}, body?: Values, query: Values = {}): Promise<JSONValue> => {
      const operation = byID.get(operationID) ?? fail('unknown_operation');
      const path = operation.path.replace(/\{([^}]+)\}/g, (_all, key: string) => encodeURIComponent(pathValues[key] ?? fail('missing_path_parameter')));
      const key = createHash('sha256').update(invocation.idempotencyKey + '/' + ordinal++).digest('hex');
      return transport.request({operationID, method: operation.method, path, query, ...(body ? {body, idempotencyKey: key} : {}), context: invocation.context, signal: invocation.signal});
    };
    const unwrap = (value: JSONValue): JSONValue => record(value) && Object.hasOwn(value, 'data') ? value.data as JSONValue : value;
    const one = async (operationID: string, path: Record<string, string>) => unwrap(await call(operationID, path));
    const all = async (operationID: string, path: Record<string, string> = {}): Promise<Values[]> => {
      const rows: Values[] = []; let offset = 0;
      for (let page = 0; page < 100; page++) {
        const response = await call(operationID, path, undefined, {limit: 1000, offset});
        const items = unwrap(response); if (!Array.isArray(items) || items.some(v => !record(v))) return fail('invalid_api_response');
        rows.push(...items as Values[]);
        const pagination = record(response) && record(response.pagination) ? response.pagination : null;
        if (!pagination?.hasMore) return rows;
        if (typeof pagination.nextOffset !== 'number' || pagination.nextOffset <= offset) return fail('invalid_pagination'); offset = pagination.nextOffset;
      }
      return fail('collection_limit_exceeded');
    };
    if (name === 'organization.findSpaces') return [await one('get_v1_space', {})];
    if (name.startsWith('tasks.')) {
      if (name === 'tasks.toggle') {
        const id = resourceID(p.taskID), task = await one('get_v1_tasks_id', {id});
        if (!record(task) || !record(task.metadataJSON) || typeof task.metadataJSON.occurrenceID !== 'string') return fail('invalid_api_response');
        return unwrap(await call(task.checked ? 'post_v1_tasks_id_reopen' : 'post_v1_tasks_id_complete', {id}, {occurrenceID: task.metadataJSON.occurrenceID}));
      }
      const tasks = (await all('get_v1_tasks')).filter(t => p.documentID === undefined || t.documentID === resourceID(p.documentID));
      if (name === 'tasks.count') return tasks.length;
      const results: JSONValue[] = [];
      for (const task of tasks) {
        if (name === 'tasks.completeAll' && task.checked || name === 'tasks.reset' && !task.checked) continue;
        const metadata = task.metadataJSON;
        if (typeof task.id !== 'string' || !record(metadata) || typeof metadata.occurrenceID !== 'string') return fail('invalid_api_response');
        results.push(unwrap(await call(name === 'tasks.reset' ? 'post_v1_tasks_id_reopen' : 'post_v1_tasks_id_complete', {id: task.id}, {occurrenceID: metadata.occurrenceID})));
      }
      return {count: results.length, results};
    }
    const documentID = resourceID(p.documentID);
    if (name === 'documents.export') {
      const doc = await one('get_v1_documents_id', {id: documentID});
      if (!record(doc)) return fail('invalid_api_response');
      if (p.format === 'text') {
        if (typeof doc.plainText !== 'string') return fail('content_read_permission_required'); return doc.plainText;
      }
      if (!doc.tipTapJSON) return fail('content_read_permission_required'); return doc.tipTapJSON as JSONValue;
    }
    // Capture the revision before reading nodes. Reading the newest revision
    // after an older node snapshot would incorrectly authorize a stale overwrite.
    const doc = await one('get_v1_documents_id', {id: documentID});
    if (!record(doc) || doc.revision === undefined) return fail('invalid_api_response');
    const revision = String(doc.revision);
    const nodes = await all('get_v1_documents_documentId_blocks_tree', {documentId: documentID});
    if (['properties.find', 'properties.definitions'].includes(name)) {
      const found = nodes.filter(n => record(n.node) && n.node.type === 'inlineProperty').map(n => ({blockID: n.id, documentID, property: (n.node as Values).attrs && ((n.node as Values).attrs as Values).property}));
      return name === 'properties.find' ? found.filter(v => condition(p.condition, v.property)) : found;
    }
    const body = record(p.body) ? p.body as Values : {};
    // Every composed write uses a live document revision, never a guessed revision.
    if (name === 'blocks.append' || name === 'blocks.prepend') {
      const index = name === 'blocks.prepend' ? 0 : nodes.filter(n => Array.isArray(n.path) && n.path.length === 1).length;
      return unwrap(await call('post_v1_documents_documentId_blocks', {documentId: documentID}, {...body, revision, parentID: null, index, node: p.node}));
    }
    const blockID = resourceID(p.blockID), target = nodes.find(n => n.id === blockID), raw = target?.node;
    if (!record(raw)) return fail('block_not_found');
    const node = structuredClone(raw) as Values;
    const attrs = (record(node.attrs) ? node.attrs : {}) as Values;
    node.attrs = attrs;
    if (name.startsWith('properties.')) {
      if (node.type !== 'inlineProperty' || !record(attrs.property)) return fail('expected_inline_property');
      const property = {...attrs.property} as Values, kind = property.kind;
      const current = kind === 'checkbox' ? property.checked : ['select', 'multiSelect'].includes(String(kind)) ? property.selectedOptionIDs : property.value;
      if (name === 'properties.get') return {value: current, definition: property, blockID, documentID};
      let value: JSONValue = p.value;
      if (name === 'properties.clear') value = kind === 'checkbox' ? false : ['select', 'multiSelect'].includes(String(kind)) ? [] : '';
      if (name === 'properties.toggle') {if (kind !== 'checkbox') return fail('expected_boolean_property'); value = !property.checked;}
      if (['properties.increment', 'properties.decrement'].includes(name)) {
        if (kind !== 'number') return fail('expected_numeric_property');
        const amount = Number(p.amount), number = Number(property.value || '0') + (name === 'properties.increment' ? amount : -amount);
        if (!Number.isFinite(amount) || !Number.isFinite(number)) return fail('invalid_number'); value = String(number);
      }
      if (['properties.append', 'properties.remove'].includes(name)) {
        if (kind !== 'multiSelect' || !Array.isArray(current)) return fail('expected_multivalue_property');
        value = name === 'properties.append' ? [...current.filter(v => canonical(v) !== canonical(p.value)), p.value] : current.filter(v => canonical(v) !== canonical(p.value));
      }
      if (kind === 'checkbox') {if (typeof value !== 'boolean') return fail('property_type_mismatch'); property.checked = value;}
      else if (['select', 'multiSelect'].includes(String(kind))) {
        if (!Array.isArray(value) || value.some(v => typeof v !== 'string') || kind === 'select' && value.length > 1) return fail('property_type_mismatch');
        const options = Array.isArray(property.options) ? property.options : [];
        if (value.some(v => !options.some(o => record(o) && o.id === v))) return fail('unknown_property_option'); property.selectedOptionIDs = [...new Set(value)];
      } else {
        if (typeof value !== 'string' && !(kind === 'number' && typeof value === 'number')) return fail('property_type_mismatch');
        if (kind === 'number' && String(value).trim() && !Number.isFinite(Number(value))) return fail('invalid_number');
        if (kind === 'number' && String(value).trim()) {
          const n = Number(value), minimum = property.minimum ? Number(property.minimum) : undefined, maximum = property.maximum ? Number(property.maximum) : undefined, step = property.step ? Number(property.step) : undefined;
          if (minimum !== undefined && n < minimum || maximum !== undefined && n > maximum || step && Math.abs((n - (minimum ?? 0)) / step - Math.round((n - (minimum ?? 0)) / step)) > 1e-8) return fail('property_number_out_of_range');
        }
        property.value = String(value);
      }
      attrs.property = property;
    } else if (name === 'blocks.clear') node.content = [];
    else {
      if (!record(p.attributes) || Object.hasOwn(p.attributes, 'id')) return fail('invalid_block_attributes');
      node.attrs = {...attrs, ...p.attributes};
    }
    return unwrap(await call('patch_v1_documents_documentId_blocks_blockId', {documentId: documentID, blockId: blockID}, {revision, node}));
  };
  return entries;
}
