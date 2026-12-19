/** A malformed successful response becomes a typed failure. Only use constant field names here. */
export class FieldError extends Error {
  constructor(field: string) {
    super('Missing or invalid response field "' + field + '".');
  }
}

// JSON.parse validates the grammar but discards earlier values of repeated keys.
// Walk the validated text so duplicate fields cannot authorize another write.
export function parseJson(raw: string): unknown {
  const value: unknown = JSON.parse(raw);
  const objects: Set<string>[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '{') {
      objects.push(new Set());
    } else if (raw[i] === '}') {
      objects.pop();
    } else if (raw[i] === '"') {
      const start = i;
      let escaped = false;
      while (raw[++i] !== '"') {
        if (raw[i] === '\\') {
          escaped = true;
          i++;
        }
      }
      const end = i;
      while (raw[i + 1] === ' ' || raw[i + 1] === '\n' || raw[i + 1] === '\t' || raw[i + 1] === '\r') i++;
      if (raw[i + 1] !== ':') continue;
      const key: string = escaped ? JSON.parse(raw.slice(start, end + 1)) : raw.slice(start + 1, end);
      const keys = objects[objects.length - 1];
      if (keys.has(key)) throw new FieldError('duplicate key');
      keys.add(key);
    }
  }
  return value;
}

export type Fields = Record<string, unknown>;

export function isObject(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asRecord(value: unknown): Fields {
  return isObject(value) ? value : {};
}

export function object(value: unknown, field = 'data'): Fields {
  if (!isObject(value)) throw new FieldError(field);
  return value;
}

export function list(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) throw new FieldError(field);
  return value;
}

export function text(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new FieldError(field);
  return value;
}

export function id(value: unknown, field: string): string {
  const result = text(value, field);
  if (!result.trim()) throw new FieldError(field);
  return result;
}

export function boolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw new FieldError(field);
  return value;
}

export function number(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new FieldError(field);
  return value;
}

export function count(value: unknown, field: string): number {
  const result = number(value, field);
  if (!Number.isSafeInteger(result) || result < 0) throw new FieldError(field);
  return result;
}

export function choice<const T extends string>(value: unknown, field: string, values: readonly T[]): T {
  if (!values.includes(value as T)) throw new FieldError(field);
  return value as T;
}

/** Preserve unrecognized fields. Delivery headers and stored payloads are opaque wire data. */
export function camelCase(value: unknown, depth = 0): unknown {
  if (depth > 64) throw new FieldError('nesting');
  if (Array.isArray(value)) return value.map(item => camelCase(item, depth + 1));
  if (!isObject(value)) return value;
  const result: Fields = {};
  for (const [key, child] of Object.entries(value)) {
    const name = key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
    if (Object.hasOwn(result, name) || name === '__proto__') throw new FieldError('duplicate key');
    result[name] = key === 'request_headers' || key === 'request_payload' ? child : camelCase(child, depth + 1);
  }
  return result;
}

export function envelope(value: unknown) {
  const body = object(camelCase(value), 'response');
  if (body.data == null || body.error != null) throw new FieldError('data');
  const meta = asRecord(body.meta);
  return { data: body.data, meta: { ...meta, requestId: id(meta.requestId, 'request_id') } };
}

export function hide<T extends object>(value: T, ...fields: Array<keyof T>): T {
  for (const key of fields) Object.defineProperty(value, key, { enumerable: false });
  return value;
}
