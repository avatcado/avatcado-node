import { ValidationError } from '../errors.js';
import type { HttpClient } from '../http.js';
import { asyncBatchData, asyncData, batchData, requestMeta, vatData, vatMeta } from '../validation.js';
import type {
  AvatcadoResult, ValidateParams, ValidateResponse, ValidateBatchParams, ValidateBatchResponse,
  AsyncValidateParams, AsyncValidateResponse, AsyncBatchValidateParams, AsyncBatchValidateResponse,
} from '../types.js';

function invalid(message: string, code = 'missing_parameter'): AvatcadoResult<never> {
  return { data: null, error: new ValidationError(message, code, 400, null, '') };
}

function options(params: ValidateParams | ValidateBatchParams) {
  return {
    ...(params.requesterVatNumber ? { requester_vat_number: params.requesterVatNumber } : {}),
    ...(typeof params.cache === 'boolean' ? { cache: params.cache } : {}),
    ...(typeof params.fallback === 'boolean' ? { fallback: params.fallback } : {}),
  };
}

function number(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function numbers(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every(item => typeof item === 'string');
}

export class Vat {
  constructor(private readonly http: HttpClient) {}

  /** Check a VAT or GST number. A completed negative answer has data.valid set to false. */
  async validate(params: ValidateParams): Promise<AvatcadoResult<ValidateResponse>> {
    if (!number(params?.vatNumber)) return invalid('vat_number is required');
    const query: Record<string, string> = { vat_number: params.vatNumber.trim() };
    for (const [key, value] of Object.entries(options(params))) query[key] = String(value);

    return this.http.request('GET', '/v1/validate', { query, request: params }, (raw, meta) => ({
      data: vatData(raw), meta: { ...vatMeta(meta), ...requestMeta(meta) },
    }));
  }

  /** Check up to 50 numbers. Inspect every result, including item errors. */
  async validateBatch(params: ValidateBatchParams): Promise<AvatcadoResult<ValidateBatchResponse>> {
    if (!numbers(params?.vatNumbers)) return invalid('At least one VAT number is required');
    if (params.vatNumbers.length > 50) return invalid('Batch size exceeds maximum of 50', 'batch_too_large');
    const body = { vat_numbers: params.vatNumbers.map(v => v.trim()), ...options(params) };

    return this.http.request('POST', '/v1/validate/batch', { body, request: params }, (raw, meta) => ({
      data: batchData(raw), meta: requestMeta(meta),
    }));
  }

  /** Queue a validation. Use data.requestId to match the signed callback. */
  async validateAsync(params: AsyncValidateParams): Promise<AvatcadoResult<AsyncValidateResponse>> {
    if (!number(params?.vatNumber)) return invalid('vat_number is required');
    const body = { vat_number: params.vatNumber.trim(), ...options(params) };
    return this.http.request('POST', '/v1/validate/async', { body, request: params, expectedStatus: 202 }, (raw, meta) => ({
      data: asyncData(raw), meta,
    }));
  }

  /** Queue a batch. Only accepted items can appear in the batch.completed callback. */
  async validateBatchAsync(params: AsyncBatchValidateParams): Promise<AvatcadoResult<AsyncBatchValidateResponse>> {
    if (!numbers(params?.vatNumbers)) return invalid('At least one VAT number is required');
    const body = { vat_numbers: params.vatNumbers.map(v => v.trim()), ...options(params) };
    return this.http.request('POST', '/v1/validate/async/batch', { body, request: params, expectedStatus: 202 }, (raw, meta) => ({
      data: asyncBatchData(raw), meta,
    }));
  }
}
