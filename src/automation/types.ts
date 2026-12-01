export type JSONValue = null | boolean | number | string | JSONValue[] | {[key: string]: JSONValue};
export type Values = Record<string, JSONValue>;
export type Environment = 'ios' | 'ipados' | 'macos' | 'backend' | 'appleShortcuts';
export type State = 'pending' | 'running' | 'waitingForInput' | 'completed' | 'failed' | 'cancelled' | 'skipped';
export type ValueType = 'any' | 'text' | 'integer' | 'number' | 'boolean' | 'date' | 'time' | 'duration' | 'url' | 'color' | 'selection' | 'list' | 'dictionary' | 'condition' | 'credential' | 'document' | 'block' | 'folder' | 'space' | 'template' | 'task' | 'property' | 'attachment' | 'file' | 'shortcut';
export interface Field {id: string; label: string; type: ValueType; required: boolean; default?: JSONValue; allowedValues?: JSONValue[]; advanced?: boolean; schema?: JSONValue}
export interface Definition {
  id: string; version: number; name: string; description: string; category: string; icon: string;
  executionType: 'pennedAPI' | 'native' | 'control' | 'data' | 'network'; handler: string;
  configuration: Field[]; outputs: {id: string; type: ValueType; required: boolean; path?: string[]}[]; environments: Environment[];
  connectivityRequired: boolean; foregroundRequired: boolean; destructive: boolean; confirmationRequired: boolean;
  apiBinding: null | {operationID: string; path: Record<string, string>; parameters: 'body' | 'query'; defaults: Values};
  composed: boolean;
  availability: 'engine' | 'hostBound' | 'unavailable';
  errors: string[];
}
export interface Registry {schemaVersion: number; registryVersion: string; ownership: 'space'; actions: Definition[]; aliases: {actionID: string; category: string; name: string}[]; categories: string[]}
export interface Step {
  id: string; actionID: string; version: number; parameters: Values; body?: Step[]; otherwise?: Step[];
  errorPolicy?: 'stop' | 'continue'; retry?: {attempts: number; delayMS: number};
}
export interface Parameter {id: string; type: ValueType; required: boolean; default?: JSONValue}
export interface Shortcut {
  id: string; schemaVersion: 1; spaceID: string; name: string; description: string; type: 'standard' | 'helper';
  appearance: Values; folderID: string | null; tags: string[]; favorite: boolean;
  inputs: Parameter[]; outputs: Parameter[]; outputBindings: Values; steps: Step[];
  attachments?: Attachment[];
  settings: {errorPolicy?: 'stop' | 'continue'; historyEnabled?: boolean; trust?: 'untrusted' | 'approved'; allowsAppleShortcuts?: boolean; allowsExternalExecution?: boolean; allowDestructive?: boolean};
  createdAt: string; updatedAt: string; revision: string;
}
export interface Attachment {id: string; name: string; blockType: string; text: string; content?: JSONValue; settings: Values; children?: Attachment[]}
export interface Context {
  spaceID: string; accountID: string; environment: Environment; online: boolean; foreground: boolean;
  documentID?: string; blockID?: string; nestedPageID?: string; values?: Values;
}
export interface Limits {maxSteps: number; maxLoopIterations: number; maxCallDepth: number; timeoutMS: number; maxValueBytes: number}
export interface Event {executionID: string; shortcutID: string; stepID?: string; actionID?: string; state: State; at: string; errorCode?: string}
export interface Invocation {
  executionID: string; shortcutID: string; stepID: string; invocationID: string; idempotencyKey: string;
  context: Context; signal: AbortSignal;
}
export interface Host {
  supports(action: Definition): boolean;
  authorize(action: Definition, invocation: Invocation): Promise<void>;
  confirm(action: Definition, invocation: Invocation): Promise<boolean>;
  api(action: Definition, parameters: Values, invocation: Invocation): Promise<JSONValue>;
  native(action: Definition, parameters: Values, invocation: Invocation): Promise<JSONValue>;
  network(action: Definition, parameters: Values, invocation: Invocation): Promise<JSONValue>;
  loadShortcut(id: string, context: Context, signal: AbortSignal): Promise<Shortcut>;
  loadButton(documentID: string, blockID: string, context: Context, signal: AbortSignal): Promise<Shortcut>;
  property?(reference: Values, invocation: Invocation): Promise<JSONValue>;
  progress?(event: Event): void | Promise<void>;
  now?(): Date;
  random?(): number;
}
export interface ExecutionResult {executionID: string; shortcutID: string; state: State; outputs: Values; error?: {code: string; stepID?: string}; startedAt: string; finishedAt: string; stepsExecuted: number}
export class ActionError extends Error {
  constructor(public readonly code: string, public readonly stepID?: string) {super(code); this.name = 'ActionError';}
}
export function fail(code: string): never {throw new ActionError(code);}
export function record(value: unknown): value is Record<string, unknown> {return value !== null && typeof value === 'object' && !Array.isArray(value);}
export function assertJSON(value: unknown, maxBytes = 1048576): asserts value is JSONValue {
  const visit = (v: unknown, depth: number): void => {
    if (depth > 64) fail('value_too_deep');
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return;
    if (typeof v === 'number') {if (!Number.isFinite(v)) fail('invalid_number'); return;}
    if (Array.isArray(v)) {for (const item of v) visit(item, depth + 1); return;}
    if (!record(v) || ![Object.prototype, null].includes(Object.getPrototypeOf(v))) fail('invalid_value');
    for (const [key, item] of Object.entries(v)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) fail('unsafe_key');
      visit(item, depth + 1);
    }
  };
  visit(value, 0);
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > maxBytes) fail('value_too_large');
}
export function matches(value: JSONValue, type: ValueType): boolean {
  if (!valueTypes.has(type)) return false;
  if (type === 'any') return true;
  if (type === 'integer') return typeof value === 'number' && Number.isSafeInteger(value);
  if (type === 'number' || type === 'duration') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'list') return Array.isArray(value);
  if (['dictionary', 'condition', 'credential'].includes(type)) return record(value);
  if (type === 'date') return typeof value === 'string' && Number.isFinite(Date.parse(value));
  if (['document', 'block', 'folder', 'space', 'template', 'task', 'property', 'attachment', 'file', 'shortcut'].includes(type)) return (typeof value === 'string' && value.length > 0) || (record(value) && typeof value.id === 'string' && value.id.length > 0);
  if (type === 'url') {try {return typeof value === 'string' && ['https:', 'http:'].includes(new URL(value).protocol);} catch {return false;}}
  return typeof value === 'string';
}
export const valueTypes = new Set<ValueType>(['any', 'text', 'integer', 'number', 'boolean', 'date', 'time', 'duration', 'url', 'color', 'selection', 'list', 'dictionary', 'condition', 'credential', 'document', 'block', 'folder', 'space', 'template', 'task', 'property', 'attachment', 'file', 'shortcut']);
export function validName(value: unknown): value is string {return typeof value === 'string' && value.length > 0 && value.length <= 256 && !['__proto__', 'constructor', 'prototype'].includes(value) && !/[\u0000-\u001f\u007f]/.test(value);}
export function resourceID(value: JSONValue | undefined): string {
  const id = record(value) ? value.id : value;
  return typeof id === 'string' && id.length > 0 && id.length <= 256 ? id : fail('invalid_resource_reference');
}
