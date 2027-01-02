import {
  AUTO_SUBMITTED_HEADER,
  NOTIFICATION_HMAC_HEADER,
  NOTIFICATION_ID_HEADER,
  VerifyNotificationEmailHmac,
} from '@memberjunction/notifications';

/**
 * Strict allowlist of RFC 5322 headers permitted to flow through `ExtraHeaders` on outbound
 * notification emails sent via Agent Inbox accounts (Opus R2-H2). Blocks header injection such as
 * `Bcc`, `Cc`, `From`, `Reply-To`, `Sender`, or `Content-Type`.
 */
const ALLOWED_EXTRA_OUTBOUND_HEADERS: ReadonlyMap<string, string> = new Map([
  [NOTIFICATION_ID_HEADER.toLowerCase(), NOTIFICATION_ID_HEADER],
  [NOTIFICATION_HMAC_HEADER.toLowerCase(), NOTIFICATION_HMAC_HEADER],
  [AUTO_SUBMITTED_HEADER.toLowerCase(), AUTO_SUBMITTED_HEADER],
]);

/**
 * Filters a candidate `ExtraHeaders` map down to the strict notification header allowlist
 * (`X-MJ-Notification-ID`, `X-MJ-Notification-HMAC`, `Auto-Submitted`), stripping CR/LF characters.
 * Returns `undefined` when no allowlisted headers remain.
 */
export function SanitizeAllowedOutboundNotificationHeaders(
  rawHeaders: Record<string, unknown> | null | undefined,
): Record<string, string> | undefined {
  if (!rawHeaders || typeof rawHeaders !== 'object' || Array.isArray(rawHeaders)) {
    return undefined;
  }
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawHeaders)) {
    const canonical = ALLOWED_EXTRA_OUTBOUND_HEADERS.get(k.trim().toLowerCase());
    if (!canonical || typeof v !== 'string') {
      continue;
    }
    const safeVal = v.replace(/[\r\n\0]/g, '').trim();
    if (safeVal.length > 0) {
      clean[canonical] = safeVal;
    }
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

/**
 * Structured notification deduplication metadata persisted inside `MJ: Inbox Messages.MetadataJSON`
 * under the `mjNotification` key when an inbound synced email carries MJ notification headers.
 */
export interface InboxMessageNotificationDedupMetadata {
  readonly notificationId: string;
  readonly hmac: string;
}

/**
 * Extracts `X-MJ-Notification-ID` and `X-MJ-Notification-HMAC` from email header pairs
 * (Gmail `payload.headers` or MS Graph `internetMessageHeaders`) and verifies the HMAC
 * before returning metadata. Fails closed (`null`) if either header is missing or invalid.
 */
export function ExtractVerifiedNotificationDedupFromHeaders(
  headers: ReadonlyArray<{ name?: unknown; value?: unknown }> | null | undefined,
  hmacSecret?: string | null,
): InboxMessageNotificationDedupMetadata | null {
  if (!headers || headers.length === 0) {
    return null;
  }
  const idKey = NOTIFICATION_ID_HEADER.toLowerCase();
  const hmacKey = NOTIFICATION_HMAC_HEADER.toLowerCase();
  let notificationId: string | null = null;
  let hmac: string | null = null;

  for (const h of headers) {
    if (!h || typeof h !== 'object') continue;
    const name = typeof h.name === 'string' ? h.name.trim().toLowerCase() : '';
    const value = typeof h.value === 'string' ? h.value.trim() : '';
    if (!name || !value) continue;
    if (name === idKey && !notificationId) {
      notificationId = value;
    } else if (name === hmacKey && !hmac) {
      hmac = value;
    }
  }

  if (!notificationId || !hmac) {
    return null;
  }
  if (!VerifyNotificationEmailHmac(notificationId, hmac, hmacSecret)) {
    return null;
  }
  return { notificationId, hmac };
}

/**
 * Parses and re-verifies `mjNotification` metadata from an `MJ: Inbox Messages.MetadataJSON` string.
 * Re-verifying the HMAC at read-time prevents crafted/forged JSON without a valid HMAC from
 * suppressing legitimate email threads.
 */
export function ParseVerifiedNotificationDedupFromMetadata(
  metadataJson: string | null | undefined,
  hmacSecret?: string | null,
): string | null {
  if (!metadataJson || !metadataJson.trim()) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const raw = (parsed as Record<string, unknown>)['mjNotification'];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return null;
    }
    const rec = raw as Record<string, unknown>;
    const notificationId = typeof rec['notificationId'] === 'string' ? rec['notificationId'].trim() : '';
    const hmac = typeof rec['hmac'] === 'string' ? rec['hmac'].trim() : '';
    if (!notificationId || !hmac) {
      return null;
    }
    if (!VerifyNotificationEmailHmac(notificationId, hmac, hmacSecret)) {
      return null;
    }
    return notificationId;
  } catch {
    return null;
  }
}

export interface NotificationEmailDedupEvaluationInput {
  /** Number of messages currently in the thread (`MJInboxThreadEntity.MessageCount`). */
  readonly MessageCount: number;
  /** `MetadataJSON` of the single message in the thread (when `MessageCount === 1`). */
  readonly SingleMessageMetadataJSON: string | null | undefined;
  /** Lowercased set of `MJ: User Notifications.ID` values owned by the calling user. */
  readonly OwnedNotificationIdsLower: ReadonlySet<string>;
  /** Optional HMAC secret override (defaults to `process.env.INBOX_HMAC_SECRET`). */
  readonly HmacSecret?: string | null;
}

/**
 * Determines whether a synced email thread should be suppressed in combined Unified Inbox feeds
 * because it is an un-replied email mirror of a notification already owned by the caller.
 *
 * Guarantees:
 * - Single-message only (`MessageCount === 1`): as soon as ANY human replies (`MessageCount > 1`),
 *   the email thread immediately reappears in the feed.
 * - Cryptographically authenticated: requires valid `X-MJ-Notification-HMAC`.
 * - Owner-scoped: caller must own the referenced `MJ: User Notifications` row.
 */
export function ShouldSuppressEmailThreadForNotification(
  input: NotificationEmailDedupEvaluationInput,
): { Suppressed: boolean; NotificationID: string | null } {
  if (input.MessageCount !== 1) {
    return { Suppressed: false, NotificationID: null };
  }
  const verifiedId = ParseVerifiedNotificationDedupFromMetadata(
    input.SingleMessageMetadataJSON,
    input.HmacSecret,
  );
  if (!verifiedId) {
    return { Suppressed: false, NotificationID: null };
  }
  if (!input.OwnedNotificationIdsLower.has(verifiedId.toLowerCase())) {
    return { Suppressed: false, NotificationID: null };
  }
  return { Suppressed: true, NotificationID: verifiedId };
}
