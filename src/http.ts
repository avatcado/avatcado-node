declare const __VERSION__: string;

import { AvatcadoError, ValidationError } from './errors.js';
import { asRecord, envelope, FieldError, parseJson, type Fields } from './parse.js';
import { responseError, parseRateLimitHeaders } from './http-error.js';
import type { AvatcadoOptions, AvatcadoResult, FetchTransport, RateLimitInfo, RequestOptions, RequestTrace } from './types.js';

interface HttpRequestOptions {
  query?: Record<string, string>;
  body?: unknown;
  request?: RequestOptions;
  pathTemplate?: string;
  expectedStatus?: 200 | 202;
}

type HttpSuccess = { data: { json: unknown; headers: Headers; status: number }; error: null };
type HttpFailure = { data: null; error: AvatcadoError; burstRefusal?: boolean; responseStatus?: number };
type HttpResult = HttpSuccess | HttpFailure;

const MAX_TIMER_MS = 2_147_483_647;

function checkedBaseUrl(value: string): string {
  try {
    const url = new URL(value);
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if ((url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) &&
        !url.username && !url.password && !/[?#]/.test(value)) {
      return url.href.replace(/\/+$/, '');
    }
  } catch {
    // The URL constructor's error would disclose the URL.
  }
  throw new AvatcadoError('Set baseUrl to an HTTPS endpoint or loopback URL.', 'invalid_configuration', 0, null, '');
}

function validTimeout(value: number): boolean {
  return Number.isFinite(value) && value >= 1 && value <= MAX_TIMER_MS;
}

function retryDelay(result: HttpFailure, method: string, attempt: number, maxDelay: number): number | null {
  // Burst limiting precedes dispatch. Even a 503 from a proxy may follow a completed write.
  const { error } = result;
  const status = result.responseStatus ?? error.statusCode;
  const transient = [502, 503, 504].includes(status) ||
    (status === 0 && (error.code === 'timeout' || error.code === 'network_error'));
  if (result.burstRefusal !== true && !(method === 'GET' && transient)) return null;

  if (error.retryAfter !== null) {
    const wait = error.retryAfter * 1000;
    return wait <= maxDelay ? wait : null;
  }
  const backoff = Math.min(8000, 500 * 2 ** attempt);
  return Math.min(backoff * (0.5 + Math.random() / 2), maxDelay);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(finish, ms);
    function finish() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    }
    signal?.addEventListener('abort', finish, { once: true });
  });
}

function failure(code: string, message: string, requestId?: string): HttpFailure {
  return { data: null, error: new AvatcadoError(message, code, 0, requestId ?? null, '') };
}

function cancelled(requestId?: string): HttpFailure {
  return failure('aborted', 'Request cancelled.', requestId);
}

export class HttpClient {
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #timeout: number;
  readonly #totalTimeout?: number;
  readonly #maxRetries: number;
  readonly #maxRetryDelay: number;
  readonly #fetch?: FetchTransport;
  readonly #onAttempt?: AvatcadoOptions['onAttempt'];

  constructor(apiKey: string, baseUrl: string, timeout: number, options: AvatcadoOptions = {}) {
    this.#apiKey = apiKey;
    this.#baseUrl = checkedBaseUrl(baseUrl);
    if (!validTimeout(timeout) || (options.totalTimeout !== undefined && !validTimeout(options.totalTimeout))) {
      throw new AvatcadoError('Use positive timeouts in milliseconds.', 'invalid_configuration', 0, null, '');
    }
    this.#timeout = timeout;
    this.#totalTimeout = options.totalTimeout;
    const maxRetries = Number(options.maxRetries ?? 0);
    this.#maxRetries = Number.isFinite(maxRetries) ? Math.max(0, Math.floor(maxRetries)) : 0;
    const maxDelay = Number(options.maxRetryDelay ?? 60_000);
    this.#maxRetryDelay = maxDelay >= 0 && maxDelay <= MAX_TIMER_MS ? maxDelay : 60_000;
    this.#fetch = options.fetch;
    this.#onAttempt = options.onAttempt;
  }

  async request<D, M>(
    method: string,
    path: string,
    options: HttpRequestOptions,
    decode: (data: unknown, meta: Fields & { requestId: string }) => { data: D; meta: M },
  ): Promise<AvatcadoResult<{ data: D; meta: M; rateLimit: RateLimitInfo }>> {
    const response = await this.#request(method, path, options);
    if (response.error) return { data: null, error: response.error };
    const { json, headers, status } = response.data;
    const rateLimit = parseRateLimitHeaders(headers);
    try {
      if (status !== (options.expectedStatus ?? 200)) throw new FieldError('HTTP status');
      const { data, meta } = envelope(json);
      const decoded = decode(data, meta);
      if (performance.now() >= response.deadline) {
        return failure('timeout', 'Request timed out.', options.request?.requestId);
      }
      return { data: { ...decoded, rateLimit }, error: null };
    } catch (problem) {
      const message = problem instanceof FieldError ? problem.message : 'Malformed response.';
      const id = asRecord(asRecord(json).meta).request_id;
      const requestId = headers.get('x-request-id') ??
        (typeof id === 'string' ? id : options.request?.requestId ?? null);
      const error = new AvatcadoError(message, 'parse_error', status, requestId, '');
      return { data: null, error: Object.assign(error, { rateLimit, retryAfter: rateLimit.retryAfter }) };
    }
  }

  async #request(
    method: string, path: string, options: HttpRequestOptions,
  ): Promise<(HttpSuccess & { deadline: number }) | HttpFailure> {
    const { requestId, signal, totalTimeout = this.#totalTimeout } = options.request ?? {};
    if (totalTimeout !== undefined && !validTimeout(totalTimeout)) {
      return failure('invalid_configuration', 'Use a positive totalTimeout in milliseconds.', requestId);
    }
    if (requestId !== undefined && (typeof requestId !== 'string' || /[^\x20-\x7e]/.test(requestId))) {
      return {
        data: null, error: new ValidationError('Use a printable ASCII requestId.', 'validation_error', 400, null, ''),
      };
    }
    const deadline = totalTimeout === undefined ? Infinity : performance.now() + totalTimeout;
    const url = new URL(this.#baseUrl + path);
    for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value);
    const body = options.body === undefined ? undefined : JSON.stringify(options.body);

    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) return cancelled(requestId);
      const start = performance.now();
      const timeout = Math.min(this.#timeout, deadline - start);
      if (timeout <= 0) return failure('timeout', 'Request timed out.', requestId);
      const attemptDeadline = start + timeout;
      let result = await this.#attempt(url.href, method, body, Math.ceil(timeout), requestId, signal);
      // Synchronous work can delay the timer until after a late response wins the race.
      if (!result.error && performance.now() >= attemptDeadline) {
        result = failure('timeout', 'Request timed out.', requestId);
      }
      this.#trace({
        method, path: options.pathTemplate ?? path, attempt: attempt + 1,
        statusCode: result.error ? result.error.statusCode : result.data.status,
        durationMs: Math.round(performance.now() - start),
      });
      if (!result.error) return { ...result, deadline: attemptDeadline };
      if (attempt >= this.#maxRetries) return result;
      const wait = retryDelay(result, method, attempt, this.#maxRetryDelay);
      if (wait === null || wait >= deadline - performance.now()) return result;
      await sleep(wait, signal);
    }
  }

  #trace(event: RequestTrace) {
    if (!this.#onAttempt) return;
    try {
      void Promise.resolve(this.#onAttempt(event)).catch(() => {});
    } catch {
      // A diagnostics callback cannot change the result or trigger a retry.
    }
  }

  async #attempt(
    url: string, method: string, body: string | undefined, timeout: number, requestId?: string, parent?: AbortSignal,
  ): Promise<HttpResult> {
    const headers: Record<string, string> = {
      Authorization: 'Bearer ' + this.#apiKey,
      Accept: 'application/json',
      'User-Agent': 'avatcado-node/' + __VERSION__,
    };
    if (requestId) headers['X-Request-Id'] = requestId;
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const controller = new AbortController();
    const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
    const timer = setTimeout(() => controller.abort(), timeout);
    let received: Response | undefined;
    const interrupted = (): HttpFailure => {
      if (parent?.aborted) return cancelled(requestId);
      const message = 'Request timed out after ' + timeout + 'ms';
      if (!received) return failure('timeout', message, requestId);
      // A stalled error body cannot erase a refusal or a server-directed wait.
      // Keep the timeout's public status zero and use the HTTP status only for retry policy.
      const id = received.headers.get('x-request-id') ?? requestId;
      const result = failure('timeout', message, id);
      const rateLimit = parseRateLimitHeaders(received.headers);
      Object.assign(result.error, { rateLimit, retryAfter: rateLimit.retryAfter });
      return { ...result, responseStatus: received.status };
    };

    // Keep cancellation active through the entire body read. Racing also bounds
    // third-party transports that ignore the supplied signal.
    let stop!: () => void;
    const interruption = new Promise<HttpResult>(resolve => {
      stop = () => resolve(interrupted());
      signal.addEventListener('abort', stop, { once: true });
    });
    try {
      const init: RequestInit = { method, headers, body, signal, redirect: 'manual' };
      const exchange = this.#exchange(url, init, requestId, response => { received = response; });
      return await Promise.race([interruption, exchange]);
    } catch (error) {
      if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) return interrupted();
      return failure('network_error', 'Network request failed', requestId);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
  }

  async #exchange(
    url: string, init: RequestInit, requestId: string | undefined, onErrorHeaders: (response: Response) => void,
  ): Promise<HttpResult> {
    const response = await (this.#fetch ?? globalThis.fetch)(url, init);
    const { headers, status } = response;
    const id = headers.get('x-request-id') ?? requestId ?? null;
    const failure = (message: string, code: string): HttpResult => {
      const rateLimit = parseRateLimitHeaders(headers);
      const error = new AvatcadoError(message, code, status, id, '');
      return { data: null, error: Object.assign(error, { rateLimit, retryAfter: rateLimit.retryAfter }) };
    };
    if (response.redirected || (status >= 300 && status < 400)) {
      void response.body?.cancel().catch(() => {});
      return failure('API redirect refused.', 'redirect_error');
    }

    if (!response.ok) onErrorHeaders(response);
    let json: unknown;
    try {
      const bytes = await response.arrayBuffer();
      json = parseJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      if (response.ok) {
        return failure('Expected JSON response.', 'parse_error');
      }
    }
    if (!response.ok) {
      const body = asRecord(json);
      const detail = asRecord(body.error);
      const id = asRecord(body.meta).request_id;
      const burstRefusal = status === 429 && detail.code === 'burst_limit_exceeded' && !Object.hasOwn(body, 'data') &&
        typeof detail.message === 'string' && detail.message.trim() !== '' && typeof id === 'string' && id.trim() !== '';
      return { data: null, error: responseError(response, json, requestId), burstRefusal };
    }
    return { data: { json, headers, status }, error: null };
  }
}
