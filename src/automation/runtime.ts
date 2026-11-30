import {randomUUID} from 'node:crypto';
import {ActionError, assertJSON, fail, matches, record, resourceID, validName, valueTypes, type Context, type Definition, type ExecutionResult, type Host, type Invocation, type JSONValue, type Limits, type Parameter, type Registry, type Shortcut, type Step, type Values, type Event} from './types.js';
import {atPath, compare, condition, resolve, validateReferences, type Scope} from './values.js';
import {dataAction, isDataAction} from './data.js';

const defaults: Limits = {maxSteps: 10000, maxLoopIterations: 1000, maxCallDepth: 16, timeoutMS: 300000, maxValueBytes: 1048576};
class Flow {constructor(readonly kind: 'stop' | 'output' | 'break' | 'skip', readonly value: JSONValue = null) {}}
type Session = {id: string; controller: AbortController; count: number; stack: string[]; deadline: number; limits: Limits; hadFailure: boolean};
export interface Compatibility {compatible: boolean; issues: {stepID: string; actionID: string; code: string}[]}

export function validateShortcut(shortcut: Shortcut, registry: Registry): void {
  assertJSON(shortcut, 8388608);
  if (!record(shortcut) || shortcut.schemaVersion !== 1 || !validName(shortcut.id) || !validName(shortcut.spaceID) || !['standard', 'helper'].includes(shortcut.type) || typeof shortcut.name !== 'string' || typeof shortcut.description !== 'string' || !Array.isArray(shortcut.steps) || !Array.isArray(shortcut.inputs) || !Array.isArray(shortcut.outputs) || !record(shortcut.outputBindings) || !record(shortcut.settings) || !record(shortcut.appearance) || !Array.isArray(shortcut.tags) || shortcut.tags.some(t => typeof t !== 'string') || typeof shortcut.favorite !== 'boolean') fail('invalid_shortcut');
  if (shortcut.settings.trust && !['untrusted', 'approved'].includes(shortcut.settings.trust)) fail('invalid_trust_state');
  const definitions = new Map(registry.actions.map(d => [d.id, d])), ids = new Set<string>();
  for (const params of [shortcut.inputs, shortcut.outputs]) {
    const names = new Set<string>();
    for (const p of params) {
      if (!record(p) || !validName(p.id) || names.has(p.id)) fail('duplicate_parameter');
      if (!valueTypes.has(p.type) || typeof p.required !== 'boolean') fail('invalid_parameter_type');
      names.add(p.id);
      if (p.default !== undefined && !matches(p.default, p.type)) fail('invalid_default');
    }
  }
  let total = 0;
  function visit(steps: Step[], visible: Set<string>, looping: boolean, depth: number): Set<string> {
    if (depth > 32) return fail('sequence_too_deep');
    const available = new Set(visible);
    let prior: Step | undefined;
    for (const step of steps) {
      if (++total > 10000) fail('too_many_steps');
      if (!record(step) || !validName(step.id) || ids.has(step.id)) fail('duplicate_step_id');
      if (step.body !== undefined && !Array.isArray(step.body) || step.otherwise !== undefined && !Array.isArray(step.otherwise)) fail('invalid_nested_sequence');
      ids.add(step.id);
      const d = definitions.get(step.actionID);
      if (!d || d.version !== step.version || !record(step.parameters)) fail('unknown_action_version');
      const keys = new Set(d.configuration.map(f => f.id));
      if (Object.keys(step.parameters).some(k => !keys.has(k))) fail('unknown_parameter');
      for (const f of d.configuration) {
        const value = step.parameters[f.id] ?? f.default;
        if (value === undefined && f.required) fail('missing_parameter');
        if (value !== undefined) validateReferences(value, available, looping);
      }
      if (['control.break', 'control.skip'].includes(d.id) && !looping) fail('loop_control_out_of_scope');
      if (d.id === 'control.otherwise' && prior?.actionID !== 'control.if') fail('orphan_otherwise');
      if (step.errorPolicy && !['stop', 'continue'].includes(step.errorPolicy)) fail('invalid_error_policy');
      if (step.retry && (!Number.isSafeInteger(step.retry.attempts) || step.retry.attempts < 1 || step.retry.attempts > 3 || !Number.isSafeInteger(step.retry.delayMS) || step.retry.delayMS < 0 || step.retry.delayMS > 60000)) fail('invalid_retry_policy');
      if (d.composed && step.retry && step.retry.attempts > 1) fail('composed_retry_requires_resume_contract');
      const container = ['control.if', 'control.otherwise', 'control.repeat', 'control.each', 'control.while'].includes(d.id);
      if (!container && (step.body?.length || step.otherwise?.length)) fail('invalid_nested_sequence');
      if (step.otherwise?.length && d.id !== 'control.if') fail('invalid_otherwise');
      if (step.body) visit(step.body, available, looping || ['control.repeat', 'control.each', 'control.while'].includes(d.id), depth + 1);
      if (step.otherwise) visit(step.otherwise, available, looping, depth + 1);
      available.add(step.id); prior = step;
    }
    return available;
  }
  const available = visit(shortcut.steps, new Set(), false, 0);
  validateReferences(shortcut.outputBindings, available, false);
}

function parameters(definitions: Parameter[], raw: Values): Values {
  if (Object.keys(raw).some(k => !definitions.some(d => d.id === k))) fail('unknown_input');
  const result: Values = {};
  for (const d of definitions) {
    const v = Object.hasOwn(raw, d.id) ? raw[d.id] : d.default;
    if (v === undefined) {if (d.required) fail('missing_input'); continue;}
    if (!matches(v, d.type)) fail('input_type_mismatch');
    result[d.id] = v;
  }
  return result;
}

export class ActionEngine {
  private readonly definitions: Map<string, Definition>;
  private readonly active = new Map<string, AbortController>();
  constructor(readonly registry: Registry, private readonly host: Host, private readonly limits: Partial<Limits> = {}) {
    this.definitions = new Map(registry.actions.map(d => [d.id, d]));
    if (registry.schemaVersion !== 1 || registry.ownership !== 'space' || this.definitions.size !== registry.actions.length) fail('invalid_registry');
  }
  cancel(executionID: string): boolean {const c = this.active.get(executionID); if (!c) return false; c.abort(new ActionError('cancelled')); return true;}
  compatibility(shortcut: Shortcut, context: Context): Compatibility {
    const issues: Compatibility['issues'] = [];
    const visit = (steps: Step[]) => {for (const s of steps) {
      const d = this.definitions.get(s.actionID);
      const code = !d ? 'unknown_action' : d.availability === 'unavailable' ? 'action_unavailable_by_decision' : !d.environments.includes(context.environment) ? 'environment_unavailable' : d.connectivityRequired && !context.online ? 'connectivity_required' : d.foregroundRequired && !context.foreground ? 'foreground_required' : !['data', 'control'].includes(d.executionType) && !this.host.supports(d) ? 'adapter_unavailable' : null;
      if (code) issues.push({stepID: s.id, actionID: s.actionID, code});
      visit(s.body ?? []); visit(s.otherwise ?? []);
    }};
    visit(shortcut.steps);
    if (shortcut.spaceID !== context.spaceID) issues.push({stepID: '', actionID: '', code: 'space_mismatch'});
    if (shortcut.settings.trust === 'untrusted') issues.push({stepID: '', actionID: '', code: 'import_requires_approval'});
    return {compatible: !issues.length, issues};
  }
  async run(shortcut: Shortcut, inputs: Values, context: Context, options: {executionID?: string; signal?: AbortSignal} = {}): Promise<ExecutionResult> {
    const id = options.executionID ?? randomUUID(), startedAt = new Date().toISOString(), limits = {...defaults, ...this.limits};
    if (!id || this.active.has(id)) fail('execution_already_running');
    for (const [key, n] of Object.entries(limits)) if (!Number.isSafeInteger(n) || n < 1 || n > defaults[key as keyof Limits]) fail('invalid_execution_limit');
    const controller = new AbortController(), abort = () => controller.abort(new ActionError('cancelled'));
    if (options.signal?.aborted) abort(); else options.signal?.addEventListener('abort', abort, {once: true});
    const timer = setTimeout(() => controller.abort(new ActionError('timeout')), limits.timeoutMS);
    const session: Session = {id, controller, count: 0, stack: [], deadline: Date.now() + limits.timeoutMS, limits, hadFailure: false};
    this.active.set(id, controller);
    // Snapshot definitions before running. Static helper incompatibility/cycles
    // must be reported before an earlier step commits a mutation.
    const pinned = new Map<string, Shortcut>();
    let outputs: Values = {}, state: ExecutionResult['state'] = 'running', error: ExecutionResult['error'];
    try {
      if (!context.accountID || !context.spaceID) fail('missing_execution_identity');
      validateShortcut(shortcut, this.registry); assertJSON(inputs, limits.maxValueBytes);
      await this.prepare(shortcut, context, session, pinned, []);
      await this.emit({executionID: id, shortcutID: shortcut.id, state: 'pending', at: startedAt});
      outputs = await this.call(pinned.get(shortcut.id)!, inputs, context, session, pinned);
      state = session.hadFailure ? 'failed' : 'completed';
    } catch (e) {
      const known = e instanceof ActionError ? e : new ActionError('execution_failed');
      state = known.code === 'cancelled' ? 'cancelled' : 'failed'; error = {code: known.code, ...(known.stepID ? {stepID: known.stepID} : {})};
    } finally {
      clearTimeout(timer); options.signal?.removeEventListener('abort', abort); this.active.delete(id);
    }
    const result: ExecutionResult = {executionID: id, shortcutID: shortcut.id, state, outputs, ...(error ? {error} : {}), startedAt, finishedAt: new Date().toISOString(), stepsExecuted: session.count};
    await this.emit({executionID: id, shortcutID: shortcut.id, state, at: result.finishedAt, ...(error ? {errorCode: error.code} : {})});
    return result;
  }
  private check(s: Session): void {
    if (s.controller.signal.aborted) throw s.controller.signal.reason instanceof ActionError ? s.controller.signal.reason : new ActionError('cancelled');
    if (Date.now() >= s.deadline) fail('timeout');
  }
  private async bounded<T>(work: () => Promise<T>, s: Session): Promise<T> {
    this.check(s);
    return new Promise<T>((accept, reject) => {
      const cancel = () => reject(s.controller.signal.reason ?? new ActionError('cancelled'));
      s.controller.signal.addEventListener('abort', cancel, {once: true});
      Promise.resolve().then(work).then(accept, reject).finally(() => s.controller.signal.removeEventListener('abort', cancel));
    });
  }
  private async emit(event: Event): Promise<void> {
    // Telemetry cannot fail or extend an execution; values and credentials are never logged.
    try {const result = this.host.progress?.(event); if (result) void result.catch(() => {});} catch {}
  }
  private invocation(shortcut: Shortcut, step: Step, path: string, context: Context, session: Session): Invocation {
    const invocationID = session.stack.join('/') + '/' + path + '/' + step.id;
    return {executionID: session.id, shortcutID: shortcut.id, stepID: step.id, invocationID,
      idempotencyKey: session.id + ':' + invocationID, context, signal: session.controller.signal};
  }
  private async prepare(shortcut: Shortcut, context: Context, session: Session, pinned: Map<string, Shortcut>, visiting: string[]): Promise<void> {
    this.check(session);
    if (visiting.includes(shortcut.id)) fail('circular_dependency');
    if (visiting.length >= session.limits.maxCallDepth || pinned.size >= 128) fail('call_depth_exceeded');
    if (pinned.has(shortcut.id)) return;
    validateShortcut(shortcut, this.registry);
    const compatible = this.compatibility(shortcut, context);
    if (!compatible.compatible) throw new ActionError(compatible.issues[0].code, compatible.issues[0].stepID);
    const visit = async (steps: Step[]) => {for (const step of steps) {
      if (['control.shortcut', 'control.helper'].includes(step.actionID)) {
        const reference = step.parameters.shortcutID;
        const id = typeof reference === 'string' ? reference : record(reference) && reference.$source === 'literal' && typeof reference.value === 'string' ? reference.value : null;
        if (id) {
          const nested = await this.bounded(() => this.host.loadShortcut(id, context, session.controller.signal), session);
          if (nested.id !== id) fail('shortcut_id_mismatch');
          if (step.actionID === 'control.helper' && nested.type !== 'helper') fail('expected_helper');
          await this.prepare(nested, context, session, pinned, [...visiting, shortcut.id]);
        }
      }
      await visit(step.body ?? []); await visit(step.otherwise ?? []);
    }};
    await visit(shortcut.steps); pinned.set(shortcut.id, structuredClone(shortcut));
  }
  private async call(shortcut: Shortcut, raw: Values, context: Context, session: Session, pinned: Map<string, Shortcut>): Promise<Values> {
    this.check(session);
    if (shortcut.spaceID !== context.spaceID) fail('space_mismatch');
    if (session.stack.includes(shortcut.id)) fail('circular_dependency');
    if (session.stack.length >= session.limits.maxCallDepth) fail('call_depth_exceeded');
    validateShortcut(shortcut, this.registry);
    const compatible = this.compatibility(shortcut, context);
    if (!compatible.compatible) throw new ActionError(compatible.issues[0].code, compatible.issues[0].stepID);
    session.stack.push(shortcut.id);
    const scope: Scope = {inputs: parameters(shortcut.inputs, raw), variables: {}, outputs: {}, attachments: shortcut.attachments ?? []};
    try {
      let explicit: JSONValue | undefined;
      try {await this.sequence(shortcut.steps, shortcut, context, scope, session, 'root', pinned);}
      catch (e) {if (!(e instanceof Flow) || !['stop', 'output'].includes(e.kind)) throw e; if (e.kind === 'output') explicit = e.value;}
      const invocation = {executionID: session.id, shortcutID: shortcut.id, stepID: '', invocationID: '', idempotencyKey: '', context, signal: session.controller.signal};
      const values = explicit === undefined ? await resolve(shortcut.outputBindings, scope, this.host, invocation) : explicit;
      const output = record(values) ? values as Values : {result: values};
      return parameters(shortcut.outputs, output);
    } finally {session.stack.pop();}
  }
  private async sequence(steps: Step[], shortcut: Shortcut, context: Context, scope: Scope, session: Session, path: string, pinned: Map<string, Shortcut>): Promise<void> {
    let lastIf: boolean | undefined;
    for (const [position, step] of steps.entries()) {
      this.check(session);
      if (++session.count > session.limits.maxSteps) fail('step_limit_exceeded');
      const d = this.definitions.get(step.actionID) ?? fail('unknown_action');
      const invocation = this.invocation(shortcut, step, path + '.' + position, context, session);
      const event = (state: Event['state'], errorCode?: string) => this.emit({executionID: session.id, shortcutID: shortcut.id, stepID: step.id, actionID: d.id, state, at: new Date().toISOString(), ...(errorCode ? {errorCode} : {})});
      if (step.actionID === 'control.otherwise' && lastIf !== false) {await event('skipped'); scope.outputs[step.id] = {result: null}; lastIf = undefined; continue;}
      await event('running');
      try {
        await this.bounded(() => this.host.authorize(d, invocation), session);
        const p: Values = {};
        for (const f of d.configuration) {
          const source = Object.hasOwn(step.parameters, f.id) ? step.parameters[f.id] : f.default;
          if (source === undefined) {if (f.required) fail('missing_parameter'); continue;}
          // While conditions must be resolved again after each iteration.
          const value = f.type === 'condition' ? source : await this.bounded(() => resolve(source, scope, this.host, invocation), session);
          if (!matches(value, f.type) || (f.allowedValues && !f.allowedValues.some(v => JSON.stringify(v) === JSON.stringify(value)))) fail('parameter_type_mismatch');
          p[f.id] = value;
        }
        assertJSON(p, session.limits.maxValueBytes);
        if (d.confirmationRequired && !await this.bounded(() => this.host.confirm(d, invocation), session)) fail('cancelled');
        let result: JSONValue = null;
        const child = async (body: Step[], suffix: string, item?: JSONValue, index?: number) => {
          const nested: Scope = {...scope, outputs: {...scope.outputs}, item, index};
          await this.sequence(body, shortcut, context, nested, session, invocation.invocationID + '/' + suffix, pinned);
        };
        switch (d.id) {
          case 'control.if': {
            const value = await resolve(p.condition, scope, this.host, invocation); lastIf = condition(value);
            await child(lastIf ? step.body ?? [] : step.otherwise ?? [], lastIf ? 'then' : 'otherwise', scope.item, scope.index); result = lastIf; break;
          }
          case 'control.otherwise': await child(step.body ?? [], 'otherwise', scope.item, scope.index); lastIf = undefined; break;
          case 'control.repeat': case 'control.each': case 'control.while': {
            const items = d.id === 'control.each' ? p.items as JSONValue[] : undefined;
            const count = d.id === 'control.repeat' ? p.count as number : items?.length;
            if (count !== undefined && (!Number.isSafeInteger(count) || count < 0 || count > session.limits.maxLoopIterations)) fail('loop_limit_exceeded');
            let completed = 0;
            for (let i = 0; count === undefined || i < count; i++) {
              this.check(session);
              if (d.id === 'control.while' && !condition(await resolve(p.condition, scope, this.host, invocation))) break;
              if (i >= session.limits.maxLoopIterations) fail('loop_limit_exceeded');
              try {await child(step.body ?? [], 'iteration.' + i, items?.[i], i); completed++;}
              catch (e) {if (e instanceof Flow && e.kind === 'break') break; if (!(e instanceof Flow && e.kind === 'skip')) throw e;}
            }
            result = completed; break;
          }
          case 'control.wait': {
            const ms = p.milliseconds as number; if (ms < 0 || ms > session.limits.timeoutMS) fail('invalid_wait');
            await this.bounded(() => new Promise<void>((accept, reject) => {
              const cancel = () => {clearTimeout(timer); reject(session.controller.signal.reason);};
              const timer = setTimeout(() => {session.controller.signal.removeEventListener('abort', cancel); accept();}, ms);
              session.controller.signal.addEventListener('abort', cancel, {once: true});
            }), session); break;
          }
          case 'control.stop': throw new Flow('stop');
          case 'control.output': throw new Flow('output', p.value);
          case 'control.break': throw new Flow('break');
          case 'control.skip': throw new Flow('skip');
          case 'control.set': {if (!validName(p.name)) fail('invalid_variable_name'); scope.variables[p.name] = p.value; result = p.value; break;}
          case 'control.get': {const key = String(p.name); if (!Object.hasOwn(scope.variables, key)) fail('missing_variable'); result = scope.variables[key]; break;}
          case 'control.clear': delete scope.variables[String(p.name)]; break;
          case 'control.compare': result = compare(p.left, String(p.operator), p.right ?? null); break;
          case 'control.shortcut': case 'control.helper': case 'control.button': {
            const requestedID = d.id === 'control.button' ? null : resourceID(p.shortcutID);
            const nested = requestedID && pinned.has(requestedID) ? pinned.get(requestedID)! : await this.bounded(() => d.id === 'control.button' ? this.host.loadButton(resourceID(p.documentID), resourceID(p.blockID), context, invocation.signal) : this.host.loadShortcut(requestedID!, context, invocation.signal), session);
            if (requestedID && nested.id !== requestedID) fail('shortcut_id_mismatch');
            if (d.id === 'control.helper' && nested.type !== 'helper') fail('expected_helper');
            result = await this.call(nested, (p.inputs ?? {}) as Values, context, session, pinned); break;
          }
          default: {
            if (isDataAction(d.id)) result = await this.bounded(() => dataAction(d.id, p, this.host), session);
            else {
              const dispatch = () => d.executionType === 'pennedAPI' ? this.host.api(d, p, invocation) : d.executionType === 'network' ? this.host.network(d, p, invocation) : this.host.native(d, p, invocation);
              if (d.executionType === 'native') await event('waitingForInput');
              const attempts = step.retry?.attempts ?? 1;
              for (let attempt = 0; ; attempt++) {
                try {result = await this.bounded(dispatch, session); break;}
                catch (error) {
                  this.check(session);
                  if (attempt + 1 >= attempts || !(error instanceof ActionError) || !['temporarily_unavailable', 'rate_limited'].includes(error.code)) throw error;
                  // Mutation adapters must honor the stable invocation idempotency key.
                  await this.bounded(() => new Promise<void>(accept => setTimeout(accept, step.retry?.delayMS ?? 0)), session);
                }
              }
            }
          }
        }
        this.check(session); assertJSON(result, session.limits.maxValueBytes);
        if (!matches(result, d.outputs.find(o => o.id === 'result')?.type ?? 'any')) fail('output_type_mismatch');
        const ports: Values = {result};
        for (const port of d.outputs.filter(o => o.id !== 'result')) {
          try {const v = atPath(result, port.path ?? [port.id]); if (!matches(v, port.type)) fail('output_type_mismatch'); ports[port.id] = v;}
          catch (error) {if (port.required) throw error;}
        }
        scope.outputs[step.id] = ports; await event('completed');
        if (!['control.if', 'control.otherwise'].includes(d.id)) lastIf = undefined;
      } catch (e) {
        if (e instanceof Flow) {await event('completed'); throw e;}
        const error = e instanceof ActionError ? new ActionError(e.code, step.id) : new ActionError('action_failed', step.id);
        await event(error.code === 'cancelled' ? 'cancelled' : 'failed', error.code);
        this.check(session);
        if (error.code === 'cancelled' || (step.errorPolicy ?? shortcut.settings.errorPolicy ?? 'stop') === 'stop') throw error;
        session.hadFailure = true;
      }
    }
  }
}
