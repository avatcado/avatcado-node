import { ValidationError } from '../errors.js';
import type { HttpClient } from '../http.js';
import { eoriData, eoriMeta } from '../validation.js';
import type { AvatcadoResult, EoriValidateParams, EoriValidateResponse } from '../types.js';

export class Eori {
  constructor(private readonly http: HttpClient) {}

  /** Check one EORI number with HMRC (GB) or the European Commission (EU and XI). */
  async validate(params: EoriValidateParams): Promise<AvatcadoResult<EoriValidateResponse>> {
    if (typeof params?.eoriNumber !== 'string' || !params.eoriNumber.trim()) {
      return { data: null, error: new ValidationError('eori_number is required', 'missing_parameter', 400, null, '') };
    }
    const query: Record<string, string> = { eori_number: params.eoriNumber.trim() };
    if (typeof params.cache === 'boolean') query.cache = String(params.cache);
    return this.http.request('GET', '/v1/eori/validate', { query, request: params }, (raw, meta) => ({
      data: eoriData(raw), meta: eoriMeta(meta),
    }));
  }
}
