import {Temporal} from '@js-temporal/polyfill';
import {RE2JS} from 're2js';
import {marked} from 'marked';
import {fail, record, type JSONValue, type Values, type Host} from './types.js';
import {atPath, canonical, compare, condition} from './values.js';

function text(v: JSONValue | undefined): string {return typeof v === 'string' ? v : fail('expected_text');}
function number(v: JSONValue | undefined): number {return typeof v === 'number' && Number.isFinite(v) ? v : fail('expected_number');}
function list(v: JSONValue | undefined): JSONValue[] {return Array.isArray(v) ? v : fail('expected_list');}
function dictionary(v: JSONValue | undefined): Values {return record(v) ? v as Values : fail('expected_dictionary');}
function integer(v: JSONValue | undefined): number {const n = number(v); return Number.isSafeInteger(n) ? n : fail('expected_integer');}
function finite(n: number): number {return Number.isFinite(n) ? n : fail('invalid_calculation');}
function choice(items: JSONValue[], host: Host): JSONValue {
  if (!items.length) return fail('empty_collection');
  const random = host.random?.() ?? Math.random();
  if (random < 0 || random >= 1 || !Number.isFinite(random)) fail('invalid_random_source');
  return items[Math.floor(random * items.length)];
}
export function isDataAction(id: string): boolean {
  return ['text.', 'date.', 'number.', 'collection.'].some(prefix => id.startsWith(prefix)) || ['network.parse', 'network.json', 'network.header', 'network.status', 'network.urlEncode', 'network.urlDecode', 'network.base64Encode', 'network.base64Decode'].includes(id);
}

export async function dataAction(id: string, p: Values, host: Host): Promise<JSONValue> {
  try {return await executeData(id, p, host);} catch (error) {
    if (error instanceof Error && error.name === 'ActionError') throw error;
    return fail('invalid_data');
  }
}
async function executeData(id: string, p: Values, host: Host): Promise<JSONValue> {
  switch (id) {
    case 'text.create': return text(p.text);
    case 'text.combine': return list(p.items).map(v => typeof v === 'string' ? v : canonical(v)).join(text(p.separator));
    case 'text.split': return text(p.text).split(text(p.separator));
    case 'text.replace': {
      const input = text(p.text), search = text(p.search), replacement = text(p.replacement);
      return p.all ? input.replaceAll(search, replacement) : input.replace(search, replacement);
    }
    case 'text.extract': {
      const chars = Array.from(text(p.text)), start = integer(p.start), length = p.length === undefined ? chars.length : integer(p.length);
      if (start < 0 || length < 0) return fail('invalid_range');
      return chars.slice(start, start + length).join('');
    }
    case 'text.trim': return text(p.text).trim();
    case 'text.case': {
      const input = text(p.text);
      if (p.mode === 'upper') return input.toLocaleUpperCase();
      if (p.mode === 'lower') return input.toLocaleLowerCase();
      return input.toLocaleLowerCase().replace(/(^|\s)(\p{L})/gu, (_, a: string, b: string) => a + b.toLocaleUpperCase());
    }
    case 'text.words': return Array.from(new Intl.Segmenter('en', {granularity: 'word'}).segment(text(p.text))).filter(v => v.isWordLike).length;
    case 'text.characters': return Array.from(new Intl.Segmenter('en', {granularity: 'grapheme'}).segment(text(p.text))).length;
    case 'text.find': return text(p.text).indexOf(text(p.search));
    case 'text.regex': {
      const flags = text(p.flags), pattern = text(p.pattern);
      if (!/^[gimsu]*$/.test(flags) || new Set(flags).size !== flags.length || pattern.length > 4096) return fail('invalid_regex');
      let options = 0;
      if (flags.includes('i')) options |= RE2JS.CASE_INSENSITIVE;
      if (flags.includes('m')) options |= RE2JS.MULTILINE;
      if (flags.includes('s')) options |= RE2JS.DOTALL;
      const matcher = RE2JS.compile(pattern, options).matcher(text(p.text)), matches: JSONValue[] = [];
      while (matcher.find()) {
        matches.push({text: matcher.group() ?? '', index: matcher.start(), groups: Array.from({length: matcher.groupCount()}, (_, i) => matcher.group(i + 1))});
        if (!flags.includes('g')) break;
        if (matches.length >= 10000) return fail('too_many_matches');
      }
      return matches;
    }
    case 'text.format': return text(p.template).replace(/\{([A-Za-z][A-Za-z0-9_.]*)\}/g, (_, path: string) => {
      const v = atPath(dictionary(p.values), path); return typeof v === 'string' ? v : canonical(v);
    });
    case 'text.encode': case 'text.decode': return executeData('network.' + (p.encoding === 'url' ? (id.endsWith('encode') ? 'urlEncode' : 'urlDecode') : (id.endsWith('encode') ? 'base64Encode' : 'base64Decode')), p, host);
    case 'text.markdown': {
      if (p.format === 'html') return marked.parse(text(p.text), {async: false});
      // Walk the parser's token tree instead of stripping Markdown with regexes.
      const parts: string[] = [];
      marked.walkTokens(marked.lexer(text(p.text)), token => {
        if (['text', 'code', 'codespan'].includes(token.type) && 'text' in token && typeof token.text === 'string' && !('tokens' in token)) parts.push(token.text);
        if (token.type === 'space' || token.type === 'br') parts.push('\n');
      });
      return parts.join('');
    }
    case 'number.calculate': {
      const a = number(p.left), b = number(p.right);
      switch (p.operator) {case '+': return finite(a + b); case '-': return finite(a - b); case '*': return finite(a * b); case '/': return finite(a / b); case '%': return finite(a % b); case '**': return finite(a ** b); default: return fail('invalid_operator');}
    }
    case 'number.round': {
      const digits = integer(p.digits);
      if (digits < -15 || digits > 15) return fail('invalid_digits');
      const scale = 10 ** digits; return finite(Math.round(number(p.value) * scale) / scale);
    }
    case 'number.format': {
      const digits = integer(p.digits); if (digits < 0 || digits > 20) return fail('invalid_digits');
      return new Intl.NumberFormat(text(p.locale), {minimumFractionDigits: digits, maximumFractionDigits: digits}).format(number(p.value));
    }
    case 'number.random': {
      const a = number(p.minimum), b = number(p.maximum), random = host.random?.() ?? Math.random();
      if (a > b || random < 0 || random >= 1 || !Number.isFinite(random)) return fail('invalid_range');
      if (p.integer) {const low = Math.ceil(a), high = Math.floor(b); if (low > high || !Number.isSafeInteger(low) || !Number.isSafeInteger(high)) return fail('invalid_range'); return Math.floor(random * (high - low + 1)) + low;}
      return finite(a + random * (b - a));
    }
    case 'number.percentage': return finite(number(p.value) / number(p.total) * 100);
    case 'number.sum': case 'number.average': case 'number.minimum': case 'number.maximum': {
      const items = list(p.items).map(number);
      if (!items.length && id !== 'number.sum') return fail('empty_collection');
      if (id === 'number.minimum') return items.reduce((a, b) => Math.min(a, b), Infinity);
      if (id === 'number.maximum') return items.reduce((a, b) => Math.max(a, b), -Infinity);
      const sum = finite(items.reduce((a, b) => a + b, 0)); return id === 'number.average' ? finite(sum / items.length) : sum;
    }
    case 'number.convert': {
      if (p.mode === 'text') return String(p.value);
      if (typeof p.value !== 'number' && (typeof p.value !== 'string' || !p.value.trim())) return fail('invalid_number');
      const value = finite(Number(p.value)); return p.mode === 'integer' ? integer(Math.trunc(value)) : value;
    }
    case 'collection.create': return list(p.items).slice();
    case 'collection.add': return [...list(p.items), p.value];
    case 'collection.remove': case 'collection.get': {
      const items = list(p.items), index = integer(p.index);
      if (index < 0 || index >= items.length) return fail('index_out_of_range');
      return id === 'collection.get' ? items[index] : items.filter((_, i) => i !== index);
    }
    case 'collection.random': return choice(list(p.items), host);
    case 'collection.count': return list(p.items).length;
    case 'collection.filter': return list(p.items).filter(item => condition(p.condition, item));
    case 'collection.sort': return list(p.items).slice().sort((a, b) => {
      const x = p.key ? atPath(a, p.key) : a, y = p.key ? atPath(b, p.key) : b;
      const result = typeof x === 'number' && typeof y === 'number' ? x - y : canonical(x).localeCompare(canonical(y));
      return p.descending ? -result : result;
    });
    case 'collection.reverse': return list(p.items).slice().reverse();
    case 'collection.merge': return [...list(p.items), ...list(p.other)];
    case 'collection.unique': {const seen = new Set<string>(); return list(p.items).filter(item => {const key = canonical(item); if (seen.has(key)) return false; seen.add(key); return true;});}
    case 'collection.dictionary': return {...dictionary(p.value)};
    case 'collection.value': return atPath(dictionary(p.dictionary), [text(p.key)]);
    case 'collection.set': return {...dictionary(p.dictionary), [text(p.key)]: p.value};
    case 'collection.delete': {const d = {...dictionary(p.dictionary)}; delete d[text(p.key)]; return d;}
    case 'collection.keys': return Object.keys(dictionary(p.dictionary));
    case 'collection.values': return Object.values(dictionary(p.dictionary));
    case 'network.parse': {const v: unknown = JSON.parse(text(p.value)); return v as JSONValue;}
    case 'network.json': return canonical(p.value);
    case 'network.header': {
      const headers = dictionary(dictionary(p.response).headers), key = Object.keys(headers).find(k => k.toLowerCase() === text(p.name).toLowerCase());
      return key ? headers[key] : null;
    }
    case 'network.status': return number(dictionary(p.response).status);
    case 'network.urlEncode': return encodeURIComponent(text(p.text));
    case 'network.urlDecode': return decodeURIComponent(text(p.text));
    case 'network.base64Encode': return btoa(Array.from(new TextEncoder().encode(text(p.text)), byte => String.fromCharCode(byte)).join(''));
    case 'network.base64Decode': {
      const encoded = text(p.text); if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) return fail('invalid_base64');
      return new TextDecoder('utf-8', {fatal: true}).decode(Uint8Array.from(atob(encoded), c => c.charCodeAt(0)));
    }
  }
  if (id.startsWith('date.')) {
    const now = host.now?.() ?? new Date();
    if (id === 'date.current' || id === 'date.time') return now.toISOString();
    const tz = p.timeZone === undefined ? 'UTC' : text(p.timeZone), input = text(p.date);
    const instant = /^\d{4}-\d{2}-\d{2}$/.test(input) ? Temporal.PlainDate.from(input).toZonedDateTime(tz).toInstant() : Temporal.Instant.from(input);
    const zoned = instant.toZonedDateTimeISO(tz);
    if (id === 'date.create') return instant.toString();
    if (id === 'date.format') {
      if (p.style === 'iso') return instant.toString();
      const format: Intl.DateTimeFormatOptions = {timeZone: tz};
      if (p.style === 'time') format.timeStyle = 'short';
      else if (p.style === 'date') return zoned.toPlainDate().toString();
      else format.dateStyle = p.style === 'long' ? 'long' : 'short';
      return new Intl.DateTimeFormat(text(p.locale), format).format(new Date(Number(instant.epochMilliseconds)));
    }
    if (id === 'date.adjust') return zoned.add({[text(p.unit) + 's']: integer(p.amount)}).toInstant().toString();
    if (id === 'date.compare' || id === 'date.difference') {
      const other = Temporal.Instant.from(text(p.other));
      if (id === 'date.compare') return Temporal.Instant.compare(instant, other);
      const divisor: Record<string, number> = {millisecond: 1, minute: 60000, hour: 3600000, day: 86400000, week: 604800000};
      return (other.epochMilliseconds - instant.epochMilliseconds) / (divisor[text(p.unit)] ?? fail('invalid_unit'));
    }
    if (id === 'date.components') return {year: zoned.year, month: zoned.month, day: zoned.day, hour: zoned.hour, minute: zoned.minute, second: zoned.second, weekday: zoned.dayOfWeek, weekOfYear: zoned.weekOfYear ?? null, timeZone: tz, offset: zoned.offset};
    let start = zoned.startOfDay();
    const period = text(p.period);
    if (period === 'week') {const weekday = integer(p.weekStartsOn); if (weekday < 0 || weekday > 6) return fail('invalid_week_start'); start = start.subtract({days: (start.dayOfWeek % 7 - weekday + 7) % 7}).startOfDay();}
    if (period === 'month') start = start.with({day: 1}).startOfDay();
    if (period === 'year') start = start.with({month: 1, day: 1}).startOfDay();
    return (id === 'date.end' ? start.add({[period + 's']: 1}).subtract({milliseconds: 1}) : start).toInstant().toString();
  }
  return fail('unknown_data_action');
}
