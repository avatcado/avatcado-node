import { getEventListeners } from 'node:events';
import { inspect } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as wire from '../src/parse.js';
import Avatcado, { type RequestTrace, RateLimitError, ValidationError } from '../src/index.js';

const apiKey = 'avat_test_sdk_fixture';
const vatNumber = 'DE111111111';
const ok = () => Response.json({
  data: { valid: true, company: null, country_code: 'DE', vat_number: vatNumber, requested_at: '2026-03-30T12:00:00Z' },
  meta: { request_id: 'r' },
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('HTTP options', () => {
  it('uses the injected transport with version, explicit base, auth and no ambient redirects', async () => {
    const fetch = vi.fn(async () => ok());
    const client = new Avatcado({ apiKey, baseUrl: 'https://proxy.example/tenant/', fetch });
    expect((await client.vat.validate({ vatNumber, requestId: 'order-1' })).data?.data.valid).toBe(true);
    expect(fetch).toHaveBeenCalledWith(
      'https://proxy.example/tenant/v1/validate?vat_number=' + vatNumber,
      expect.objectContaining({
        method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
        headers: expect.objectContaining({
          'X-Request-Id': 'order-1', Authorization: 'Bearer ' + apiKey,
          'User-Agent': expect.stringMatching(/^avatcado-node\//),
        }),
      }),
    );
  });

  it.each(['', 'not-an-origin', 'http://api.avatcado.com', 'https://hidden@host', 'https://host/?x=1', 'https://host/#x'])(
    'rejects unsafe API base URL %s without reflecting it',
    (baseUrl) => {
      expect(() => new Avatcado({ apiKey, baseUrl })).toThrow(/baseUrl/);
    },
  );

  it('allows plain HTTP only for local development', () => {
    expect(() => new Avatcado({ apiKey, baseUrl: 'http://127.0.0.1:8000' })).not.toThrow();
  });

  it('refuses redirects without exposing or following a Location', async () => {
    const fetch = vi.fn(async () => Response.redirect('https://api.avatcado.com/?secret=' + apiKey, 307));
    const { error } = await new Avatcado({ apiKey, maxRetries: 2, fetch }).rates.list();
    expect(error).toMatchObject({ statusCode: 307, code: 'redirect_error' });
    expect(inspect(error)).not.toContain(apiKey);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('isolates concurrent requests with the same client', async () => {
    const fetch = vi.fn(async (url: string) => url.includes(vatNumber) ? ok() : new Promise<Response>(() => {}));
    const client = new Avatcado({ apiKey, fetch });
    const abort = new AbortController();
    const first = client.vat.validate({ vatNumber: 'DE222222222', signal: abort.signal });
    const second = client.vat.validate({ vatNumber });
    abort.abort();
    expect((await first).error?.code).toBe('aborted');
    expect((await second).data?.data.valid).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('cancellation and deadlines', () => {
  it('makes no request after cancellation, including all validation and rates methods', async () => {
    const fetch = vi.fn(async () => ok());
    const client = new Avatcado({ apiKey, fetch });
    const signal = AbortSignal.abort(new Error(apiKey));
    const results = await Promise.all([
      client.vat.validate({ vatNumber, signal }),
      client.vat.validateBatch({ vatNumbers: [vatNumber], signal }),
      client.vat.validateAsync({ vatNumber, signal }),
      client.vat.validateBatchAsync({ vatNumbers: [vatNumber], signal }),
      client.eori.validate({ eoriNumber: 'NL111111111', signal }),
      client.rates.list({ signal }),
      client.rates.get('NL', { signal }),
    ]);
    for (const { error } of results) {
      expect(error?.code).toBe('aborted');
      expect(error?.message).not.toContain(apiKey);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('cancels a hanging transport even if it ignores the signal', async () => {
    const abort = new AbortController();
    let transportSignal: AbortSignal | undefined;
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      transportSignal = init.signal!;
      return new Promise<Response>(() => {});
    });
    const client = new Avatcado({ apiKey, fetch, maxRetries: 2 });
    const result = client.vat.validate({ vatNumber, signal: abort.signal, requestId: 'req123' });
    abort.abort(new Error(apiKey));
    expect((await result).error).toMatchObject({ statusCode: 0, code: 'aborted', requestId: 'req123' });
    expect(transportSignal?.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(getEventListeners(abort.signal, 'abort')).toHaveLength(0);
  });

  it('observes cancellation while reading a stalled body', async () => {
    const abort = new AbortController();
    const fetch = vi.fn(async () => new Response(new ReadableStream()));
    const result = new Avatcado({ apiKey, fetch }).rates.list({ signal: abort.signal });
    await new Promise(resolve => setImmediate(resolve));
    abort.abort();
    expect((await result).error?.code).toBe('aborted');
  });

  it('cancels backoff immediately and removes the timer', async () => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const fetch = vi.fn(async () => new Response(null, { status: 503, headers: { 'Retry-After': '5' } }));
    const client = new Avatcado({ apiKey, fetch, maxRetries: 1 });
    const pending = client.rates.list({ signal: abort.signal });
    await vi.advanceTimersByTimeAsync(10);
    abort.abort();
    expect((await pending).error?.code).toBe('aborted');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(getEventListeners(abort.signal, 'abort')).toHaveLength(0);
  });

  it.each(['timeout', 'totalTimeout'] as const)('rejects a late body even if the %s timer cannot run', async limit => {
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const fetch = vi.fn(async () => {
      // Simulate synchronous work that prevents timer callbacks until after the response.
      clock = 30;
      return ok();
    });
    const client = new Avatcado({ apiKey, fetch, [limit]: 5 });
    const result = await client.vat.validate({ vatNumber, requestId: 'trace' });
    expect(result.data).toBeNull();
    expect(result.error).toMatchObject({ code: 'timeout', requestId: 'trace' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('checks the deadline again after decoding a successful body', async () => {
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const body = await ok().json();
    const response = ok();
    vi.spyOn(wire, 'parseJson').mockReturnValueOnce({
      get data() {
        clock = 30;
        return body.data;
      },
      meta: body.meta,
    });
    const client = new Avatcado({ apiKey, fetch: async () => response, totalTimeout: 5 });
    const result = await client.vat.validate({ vatNumber });
    expect(clock).toBe(30);
    expect(result.error?.code).toBe('timeout');
  });

  it('can retry a late GET within a fresh attempt and the original total timeout', async () => {
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const fetch = vi.fn(async () => {
      clock = 6;
      return ok();
    });
    const client = new Avatcado({ apiKey, fetch, timeout: 5, maxRetries: 1, totalTimeout: 20, maxRetryDelay: 0 });
    expect((await client.vat.validate({ vatNumber })).data?.data.valid).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('counts attempts, response bodies and backoff against one total timeout', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503, headers: { 'Retry-After': '1' } }))
      .mockImplementation(() => new Promise(() => {}));
    const client = new Avatcado({ apiKey, fetch, timeout: 5000, maxRetries: 4, totalTimeout: 2000 });
    const pending = client.vat.validate({ vatNumber, totalTimeout: 1250 });
    await vi.advanceTimersByTimeAsync(1250);
    expect((await pending).error?.code).toBe('timeout');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('returns a refusal without sleeping when Retry-After cannot fit the time budget', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 503, headers: { 'Retry-After': '10' } }));
    const client = new Avatcado({ apiKey, fetch, maxRetries: 2, totalTimeout: 50 });
    expect((await client.rates.list()).error?.retryAfter).toBe(10);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('private diagnostics', () => {
  it('hides keys and transport exception details, even when logging the client', async () => {
    const trace: RequestTrace[] = [];
    const client = new Avatcado({
      apiKey,
      fetch: async (url) => { throw new Error(url + apiKey); },
      onAttempt: (event) => { trace.push(event); throw new Error(apiKey); },
    });
    const { error } = await client.vat.validate({ vatNumber });
    expect(error?.code).toBe('network_error');
    expect(trace).toEqual([{ attempt: 1, method: 'GET', path: '/v1/validate', statusCode: 0, durationMs: expect.any(Number) }]);
    for (const value of [error, error?.stack, trace, client]) {
      expect(inspect(value, { depth: null })).not.toMatch(/avat_test_sdk_fixture|DE111111111/);
      expect(JSON.stringify(value)).not.toMatch(/avat_test_sdk_fixture|DE111111111/);
    }
  });

  it('keeps explicit error context available but omits it from diagnostics, JSON and object spread', async () => {
    const fetch = async () => Response.json({
      error: {
        code: 'invalid_vat_format', message: 'Bad ' + vatNumber + apiKey, vat_number: vatNumber,
        requester_vat_number: 'NL123456789B01', details: [{ field: 'vat_number', message: vatNumber }],
        docs_url: 'https://example.com/' + apiKey,
      },
      meta: { request_id: 'req-1' },
    }, { status: 422 });
    const { error } = await new Avatcado({ apiKey, fetch }).vat.validate({ vatNumber });
    expect(error).toBeInstanceOf(ValidationError);
    expect(error?.vatNumber).toBe(vatNumber);
    expect(error?.requesterVatNumber).toBe('NL123456789B01');
    expect(error?.docsUrl).toBe('');
    expect(error?.message).toContain('VAT');
    for (const output of [JSON.stringify(error), JSON.stringify({ ...error }), String(error), inspect(error), error!.stack!]) {
      expect(output).not.toMatch(/avat_test_|DE111111111|NL123456789B01/);
    }
  });

  it('exposes quota metadata, plan and header limits on errors', async () => {
    const resetsAt = '2026-12-01T00:00:00.000Z';
    const fetch = async () => Response.json({
      error: {
        code: 'rate_limit_exceeded', message: 'Quota exceeded', limit: 500, plan: 'free', resets_at: resetsAt,
        upgrade_url: 'https://avatcado.com/dashboard/billing',
      },
      meta: { request_id: 'req' },
    }, { status: 429, headers: { 'X-RateLimit-Limit': '500', 'X-RateLimit-Remaining': '0', 'Retry-After': '60' } });
    const { error } = await new Avatcado({ apiKey, fetch }).rates.list();
    expect(error).toBeInstanceOf(RateLimitError);
    expect(error).toMatchObject({
      plan: 'free', limit: 500, resetsAt, upgradeUrl: 'https://avatcado.com/dashboard/billing',
      rateLimit: { limit: 500, remaining: 0, retryAfter: 60 },
    });
  });
});

describe('HTTP error context', () => {
  it.each([200, 307])('keeps rate metadata for HTTP %s without a JSON body', async status => {
    const fetch = async () => new Response('untrusted', { status, headers: {
      'X-Burst-Remaining': '8', 'Retry-After': '4', 'X-Request-Id': 'missing-json',
    } });
    const result = await new Avatcado({ apiKey, fetch }).rates.list();
    expect(result.error).toMatchObject({
      requestId: 'missing-json', retryAfter: 4, rateLimit: { burstRemaining: 8, retryAfter: 4 },
    });
  });

  it('does not disclose injected credentials in a request ID or send invalid headers', async () => {
    const fetch = vi.fn(async () => ok());
    const client = new Avatcado({ apiKey, fetch });
    const { error } = await client.vat.validate({ vatNumber, requestId: 'req\r\nAuthorization: ' + apiKey });
    expect(error?.code).toBe('validation_error');
    expect(error?.requestId).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
