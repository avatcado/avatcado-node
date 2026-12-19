import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Avatcado, verifyWebhook } from '../src/index.js';

interface Sample {
  id: string;
  operation: string;
  request: {
    method: string;
    path: string;
    headers: Record<string, string>;
    body?: {
      vat_number?: string; vat_numbers?: string[]; cache?: boolean; fallback?: boolean;
      requester_vat_number?: string; url?: string; enabled?: boolean;
    };
  };
  response: { status: number; headers: Record<string, string>; body: {
    data?: unknown; error?: Record<string, unknown>; meta: { request_id: string };
  }};
  callbacks?: Array<{ body: string; headers: Record<string, string> }>;
}

const { cases, webhook_secret: secret, version }: {
  cases: Sample[]; webhook_secret: string; version: number;
} = JSON.parse(readFileSync(new URL('./fixtures/contract-v1.json', import.meta.url), 'utf8'));

const baseUrl = 'https://client.example.test';
const apiKey = 'avat_test_sdk_fixture';

// Use the documented methods rather than replaying request objects through the transport.
function invoke(client: Avatcado, sample: Sample) {
  const { path, headers, body } = sample.request;
  const { pathname, searchParams: query } = new URL(path, baseUrl);
  const flag = (key: 'cache' | 'fallback') =>
    query.has(key) ? query.get(key) === 'true' : body?.[key];
  const options = { requestId: headers['x-request-id'] };
  const flags = {
    ...options,
    requesterVatNumber: query.get('requester_vat_number') ?? body?.requester_vat_number,
    cache: flag('cache'),
    fallback: flag('fallback'),
  };
  const id = pathname.split('/')[4];
  switch (sample.operation) {
    case 'validateVatNumber':
      return client.vat.validate({ vatNumber: query.get('vat_number')!, ...flags });
    case 'batchValidateVatNumbers':
      return client.vat.validateBatch({ vatNumbers: body!.vat_numbers!, ...flags });
    case 'asyncValidateVatNumber':
      return client.vat.validateAsync({ vatNumber: body!.vat_number!, ...flags });
    case 'asyncBatchValidateVatNumbers':
      return client.vat.validateBatchAsync({ vatNumbers: body!.vat_numbers!, ...flags });
    case 'validateEoriNumber':
      return client.eori.validate({ eoriNumber: query.get('eori_number')!, cache: flag('cache'), ...options });
    case 'listVatRates':
      return client.rates.list(options);
    case 'getVatRateByCountry':
      return client.rates.get(pathname.split('/')[3], options);
    case 'getWebhookConfig':
      return client.webhooks.getConfig(options);
    case 'putWebhookConfig':
      return client.webhooks.setConfig({ url: body!.url!, enabled: body?.enabled, ...options });
    case 'deleteWebhookConfig':
      return client.webhooks.deleteConfig(options);
    case 'testWebhook':
      return client.webhooks.test(options);
    case 'listWebhookDeliveries':
      return client.webhooks.listDeliveries({
        ...options,
        ...(query.has('limit') ? { limit: Number(query.get('limit')) } : {}),
        cursor: query.get('cursor') ?? undefined,
        status: (query.get('status') ?? undefined) as 'success' | 'failed' | undefined,
      });
    case 'getWebhookDelivery':
      return client.webhooks.getDelivery(id, options);
    case 'replayWebhookDelivery':
      return client.webhooks.replayDelivery(id, options);
    default:
      throw new Error('Missing client method for ' + sample.operation);
  }
}

// Check every documented value, including non-enumerable sensitive fields. The SDK
// can supply additional null defaults, but never invent a consultation number.
function checkFields(actual: unknown, wire: unknown) {
  if (Array.isArray(wire)) {
    expect(actual).toHaveLength(wire.length);
    wire.forEach((value, i) => checkFields((actual as unknown[])[i], value));
  } else if (wire && typeof wire === 'object') {
    const record = actual as Record<string, unknown>;
    if ('vat_number' in wire && 'valid' in wire && !('consultation_number' in wire)) {
      expect(record.consultationNumber ?? null).toBeNull();
    }
    for (const [key, value] of Object.entries(wire)) {
      const field = key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
      if (key === 'request_headers' || key === 'request_payload') expect(record[field]).toEqual(value);
      else checkFields(record[field], value);
    }
  } else expect(actual).toBe(wire);
}

describe('public API contract', () => {
  it('covers every operation and event', () => {
    expect(version).toBe(1);
    expect(new Set(cases.map(sample => sample.operation)).size).toBe(14);
    expect(new Set(cases.flatMap(s => s.callbacks?.map(c => JSON.parse(c.body).event) ?? [])).size).toBe(4);
  });

  it.each(cases)('$id', async sample => {
    const { request, response } = sample;
    const calls: Request[] = [];
    const client = new Avatcado({
      apiKey,
      baseUrl,
      fetch: async (url, init) => {
        calls.push(new Request(url, init));
        return new Response(JSON.stringify(response.body), { status: response.status, headers: response.headers });
      },
    });
    const result = await invoke(client, sample);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    const url = new URL(call.url);
    const expected = new URL(request.path, baseUrl);
    expect(call.method).toBe(request.method);
    expect(url.origin + url.pathname).toBe(expected.origin + expected.pathname);
    expect([...url.searchParams].sort()).toEqual([...expected.searchParams].sort());
    expect(call.headers.get('authorization')).toBe('Bearer ' + apiKey);
    for (const [name, value] of Object.entries(request.headers)) expect(call.headers.get(name)).toBe(value);
    const raw = await call.text();
    expect(raw ? JSON.parse(raw) : undefined).toEqual(request.body);

    if (response.body.error) {
      expect(result.data).toBeNull();
      expect(result.error?.statusCode).toBe(response.status);
      expect(result.error?.requestId).toBe(response.body.meta.request_id);
      // Diagnostic messages are sanitized before they reach the exception.
      const fields = { ...response.body.error };
      delete fields.message;
      checkFields(result.error, fields);
    } else {
      expect(result.error).toBeNull();
      checkFields(result.data, response.body);
    }
    const limits = (result.data ?? result.error).rateLimit;
    const number = (key: string) => key in response.headers ? Number(response.headers[key]) : null;
    expect(limits).toEqual({
      limit: number('x-ratelimit-limit'), remaining: number('x-ratelimit-remaining'),
      reset: response.headers['x-ratelimit-reset'] ?? null, retryAfter: number('retry-after'),
      burstLimit: number('x-burst-limit'), burstRemaining: number('x-burst-remaining'),
    });
  });

  for (const sample of cases) {
    for (const { body, headers } of sample.callbacks ?? []) {
      it('authenticates the exact bytes for ' + sample.id, () => {
        const now = Number(headers['x-avatcado-timestamp']);
        const options = { body: Buffer.from(body), headers, secret, now };
        const result = verifyWebhook(options);
        expect(result.error).toBeNull();
        checkFields(result.data, JSON.parse(body));
        expect(verifyWebhook({ ...options, body: body + ' ' }).data).toBeNull();
        expect(verifyWebhook({ ...options, now: now + 301 }).data).toBeNull();
      });
    }
  }
});
