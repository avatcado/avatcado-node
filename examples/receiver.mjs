import assert from 'node:assert/strict';
import { verifyWebhook, webhookEventKey } from '@avatcado/node';
import { mockWebhook } from '@avatcado/node/testing';

// A Fetch-compatible handler. Enforce a request size limit at your HTTP server.
export async function receive(request, secret, inbox) {
  const body = new Uint8Array(await request.arrayBuffer());
  const { data: event, error } = verifyWebhook({ body, headers: request.headers, secret });
  if (error) return new Response(null, { status: 400 });

  const key = webhookEventKey(event);
  if (key !== null) {
    // In production, atomically insert the event into durable storage with a
    // unique key per account and job. Process it from there after acknowledging.
    await inbox.insertOnce(key, event);
  }
  return new Response(null, { status: 204 });
}

const secret = 'whsec_local_fixture';
const job = '00000000-0000-4000-8000-000000000004';
const body = JSON.stringify({
  event: 'validation.completed',
  data: {
    valid: false, vat_number: 'DE000000000', country_code: 'DE',
    company: null, requested_at: new Date().toISOString(),
  },
  meta: { request_id: job, source: 'vies', source_status: 'live', stale: false, cached: false },
  created_at: new Date().toISOString(),
});
const records = new Map();
const inbox = {
  insertOnce(key, event) {
    if (!records.has(key)) records.set(key, event);
  },
};

for (const deliveryId of ['first', 'manual-replay']) {
  const signed = mockWebhook({ body, secret });
  const request = new Request('https://receiver.example/hook', {
    method: 'POST', body,
    headers: { ...signed.headers, 'X-Avatcado-Delivery-Id': deliveryId },
  });
  assert.equal((await receive(request, secret, inbox)).status, 204);
}
assert.equal(records.size, 1);
assert.equal(records.get('validation:' + job).data.valid, false);
const tampered = new Request('https://receiver.example/hook', {
  method: 'POST', body: body + ' ', headers: mockWebhook({ body, secret }).headers,
});
assert.equal((await receive(tampered, secret, inbox)).status, 400);
console.log('Verified one job across two deliveries');
