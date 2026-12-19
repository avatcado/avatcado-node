const assert = require('node:assert/strict');

let calls = 0;
globalThis.fetch = async (url, init) => {
  calls++;
  assert.equal(process.env.ALLOW_TEST_FIXTURE, '1');
  assert.equal(url, 'https://api.avatcado.com/v1/validate?vat_number=DE111111111');
  assert.equal(init.method, 'GET');
  assert.equal(init.headers.Authorization, 'Bearer avat_test_sdk_fixture');
  return Response.json({
    data: {
      valid: true, vat_number: 'DE111111111', country_code: 'DE', company: null,
      requested_at: '2026-01-15T12:00:00.000Z',
    },
    meta: { mode: 'test', request_id: 'offline', source: 'test', source_status: 'live', cached: false, stale: false },
  });
};
process.once('exit', () => {
  assert.equal(calls, process.env.ALLOW_TEST_FIXTURE === '1' ? 1 : 0);
});
