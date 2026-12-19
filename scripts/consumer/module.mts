import assert from 'node:assert/strict';
import Avatcado, {
  Avatcado as Named, AuthenticationError, AvatcadoError, RateLimitError, UpstreamError, ValidationError,
  WebhookVerificationError, isBatchSuccess, verifyWebhook, webhookEventKey,
  type AvatcadoOptions, type EoriSourceStatus, type SourceStatus, type WebhookEvent, type WebhookVerificationCode,
} from '@avatcado/node';
import { MockTransport, mockVatResponse, mockWebhook } from '@avatcado/node/testing';

assert.equal(Avatcado, Named);
for (const ErrorClass of [AuthenticationError, RateLimitError, UpstreamError, ValidationError, WebhookVerificationError]) {
  assert.ok(ErrorClass.prototype instanceof AvatcadoError);
}
const vatNumber = 'DE111111111';
const mock = new MockTransport().reply(mockVatResponse(vatNumber, 'unavailable'));
const options = { apiKey: 'fixture', fetch: mock.fetch, totalTimeout: 2000 } satisfies AvatcadoOptions;
const client = new Avatcado(options);
const outage = await client.vat.validate({ vatNumber, signal: new AbortController().signal });
assert.ok(outage.error instanceof UpstreamError);
assert.equal(outage.data, null);
assert.equal(outage.error.code, 'upstream_unavailable');
mock.assertDone();

function consume(event: WebhookEvent) {
  switch (event.event) {
    case 'validation.completed': return event.data.valid;
    case 'validation.failed': return event.error.code;
    case 'batch.completed': return event.data.results.filter(isBatchSuccess).length;
    case 'test': return event.data.message;
    default: {
      const exhaustive: never = event;
      return exhaustive;
    }
  }
}

const secret = 'fixture';
const body = JSON.stringify({ event: 'test', data: { message: 'Hello' }, created_at: new Date().toISOString() });
const signed = mockWebhook({ body, secret });
const verified = verifyWebhook({ ...signed, secret });
if (verified.error) {
  const code: WebhookVerificationCode = verified.error.code;
  throw new Error(code);
}
assert.equal(consume(verified.data), 'Hello');
assert.equal(webhookEventKey(verified.data), null);

// Negative compile checks protect against accidental widening to any.
async function checkTypes() {
  // @ts-expect-error EORI cannot request a national VAT fallback.
  await client.eori.validate({ eoriNumber: 'NL111111111', fallback: true });
  // @ts-expect-error The body must contain the original bytes.
  verifyWebhook({ ...signed, body: {}, secret });
  // @ts-expect-error The list only accepts success or failed.
  await client.webhooks.listDeliveries({ status: 'pending' });
  const eori = await client.eori.validate({ eoriNumber: 'NL111111111' });
  if (eori.data) {
    const source: EoriSourceStatus | null = eori.data.meta.sourceStatus;
    // @ts-expect-error VAT consultation metadata cannot appear on EORI.
    eori.data.data.consultationNumber;
    // @ts-expect-error EORI has no VAT fallback state.
    if (source === 'fallback') throw new Error();
  }
  const vat = await client.vat.validate({ vatNumber });
  if (vat.data) {
    const source: SourceStatus | null = vat.data.meta.sourceStatus;
    if (source === 'fallback') assert.equal(vat.data.data.consultationNumber, undefined);
  }
  const batch = await client.vat.validateBatch({ vatNumbers: [vatNumber] });
  if (batch.data) {
    // @ts-expect-error No envelope-wide cache state exists for mixed results.
    batch.data.meta.cached;
    for (const item of batch.data.data.results) {
      if (isBatchSuccess(item)) assert.equal(typeof item.data.valid, 'boolean');
      else assert.equal(typeof item.error.vatNumber, 'string');
    }
  }
}
void checkTypes;
