// Run with --all for a deterministic offline demonstration or --test with a test key.
const { Avatcado, UpstreamError, RateLimitError, ValidationError } = require('@avatcado/node');
const { MockTransport, mockVatResponse } = require('@avatcado/node/testing');

// A checkout that needs a fresh result sends stored and domestic-only answers for review.
// A failed check leaves the order open for retry or support.
async function checkout(client, vatNumber, signal) {
  const { data: result, error } = await client.vat.validate({ vatNumber, signal, totalTimeout: 5000 });
  if (error) {
    if (error instanceof ValidationError && error.code === 'invalid_vat_format') return 'check_format';
    if (error instanceof UpstreamError || error instanceof RateLimitError) return 'retry_later';
    if (error.code === 'aborted') return 'cancelled';
    return 'review';
  }
  if (result.meta.stale || result.meta.sourceStatus !== 'live') return 'review';
  return result.data.valid ? 'accepted' : 'not_registered';
}

const vatNumber = 'DE111111111';
const fixtures = {
  valid: mockVatResponse(vatNumber, 'valid'),
  invalid: mockVatResponse(vatNumber, 'invalid'),
  malformed: mockVatResponse(vatNumber, 'malformed'),
  unavailable: mockVatResponse(vatNumber, 'unavailable'),
  limited: {
    status: 429, headers: { 'Retry-After': '60' }, body: {
      error: { code: 'burst_limit_exceeded', message: 'Too many requests' }, meta: { request_id: 'offline' },
    },
  },
  stale: {
    body: {
      data: mockVatResponse(vatNumber, 'valid').body.data,
      meta: {
        request_id: 'offline', source: 'vies', source_status: 'unavailable', cached: true,
        stale: true, cached_at: '2026-01-15T12:00:00.000Z',
      },
    },
  },
  fallback: {
    body: {
      data: mockVatResponse('RO555555555', 'valid').body.data,
      meta: { request_id: 'offline', source: 'anaf', source_status: 'fallback', cached: false, stale: false },
    },
  },
};

async function run(scenario = '--all') {
  if (scenario === '--test') {
    const key = process.env.AVATCADO_TEST_KEY;
    if (!key?.startsWith('avat_test_')) throw new Error('Set AVATCADO_TEST_KEY to a test key.');
    return checkout(new Avatcado(key), vatNumber);
  }
  if (scenario === '--help') return 'Choose --test, --all or ' + Object.keys(fixtures).join(', ');
  if (scenario === '--all') {
    const results = {};
    for (const name of Object.keys(fixtures)) results[name] = await run(name);
    return JSON.stringify(results, null, 2);
  }
  if (!Object.hasOwn(fixtures, scenario)) throw new Error('Unknown fixture. See --help.');
  const input = scenario === 'fallback' ? 'RO555555555' : vatNumber;
  const mock = new MockTransport().reply(fixtures[scenario], {
    method: 'GET', path: '/v1/validate?vat_number=' + input,
  });
  const result = await checkout(new Avatcado({ apiKey: 'offline', fetch: mock.fetch }), input);
  mock.assertDone();
  return result;
}

if (require.main === module) {
  run(process.argv[2]).then(console.log, error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
module.exports = { checkout };
