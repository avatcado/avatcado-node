import { inspect } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import Avatcado, { UpstreamError, ValidationError, verifyWebhook } from '../src/index.js';
import { MockTransport, mockVatResponse, mockWebhook } from '../src/testing.js';

const apiKey = 'avat_test_sdk_fixture';
const vatNumber = 'DE111111111';

describe('offline developer tools', () => {
  it('distinguishes completed negatives, malformed input and a registry outage without touching global fetch', async () => {
    const globalFetch = vi.spyOn(globalThis, 'fetch');
    try {
      const http = new MockTransport()
        .reply(mockVatResponse(vatNumber, 'valid'), { method: 'GET', path: '/v1/validate?vat_number=' + vatNumber })
        .reply(mockVatResponse(vatNumber, 'invalid'))
        .reply(mockVatResponse(vatNumber, 'malformed'))
        .reply(mockVatResponse(vatNumber, 'unavailable'));
      const client = new Avatcado({ apiKey, fetch: http.fetch });
      const call = () => client.vat.validate({ vatNumber });
      expect((await call()).data?.data.valid).toBe(true);
      expect((await call()).data?.data.valid).toBe(false);
      expect((await call()).error).toBeInstanceOf(ValidationError);
      expect((await call()).error).toBeInstanceOf(UpstreamError);
      expect(globalFetch).not.toHaveBeenCalled();
      expect(http.callCount).toBe(4);
      http.assertDone();
    } finally {
      globalFetch.mockRestore();
    }
  });

  it('models retries and validates bodies without retaining a history of sensitive requests', async () => {
    const http = new MockTransport().fail().reply(mockVatResponse(vatNumber, 'valid')).reply({
      status: 202,
      body: { data: { request_id: 'job', status: 'pending', vat_number: vatNumber }, meta: { request_id: 'call' } },
      headers: { 'X-RateLimit-Remaining': '7' },
    }, { method: 'POST', path: '/v1/validate/async', body: { vat_number: vatNumber, cache: false }, requestId: 'call' });
    const client = new Avatcado({ apiKey, fetch: http.fetch, maxRetries: 1, maxRetryDelay: 0 });
    expect(inspect(http, { depth: null })).not.toContain(vatNumber);
    expect((await client.vat.validate({ vatNumber })).data?.data.valid).toBe(true);
    const result = await client.vat.validateAsync({ vatNumber, cache: false, requestId: 'call' });
    expect(result.data?.rateLimit.remaining).toBe(7);
    expect(http.callCount).toBe(3);
    http.assertDone();
  });

  it('refuses mismatched, missing and extra requests without a network fallback', async () => {
    const http = new MockTransport().reply(mockVatResponse(vatNumber, 'valid'), { method: 'POST', path: '/v1/validate' });
    expect(() => http.assertDone()).toThrow('unused');
    const client = new Avatcado({ apiKey, fetch: http.fetch });
    expect((await client.vat.validate({ vatNumber })).error?.code).toBe('network_error');
    expect((await client.rates.list()).error?.code).toBe('network_error');
    expect(() => http.assertDone()).toThrow('unexpected');
    expect(() => http.assertDone()).not.toThrow(/DE111111111|avat_test_/);
  });

  it('does not silently accept the wrong body or trace ID', async () => {
    for (const expected of [{ body: { vat_number: 'different' } }, { requestId: 'unexpected' }]) {
      const http = new MockTransport().reply({ status: 400, body: {} }, {
        method: 'POST', path: '/v1/validate/async', ...expected,
      });
      const client = new Avatcado({ apiKey, fetch: http.fetch });
      await client.vat.validateAsync({ vatNumber });
      expect(() => http.assertDone()).toThrow('unexpected');
    }
  });

  it('isolates two mocks and signs synthetic callback bytes for application tests', async () => {
    const http = new MockTransport().fail();
    const another = new MockTransport();
    const client = new Avatcado({ apiKey, fetch: http.fetch });
    expect((await client.rates.list()).error?.code).toBe('network_error');
    http.assertDone();
    expect(another.callCount).toBe(0);
    const secret = 'whsec_for_offline_use';
    const now = 1768478400;
    const event = { event: 'test', data: { message: 'Hello' }, created_at: '2026-01-15T12:00:00Z' };
    const signed = mockWebhook({ secret, body: JSON.stringify(event, null, 2), timestamp: now });
    expect(verifyWebhook({ ...signed, secret, now }).data?.event).toBe('test');
    expect(verifyWebhook({ ...signed, secret, now: now + 301 }).error?.code).toBe('invalid_timestamp');
  });
});
