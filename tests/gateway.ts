/** Only the local gateway receives these synthetic requests. Never discover a remote host. */
export function gatewayUrl(value: string | undefined): string {
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/?$/.exec(value ?? '');
  if (!match || Number(match[1]) > 65535) {
    throw new Error('Set AVATCADO_BASE_URL to http://127.0.0.1:PORT for the local test gateway.');
  }
  return 'http://127.0.0.1:' + match[1];
}
