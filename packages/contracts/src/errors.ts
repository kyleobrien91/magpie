export const CONNECTOR_ERROR_CODES = [
  'AUTH_EXPIRED',
  'CHALLENGE_REQUIRED',
  'RATE_LIMITED',
  'LISTING_GONE',
  'UNSUPPORTED_CAPABILITY',
  'SCHEMA_DRIFT',
  'SEND_AMBIGUOUS',
  'TRANSIENT_NETWORK',
] as const;

export type ConnectorErrorCode = (typeof CONNECTOR_ERROR_CODES)[number];

export class ConnectorError extends Error {
  readonly code: ConnectorErrorCode;
  readonly retryable: boolean;
  readonly causeDetail?: string;

  constructor(
    code: ConnectorErrorCode,
    message: string,
    options?: { retryable?: boolean; causeDetail?: string; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'ConnectorError';
    this.code = code;
    this.retryable =
      options?.retryable ?? (code === 'RATE_LIMITED' || code === 'TRANSIENT_NETWORK');
    this.causeDetail = options?.causeDetail;
  }
}

export type HealthCheckStatus =
  | 'ok'
  | 'auth_expired'
  | 'challenge_required'
  | 'rate_limited'
  | 'degraded';

export type ConnectorHealthBucket = 'Healthy' | 'Degraded' | 'AuthRequired' | 'Disabled';

export function healthStatusToBucket(
  status: HealthCheckStatus,
  enabled = true,
): ConnectorHealthBucket {
  if (!enabled) {
    return 'Disabled';
  }
  switch (status) {
    case 'ok':
      return 'Healthy';
    case 'degraded':
    case 'rate_limited':
      return 'Degraded';
    case 'auth_expired':
    case 'challenge_required':
      return 'AuthRequired';
  }
}

export class ConflictError extends Error {
  readonly statusCode = 409;

  constructor(message: string) {
    super(message);
    this.name = 'ConflictError';
  }
}
