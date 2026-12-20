import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Avatcado from '../src/index.js';

describe('retry policy during a stalled response body', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function setup(status: number, retryAfter?: string) {
    let attempts = 0;
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      if (++attempts > 1) {
        return Response.json({ data: [], meta: { request_id: 'second', count: 0 } });
      }
      const body = new ReadableStream<Uint8Array>({
        start(reader) {
          init.signal!.addEventListener('abort', () => reader.error(new Error('interrupted')), { once: true });
        },
      });
      const headers = new Headers({ 'x-request-id': 'first' });
      if (retryAfter !== undefined) headers.set('retry-after', retryAfter);
      return new Response(body, { status, headers });
    });
    const client = new Avatcado({ apiKey: 'offline', timeout: 50, maxRetries: 1, maxRetryDelay: 2000, fetch });
    return { client, fetch };
  }

  it.each([401, 403, 429, 500])('does not turn a %i into a retryable transport failure', async status => {
    const { client, fetch } = setup(status);
    const pending = client.rates.list();
    await vi.runAllTimersAsync();
    expect((await pending).error).toMatchObject({ code: 'timeout', statusCode: 0, requestId: 'first' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([502, 503, 504])('honors the Retry-After limit after %i headers', async status => {
    const { client, fetch } = setup(status, '60');
    const pending = client.rates.list();
    await vi.runAllTimersAsync();
    expect((await pending).error).toMatchObject({ code: 'timeout', retryAfter: 60, rateLimit: { retryAfter: 60 } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('can retry a transient GET after the requested delay', async () => {
    const { client, fetch } = setup(503, '1');
    const pending = client.rates.list();
    await vi.advanceTimersByTimeAsync(1049);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).error).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('can retry a timeout during an otherwise successful GET', async () => {
    const { client, fetch } = setup(200);
    const pending = client.rates.list();
    await vi.runAllTimersAsync();
    expect((await pending).error).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('lets caller cancellation stop the wait', async () => {
    const { client, fetch } = setup(503, '1');
    const controller = new AbortController();
    const pending = client.rates.list({ signal: controller.signal });
    await vi.advanceTimersByTimeAsync(650);
    controller.abort();
    expect((await pending).error?.code).toBe('aborted');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('never retries a write with an incomplete error response', async () => {
    const write = setup(503, '0');
    const send = write.client.webhooks.test();
    await vi.runAllTimersAsync();
    expect((await send).error?.code).toBe('timeout');
    expect(write.fetch).toHaveBeenCalledTimes(1);
  });
});
