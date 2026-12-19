import assert = require('node:assert/strict');
import sdk = require('@avatcado/node');
import testing = require('@avatcado/node/testing');

async function run() {
  assert.equal(sdk.default, sdk.Avatcado);
  const number = 'DE111111111';
  const mock = new testing.MockTransport().reply(testing.mockVatResponse(number, 'invalid'));
  const client = new sdk.Avatcado({ apiKey: 'fixture', fetch: mock.fetch });
  const result: sdk.AvatcadoResult<sdk.ValidateResponse> = await client.vat.validate({ vatNumber: number });
  if (result.error) throw result.error;
  const valid: boolean = result.data.data.valid;
  assert.equal(valid, false);
  assert.ok(client.webhooks instanceof sdk.Webhooks);
  mock.assertDone();
}

void run();
