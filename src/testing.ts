import { createHmac } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { FetchTransport } from './types.js';

/** The exact method and path, including any query string. Body matching compares parsed JSON. */
export interface ExpectedRequest {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  body?: unknown;
  requestId?: string;
}

/** A synthetic API response in wire format, before camel-case conversion. */
export interface MockResponse {
  body: unknown;
  status?: number;
  headers?: Record<string, string>;
}

interface Step {
  expected?: ExpectedRequest;
  response?: Response;
}

function matches(expected: ExpectedRequest, url: string, init: RequestInit): boolean {
  const { pathname, search } = new URL(url);
  if (expected.method !== init.method || expected.path !== pathname + search) return false;
  if (expected.requestId !== undefined && new Headers(init.headers).get('x-request-id') !== expected.requestId) return false;
  if (!Object.hasOwn(expected, 'body')) return true;
  if (init.body === undefined) return expected.body === undefined;
  return typeof init.body === 'string' && isDeepStrictEqual(expected.body, JSON.parse(init.body));
}

/**
 * Per-client response queue with no network fallback. Always call assertDone
 * after the operation under test to detect missing or unexpected attempts.
 */
export class MockTransport {
  readonly #steps: Step[] = [];
  #calls = 0;
  #unexpected = 0;

  get callCount(): number {
    return this.#calls;
  }

  /** Queue a JSON response, or pass a fresh Response for malformed or non-JSON bodies. */
  reply(value: MockResponse | Response, expected?: ExpectedRequest): this {
    const response = value instanceof Response ? value : Response.json(value.body, {
      status: value.status ?? 200,
      headers: value.headers,
    });
    this.#steps.push({ expected, response });
    return this;
  }

  /** Queue a network failure. */
  fail(expected?: ExpectedRequest): this {
    this.#steps.push({ expected });
    return this;
  }

  readonly fetch: FetchTransport = async (url, init) => {
    this.#calls++;
    const step = this.#steps.shift();
    if (!step || (step.expected && !matches(step.expected, url, init))) {
      this.#unexpected++;
      throw new Error('Unexpected offline request.');
    }
    if (!step.response) throw new Error('Simulated network failure.');
    return step.response;
  };

  assertDone(): void {
    if (this.#steps.length || this.#unexpected) {
      throw new Error(this.#steps.length + ' unused mock responses, ' + this.#unexpected + ' unexpected requests.');
    }
  }
}

/** Synthetic examples for exercising application branches. Performs no local format or registry check. */
export function mockVatResponse(
  vatNumber: string,
  outcome: 'valid' | 'invalid' | 'malformed' | 'unavailable',
): MockResponse {
  const meta = { request_id: 'offline' };
  if (outcome === 'malformed' || outcome === 'unavailable') {
    const code = outcome === 'malformed' ? 'invalid_vat_format' : 'upstream_unavailable';
    return {
      status: outcome === 'malformed' ? 422 : 503,
      body: { error: { code, message: 'Simulated error', vat_number: vatNumber }, meta },
    };
  }
  return {
    status: 200,
    body: {
      data: {
        valid: outcome === 'valid', vat_number: vatNumber, country_code: vatNumber.slice(0, 2).toUpperCase(),
        company: null, requested_at: '2026-01-15T12:00:00.000Z',
      },
      meta: { ...meta, source: 'test', source_status: 'live', cached: false, stale: false, mode: 'test' },
    },
  };
}

/** Sign a synthetic raw JSON string for testing your receiver. Use a disposable test secret. */
export function mockWebhook({
  body, secret, timestamp = Math.floor(Date.now() / 1000),
}: { body: string; secret: string; timestamp?: number }) {
  const digest = createHmac('sha256', secret).update(String(timestamp) + '.').update(body).digest('hex');
  return {
    body,
    headers: {
      'X-Avatcado-Signature': 'sha256=' + digest,
      'X-Avatcado-Timestamp': String(timestamp),
    },
  };
}
