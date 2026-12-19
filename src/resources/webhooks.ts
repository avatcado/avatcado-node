import { ValidationError } from '../errors.js';
import type { HttpClient } from '../http.js';
import { boolean, count, FieldError, hide, id, list, object, text } from '../parse.js';
import type {
  AvatcadoResult, ListDeliveriesParams, RequestOptions, SetWebhookConfigParams,
  WebhookAttempt, WebhookConfig, WebhookDelivery, WebhookDeliveryPage, WebhookDeliverySummary, WebhookResponse,
} from '../types.js';

const CONFIG = '/v1/webhooks/config';
const DELIVERIES = '/v1/webhooks/deliveries';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

type Result<T> = Promise<AvatcadoResult<WebhookResponse<T>>>;

function invalid(message: string): AvatcadoResult<never> {
  return { data: null, error: new ValidationError(message, 'validation_error', 400, null, '') };
}

function httpsUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value.startsWith('https://') || /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password;
  } catch {
    return false;
  }
}

function config(raw: unknown): WebhookConfig {
  const data = object(raw);
  if (!httpsUrl(data.url)) throw new FieldError('url');
  return hide({
    ...data, url: data.url, signingSecret: id(data.signingSecret, 'signing_secret'),
    enabled: boolean(data.enabled, 'enabled'), createdAt: id(data.createdAt, 'created_at'),
  }, 'signingSecret', 'url');
}

function status(value: unknown, field: string): number | null {
  if (value === null) return null;
  const code = count(value, field);
  if (code < 100 || code > 599) throw new FieldError(field);
  return code;
}

function attempt(raw: unknown): WebhookAttempt {
  const data = object(raw);
  return {
    ...data, success: boolean(data.success, 'success'), statusCode: status(data.statusCode, 'status_code'),
    durationMs: count(data.durationMs, 'duration_ms'),
  };
}

function summary(raw: unknown): WebhookDeliverySummary {
  const data = object(raw);
  const number = count(data.attemptNumber, 'attempt_number');
  if (number === 0) throw new FieldError('attempt_number');
  return hide({
    ...data, id: id(data.id, 'id'), eventType: id(data.eventType, 'event_type'), url: id(data.url, 'url'),
    success: boolean(data.success, 'success'), responseStatus: status(data.responseStatus, 'response_status'),
    durationMs: data.durationMs === null ? null : count(data.durationMs, 'duration_ms'),
    attemptNumber: number, createdAt: id(data.createdAt, 'created_at'),
  }, 'url');
}

function detail(raw: unknown): WebhookDelivery {
  const data = object(raw);
  const requestHeaders = object(data.requestHeaders, 'request_headers');
  if (Object.values(requestHeaders).some(value => typeof value !== 'string')) throw new FieldError('request_headers');
  return hide(Object.assign(summary(data), {
    requestPayload: object(data.requestPayload, 'request_payload'),
    requestHeaders: requestHeaders as Record<string, string>,
    responseBody: data.responseBody === null ? null : text(data.responseBody, 'response_body'),
  }), 'requestPayload', 'requestHeaders', 'responseBody');
}

/** Account webhook management. Requires a Pro or Business plan. */
export class Webhooks {
  constructor(private readonly http: HttpClient) {}

  /** Fetch the current URL, signing secret and enabled state. */
  async getConfig(options?: RequestOptions): Result<WebhookConfig> {
    return this.http.request('GET', CONFIG, { request: options }, (raw, meta) => ({ data: config(raw), meta }));
  }

  /** Create or update the receiver. Omitting enabled turns delivery on. */
  async setConfig(params: SetWebhookConfigParams): Result<WebhookConfig> {
    if (!httpsUrl(params?.url)) return invalid('Use an HTTPS receiver URL without embedded credentials.');
    if (params.enabled !== undefined && typeof params.enabled !== 'boolean') return invalid('Use a boolean for enabled.');
    const body = { url: params.url, enabled: params.enabled };
    return this.http.request('PUT', CONFIG, { body, request: params }, (raw, meta) => ({ data: config(raw), meta }));
  }

  /** Delete the configuration. A subsequent creation uses a new secret. */
  async deleteConfig(options?: RequestOptions): Result<{ deleted: true }> {
    return this.http.request('DELETE', CONFIG, { request: options }, (raw, meta) => {
      const data = object(raw);
      if (data.deleted !== true) throw new FieldError('deleted');
      return { data: { ...data, deleted: true as const }, meta };
    });
  }

  /** Ask Avatcado to send one test event. Check data.success for receiver acceptance. */
  async test(options?: RequestOptions): Result<WebhookAttempt> {
    return this.http.request('POST', '/v1/webhooks/test', { request: options }, (raw, meta) => ({
      data: attempt(raw), meta,
    }));
  }

  /** Get a page, newest first. To continue, pass the previous page's last ID as cursor. */
  async listDeliveries(params: ListDeliveriesParams = {}): Result<WebhookDeliveryPage> {
    const query: Record<string, string> = {};
    if (params.limit !== undefined) {
      if (!Number.isInteger(params.limit) || params.limit < 1 || params.limit > 50) return invalid('Use a limit from 1 to 50.');
      query.limit = String(params.limit);
    }
    if (params.cursor !== undefined) {
      if (!UUID.test(params.cursor)) return invalid('Use a delivery UUID as the cursor.');
      query.cursor = params.cursor;
    }
    if (params.status !== undefined) {
      if (!['success', 'failed'].includes(params.status)) return invalid('Use success or failed as the status.');
      query.status = params.status;
    }
    return this.http.request('GET', DELIVERIES, { request: params, query }, (raw, meta) => {
      const data = object(raw);
      const deliveries = list(data.deliveries, 'deliveries').map(summary);
      return { data: { ...data, deliveries, hasMore: boolean(data.hasMore, 'has_more') }, meta };
    });
  }

  /** Fetch one attempt. The stored JSON is unsuitable for raw-body signature verification. */
  async getDelivery(deliveryId: string, options?: RequestOptions): Result<WebhookDelivery> {
    if (!UUID.test(deliveryId)) return invalid('Use a delivery UUID.');
    return this.http.request('GET', DELIVERIES + '/' + deliveryId, {
      request: options, pathTemplate: DELIVERIES + '/{id}',
    }, (raw, meta) => ({ data: detail(raw), meta }));
  }

  /** Send a stored event again to the currently enabled receiver, under a new delivery ID. */
  async replayDelivery(deliveryId: string, options?: RequestOptions): Result<WebhookAttempt> {
    if (!UUID.test(deliveryId)) return invalid('Use a delivery UUID.');
    return this.http.request('POST', DELIVERIES + '/' + deliveryId + '/replay', {
      request: options, pathTemplate: DELIVERIES + '/{id}/replay',
    }, (raw, meta) => ({ data: attempt(raw), meta }));
  }
}
