import { createHmac, timingSafeEqual } from 'node:crypto';
import { AvatcadoError } from './errors.js';
import { camelCase, FieldError, id, object, parseJson, text } from './parse.js';
import { batchData, vatData, vatMeta } from './validation.js';
import type { AvatcadoResult, BatchResult, BatchSummary, ValidationResultMeta, VatValidationData } from './types.js';

export interface ValidationCompletedEvent {
  event: 'validation.completed';
  createdAt: string;
  data: VatValidationData;
  meta: ValidationResultMeta & { requestId: string };
}

export interface ValidationFailedEvent {
  event: 'validation.failed';
  createdAt: string;
  data: { vatNumber: string; requesterVatNumber?: string };
  meta: { requestId: string };
  error: { code: string; message: string; vatNumber: string };
}

export interface BatchCompletedEvent {
  event: 'batch.completed';
  createdAt: string;
  data: { batchId: string; results: BatchResult[]; summary: BatchSummary };
}

export interface TestWebhookEvent {
  event: 'test';
  createdAt: string;
  data: { message: string };
}

export type WebhookEvent = ValidationCompletedEvent | ValidationFailedEvent | BatchCompletedEvent | TestWebhookEvent;

export type WebhookHeaders = Headers | Readonly<Record<string, string | readonly string[] | undefined>>;

export interface VerifyWebhookOptions {
  /** Raw UTF-8 bytes from the HTTP request. A Buffer or unmodified string also works. */
  body: Uint8Array | string;
  /** Pass request.headers from a Node server or a Fetch Request. */
  headers: WebhookHeaders;
  /** The full signing secret, including its prefix. */
  secret: string;
  /** Maximum clock skew in either direction. Default 300 seconds, range 0 to 300. */
  toleranceSeconds?: number;
  /** Override the current Unix time in seconds for deterministic tests only. */
  now?: number;
}

const messages = {
  invalid_signature: 'Webhook signature verification failed.',
  invalid_timestamp: 'Webhook timestamp is invalid or outside the permitted window.',
  invalid_payload: 'The signed webhook body does not match a supported event.',
};

export type WebhookVerificationCode = keyof typeof messages;
export class WebhookVerificationError extends AvatcadoError {
  declare readonly code: WebhookVerificationCode;
  constructor(code: WebhookVerificationCode) {
    super(messages[code], code, 0, null, '');
    this.name = 'WebhookVerificationError';
  }
}

function failure(code: WebhookVerificationCode) {
  return { data: null, error: new WebhookVerificationError(code) };
}

function signaturePair(headers: WebhookHeaders) {
  const values = new Map<string, string>();
  const entries = headers instanceof Headers ? headers.entries() : Object.entries(headers);
  for (const [key, value] of entries) {
    const name = key.toLowerCase();
    if (!/^x-(avatcado|vatly)-(signature|timestamp)$/.test(name)) continue;
    if (values.has(name) || typeof value !== 'string') return null;
    values.set(name, value);
  }

  const signature = values.get('x-avatcado-signature');
  const timestamp = values.get('x-avatcado-timestamp');
  const legacySignature = values.get('x-vatly-signature');
  const legacyTimestamp = values.get('x-vatly-timestamp');
  if (signature === undefined && timestamp === undefined) {
    return { signature: legacySignature, timestamp: legacyTimestamp };
  }
  if ((legacySignature !== undefined || legacyTimestamp !== undefined) &&
      (signature !== legacySignature || timestamp !== legacyTimestamp)) return null;
  return { signature, timestamp };
}

function parseEvent(raw: unknown): WebhookEvent {
  const input = object(camelCase(raw), 'event');
  const createdAt = id(input.createdAt, 'created_at');
  const data = object(input.data);
  const event = input.event;
  switch (event) {
    case 'test':
      return { ...input, event, createdAt, data: { ...data, message: text(data.message, 'message') } };
    case 'validation.completed': {
      const meta = object(input.meta, 'meta');
      return {
        ...input, event, createdAt, data: vatData(data),
        meta: { ...vatMeta(meta), requestId: id(meta.requestId, 'request_id') },
      };
    }
    case 'validation.failed': {
      const meta = object(input.meta, 'meta');
      const error = object(input.error, 'error');
      const vatNumber = id(data.vatNumber, 'vat_number');
      if (error.vatNumber !== vatNumber) throw new FieldError('vat_number');
      if (data.requesterVatNumber !== undefined) id(data.requesterVatNumber, 'requester_vat_number');
      return {
        ...input, event, createdAt,
        data: { ...data, vatNumber },
        meta: { ...meta, requestId: id(meta.requestId, 'request_id') },
        error: { ...error, code: id(error.code, 'code'), message: text(error.message, 'message'), vatNumber },
      };
    }
    case 'batch.completed':
      return { ...input, event, createdAt, data: { ...batchData(data), batchId: id(data.batchId, 'batch_id') } };
    default:
      throw new FieldError('event');
  }
}

/**
 * Authenticate the exact body bytes before parsing the event. Only the timestamp
 * and body are signed. Use webhookEventKey for durable duplicate suppression.
 */
export function verifyWebhook(
  options: VerifyWebhookOptions,
): AvatcadoResult<WebhookEvent, WebhookVerificationError> {
  let bytes: Buffer;
  try {
    const { body, headers, secret, now = Math.floor(Date.now() / 1000), toleranceSeconds = 300 } = options;
    if (typeof secret !== 'string' || !secret.trim() ||
        (typeof body !== 'string' && !(body instanceof Uint8Array))) return failure('invalid_signature');
    const pair = signaturePair(headers);
    if (!pair?.signature || !/^sha256=[a-f0-9]{64}$/.test(pair.signature)) return failure('invalid_signature');
    const { timestamp } = pair;
    if (!timestamp || !/^[1-9]\d{0,11}$/.test(timestamp) || !Number.isSafeInteger(now) ||
        !Number.isSafeInteger(toleranceSeconds) || toleranceSeconds < 0 || toleranceSeconds > 300 ||
        Math.abs(now - Number(timestamp)) > toleranceSeconds) return failure('invalid_timestamp');

    // Take one snapshot so verification and parsing see identical bytes.
    bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body);
    const digest = createHmac('sha256', secret).update(timestamp + '.').update(bytes).digest();
    const supplied = Buffer.from(pair.signature.slice(7), 'hex');
    if (!timingSafeEqual(digest, supplied)) return failure('invalid_signature');
  } catch {
    return failure('invalid_signature');
  }
  try {
    const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return { data: parseEvent(parseJson(raw)), error: null };
  } catch {
    return failure('invalid_payload');
  }
}

/**
 * A stable identifier from the signed job, unchanged by manual replay.
 * Test events have no job and should have no business side effects.
 */
export function webhookEventKey(event: WebhookEvent): string | null {
  switch (event.event) {
    case 'test': return null;
    case 'batch.completed': return 'batch:' + event.data.batchId;
    default: return 'validation:' + event.meta.requestId;
  }
}
