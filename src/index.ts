import {
  AvatcadoError,
  AuthenticationError,
  ValidationError,
  RateLimitError,
  UpstreamError,
} from './errors.js';

import { WebhookVerificationError } from './webhook-verification.js';
import { HttpClient } from './http.js';
import { Webhooks } from './resources/webhooks.js';
import { Vat } from './resources/vat.js';
import { Rates } from './resources/rates.js';
import { Eori } from './resources/eori.js';
import type { AvatcadoOptions } from './types.js';

const DEFAULT_BASE_URL = 'https://api.avatcado.com';
const DEFAULT_TIMEOUT = 30_000;

class Avatcado {
  static AvatcadoError = AvatcadoError;
  static AuthenticationError = AuthenticationError;
  static ValidationError = ValidationError;
  static RateLimitError = RateLimitError;
  static UpstreamError = UpstreamError;
  static WebhookVerificationError = WebhookVerificationError;

  readonly vat: Vat;
  readonly rates: Rates;
  readonly eori: Eori;
  readonly webhooks: Webhooks;

  constructor(keyOrConfig: string | AvatcadoOptions = {}) {
    const options = typeof keyOrConfig === 'string' ? { apiKey: keyOrConfig } : keyOrConfig;
    const apiKey = options.apiKey || process.env.AVATCADO_API_KEY;
    if (!apiKey?.trim()) {
      throw new AvatcadoError(
        'No API key provided. Pass it to the constructor or set AVATCADO_API_KEY environment variable.',
        'missing_api_key',
        0,
        null,
        '',
      );
    }

    const http = new HttpClient(
      apiKey, options.baseUrl ?? DEFAULT_BASE_URL, options.timeout ?? DEFAULT_TIMEOUT, options,
    );
    this.vat = new Vat(http);
    this.rates = new Rates(http);
    this.eori = new Eori(http);
    this.webhooks = new Webhooks(http);
  }
}

export default Avatcado;
export { Avatcado, AvatcadoError, AuthenticationError, ValidationError, RateLimitError, UpstreamError };
export { Webhooks };
export * from './webhook-verification.js';
export { Vat } from './resources/vat.js';
export { Rates } from './resources/rates.js';
export { Eori } from './resources/eori.js';
export { isBatchSuccess } from './types.js';
export type {
  AvatcadoOptions,
  FetchTransport,
  RequestTrace,
  RequestOptions,
  ValidationFlags,
  AvatcadoResult,
  ErrorCode,
  ClientErrorCode,
  ValidateParams,
  Company,
  VatValidationData,
  SourceStatus,
  ValidationResultMeta,
  ResponseMeta,
  BatchResponseMeta,
  RateLimitInfo,
  ValidateResponse,
  ValidateBatchParams,
  BatchItemMeta,
  BatchResultSuccess,
  BatchResultError,
  BatchResult,
  BatchSummary,
  ValidateBatchResponse,
  AsyncValidateParams,
  AsyncValidateData,
  AsyncMeta,
  AsyncValidateResponse,
  AsyncBatchValidateParams,
  AsyncRejectedItem,
  AsyncBatchValidateData,
  AsyncBatchValidateResponse,
  OtherRate,
  VatRate,
  ListRatesResponse,
  GetRateResponse,
  EoriValidateParams,
  EoriValidationData,
  EoriSourceStatus,
  EoriResponseMeta,
  EoriValidateResponse,
  WebhookResponse,
  WebhookConfig,
  SetWebhookConfigParams,
  WebhookAttempt,
  WebhookDelivery,
  WebhookDeliverySummary,
  ListDeliveriesParams,
  WebhookDeliveryPage,
} from './types.js';
