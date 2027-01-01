import { createHmac } from 'node:crypto';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { verifyWebhook, WebhookVerificationError, webhookEventKey } from '../src/index.js';

const secret = 'whsec_local_fixture';
const now = 1768478400;
const created_at = '2026-01-15T12:00:00.000Z';
const test = { event: 'test', data: { message: 'Düsseldorf 🥑' }, created_at };
const body = JSON.stringify(test, null, 2) + '\n';
const job = '00000000-0000-4000-8000-000000000004';
const data = { valid: false, vat_number: 'DE000000000', company: null, country_code: 'DE', requested_at: created_at };
const meta = { request_id: job, source: 'vies', source_status: 'live', stale: false, cached: false };
const completed = { event: 'validation.completed', data, meta, created_at };
const failure = { code: 'upstream_unavailable', message: 'Unavailable', vat_number: 'DE999999999' };
const failed = {
  event: 'validation.failed',
  data: { vat_number: 'DE999999999', requester_vat_number: 'NL111111111B01' },
  error: failure, meta: { request_id: job }, created_at,
};
const batch = {
  event: 'batch.completed', created_at,
  data: {
    batch_id: job, results: [{ data, meta: {} }, { error: failure, meta: { vat_number: 'DE999999999' } }],
    summary: { total: 2, succeeded: 1, failed: 1 },
  },
};

function sign(raw: string | Buffer, timestamp = String(now)) {
  const digest = createHmac('sha256', secret).update(timestamp + '.').update(raw).digest('hex');
  return { 'X-Avatcado-Signature': 'sha256=' + digest, 'X-Avatcado-Timestamp': timestamp };
}
const headers = sign(body);

describe('raw webhook signatures', () => {
  it('rejects conflicting fields in an authenticated payload', () => {
    const raw = body.replace('"message"', '"message":"other","mess\\u0061ge"');
    expect(verifyWebhook({ body: raw, headers: sign(raw), secret, now }).error?.code).toBe('invalid_payload');
    expect(verifyWebhook({ body: raw, headers, secret, now }).error?.code).toBe('invalid_signature');
  });

  it('distinguishes sibling keys from object syntax inside strings', () => {
    const message = 'a } { "message": "\\\\", "message": "🡪"';
    const raw = JSON.stringify({
      ...test, data: { message }, future: [{ message }, { message }], 'a"b': { 'a"b': message },
    });
    const result = verifyWebhook({ body: raw, headers: sign(raw), secret, now });
    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({ event: 'test', data: { message } });
  });

  it.each([body, Buffer.from(body), new TextEncoder().encode(body)])('authenticates raw UTF-8 bytes', raw => {
    const result = verifyWebhook({ body: raw, headers: new Headers(headers), secret, now });
    expect(result.error).toBeNull();
    expect(result.data).toEqual({ event: 'test', data: test.data, createdAt: created_at });
    expect(webhookEventKey(result.data!)).toBeNull();
  });

  it('accepts a legacy pair or consistent dual headers during migration', () => {
    const legacy = { 'x-vatly-signature': headers['X-Avatcado-Signature'], 'x-vatly-timestamp': String(now) };
    for (const pair of [legacy, { ...legacy, ...headers }]) {
      expect(verifyWebhook({ body, headers: pair, secret, now }).error).toBeNull();
    }
  });

  it('rejects altered bytes, a wrong or empty secret, duplicate headers and conflicting versions', () => {
    const canonical = headers['X-Avatcado-Signature'];
    for (const changes of [
      { secret: '' }, { secret: 'other' }, { body: JSON.stringify(test) }, { body: body.trim() },
      { body: test as unknown as string },
      { headers: {} }, { headers: { ...headers, 'x-avatcado-signature': canonical } },
      { headers: { ...headers, 'X-Avatcado-Signature': [canonical, canonical] } },
      { headers: { ...headers, 'X-Avatcado-Signature': canonical + '00' } },
      { headers: { ...headers, 'X-Avatcado-Signature': canonical + ', ' + canonical } },
      { headers: { ...headers, 'X-Avatcado-Signature': 'sha256=' + 'g'.repeat(64) } },
      { headers: { ...headers, 'x-vatly-timestamp': String(now - 1), 'x-vatly-signature': canonical } },
      { headers: { ...headers, 'x-vatly-signature': 'sha256=' + '0'.repeat(64) } },
      { headers: { ...headers, 'X-Avatcado-Timestamp': String(now + 1) } },
    ]) {
      const { error, data } = verifyWebhook({ body, headers, secret, now, ...changes });
      expect(data).toBeNull();
      expect(error).toBeInstanceOf(WebhookVerificationError);
      expect(inspect(error) + JSON.stringify(error) + error?.stack).not.toMatch(/whsec_|sha256=|Düsseldorf/);
    }
  });

  it.each(['', ' ', '0', '-1', '+1768478400', '01768478400', '1768478400.0', '1768478400e0', '1768478400\n', 'Infinity', 'NaN'])(
    'rejects malformed or stale signed timestamps %s', timestamp => {
      expect(verifyWebhook({ body, headers: sign(body, timestamp), secret, now }).error?.code).toBe('invalid_timestamp');
    },
  );

  it('enforces a symmetric five-minute window, including manually replayed events', () => {
    for (const skew of [300, -300]) {
      expect(verifyWebhook({ body, headers, secret, now: now + skew }).error).toBeNull();
    }
    for (const skew of [301, -301, Infinity, NaN]) {
      expect(verifyWebhook({ body, headers, secret, now: now + skew }).error?.code).toBe('invalid_timestamp');
    }
    expect(verifyWebhook({ body, headers, secret, now: now + 60, toleranceSeconds: 30 }).error?.code).toBe('invalid_timestamp');
    expect(verifyWebhook({ body, headers, secret, now, toleranceSeconds: Infinity }).error?.code).toBe('invalid_timestamp');
  });

  it('authenticates before parsing and returns typed errors for signed malformed bodies', () => {
    expect(verifyWebhook({ body: '{', headers, secret, now }).error?.code).toBe('invalid_signature');
    const invalidUtf8 = Buffer.concat([Buffer.from('{"event":"test","data":{"message":"'), Buffer.of(255),
      Buffer.from('"},"created_at":"2026-01-15T12:00:00.000Z"}')]);
    for (const raw of ['{', invalidUtf8, 'null', '{}', JSON.stringify({ ...test, event: 'unknown' }),
      JSON.stringify({ ...completed, data: { ...data, valid: 'false' } }), JSON.stringify({ ...failed, error: null }),
      JSON.stringify({ ...batch, data: { ...batch.data, results: [null] } }),
    ]) {
      expect(verifyWebhook({ body: raw, headers: sign(raw), secret, now }).error?.code).toBe('invalid_payload');
    }
  });
});

describe('verified event types and replay identity', () => {
  function verify(event: object, offset = 0) {
    const raw = JSON.stringify(event);
    const headers = {
      ...sign(raw, String(now + offset)),
      'X-Avatcado-Event': 'unsigned-value', 'X-Avatcado-Delivery-Id': String(offset),
    };
    return verifyWebhook({ body: raw, headers, secret, now }).data!;
  }

  it('routes on the signed event and uses its job ID across deliveries', () => {
    const event = verify(completed);
    expect(event.event).toBe('validation.completed');
    if (event.event !== 'validation.completed') throw new Error('Expected validation.completed');
    expect(event.data.valid).toBe(false);
    expect(event.meta).toMatchObject({ requestId: job, sourceStatus: 'live', cachedAt: null });
    expect(event.meta).not.toHaveProperty('mode');
    expect(event.meta).not.toHaveProperty('requestDurationMs');
    expect(event.data).not.toHaveProperty('consultationNumber');
    expect(webhookEventKey(event)).toBe('validation:' + job);
    expect(webhookEventKey(verify(completed, 5))).toBe(webhookEventKey(event));
  });

  it('exposes an unavailable registry as a failed event without inventing a validation answer', () => {
    const event = verify(failed);
    expect(event).toMatchObject({
      event: 'validation.failed',
      data: { vatNumber: 'DE999999999', requesterVatNumber: 'NL111111111B01' },
      error: { code: 'upstream_unavailable', vatNumber: 'DE999999999' }, meta: { requestId: job },
    });
    expect(event.data).not.toHaveProperty('valid');
    expect(webhookEventKey(event)).toBe('validation:' + job);
  });

  it('distinguishes batch IDs from validation IDs and preserves legacy item metadata', () => {
    const event = verify(batch);
    expect(event).toMatchObject({
      event: 'batch.completed', data: {
        batchId: job, results: [
          { data: { valid: false }, meta: { source: null, cached: null } },
          { error: { code: 'upstream_unavailable' } },
        ],
      },
    });
    expect(event).not.toHaveProperty('meta');
    expect(webhookEventKey(event)).toBe('batch:' + job);
  });
});
