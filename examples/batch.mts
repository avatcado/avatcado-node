import Avatcado, { isBatchSuccess } from '@avatcado/node';
import { MockTransport } from '@avatcado/node/testing';

const vatNumbers = ['DE111111111', 'DE000000000', 'DE999999999'];
const completed = (vat_number: string, valid: boolean) => ({
  data: { valid, vat_number, country_code: 'DE', company: null, requested_at: '2026-01-15T12:00:00Z' },
  meta: { source: 'test', source_status: 'live', cached: false, stale: false },
});
const mock = new MockTransport().reply({
  body: {
    data: {
      results: [
        completed('DE111111111', true),
        completed('DE000000000', false),
        {
          error: { code: 'upstream_unavailable', message: 'Unavailable', vat_number: 'DE999999999' },
          meta: { vat_number: 'DE999999999' },
        },
      ],
      summary: { total: 3, succeeded: 2, failed: 1 },
    },
    meta: { request_id: 'batch', mode: 'test' },
  },
}, { method: 'POST', path: '/v1/validate/batch', body: { vat_numbers: vatNumbers } });

const client = new Avatcado({ apiKey: 'offline', fetch: mock.fetch });
const { data: result, error } = await client.vat.validateBatch({ vatNumbers });
mock.assertDone();
if (error) throw error;

const outcomes = result.data.results.map(item => {
  if (isBatchSuccess(item)) return item.data.valid ? 'valid' : 'invalid';
  return item.error.code === 'upstream_unavailable' ? 'unavailable' : 'review';
});
console.log(outcomes.join(', '));
