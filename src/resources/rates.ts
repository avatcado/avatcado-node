import { ValidationError } from '../errors.js';
import type { HttpClient } from '../http.js';
import { count, id, list, number, object } from '../parse.js';
import type { AvatcadoResult, ListRatesResponse, GetRateResponse, RequestOptions, VatRate } from '../types.js';

function rate(raw: unknown): VatRate {
  const data = object(raw);
  return {
    ...data,
    countryCode: id(data.countryCode, 'country_code'),
    countryName: id(data.countryName, 'country_name'),
    currency: id(data.currency, 'currency'),
    standardRate: number(data.standardRate, 'standard_rate'),
    updatedAt: id(data.updatedAt, 'updated_at'),
    otherRates: list(data.otherRates, 'other_rates').map(item => {
      const other = object(item, 'other_rates');
      return { ...other, rate: number(other.rate, 'rate'), type: id(other.type, 'type') };
    }),
  };
}

export class Rates {
  constructor(private readonly http: HttpClient) {}

  /** Get VAT and GST rates for all supported countries. */
  async list(options?: RequestOptions): Promise<AvatcadoResult<ListRatesResponse>> {
    return this.http.request('GET', '/v1/rates', { request: options }, (raw, meta) => {
      const data = list(raw, 'data').map(rate);
      return { data, meta: { ...meta, count: meta.count == null ? data.length : count(meta.count, 'count') } };
    });
  }

  /** Get rates for a two-letter country code such as NL. */
  async get(countryCode: string, options?: RequestOptions): Promise<AvatcadoResult<GetRateResponse>> {
    if (typeof countryCode !== 'string' || !/^[a-z]{2}$/i.test(countryCode)) {
      return { data: null, error: new ValidationError('Use a two-letter country code.', 'validation_error', 400, null, '') };
    }
    return this.http.request('GET', '/v1/rates/' + countryCode, {
      request: options,
      pathTemplate: '/v1/rates/{country_code}',
    }, (raw, meta) => ({ data: rate(raw), meta }));
  }
}
