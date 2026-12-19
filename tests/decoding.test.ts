import { describe, expect, it } from 'vitest';
import Avatcado, { type AvatcadoResult, isBatchSuccess } from '../src/index.js';

const vatNumber = 'DE111111111';
const vat = { valid: false, vat_number: vatNumber, country_code: 'DE', company: null, requested_at: '2026-03-30T12:00:00Z' };
const eori = { valid: false, eori_number: 'NL111111111', country_code: 'NL', company: null, requested_at: vat.requested_at };
const meta = { request_id: 'r' };
const summary = { total: 1, succeeded: 1, failed: 0 };
const apiKey = 'avat_test_sdk_fixture';

type Call = (client: Avatcado) => Promise<AvatcadoResult<unknown>>;
const validate: Call = c => c.vat.validate({ vatNumber });
const validateBatch: Call = c => c.vat.validateBatch({ vatNumbers: [vatNumber] });
const validateEori: Call = c => c.eori.validate({ eoriNumber: 'NL111111111' });
const queue: Call = c => c.vat.validateAsync({ vatNumber });
const submit: Call = c => c.vat.validateBatchAsync({ vatNumbers: [vatNumber] });

describe('untrusted response shapes', () => {
  const cases: [string, Call, unknown, unknown?][] = [
    ['non-object result', validate, []],
    ['ambiguous envelope', validate, vat, { request_id: false }],
    ['truthy string', validate, { ...vat, valid: 'false' }],
    ['missing number', validate, { ...vat, vat_number: undefined }],
    ['bad company', validate, { ...vat, company: { name: 7 } }],
    ['missing company', validate, { ...vat, company: undefined }],
    ['invalid consultation', validate, { ...vat, consultation_number: 1 }],
    ['mistyped metadata', validate, vat, { ...meta, stale: 'false' }],
    ['duplicate normalized field', validate, { ...vat, vatNumber: 'hidden' }],
    ['VAT on EORI', validateEori, vat],
    ['missing EORI flag', validateEori, { ...eori, valid: null }],
    ['VAT fallback on EORI', validateEori, eori, { ...meta, source_status: 'fallback' }],
    ['invalid batch results', validateBatch, { results: {}, summary }],
    ['invalid batch success', validateBatch, { results: [{ data: {} }], summary }],
    ['inconsistent batch summary', validateBatch, { results: [{ data: vat }], summary: { ...summary, failed: 1 } }],
    ['ambiguous item', validateBatch, { results: [{ data: vat, error: {} }], summary }],
    ['invalid async status', queue, { request_id: 'id', vat_number: vatNumber, status: 'done' }],
    ['queued without batch ID', submit, { status: 'pending', total: 1, accepted: 1, rejected: [] }],
    ['incomplete count', submit, { batch_id: 'id', status: 'pending', total: 2, accepted: 1, rejected: [] }],
    ['empty batch', submit, { batch_id: null, status: 'completed', total: 0, accepted: 0, rejected: [] }],
    ['missing nullable batch ID', submit, {
      status: 'completed', total: 1, accepted: 0,
      rejected: [{ vat_number: vatNumber, error: { code: 'invalid_vat_format', message: 'Invalid' } }],
    }],
    ['invalid rejected item', submit, { batch_id: null, status: 'completed', total: 1, accepted: 0, rejected: [{}] }],
    ['empty rates object', c => c.rates.get('NL'), {}],
    ['invalid list item', c => c.rates.list(), [{ standard_rate: '21' }]],
  ];

  it.each(cases)('rejects %s', async (_label, call, data, responseMeta = meta) => {
    const status = call === queue || call === submit ? 202 : 200;
    const fetch = async () => Response.json({ data, meta: responseMeta }, { status, headers: { 'X-Request-Id': 'from-header' } });
    const result = await call(new Avatcado({ apiKey, fetch }));
    expect(result.data).toBeNull();
    expect(result.error).toMatchObject({ code: 'parse_error', requestId: 'from-header' });
    expect(result.error?.message).not.toContain('hidden');
  });

  const unexpectedStatuses: [string, Call, number, unknown][] = [
    ['partial validation', validate, 206, vat],
    ['queued validation', queue, 200, { request_id: 'id', vat_number: vatNumber, status: 'pending' }],
    ['queued batch', submit, 200, { batch_id: 'id', status: 'pending', total: 1, accepted: 1, rejected: [] }],
  ];
  it.each(unexpectedStatuses)('rejects the wrong HTTP status for %s', async (_label, call, status, data) => {
    const fetch = async () => Response.json({ data, meta }, { status, headers: { 'X-Request-Id': 'from-header' } });
    const result = await call(new Avatcado({ apiKey, fetch }));
    expect(result.data).toBeNull();
    expect(result.error).toMatchObject({ code: 'parse_error', statusCode: status, requestId: 'from-header' });
  });

  it('retains the request ID for a malformed payload without response headers', async () => {
    const fetch = async () => Response.json({ data: { valid: 'false' }, meta });
    const { error } = await new Avatcado({ apiKey, fetch }).vat.validate({ vatNumber });
    expect(error?.requestId).toBe('r');
  });

  it('retains new fields without filling absent consultation numbers', async () => {
    const fetch = async () => Response.json({
      data: { ...vat, extra_object: { extra_key: 2 } },
      meta: { ...meta, source: 'new_register', new_value: false },
    });
    const result = await new Avatcado({ apiKey, fetch }).vat.validate({ vatNumber });
    expect(result.data).toMatchObject({
      data: { valid: false, extraObject: { extraKey: 2 } },
      meta: { newValue: false, source: 'new_register', cached: null, mode: null },
    });
    expect(result.data?.data).not.toHaveProperty('consultationNumber');
  });

  it('preserves GST batch metadata and distinguishes rejected items from completed negative answers', async () => {
    const fetch = async () => Response.json({
      data: {
        results: [
          { data: { ...vat, vat_number: 'AU51824753556', country_code: 'AU' }, meta: { source: 'abr', fresh: true } },
          { error: { code: 'upstream_unavailable', message: 'Down', vat_number: 'DE999999999' } },
        ],
        summary: { total: 2, succeeded: 1, failed: 1 },
      },
      meta: { ...meta, new_meta: 'present' },
    });
    const { data } = await new Avatcado({ apiKey, fetch }).vat.validateBatch({ vatNumbers: ['AU51824753556', 'DE999999999'] });
    expect(data?.meta).toMatchObject({ newMeta: 'present' });
    expect(data?.meta).not.toHaveProperty('source');
    const [checked, outage] = data!.data.results;
    expect(isBatchSuccess(checked!) && checked!.data.valid).toBe(false);
    expect(checked?.meta).toMatchObject({ source: 'abr', fresh: true });
    expect(outage).toMatchObject({ error: { code: 'upstream_unavailable', vatNumber: 'DE999999999' } });
  });
});
