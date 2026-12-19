# Avatcado for Node.js

<img src="https://www.avatcado.com/logo-512.png" width="64" height="64" alt="" />

[![npm](https://img.shields.io/npm/v/%40avatcado%2Fnode.svg)](https://www.npmjs.com/package/@avatcado/node)
[![CI](https://github.com/avatcado/avatcado-node/actions/workflows/ci.yml/badge.svg)](https://github.com/avatcado/avatcado-node/actions/workflows/ci.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Validate VAT, GST and EORI numbers, look up tax rates and receive signed webhooks with the official [Avatcado](https://www.avatcado.com) SDK. It works with TypeScript, ES modules and CommonJS on **Node.js 20.19 or later**, with no runtime dependencies.

[API reference](https://docs.avatcado.com) · [Test numbers](https://docs.avatcado.com/test-mode) · [Examples](examples) · [Changelog](CHANGELOG.md)

> This guide covers 0.10.0. The first request also works with 0.9.0. Webhook management, local verification, testing helpers and call budgets require 0.10.0 or later. Check [npm](https://www.npmjs.com/package/@avatcado/node) for the latest available release.

## Make your first request

```sh
npm install @avatcado/node
```

[Create a free account](https://www.avatcado.com/sign-up), generate an `avat_test_` key and set `AVATCADO_TEST_KEY` on your server. Save this as `check.mjs` and run `node check.mjs`.

```javascript
import Avatcado from '@avatcado/node';

const key = process.env.AVATCADO_TEST_KEY;
if (!key?.startsWith('avat_test_')) throw new Error('Use a test key.');

const client = new Avatcado(key);
const { data: result, error } = await client.vat.validate({ vatNumber: 'DE111111111' });

if (error) {
  console.error(error.code);
  process.exitCode = 1;
} else {
  console.log(result.data.valid, result.meta.mode);
}
```

Expect `true test`. Test validations use synthetic data and consume no monthly quota. Keep test results separate from customer records. Store live keys on the server and keep them out of source control, browser bundles and mobile apps. For a live client, pass your key directly or set `AVATCADO_API_KEY` and use `new Avatcado({})`.

### Decide what to do next

A completed check can return `valid: false`. An outage leaves the registration unresolved. Try replacing the number in your first request with one of these [test values](https://docs.avatcado.com/test-mode).

| Input | Result | Suggested handling |
| --- | --- | --- |
| `DE111111111` | `valid: true` with company details | Check the source and freshness |
| `DE222222222` | `valid: true` with `company: null` | Accept that the registry may withhold details |
| `DE000000000` | `valid: false` | Invite the customer to check the number |
| `DE123` | `ValidationError` with `invalid_vat_format` | Ask for a corrected format |
| `DE999999999` | `UpstreamError` with `upstream_unavailable` | Keep the order open and retry later |
| `DE555555555` | Stored result with `stale: true` by default | Review whether a stored answer is sufficient |
| `RO555555555` | Domestic fallback on eligible plans | Check whether a domestic answer is sufficient |
| `DE666666666` or `DE777777777` | Burst or monthly limit | Check `retryAfter` and quota reset |

The [checkout reference app](examples/checkout.cjs) implements these decisions. In a checkout of this repository, run `npm ci` and `npm run build` first.

```sh
node examples/checkout.cjs --all
node examples/checkout.cjs unavailable
node examples/checkout.cjs --test
```

Only `--test` calls the API. It requires `AVATCADO_TEST_KEY`. The other modes run offline.

## Test your application offline

Each `MockTransport` owns its own response queue. It never uses the network or changes global `fetch`. Here is a complete CommonJS example.

```cjs
const { Avatcado, UpstreamError } = require('@avatcado/node');
const { MockTransport, mockVatResponse } = require('@avatcado/node/testing');

async function run() {
  const vatNumber = 'DE999999999';
  const http = new MockTransport().reply(mockVatResponse(vatNumber, 'unavailable'));
  const client = new Avatcado({ apiKey: 'offline', fetch: http.fetch });
  const { error } = await client.vat.validate({ vatNumber });
  http.assertDone();
  if (error instanceof UpstreamError) console.log('Retry later');
}

run().catch(() => { process.exitCode = 1; });
```

`mockVatResponse(number, outcome)` accepts `valid`, `invalid`, `malformed` or `unavailable`. It simulates the requested outcome. For another endpoint use `reply({ status, headers, body })` with the snake_case API response or pass a fresh `Response`. Queue a transport failure with `fail()`. Both methods accept an optional expected request with `method`, `path` including the query, and optional `body` and `requestId`. Use `assertDone()` after the call to catch unexpected, missing or extra attempts. See the [typed mixed batch](examples/batch.mts).

## Validation and rates

Every API method returns a promise of `{ data, error }`. Check `error` first. On success, `data` contains the typed API payload in `data.data`, metadata in `data.meta` and response limits in `data.rateLimit`. Field names use camelCase. Missing optional validation metadata becomes `null`. New fields pass through.

| Call | Response payload and availability |
| --- | --- |
| `client.vat.validate({ vatNumber })` | One VAT or GST check on any plan. Use the `AU` prefix for an ABN |
| `client.eori.validate({ eoriNumber, cache? })` | One EORI check on any plan. The European Commission covers EU and XI, HMRC covers GB |
| `client.rates.list()` | Array of VAT and GST rates with `meta.count` |
| `client.rates.get('NL')` | One country's `standardRate`, `otherRates`, `currency` and `updatedAt` |
| `client.vat.validateBatch({ vatNumbers })` | Up to 50 numbers on Pro or Business. Ordered `results` and a `summary` |
| `client.vat.validateAsync({ vatNumber })` | A pending job with its own `requestId` |
| `client.vat.validateBatchAsync({ vatNumbers })` | Up to 200 on Pro or 1,000 on Business. Check `accepted` and `rejected` |

Rates use no monthly validation quota. EORI registration is independent of VAT registration. Test EORI checks with `NL111111111`, `NL000000000` and `NL999999999` for a valid result, a negative result and an outage.

For synchronous batches use `isBatchSuccess(item)` to narrow each `BatchResult`. Both positive and negative checks count as succeeded. An error item carries `item.error.code` and `item.error.vatNumber`. The deprecated `item.meta.vatNumber` is retained for compatibility. Source and cache fields belong to each successful item. The outer batch metadata holds the HTTP request ID, mode and duration.

### Requester, cache and fallback

All four VAT calls accept optional `requesterVatNumber`, `cache` and `fallback`. Omitted flags stay omitted. By default the API may use cache and, on Pro or Business, a national register during a VIES outage. Supplying a requester switches **both defaults off**. Pass `cache: true` or `fallback: true` explicitly to opt back in. EORI has only the cache option. Passing `cache: false` always skips stored answers.

| `meta.sourceStatus` | Meaning |
| --- | --- |
| `live` | Fresh response from `meta.source`, or a simulation with `meta.mode === 'test'` |
| `cached` | Served from cache |
| `unavailable` | Registry unavailable, stored result served. Check `stale` and `cachedAt` |
| `degraded` | A previous VAT result was served after a suspected false negative |
| `fallback` | A national register confirmed domestic VAT registration during a VIES outage |

EORI uses the first three states. A national register cannot issue a VIES consultation number. For a fresh VIES consultation, check the source, live status, absence of test mode, and the actual `consultationNumber` returned. The SDK never creates a missing number. See [caching](https://docs.avatcado.com/caching) and [supported countries](https://docs.avatcado.com/supported-countries).

### Asynchronous requests

[Async validation](https://docs.avatcado.com/async-validation) requires Pro or Business, an enabled webhook and a live key. Test keys are rejected. A 202 acknowledges submission only. Match the single job's `data.requestId` to the callback's `meta.requestId`. The submission's `meta.requestId` traces the HTTP call.

For a batch, check `data.rejected` immediately. The accepted count plus the number of rejected items must equal `data.total`. If any items were accepted, the status is `pending`. Match `data.batchId` to the callback for those items. An all-rejected batch has status `completed` and a null `batchId`. No callback follows.

## Webhooks

The seven methods below manage the account's webhook on Pro or Business. Configuration changes, test sends and replays affect the account. Use mocks when testing these methods offline.

| Call on `client.webhooks` | Behavior |
| --- | --- |
| `getConfig()` | Read `url`, `enabled`, `createdAt` and the sensitive `signingSecret` |
| `setConfig({ url, enabled })` | Create or update the HTTPS receiver. Omitting `enabled` turns delivery on |
| `deleteConfig()` | Delete the configuration. Recreating it issues a new secret |
| `test()` | Send a test event to the enabled URL |
| `listDeliveries({ limit, cursor, status })` | Optional filters. Use `success` or `failed`, and a limit of 1 to 50, default 20 |
| `getDelivery(id)` | Inspect one attempt. Stored `requestHeaders` and `requestPayload` retain original keys |
| `replayDelivery(id)` | Send the stored event to the **current** URL under a new delivery ID |

For test sends and replays, check `data.success` even when the API returns 200. `statusCode` is null if the receiver never answered. For history pagination, if `hasMore` is true pass the last delivery ID as the next `cursor`.

### Verify the raw request

`verifyWebhook` works locally without an API key. Use the original request bytes and the full signing secret. Never parse and reserialize JSON before verification. A stored delivery record cannot reconstruct the original byte sequence.

```typescript
import { verifyWebhook, webhookEventKey } from '@avatcado/node';
import { mockWebhook } from '@avatcado/node/testing';

const secret = 'whsec_local_fixture';
const signed = mockWebhook({
  secret,
  body: JSON.stringify({
    event: 'test',
    data: { message: 'Hello' },
    created_at: new Date().toISOString(),
  }),
});

const { data: event, error } = verifyWebhook({ ...signed, secret });
if (error) throw error;
const key = webhookEventKey(event);
if (key === null) console.log('Test event received');
```

The [receiver example](examples/receiver.mjs) handles a Fetch `Request`, a duplicate and a tampered body. For Node HTTP, pass the unmodified `Buffer` and `request.headers`. For a Fetch handler, use `new Uint8Array(await request.arrayBuffer())`. Set a body-size limit at your server.

Verification checks the HMAC-SHA256 signature and rejects timestamps more than 300 seconds in the past or future. Use `toleranceSeconds` to narrow the window. `now` is an optional Unix-seconds clock for tests only. Modern `X-Avatcado-*` and legacy `X-Vatly-*` pairs are accepted. Conflicting or duplicate signature headers fail verification.

Switch on the signed `event.event` field. `validation.completed` can have `valid: false`. `validation.failed` carries an error. `batch.completed` carries mixed results. A `test` event needs no business action. Unsigned delivery headers cannot establish identity.

**Prevent duplicate processing.** Valid events can be delivered more than once. Atomically insert `webhookEventKey(event)` and the event into durable storage with a unique constraint per account and job. Acknowledge duplicates without processing them again. A replay uses the same signed job ID even if the delivery ID, signature and timestamp change. Return 2xx within ten seconds and process stored jobs separately. See [webhook delivery](https://docs.avatcado.com/webhooks).

## Transport and cancellation

```typescript
import Avatcado from '@avatcado/node';
import { MockTransport } from '@avatcado/node/testing';

const http = new MockTransport().fail().reply({
  body: { data: [], meta: { request_id: 'trace-1', count: 0 } },
});
const client = new Avatcado({
  apiKey: 'offline',
  fetch: http.fetch,
  timeout: 1000,
  totalTimeout: 3000,
  maxRetries: 1,
  maxRetryDelay: 100,
  onAttempt: ({ method, path, statusCode }) => console.log(method, path, statusCode),
});
const controller = new AbortController();
const result = await client.rates.list({ requestId: 'trace-1', signal: controller.signal });
http.assertDone();
if (result.error) throw result.error;
```

Use `fetch` to inject a per-client transport. It receives a URL string and `RequestInit`, including the authorization header. Ensure it respects cancellation, keeps credentials private and never follows redirects. The default base URL is `https://api.avatcado.com`. A custom `baseUrl` must use HTTPS except on loopback.

Pass `signal`, `requestId` and `totalTimeout` alongside the input fields on any call. For positional methods such as `rates.get('NL', options)` and `webhooks.getDelivery(id, options)`, pass them last. For methods without input fields, pass an options object. A caller cancellation stops requests and retry waits with `aborted`. `timeout` covers each attempt and response body, default 30,000 ms. Optional `totalTimeout` covers the whole call, including waits.

Retries default to zero. Set `maxRetries` to allow extra attempts. All methods may retry a `429` response with `error.code` set to `burst_limit_exceeded`, a nonblank `error.message` and `meta.request_id`, and no `data` field. Only GET operations may retry timeouts, network failures, 502, 503 or 504. The SDK honors `Retry-After` in seconds or HTTP-date form. Otherwise it waits with jitter, starting at up to 500 ms and doubling to a ceiling of 8 seconds. If the requested wait exceeds `maxRetryDelay` (default 60,000 ms) or the remaining budget, the error is returned immediately.

If an error response stalls after its headers arrive, the SDK still reports a `timeout` with status zero. It uses the received HTTP status and `Retry-After` header to decide whether to retry. An incomplete `429` cannot confirm a burst refusal, so the SDK returns the timeout without retrying.

Responses and signed events must be valid UTF-8 JSON with unique keys in each object. An ambiguous error response cannot trigger a second submission.

An interrupted submission, test send or replay may already have succeeded. Check delivery history before trying again. `X-Request-Id` provides correlation only.

## Error reference

API calls return typed failures. Constructing a client with no key or invalid configuration throws. Every returned error extends `AvatcadoError`.

| Class | Common codes |
| --- | --- |
| `ValidationError` | `invalid_vat_format`, `invalid_eori_format`, `validation_error`, `missing_parameter`, `invalid_json`, `batch_too_large` |
| `AuthenticationError` | `unauthorized`, `tier_insufficient`, `key_revoked`, `forbidden` |
| `RateLimitError` | `burst_limit_exceeded`, `rate_limit_exceeded` |
| `UpstreamError` | `upstream_unavailable`, `upstream_member_state_unavailable` |
| `WebhookVerificationError` | `invalid_signature`, `invalid_timestamp`, `invalid_payload` |
| `AvatcadoError` | `aborted`, `timeout`, `network_error`, `redirect_error`, `parse_error`, `not_found`, `webhook_not_configured`, `internal_error` |

Use `error.code` and `error.statusCode` for decisions. Client failures have status zero. HTTP errors expose `requestId` and `retryAfter` in seconds when available. Rate limits include `limit`, `remaining`, `reset`, `burstLimit` and `burstRemaining`. A quota error may also include `plan`, `limit`, `resetsAt` and `upgradeUrl`. An upstream error can carry a `validationId`. A non-JSON error retains the HTTP status with `unknown_error`. Malformed success data yields `parse_error`.

Use opaque request IDs. Avoid logging whole responses, environment variables, raw transport requests or callback headers. Error messages omit remote exception text. Explicit properties such as `error.vatNumber`, `error.requesterVatNumber`, `error.eoriNumber` and `error.details` remain sensitive. The SDK excludes these fields, webhook secrets, URLs and stored delivery bodies from normal object enumeration. `onAttempt` receives a route template, method, attempt number, elapsed milliseconds and status code.

## Compatibility and development

This SDK uses semantic versioning. New operations and optional fields are additive. Keep a default branch for future error codes. Deprecations are marked in TypeScript and the [changelog](CHANGELOG.md) with a migration path before removal. Existing imports, resource methods and the `{ data, error }` pattern remain supported.

### Migrating from 0.9.0 to 0.10.0

Use HTTPS for remote custom API URLs. Plain HTTP is limited to loopback for local tests. Add a default case to exhaustive switches over `ClientErrorCode` to handle new transport and signature errors. Treat a timeout on a submitted job as an unknown outcome and check its delivery history before trying again.

Check that proxies and mocks preserve HTTP 202 for `vat.validateAsync` and `vat.validateBatchAsync` and HTTP 200 for other successful calls. Unexpected success statuses and inconsistent batch counts now return `parse_error`. If an event loop stall delays a timer, a response decoded after its deadline now reports `timeout`.

```sh
npm ci
npm run check
```

The public test suite needs no keys. Run individual tests with `npm test` and check source and test types with `npm run typecheck`. The full check also rejects skipped suites and verifies the packed artifact.

Run `npm run verify:package` to test the package alone. Package verification installs a local tarball in a fresh temporary consumer, checks both export paths, compiles strict TypeScript and runs the examples offline. To check a specific local tarball, pass its path after `--`. To compare with the prior npm release, run `npm run verify:compat -- /path/to/avatcado-node-0.9.0.tgz`. This checks the pinned SHA-256 digest before comparing both sets of TypeScript declarations.

The separate `npm run test:live` requires an explicitly configured local test gateway at `AVATCADO_BASE_URL=http://127.0.0.1:PORT`. It uses a synthetic credential and refuses remote destinations.

Maintained by Remco de Jongh. [MIT license](LICENSE).
