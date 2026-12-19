import { asRecord, boolean, choice, count, FieldError, id, list, object, text, type Fields } from './parse.js';
import type {
  AsyncBatchValidateData, AsyncValidateData, BatchResponseMeta, BatchResult, Company,
  EoriResponseMeta, EoriValidationData, ValidationResultMeta, VatValidationData,
} from './types.js';

function company(raw: unknown): Company | null {
  if (raw === null) return null;
  const value = object(raw, 'company');
  return {
    ...value, name: text(value.name, 'name'),
    address: value.address === null ? null : text(value.address, 'address'),
  };
}

function validation(data: Fields) {
  return {
    ...data,
    valid: boolean(data.valid, 'valid'),
    countryCode: id(data.countryCode, 'country_code'),
    company: company(data.company),
    requestedAt: id(data.requestedAt, 'requested_at'),
  };
}

export function vatData(raw: unknown): VatValidationData {
  const data = object(raw);
  if (data.consultationNumber != null) text(data.consultationNumber, 'consultation_number');
  return { ...validation(data), vatNumber: id(data.vatNumber, 'vat_number') };
}

export function eoriData(raw: unknown): EoriValidationData {
  const data = object(raw);
  return { ...validation(data), eoriNumber: id(data.eoriNumber, 'eori_number') };
}

export function requestMeta(meta: Fields): BatchResponseMeta {
  return {
    ...meta,
    requestId: id(meta.requestId, 'request_id'),
    mode: meta.mode == null ? null : choice(meta.mode, 'mode', ['test']),
    requestDurationMs: meta.requestDurationMs == null ? null : count(meta.requestDurationMs, 'request_duration_ms'),
  };
}

function sourceMeta<T extends string>(meta: Fields, allowed: readonly T[]) {
  return {
    ...meta,
    source: meta.source == null ? null : id(meta.source, 'source'),
    sourceStatus: meta.sourceStatus == null ? null : choice(meta.sourceStatus, 'source_status', allowed),
    cached: meta.cached == null ? null : boolean(meta.cached, 'cached'),
    stale: meta.stale == null ? null : boolean(meta.stale, 'stale'),
    cachedAt: meta.cachedAt == null ? null : id(meta.cachedAt, 'cached_at'),
  };
}

export function vatMeta(meta: Fields): ValidationResultMeta {
  return sourceMeta(meta, ['live', 'cached', 'unavailable', 'degraded', 'fallback']);
}

export function eoriMeta(meta: Fields): EoriResponseMeta {
  return { ...sourceMeta(meta, ['live', 'cached', 'unavailable'] as const), ...requestMeta(meta) };
}

function itemError(raw: unknown) {
  const error = object(raw, 'error');
  return { ...error, code: id(error.code, 'code'), message: text(error.message, 'message') };
}

function batchItem(raw: unknown): BatchResult {
  const item = object(raw, 'results');
  // Older stored webhook rows have no result metadata.
  const meta = asRecord(item.meta);
  if (item.data != null && item.error == null) {
    return { ...item, data: vatData(item.data), meta: vatMeta(meta) };
  }
  if ('data' in item) throw new FieldError('results');
  const rawError = object(item.error, 'error');
  const vatNumber = id(rawError.vatNumber ?? meta.vatNumber, 'vat_number');
  return {
    ...item, error: { ...itemError(rawError), vatNumber },
    meta: { ...meta, vatNumber: id(meta.vatNumber ?? vatNumber, 'vat_number') },
  };
}

export function batchData(raw: unknown) {
  const data = object(raw);
  const results = list(data.results, 'results').map(batchItem);
  const summary = object(data.summary, 'summary');
  const total = count(summary.total, 'total');
  const succeeded = count(summary.succeeded, 'succeeded');
  const failed = count(summary.failed, 'failed');
  if (total !== results.length || total !== succeeded + failed ||
      succeeded !== results.filter(item => 'data' in item).length) throw new FieldError('summary');
  return { ...data, results, summary: { ...summary, total, succeeded, failed } };
}

export function asyncData(raw: unknown): AsyncValidateData {
  const data = object(raw);
  return {
    ...data,
    requestId: id(data.requestId, 'request_id'),
    status: choice(data.status, 'status', ['pending']),
    vatNumber: id(data.vatNumber, 'vat_number'),
  };
}

export function asyncBatchData(raw: unknown): AsyncBatchValidateData {
  const data = object(raw);
  const status = choice(data.status, 'status', ['pending', 'completed']);
  const batchId = data.batchId === null ? null : id(data.batchId, 'batch_id');
  const total = count(data.total, 'total');
  const accepted = count(data.accepted, 'accepted');
  const rejected = list(data.rejected, 'rejected').map(rawItem => {
    const item = object(rawItem, 'rejected');
    return { ...item, vatNumber: text(item.vatNumber, 'vat_number'), error: itemError(item.error) };
  });
  if (total === 0 || total !== accepted + rejected.length) throw new FieldError('total');
  if ((status === 'pending') !== (batchId !== null) || (status === 'pending') !== (accepted > 0)) {
    throw new FieldError('batch_id');
  }
  return { ...data, status, batchId, total, accepted, rejected };
}
