import { describe, expect, it } from 'vitest';
import { gatewayUrl } from './gateway.js';

describe('opt-in integration checks', () => {
  it.each([
    undefined, '', 'https://api.avatcado.com', 'https://example.com', 'http://localhost:8787',
    'http://127.0.0.1', 'http://127.0.0.1:0', 'http://127.0.0.1:65536', 'http://127.1:4000',
    'http://127.0.0.1:4000@api.avatcado.com', 'http://api.avatcado.com@127.0.0.1:4000',
    'http://127.0.0.1:4000/path', 'http://127.0.0.1:4000/?x=1', 'http://127.0.0.1:4000#host',
  ])('refuses %s before making a request', (url) => {
    expect(() => gatewayUrl(url)).toThrow('AVATCADO_BASE_URL');
  });

  it('accepts a loopback gateway only with an explicit port', () => {
    expect(gatewayUrl('http://127.0.0.1:8787/')).toBe('http://127.0.0.1:8787');
  });
});
