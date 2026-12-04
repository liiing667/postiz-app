import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

/**
 * Stable webhook delivery contract.
 *
 * The event identity, exact serialized body and signing timestamp are created
 * once for a platform event. Every automatic retry and manual replay rebuilds
 * the same headers/signature from those frozen values. The receiver can therefore
 * use `x-postiz-event-id` as an idempotency key instead of treating each retry
 * as a new resource.
 */

export const POSTIZ_WEBHOOK_SIGNATURE_VERSION = 'v1';
export const POSTIZ_WEBHOOK_EVENT_ID_HEADER = 'x-postiz-event-id';
export const POSTIZ_WEBHOOK_TIMESTAMP_HEADER = 'x-postiz-timestamp';
export const POSTIZ_WEBHOOK_SIGNATURE_HEADER = 'x-postiz-signature';
export const POSTIZ_WEBHOOK_SIGNATURE_VERSION_HEADER =
  'x-postiz-signature-version';

export const WEBHOOK_DELIVERY_QUEUED = 'QUEUED' as const;
export const WEBHOOK_DELIVERY_PENDING = 'PENDING' as const;
export const WEBHOOK_DELIVERING = 'DELIVERING' as const;
export const WEBHOOK_DELIVERY_SUCCESS = 'SUCCESS' as const;
export const WEBHOOK_DELIVERY_FAILED = 'FAILED' as const;
export const WEBHOOK_DELIVERY_CANCELLED = 'CANCELLED' as const;

export const WEBHOOK_EVENT_QUEUED = 'QUEUED' as const;
export const WEBHOOK_EVENT_DELIVERING = 'DELIVERING' as const;
export const WEBHOOK_EVENT_DELIVERED = 'DELIVERED' as const;
export const WEBHOOK_EVENT_PARTIAL = 'PARTIAL' as const;
export const WEBHOOK_EVENT_FAILED = 'FAILED' as const;
export const WEBHOOK_EVENT_CANCELLED = 'CANCELLED' as const;

export type WebhookDeliveryStatus =
  | typeof WEBHOOK_DELIVERY_QUEUED
  | typeof WEBHOOK_DELIVERY_PENDING
  | typeof WEBHOOK_DELIVERING
  | typeof WEBHOOK_DELIVERY_SUCCESS
  | typeof WEBHOOK_DELIVERY_FAILED
  | typeof WEBHOOK_DELIVERY_CANCELLED;

export type WebhookEventStatus =
  | typeof WEBHOOK_EVENT_QUEUED
  | typeof WEBHOOK_EVENT_DELIVERING
  | typeof WEBHOOK_EVENT_DELIVERED
  | typeof WEBHOOK_EVENT_PARTIAL
  | typeof WEBHOOK_EVENT_FAILED
  | typeof WEBHOOK_EVENT_CANCELLED;

export const DEFAULT_WEBHOOK_MAX_ATTEMPTS = 5;

export interface SignedWebhookWireOptions {
  eventId: string;
  rawBody: string;
  secret: string;
  timestamp?: string | number | Date;
}

export interface WebhookSignatureVerificationOptions {
  eventId?: string;
  timestamp: string | number;
  rawBody: string;
  secret: string;
  signature: string;
  /** Reject signatures older than this many seconds. Retries keep the original timestamp, so callers normally leave this unset. */
  maxAgeSeconds?: number;
  now?: number;
}

export function createWebhookEventId(): string {
  return `evt_${randomUUID()}`;
}

export function createWebhookSigningSecret(): string {
  return `whsec_${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '')}`;
}

export function toSignatureTimestamp(value: string | number | Date = new Date()): string {
  if (value instanceof Date) {
    return String(Math.floor(value.getTime() / 1000));
  }
  if (typeof value === 'number') {
    // Accept both milliseconds (Date.now()) and seconds.
    return String(value > 1_000_000_000_000 ? Math.floor(value / 1000) : Math.floor(value));
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? String(Math.floor(parsed)) : String(Math.floor(Date.now() / 1000));
}

export function hashWebhookBody(rawBody: string): string {
  return createHash('sha256').update(rawBody, 'utf8').digest('hex');
}

export function signWebhookRawBody(
  secret: string,
  timestamp: string,
  rawBody: string
): string {
  const signedContent = `${timestamp}.${rawBody}`;
  const signature = createHmac('sha256', secret).update(signedContent, 'utf8').digest('hex');
  return `${POSTIZ_WEBHOOK_SIGNATURE_VERSION}=${signature}`;
}

export function buildWebhookSignatureHeaders(
  options: SignedWebhookWireOptions
): Record<string, string> {
  const timestamp = toSignatureTimestamp(options.timestamp);
  return {
    [POSTIZ_WEBHOOK_EVENT_ID_HEADER]: options.eventId,
    [POSTIZ_WEBHOOK_TIMESTAMP_HEADER]: timestamp,
    [POSTIZ_WEBHOOK_SIGNATURE_HEADER]: signWebhookRawBody(
      options.secret,
      timestamp,
      options.rawBody
    ),
    [POSTIZ_WEBHOOK_SIGNATURE_VERSION_HEADER]: POSTIZ_WEBHOOK_SIGNATURE_VERSION,
  };
}

export function parseWebhookSignatureHeader(signature: string): {
  version: string;
  signature: string;
} | null {
  const match = /^([A-Za-z0-9_]+)=([A-Fa-f0-9]{64})$/.exec(String(signature || ''));
  if (!match) {
    return null;
  }
  return { version: match[1], signature: match[2].toLowerCase() };
}

export function verifyWebhookSignature(
  options: WebhookSignatureVerificationOptions
): boolean {
  try {
    const { timestamp, rawBody, secret, signature } = options;
    if (!secret || !rawBody || !timestamp || !signature) {
      return false;
    }

    const parsed = parseWebhookSignatureHeader(signature);
    if (!parsed || parsed.version !== POSTIZ_WEBHOOK_SIGNATURE_VERSION) {
      return false;
    }

    const normalizedTimestamp = toSignatureTimestamp(timestamp);
    if (options.maxAgeSeconds && options.maxAgeSeconds > 0) {
      const nowSeconds = Math.floor((options.now ?? Date.now()) / 1000);
      const age = nowSeconds - Number(normalizedTimestamp);
      if (!Number.isFinite(age) || age < -300 || age > options.maxAgeSeconds) {
        return false;
      }
    }

    const expectedHeader = signWebhookRawBody(secret, normalizedTimestamp, rawBody);
    const expected = Buffer.from(expectedHeader);
    const received = Buffer.from(
      `${POSTIZ_WEBHOOK_SIGNATURE_VERSION}=${parsed.signature}`
    );
    return expected.length === received.length && timingSafeEqual(expected, received);
  } catch {
    return false;
  }
}

export function isRetryableWebhookStatus(statusCode: number | null | undefined): boolean {
  // The delivery executor uses 0 for a network/timeout failure where no HTTP
  // response was received.
  if (statusCode === null || statusCode === undefined || statusCode === 0) {
    return true;
  }
  return (
    statusCode === 408 ||
    statusCode === 429 ||
    (statusCode >= 500 && statusCode < 600)
  );
}

export function getWebhookRetryDelayMs(attempt: number): number {
  const safeAttempt = Math.max(1, Math.min(DEFAULT_WEBHOOK_MAX_ATTEMPTS, Math.floor(attempt)));
  // Retryable attempts 1..4 schedule 1s, 2s, 4s, 8s. Attempt 5 is terminal
  // when the budget is exhausted; the durable sweep also respects nextAttemptAt.
  return Math.min(60_000, 1_000 * 2 ** (safeAttempt - 1));
}

export interface ResolveWebhookDeliveryStatusOptions {
  ok: boolean;
  statusCode?: number | null;
  attempt: number;
  maxAttempts?: number;
  /** A cancellation wins over a late HTTP result. */
  cancelled?: boolean;
}

export function resolveWebhookDeliveryStatus(
  options: ResolveWebhookDeliveryStatusOptions
): WebhookDeliveryStatus {
  if (options.cancelled) {
    return WEBHOOK_DELIVERY_CANCELLED;
  }

  if (
    options.ok &&
    typeof options.statusCode === 'number' &&
    options.statusCode >= 200 &&
    options.statusCode < 300
  ) {
    return WEBHOOK_DELIVERY_SUCCESS;
  }

  const maxAttempts = options.maxAttempts ?? DEFAULT_WEBHOOK_MAX_ATTEMPTS;
  if (options.attempt >= maxAttempts || !isRetryableWebhookStatus(options.statusCode)) {
    return WEBHOOK_DELIVERY_FAILED;
  }
  return WEBHOOK_DELIVERY_PENDING;
}

export function isTerminalWebhookDeliveryStatus(
  status: string
): status is WebhookDeliveryStatus {
  return (
    status === WEBHOOK_DELIVERY_SUCCESS ||
    status === WEBHOOK_DELIVERY_FAILED ||
    status === WEBHOOK_DELIVERY_CANCELLED
  );
}

interface DeliveryStatusLike {
  status: string;
}

export function aggregateWebhookEventStatus(
  deliveries: DeliveryStatusLike[]
): WebhookEventStatus {
  if (!deliveries.length) {
    return WEBHOOK_EVENT_QUEUED;
  }

  const statuses = deliveries.map((delivery) => delivery.status);
  if (statuses.every((status) => status === WEBHOOK_DELIVERY_SUCCESS)) {
    return WEBHOOK_EVENT_DELIVERED;
  }
  if (statuses.every((status) => status === WEBHOOK_DELIVERY_CANCELLED)) {
    return WEBHOOK_EVENT_CANCELLED;
  }
  if (statuses.some((status) => status === WEBHOOK_DELIVERING)) {
    return WEBHOOK_EVENT_DELIVERING;
  }
  if (
    statuses.some(
      (status) =>
        status === WEBHOOK_DELIVERY_QUEUED || status === WEBHOOK_DELIVERY_PENDING
    )
  ) {
    return WEBHOOK_EVENT_QUEUED;
  }
  if (
    statuses.some((status) => status === WEBHOOK_DELIVERY_CANCELLED) &&
    statuses.some((status) => status === WEBHOOK_DELIVERY_SUCCESS)
  ) {
    return WEBHOOK_EVENT_PARTIAL;
  }
  if (
    statuses.some((status) => status === WEBHOOK_DELIVERY_SUCCESS) ||
    statuses.some((status) => status === WEBHOOK_DELIVERY_CANCELLED)
  ) {
    return WEBHOOK_EVENT_PARTIAL;
  }
  return WEBHOOK_EVENT_FAILED;
}

export function truncateWebhookText(value: string | null | undefined, max = 2000): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return value.length > max ? `${value.slice(0, max)}…` : value;
}
