import {
  BaseCommunicationProvider,
  CreateDraftParams,
  CreateDraftResult,
  ForwardMessageParams,
  ForwardMessageResult,
  GetMessagesParams,
  GetMessagesResult,
  MessageResult,
  ProcessedMessage,
  ProviderCredentialsBase,
  ProviderOperation,
  ReplyToMessageParams,
  ReplyToMessageResult,
  resolveCredentialValue,
} from '@memberjunction/communication-types';
import { LogError, LogStatus } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import * as Config from './config';
import {
  BuildVapidAuthorizationHeader,
  EncryptWebPushPayload,
  ValidateVapidKeys,
  ValidateWebPushEndpointUrl,
  type WebPushSubscriptionPayload,
} from './vapid';

/** Sentinel error token emitted on HTTP 404 / 410 Gone responses so NotificationEngine deactivates stale subscriptions. */
export const WEB_PUSH_ERROR_SUBSCRIPTION_EXPIRED = 'WebPushSubscriptionExpired';

/** Returns `true` when a Web Push provider error indicates an HTTP 404 or 410 Gone expired subscription. */
export function IsWebPushSubscriptionExpiredError(errorMessage: string | null | undefined): boolean {
  if (!errorMessage) {
    return false;
  }
  const lower = errorMessage.toLowerCase();
  return (
    lower.includes(WEB_PUSH_ERROR_SUBSCRIPTION_EXPIRED.toLowerCase()) ||
    lower.includes('http 410') ||
    lower.includes('http 404')
  );
}

/** Per-request or server-configured VAPID credentials for Web Push. */
export interface WebPushCredentials extends ProviderCredentialsBase {
  subject?: string;
  publicKey?: string;
  privateKey?: string;
  ttlSeconds?: number;
}

interface ResolvedWebPushCredentials {
  subject: string;
  publicKey: string;
  privateKey: string;
  ttlSeconds: number;
}

/**
 * Web Push notification provider (`@memberjunction/communication-web-push`) implementing
 * RFC 8291 (`aes128gcm`) payload encryption and RFC 8292 VAPID ES256 authentication using
 * built-in Node.js `node:crypto` + `fetch` (zero external crypto dependencies).
 *
 * - Fails closed when VAPID credentials are incomplete or malformed.
 * - Rejects non-HTTPS / private-network endpoints (SSRF protection).
 * - Reports HTTP 404 / 410 Gone with {@link WEB_PUSH_ERROR_SUBSCRIPTION_EXPIRED} so
 *   `NotificationEngine` automatically sets `UserPushDevice.IsActive = false`.
 */
@RegisterClass(BaseCommunicationProvider, 'Web Push')
export class WebPushProvider extends BaseCommunicationProvider {
  public override getSupportedOperations(): ProviderOperation[] {
    return ['SendSingleMessage'];
  }

  public override async SendSingleMessage(
    message: ProcessedMessage,
    credentials?: WebPushCredentials,
  ): Promise<MessageResult> {
    try {
      const creds = this.resolveCredentials(credentials);
      const subscription = this.extractSubscription(message);
      const endpointUrl = ValidateWebPushEndpointUrl(subscription.endpoint);
      const payloadJson = this.buildWirePayload(message);
      const encryptedBody = EncryptWebPushPayload(payloadJson, subscription.keys.p256dh, subscription.keys.auth);
      const authHeader = BuildVapidAuthorizationHeader(endpointUrl, creds.subject, creds.publicKey, creds.privateKey);
      const headers = this.buildHeaders(authHeader, creds.ttlSeconds, message);

      const response = await fetch(endpointUrl.toString(), {
        method: 'POST',
        headers,
        body: new Uint8Array(encryptedBody),
      });

      if (response.status === 404 || response.status === 410) {
        const bodyText = await safeReadResponseText(response);
        const errorMsg = `${WEB_PUSH_ERROR_SUBSCRIPTION_EXPIRED} (HTTP ${response.status})${bodyText ? `: ${bodyText}` : ''}`;
        LogStatus(`[WebPushProvider] Subscription expired (${response.status}) for host ${endpointUrl.host}.`);
        return { Message: message, Success: false, Error: errorMsg };
      }

      if (!response.ok) {
        const bodyText = await safeReadResponseText(response);
        const errorMsg = `Web Push service returned HTTP ${response.status}${bodyText ? `: ${bodyText}` : ''}`;
        LogError(`[WebPushProvider] ${errorMsg}`);
        return { Message: message, Success: false, Error: errorMsg };
      }

      return { Message: message, Success: true, Error: '' };
    } catch (error: unknown) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      LogError(`[WebPushProvider] SendSingleMessage failed: ${errorMsg}`);
      return { Message: message, Success: false, Error: errorMsg };
    }
  }

  public override async GetMessages(_params: GetMessagesParams, _credentials?: WebPushCredentials): Promise<GetMessagesResult> {
    return { Success: false, ErrorMessage: 'Web Push provider does not support GetMessages.', Messages: [] };
  }

  public override async ForwardMessage(_params: ForwardMessageParams, _credentials?: WebPushCredentials): Promise<ForwardMessageResult> {
    return { Success: false, ErrorMessage: 'Web Push provider does not support ForwardMessage.' };
  }

  public override async ReplyToMessage(_params: ReplyToMessageParams, _credentials?: WebPushCredentials): Promise<ReplyToMessageResult> {
    return { Success: false, ErrorMessage: 'Web Push provider does not support ReplyToMessage.' };
  }

  public override async CreateDraft(_params: CreateDraftParams, _credentials?: WebPushCredentials): Promise<CreateDraftResult> {
    return { Success: false, ErrorMessage: 'Web Push provider does not support CreateDraft.' };
  }

  private resolveCredentials(credentials?: WebPushCredentials): ResolvedWebPushCredentials {
    const disableFallback = credentials?.disableEnvironmentFallback ?? false;
    const subject = resolveCredentialValue(credentials?.subject, Config.VAPID_SUBJECT, disableFallback) ?? '';
    const publicKey = resolveCredentialValue(credentials?.publicKey, Config.VAPID_PUBLIC_KEY, disableFallback) ?? '';
    const privateKey = resolveCredentialValue(credentials?.privateKey, Config.VAPID_PRIVATE_KEY, disableFallback) ?? '';
    const ttlSeconds =
      typeof credentials?.ttlSeconds === 'number' && Number.isFinite(credentials.ttlSeconds) && credentials.ttlSeconds >= 0
        ? Math.floor(credentials.ttlSeconds)
        : Config.WEB_PUSH_DEFAULT_TTL_SECONDS;

    if (!subject.trim() || !publicKey.trim() || !privateKey.trim()) {
      throw new Error(
        'Web Push VAPID credentials are not configured. Set notifications.webPush (subject, publicKey, privateKey) or VAPID_SUBJECT / VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY.',
      );
    }
    ValidateVapidKeys(subject, publicKey, privateKey);
    return {
      subject: subject.trim(),
      publicKey: publicKey.trim(),
      privateKey: privateKey.trim(),
      ttlSeconds,
    };
  }

  private extractSubscription(message: ProcessedMessage): WebPushSubscriptionPayload {
    const context = message.ContextData as Record<string, unknown> | undefined;
    const rawSub = context?.webPushSubscription ?? context?.subscriptionData;
    const parsed = parseSubscriptionObject(rawSub, message.To);
    if (!parsed) {
      throw new Error('Web Push message is missing valid SubscriptionData (endpoint, keys.p256dh, keys.auth).');
    }
    return parsed;
  }

  private buildWirePayload(message: ProcessedMessage): string {
    const context = message.ContextData as Record<string, unknown> | undefined;
    const pushData = (context?.pushData ?? context?.data) as Record<string, unknown> | undefined;
    const notificationId =
      typeof pushData?.notificationId === 'string' && pushData.notificationId.trim().length > 0
        ? pushData.notificationId.trim()
        : undefined;
    const tag =
      typeof context?.webPushTag === 'string' && context.webPushTag.trim().length > 0
        ? context.webPushTag.trim()
        : notificationId
          ? `mj-notif:${notificationId.toLowerCase()}`
          : undefined;
    const url =
      typeof pushData?.inboxUrl === 'string' && pushData.inboxUrl.trim().length > 0
        ? pushData.inboxUrl.trim()
        : notificationId
          ? `/app/inbox?notification=${encodeURIComponent(notificationId)}`
          : '/app/inbox';

    const payload: Record<string, unknown> = {
      id: notificationId ?? `mj-webpush-${Date.now()}`,
      title: message.ProcessedSubject || message.Subject || 'MemberJunction',
      body: message.ProcessedBody || message.Body || '',
      url,
    };
    if (tag) {
      payload.tag = tag;
    }
    if (context?.webPushSilent === true) {
      payload.silent = true;
    }
    if (typeof context?.webPushAction === 'string') {
      payload.action = context.webPushAction;
    }
    if (typeof context?.pushBadge === 'number' && Number.isFinite(context.pushBadge) && context.pushBadge >= 0) {
      payload.unreadCount = Math.floor(context.pushBadge);
    }
    if (pushData && typeof pushData === 'object') {
      payload.data = pushData;
    }
    return JSON.stringify(payload);
  }

  private buildHeaders(
    authHeader: string,
    ttlSeconds: number,
    message: ProcessedMessage,
  ): Record<string, string> {
    const context = message.ContextData as Record<string, unknown> | undefined;
    const urgency = resolveWebPushUrgency(context?.pushPriority);
    const headers: Record<string, string> = {
      Authorization: authHeader,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(ttlSeconds),
      Urgency: urgency,
    };
    if (typeof context?.webPushTag === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(context.webPushTag)) {
      headers.Topic = context.webPushTag;
    }
    return headers;
  }
}

function parseSubscriptionObject(raw: unknown, fallbackEndpoint: string): WebPushSubscriptionPayload | null {
  let obj: Record<string, unknown> | null = null;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }
  if (!obj) {
    return null;
  }
  const endpoint =
    typeof obj.endpoint === 'string' && obj.endpoint.trim().length > 0
      ? obj.endpoint.trim()
      : fallbackEndpoint?.trim() ?? '';
  const keys = obj.keys as Record<string, unknown> | undefined;
  const p256dh = typeof keys?.p256dh === 'string' ? keys.p256dh.trim() : '';
  const auth = typeof keys?.auth === 'string' ? keys.auth.trim() : '';
  if (!endpoint || !p256dh || !auth) {
    return null;
  }
  return { endpoint, keys: { p256dh, auth } };
}

function resolveWebPushUrgency(priority: unknown): 'high' | 'normal' | 'low' {
  if (priority === 'high' || priority === 'High') {
    return 'high';
  }
  if (priority === 'low' || priority === 'Low') {
    return 'low';
  }
  return 'normal';
}

async function safeReadResponseText(response: Response): Promise<string> {
  try {
    const text = await response.text();
    return text.trim().slice(0, 300);
  } catch {
    return '';
  }
}
