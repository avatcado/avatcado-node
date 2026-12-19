import {
  AvatcadoError,
  AuthenticationError,
  ValidationError,
  RateLimitError,
  UpstreamError,
} from './errors.js';
import { asRecord } from './parse.js';
import type { ErrorCode, RateLimitInfo } from './types.js';

// Do not interpolate a remote message, URL, status text or exception into an Error.
// They can contain credentials, submitted numbers or a complete upstream response.
const messages: Record<ErrorCode, string> = {
  unauthorized: 'Check the API key used by this server.',
  forbidden: 'This key cannot perform that operation.',
  tier_insufficient: 'This operation requires a Pro or Business plan.',
  key_revoked: 'Replace the revoked API key.',
  key_limit_reached: 'The API key limit has been reached.',
  invalid_eori_format: 'Check the EORI country prefix and format.',
  invalid_vat_format: 'Check the VAT or GST country prefix and format.',
  missing_parameter: 'Supply the required request fields.',
  validation_error: 'Check the request fields and values.',
  invalid_json: 'The request body must be valid JSON.',
  rate_limit_exceeded: 'Monthly quota exhausted. Check the reset time before retrying.',
  burst_limit_exceeded: 'Request rate exceeded. Wait before retrying.',
  upstream_unavailable: 'The registry is unavailable. Try the check later.',
  upstream_member_state_unavailable: 'The member state registry is unavailable. Try the check later.',
  internal_error: 'The service could not complete this request.',
  not_found: 'The requested resource was not found.',
  webhook_not_configured: 'Configure and enable the webhook first.',
};

function integerHeader(headers: Headers, name: string): number | null {
  const value = headers.get(name);
  if (!value || !/^\d+$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

function retryAfter(headers: Headers): number | null {
  const value = headers.get('retry-after');
  if (!value || !/^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)) {
    return integerHeader(headers, 'retry-after');
  }
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, Math.ceil((timestamp - Date.now()) / 1000)) : null;
}

export function parseRateLimitHeaders(headers: Headers): RateLimitInfo {
  return {
    limit: integerHeader(headers, 'x-ratelimit-limit'),
    remaining: integerHeader(headers, 'x-ratelimit-remaining'),
    reset: headers.get('x-ratelimit-reset'),
    retryAfter: retryAfter(headers),
    burstLimit: integerHeader(headers, 'x-burst-limit'),
    burstRemaining: integerHeader(headers, 'x-burst-remaining'),
  };
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function issues(value: unknown): AvatcadoError['details'] {
  if (!Array.isArray(value)) return null;
  const details = [];
  for (const item of value) {
    const { field, message } = asRecord(item);
    if (typeof field !== 'string' || typeof message !== 'string') return null;
    details.push({ field, message });
  }
  return details;
}

export function responseError(response: Response, body: unknown, fallbackId?: string): AvatcadoError {
  const { status, headers } = response;
  const envelope = asRecord(body);
  const meta = asRecord(envelope.meta);
  const raw = asRecord(envelope.error ?? envelope);
  const rateLimit = parseRateLimitHeaders(headers);
  const { retryAfter } = rateLimit;
  const requestId = text(meta.request_id) || headers.get('x-request-id') || fallbackId || null;
  const legacyValidation = status === 400 && envelope.success === false && raw.name === 'ZodError';
  const machineCode = typeof raw.code === 'string' && /^(?!(?:avat|vtly|whsec)_)[a-z][a-z_]{0,80}$/.test(raw.code)
    ? raw.code : 'unknown_error';
  const code = legacyValidation ? 'validation_error' : machineCode;
  const message = Object.hasOwn(messages, code) ? messages[code as ErrorCode] : 'HTTP ' + status;
  const docsUrl = raw.docs_url === 'https://docs.avatcado.com/errors/' + code ? raw.docs_url : '';
  const vat = text(raw.vat_number);
  const requester = text(raw.requester_vat_number);
  const args = [message, code, status, requestId, docsUrl] as const;
  let error: AvatcadoError;

  switch (code) {
    case 'unauthorized':
    case 'tier_insufficient':
    case 'forbidden':
    case 'key_revoked':
      error = new AuthenticationError(...args, vat, requester);
      break;
    case 'invalid_vat_format':
    case 'invalid_eori_format':
    case 'missing_parameter':
    case 'validation_error':
    case 'invalid_json':
      error = new ValidationError(...args, issues(raw.details), vat, requester);
      break;
    case 'rate_limit_exceeded':
    case 'burst_limit_exceeded': {
      const limited = new RateLimitError(...args, retryAfter, vat, requester);
      Object.assign(limited, {
        plan: ['free', 'pro', 'business'].includes(text(raw.plan) ?? '') ? raw.plan : null,
        limit: Number.isSafeInteger(raw.limit) ? raw.limit : null,
        resetsAt: text(raw.resets_at),
        upgradeUrl: raw.upgrade_url === 'https://www.avatcado.com/dashboard/billing' ||
          raw.upgrade_url === 'https://avatcado.com/dashboard/billing' ? raw.upgrade_url : null,
      });
      Object.defineProperty(limited, 'resetsAt', { enumerable: false });
      error = limited;
      break;
    }
    case 'upstream_unavailable':
    case 'upstream_member_state_unavailable':
      error = new UpstreamError(...args, retryAfter, vat, requester, text(meta.validation_id));
      break;
    default:
      error = new AvatcadoError(...args, issues(raw.details), vat, requester);
  }

  // Existing error constructors are positional and public.
  return Object.assign(error, { rateLimit, retryAfter, eoriNumber: text(raw.eori_number) });
}
