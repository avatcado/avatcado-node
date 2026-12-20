import { inspect } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import Avatcado, { type AvatcadoResult, type RequestTrace, AuthenticationError, ValidationError } from '../src/index.js';

const apiKey = 'avat_test_sdk_fixture';
const requestId = 'trace-hook';
const meta = { request_id: requestId };
const id = '00000000-0000-4000-8000-000000000001';
const url = 'https://receiver.example/hook/private-path';
const created_at = '2026-03-30T12:00:00Z';
const config = { url, signing_secret: 'whsec_fixture', enabled: false, created_at };
const attempt = { success: false, status_code: null, duration_ms: 10_000 };
const delivery = {
  id, url, created_at, event_type: 'test', success: false, response_status: null,
  duration_ms: null, attempt_number: 1,
};
const detail = {
  ...delivery, request_payload: { event: 'test', created_at, nested_key: { value_2: 'private' } },
  request_headers: { 'X-Avatcado-Signature': 'sha256=private' }, response_body: 'private',
};

function setup(data: unknown) {
  const traces: RequestTrace[] = [];
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ data, meta }, {
    headers: { 'X-Burst-Remaining': '8' },
  }));
  const client = new Avatcado({ apiKey, fetch, onAttempt: trace => traces.push(trace) });
  return { hooks: client.webhooks, fetch, traces };
}

describe('webhook configuration', () => {
  it('reads the signing secret without exposing credentials to common serializers', async () => {
    const { hooks, fetch } = setup(config);
    const result = await hooks.getConfig({ requestId });
    expect(result.data?.data.signingSecret).toBe('whsec_fixture');
    expect(result.data?.data.url).toBe(url);
    expect(result.data?.data.enabled).toBe(false);
    expect(result.data?.data.createdAt).toBe(created_at);
    expect(result.data?.meta).toEqual({ requestId });
    expect(result.data?.rateLimit.burstRemaining).toBe(8);
    expect(JSON.stringify(result)).not.toMatch(/whsec_|private-path/);
    expect(inspect(result, { depth: null })).not.toMatch(/whsec_|private-path/);
    expect(fetch).toHaveBeenCalledWith('https://api.avatcado.com/v1/webhooks/config', expect.objectContaining({
      method: 'GET', headers: expect.objectContaining({ 'X-Request-Id': requestId }),
    }));
  });

  it.each([undefined, true, false])('sends the configured enabled flag %s without assuming a default', async enabled => {
    const { hooks, fetch } = setup(config);
    await hooks.setConfig({ url, ...(enabled === undefined ? {} : { enabled }), requestId });
    const [target, init] = fetch.mock.calls[0]!;
    expect(target).toBe('https://api.avatcado.com/v1/webhooks/config');
    expect(init).toMatchObject({
      method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Request-Id': requestId },
    });
    expect(JSON.parse(String(init.body))).toStrictEqual(enabled === undefined ? { url } : { url, enabled });
  });

  it('deletes only the webhook configuration', async () => {
    const { hooks, fetch } = setup({ deleted: true });
    expect((await hooks.deleteConfig({ requestId })).data?.data.deleted).toBe(true);
    expect(fetch).toHaveBeenCalledWith('https://api.avatcado.com/v1/webhooks/config',
      expect.objectContaining({ method: 'DELETE', body: undefined }));
  });

  it('preserves the error on a free account', async () => {
    const fetch = async () => Response.json({ error: { code: 'tier_insufficient' }, meta }, { status: 403 });
    const { error } = await new Avatcado({ apiKey, fetch }).webhooks.getConfig();
    expect(error).toBeInstanceOf(AuthenticationError);
    expect(error?.requestId).toBe(requestId);
  });

  it('maps the older validator response without disclosing raw input', async () => {
    const fetch = async () => Response.json({ success: false, error: { name: 'ZodError', message: url } },
      { status: 400, headers: { 'x-request-id': requestId } });
    const { error } = await new Avatcado({ apiKey, fetch }).webhooks.setConfig({ url });
    expect(error).toBeInstanceOf(ValidationError);
    expect(error).toMatchObject({ code: 'validation_error', requestId });
    expect(error?.message).not.toContain('private');
  });
});

describe('webhook history', () => {
  it('lists one filtered page and uses its last delivery ID as the next cursor', async () => {
    const { hooks, fetch } = setup({ deliveries: [delivery], has_more: true });
    const first = await hooks.listDeliveries({ limit: 1, status: 'failed', requestId });
    expect(first.data?.data.hasMore).toBe(true);
    const row = first.data!.data.deliveries[0]!;
    expect(row).toMatchObject({ eventType: 'test', durationMs: null, responseStatus: null, attemptNumber: 1, id });
    expect(row).not.toHaveProperty('requestHeaders');
    await hooks.listDeliveries({ cursor: row.id, status: 'failed' });
    await hooks.listDeliveries();
    expect(fetch.mock.calls.map(([target]) => target)).toEqual([
      'https://api.avatcado.com/v1/webhooks/deliveries?limit=1&status=failed',
      'https://api.avatcado.com/v1/webhooks/deliveries?cursor=' + id + '&status=failed',
      'https://api.avatcado.com/v1/webhooks/deliveries',
    ]);
  });

  it('preserves opaque header and payload keys and redacts private details', async () => {
    const { hooks, fetch, traces } = setup(detail);
    const result = await hooks.getDelivery(id, { requestId });
    expect(result.data?.data.requestHeaders).toEqual(detail.request_headers);
    expect(result.data?.data.requestPayload).toEqual(detail.request_payload);
    expect(result.data?.data.responseBody).toBe('private');
    expect(result.data?.data.url).toBe(url);
    expect(JSON.stringify(result)).not.toContain('private');
    expect(inspect(result, { depth: null })).not.toContain('private');
    expect(fetch.mock.calls[0]?.[0]).toBe('https://api.avatcado.com/v1/webhooks/deliveries/' + id);
    expect(traces[0]?.path).toBe('/v1/webhooks/deliveries/{id}');
    expect(JSON.stringify(traces)).not.toContain(id);
  });

  it('distinguishes an unsuccessful delivery from a failed API call', async () => {
    const { hooks, fetch } = setup(attempt);
    for (const result of [await hooks.test({ requestId }), await hooks.replayDelivery(id, { requestId })]) {
      expect(result.error).toBeNull();
      expect(result.data?.data).toEqual({ success: false, statusCode: null, durationMs: 10000 });
      expect(result.data?.meta).toEqual({ requestId });
    }
    expect(fetch.mock.calls.map(([target]) => target)).toEqual([
      'https://api.avatcado.com/v1/webhooks/test',
      'https://api.avatcado.com/v1/webhooks/deliveries/' + id + '/replay',
    ]);
    for (const [, init] of fetch.mock.calls) {
      expect(init).toMatchObject({ method: 'POST', headers: { 'X-Request-Id': requestId } });
      expect(init.body).toBeUndefined();
    }
  });

  it('refuses invalid URLs, filters and path segments locally', async () => {
    const { hooks, fetch } = setup({});
    for (const result of await Promise.all([
      hooks.setConfig({ url: 'http://example.test/receiver' }), hooks.setConfig({ url: 'https://secret@host.test/' }),
      hooks.listDeliveries({ limit: 0 }), hooks.listDeliveries({ limit: 51 }), hooks.listDeliveries({ limit: 1.5 }),
      hooks.listDeliveries({ cursor: 'bad' }), hooks.getDelivery('..'), hooks.replayDelivery('../another'),
    ])) expect(result.error).toBeInstanceOf(ValidationError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('honors cancellation and malformed responses for every webhook operation', async () => {
    const { hooks, fetch } = setup({});
    const calls = [
      (signal?: AbortSignal) => hooks.getConfig({ signal }),
      (signal?: AbortSignal) => hooks.setConfig({ url, signal }),
      (signal?: AbortSignal) => hooks.deleteConfig({ signal }),
      (signal?: AbortSignal) => hooks.test({ signal }),
      (signal?: AbortSignal) => hooks.listDeliveries({ signal }),
      (signal?: AbortSignal) => hooks.getDelivery(id, { signal }),
      (signal?: AbortSignal) => hooks.replayDelivery(id, { signal }),
    ];
    for (const call of calls) {
      expect((await call(AbortSignal.abort())).error?.code).toBe('aborted');
      expect((await call()).error?.code).toBe('parse_error');
    }
    expect(fetch).toHaveBeenCalledTimes(7);
  });
});

describe('no duplicate writes', () => {
  const invalidMessage = Buffer.concat([
    Buffer.from('{"error":{"code":"burst_limit_exceeded","message":"'),
    Buffer.from([0xff]),
    Buffer.from('"},"meta":{"request_id":"r"}}'),
  ]);
  it.each([
    ['conflicting codes', '{"error":{"code":"rate_limit_exceeded","code":"burst_limit_exceeded","message":"wait"},"meta":{"request_id":"r"}}'],
    ['escaped duplicate', String.raw`{"error":{"code":"rate_limit_exceeded","c\u006fde" : "burst_limit_exceeded","message":"wait"},"meta":{"request_id":"r"}}`],
    ['duplicate envelope', '{"error":{},"error":{"code":"burst_limit_exceeded","message":"wait"},"meta":{"request_id":"r"}}'],
    ['invalid UTF-8', invalidMessage],
  ] as const)('never resends a write on 429 with %s', async (_label, body) => {
    const fetch = vi.fn(async () => new Response(body, { status: 429, headers: { 'Retry-After': '0' } }));
    const result = await new Avatcado({ apiKey, fetch, maxRetries: 1 }).webhooks.test();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result.error?.statusCode).toBe(429);
  });

  it('rejects conflicting successful results', async () => {
    const raw = JSON.stringify({ data: attempt, meta }).replace('"success":false', '"success":true,"success":false');
    const fetch = vi.fn(async () => new Response(raw));
    const result = await new Avatcado({ apiKey, fetch }).webhooks.test();
    expect(result.error?.code).toBe('parse_error');
  });

  const writes: [string, (client: Avatcado) => Promise<AvatcadoResult<unknown>>][] = [
    ['batch', c => c.vat.validateBatch({ vatNumbers: ['DE111111111'] })],
    ['async', c => c.vat.validateAsync({ vatNumber: 'DE111111111' })],
    ['async batch', c => c.vat.validateBatchAsync({ vatNumbers: ['DE111111111'] })],
    ['test', c => c.webhooks.test()],
    ['replay', c => c.webhooks.replayDelivery(id)],
    ['config', c => c.webhooks.setConfig({ url })],
    ['delete', c => c.webhooks.deleteConfig()],
  ];
  it.each(writes)('never resends %s after an ambiguous failure', async (_name, call) => {
    const error = { code: 'burst_limit_exceeded', message: 'slow down' };
    const meta = { request_id: 'id' };
    for (const failure of [
      async () => { throw new Error('dropped'); },
      async () => { throw new DOMException('timeout', 'AbortError'); },
      async () => new Response(null, { status: 429 }),
      async () => Response.json({ code: 'burst_limit_exceeded' }, { status: 429 }),
      async () => Response.json({ error: { code: 'burst_limit_exceeded' } }, { status: 429 }),
      async () => Response.json({ error, meta: { request_id: ' ' } }, { status: 429 }),
      async () => Response.json({ error: { ...error, message: ' ' }, meta }, { status: 429 }),
      async () => Response.json({ error, meta, data: { sent: true } }, { status: 429 }),
      async () => new Response(null, { status: 502 }),
      async () => new Response(null, { status: 503 }),
      async () => new Response(null, { status: 504 }),
    ]) {
      const fetch = vi.fn(failure);
      const result = await call(new Avatcado({ apiKey, fetch, maxRetries: 3, maxRetryDelay: 0 }));
      expect(result.error).not.toBeNull();
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });
});
