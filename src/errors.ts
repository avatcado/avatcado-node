import type { ClientErrorCode, ErrorCode, RateLimitInfo } from './types.js';

export class AvatcadoError extends Error {
  /** Known codes autocomplete while allowing future server codes. */
  readonly code: ErrorCode | ClientErrorCode | (string & {});
  readonly statusCode: number;
  /** Rate limit headers on an HTTP error. Null when no response arrived. */
  readonly rateLimit: RateLimitInfo | null = null;
  readonly requestId: string | null;
  readonly docsUrl: string;
  readonly details: Array<{ field: string; message: string }> | null;
  readonly vatNumber: string | null;
  readonly requesterVatNumber: string | null;
  /**
   * The normalized EORI number from the request, echoed by the API on errors from
   * `eori.validate()`. `null` on every other error.
   */
  readonly eoriNumber: string | null = null;
  /**
   * Seconds the API asks you to wait before retrying, from the `Retry-After` header.
   * `null` when the response carried none, and on client-side errors.
   */
  readonly retryAfter: number | null = null;

  constructor(
    message: string,
    code: string,
    statusCode: number,
    requestId: string | null,
    docsUrl: string,
    details: Array<{ field: string; message: string }> | null = null,
    vatNumber: string | null = null,
    requesterVatNumber: string | null = null,
  ) {
    super(message);
    this.name = 'AvatcadoError';
    this.code = code;
    this.statusCode = statusCode;
    this.requestId = requestId;
    this.docsUrl = docsUrl;
    this.details = details;
    this.vatNumber = vatNumber;
    this.requesterVatNumber = requesterVatNumber;

    // Preserve direct property access for existing callers without exposing request
    // context to common serializers, console inspection or object spread.
    for (const field of ['requestId', 'docsUrl', 'details', 'vatNumber', 'requesterVatNumber', 'eoriNumber', 'rateLimit']) {
      Object.defineProperty(this, field, { enumerable: false });
    }
  }
}

export class AuthenticationError extends AvatcadoError {
  constructor(
    message: string,
    code: string,
    statusCode: number,
    requestId: string | null,
    docsUrl: string,
    vatNumber: string | null = null,
    requesterVatNumber: string | null = null,
  ) {
    super(message, code, statusCode, requestId, docsUrl, null, vatNumber, requesterVatNumber);
    this.name = 'AuthenticationError';
  }
}

export class ValidationError extends AvatcadoError {
  constructor(
    message: string,
    code: string,
    statusCode: number,
    requestId: string | null,
    docsUrl: string,
    details: Array<{ field: string; message: string }> | null = null,
    vatNumber: string | null = null,
    requesterVatNumber: string | null = null,
  ) {
    super(message, code, statusCode, requestId, docsUrl, details, vatNumber, requesterVatNumber);
    this.name = 'ValidationError';
  }
}

export class RateLimitError extends AvatcadoError {
  readonly plan: 'free' | 'pro' | 'business' | null = null;
  readonly limit: number | null = null;
  readonly resetsAt: string | null = null;
  readonly upgradeUrl: string | null = null;
  readonly retryAfter: number | null;

  constructor(
    message: string,
    code: string,
    statusCode: number,
    requestId: string | null,
    docsUrl: string,
    retryAfter: number | null,
    vatNumber: string | null = null,
    requesterVatNumber: string | null = null,
  ) {
    super(message, code, statusCode, requestId, docsUrl, null, vatNumber, requesterVatNumber);
    this.name = 'RateLimitError';
    this.retryAfter = retryAfter;
  }
}

export class UpstreamError extends AvatcadoError {
  readonly retryAfter: number | null;
  readonly validationId: string | null;

  constructor(
    message: string,
    code: string,
    statusCode: number,
    requestId: string | null,
    docsUrl: string,
    retryAfter: number | null,
    vatNumber: string | null = null,
    requesterVatNumber: string | null = null,
    validationId: string | null = null,
  ) {
    super(message, code, statusCode, requestId, docsUrl, null, vatNumber, requesterVatNumber);
    this.name = 'UpstreamError';
    this.retryAfter = retryAfter;
    this.validationId = validationId;
    Object.defineProperty(this, 'validationId', { enumerable: false });
  }
}
