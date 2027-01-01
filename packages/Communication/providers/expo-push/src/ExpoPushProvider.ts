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
  ReplyToMessageParams,
  ReplyToMessageResult,
  resolveCredentialValue,
  ProviderOperation
} from "@memberjunction/communication-types";
import { RegisterClass } from "@memberjunction/global";
import { LogError, LogStatus } from "@memberjunction/core";
import * as Config from "./config";

/** Expo push receipt error code indicating the device token is no longer valid and should be deactivated. */
export const EXPO_ERROR_DEVICE_NOT_REGISTERED = 'DeviceNotRegistered';

/**
 * Returns `true` when an Expo Push API error message indicates that the recipient token
 * is no longer registered with APNs/FCM and should be deactivated.
 */
export function IsExpoDeviceNotRegisteredError(errorMessage: string | null | undefined): boolean {
  if (!errorMessage) {
    return false;
  }
  return errorMessage.toLowerCase().includes(EXPO_ERROR_DEVICE_NOT_REGISTERED.toLowerCase());
}

/**
 * Credentials for the Expo Push provider.
 * Extends {@link ProviderCredentialsBase} to support per-request credential override.
 *
 * @remarks
 * All fields are optional. The Expo Push API can be called anonymously; supplying
 * an `accessToken` simply raises rate limits and enables enhanced push security.
 * The provider therefore degrades gracefully when no token is available.
 */
export interface ExpoPushCredentials extends ProviderCredentialsBase {
  /** Optional Expo access token used as a Bearer token for higher rate limits. */
  accessToken?: string;
}

/**
 * Resolved Expo credentials after merging request credentials with environment fallback.
 */
interface ResolvedExpoPushCredentials {
  /** Empty string when no token is configured; the provider still sends without it. */
  accessToken: string;
}

const EXPO_PUSH_REQUEST_TIMEOUT_MS = 10_000; // 10s network timeout so stalled Expo Push API calls cannot hang notification workers
const EXPO_RECEIPTS_MAX_BATCH_SIZE = 300; // Conservative batch chunk well below Expo's 1000-ticket per-request cap

/** iOS 15+ notification interruption level supported by Expo Push -> APNs. */
export type ExpoInterruptionLevel = 'passive' | 'active' | 'time-sensitive' | 'critical';

/** Single async delivery receipt returned by Expo's `/push/getReceipts` API. */
export interface ExpoPushReceipt {
  status: 'ok' | 'error';
  message?: string;
  details?: Record<string, unknown>;
}

/** Result returned by {@link GetExpoPushReceipts}. */
export interface ExpoPushReceiptsResult {
  Success: boolean;
  Receipts: Record<string, ExpoPushReceipt>;
  ErrorMessage?: string;
}

/**
 * Queries Expo's Push Receipts API (`/push/getReceipts`) for previously returned push ticket IDs,
 * chunking large batches safely and returning per-ticket delivery outcomes (such as async
 * `DeviceNotRegistered` errors from APNs/FCM).
 */
export async function GetExpoPushReceipts(
  ticketIds: readonly string[],
  credentials?: ExpoPushCredentials,
): Promise<ExpoPushReceiptsResult> {
  const uniqueIds = Array.from(
    new Set(ticketIds.map((id) => (typeof id === 'string' ? id.trim() : '')).filter((id) => id.length > 0)),
  );
  if (uniqueIds.length === 0) {
    return { Success: true, Receipts: {} };
  }

  const disableFallback = credentials?.disableEnvironmentFallback ?? false;
  const accessToken = resolveCredentialValue(credentials?.accessToken, Config.EXPO_ACCESS_TOKEN, disableFallback) || '';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    'Accept-Encoding': 'gzip, deflate',
  };
  if (accessToken) {
    headers['Authorization'] = `Bearer ${accessToken}`;
  }

  const receipts: Record<string, ExpoPushReceipt> = {};
  try {
    for (let i = 0; i < uniqueIds.length; i += EXPO_RECEIPTS_MAX_BATCH_SIZE) {
      const batch = uniqueIds.slice(i, i + EXPO_RECEIPTS_MAX_BATCH_SIZE);
      const response = await fetch(Config.EXPO_PUSH_RECEIPTS_API_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ids: batch }),
        redirect: 'manual',
        signal: AbortSignal.timeout(EXPO_PUSH_REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        return {
          Success: false,
          Receipts: receipts,
          ErrorMessage: `Expo Push Receipts API returned HTTP ${response.status} ${response.statusText}`,
        };
      }
      const json = (await response.json()) as {
        data?: Record<string, ExpoPushReceipt>;
        errors?: ExpoPushRequestError[];
      };
      if (json.errors && json.errors.length > 0) {
        const errorText = json.errors.map((e) => e.message || e.code || 'Unknown error').join('; ');
        return {
          Success: false,
          Receipts: receipts,
          ErrorMessage: `Expo Push Receipts API error: ${errorText}`,
        };
      }
      if (json.data && typeof json.data === 'object') {
        for (const [id, receipt] of Object.entries(json.data)) {
          receipts[id] = receipt;
        }
      }
    }
    return { Success: true, Receipts: receipts };
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    LogError(`[ExpoPushProvider] GetExpoPushReceipts failed: ${errorMessage}`);
    return { Success: false, Receipts: receipts, ErrorMessage: errorMessage };
  }
}

/**
 * The JSON payload sent to the Expo Push API for a single notification.
 * Mirrors the shape documented at https://docs.expo.dev/push-notifications/sending-notifications/.
 */
interface ExpoPushPayload {
  /** The recipient Expo push token (e.g. `ExponentPushToken[xxxxxxxx]`). */
  to: string;
  /** The notification title (mapped from the framework message subject). */
  title?: string;
  /** The notification body text (omitted for silent `_contentAvailable` pushes). */
  body?: string;
  /** Arbitrary JSON data delivered alongside the notification. */
  data?: Record<string, unknown>;
  /** Optional sound to play on iOS/Android (e.g. `'default'`). */
  sound?: string;
  /** Optional iOS unread badge count. */
  badge?: number;
  /** Optional Android notification channel ID (`mj-high` | `mj-default` | `mj-low`). */
  channelId?: string;
  /** Optional delivery priority (`'default' | 'normal' | 'high'`). */
  priority?: 'default' | 'normal' | 'high';
  /** Optional iOS 15+ interruption level (`passive` | `active` | `time-sensitive` | `critical`). */
  interruptionLevel?: ExpoInterruptionLevel;
  /** Optional iOS/Android interactive notification category identifier. */
  categoryId?: string;
  /** When `true`, sends an iOS `content-available: 1` silent background data push. */
  _contentAvailable?: boolean;
  /** Optional collapse/deduplication identifier (`apns-collapse-id` / FCM collapse key). */
  collapseId?: string;
}

/**
 * A single push ticket returned by the Expo Push API in its `data` field.
 */
interface ExpoPushTicket {
  /** `ok` when Expo accepted the notification, `error` when it was rejected. */
  status: 'ok' | 'error';
  /** The receipt ID (present when `status` is `ok`) used to query delivery later. */
  id?: string;
  /** Human-readable error description (present when `status` is `error`). */
  message?: string;
  /** Provider-specific error details, e.g. `{ error: 'DeviceNotRegistered' }`. */
  details?: Record<string, unknown>;
}

/**
 * A top-level request error returned by the Expo Push API (e.g. malformed request).
 */
interface ExpoPushRequestError {
  code?: string;
  message?: string;
}

/**
 * The full response envelope returned by the Expo Push API.
 * `data` is a single ticket when a single message object is posted, or an array
 * when a batch is posted; this provider posts a single object.
 */
interface ExpoPushResponse {
  data?: ExpoPushTicket | ExpoPushTicket[];
  errors?: ExpoPushRequestError[];
}

/**
 * Implementation of the Expo push-notification provider for MemberJunction's
 * Communication framework. Sends mobile push notifications to Expo push tokens
 * via the Expo Push API using a simple HTTPS POST (no SDK dependency).
 *
 * @remarks
 * Push notifications are a fire-and-forget, send-only channel. Consequently this
 * provider implements only {@link SendSingleMessage}; the mailbox-style operations
 * (`GetMessages`, `ForwardMessage`, `ReplyToMessage`, `CreateDraft`) return a
 * "not supported" result, consistent with the base-class contract.
 */
@RegisterClass(BaseCommunicationProvider, 'Expo Push')
export class ExpoPushProvider extends BaseCommunicationProvider {
  /**
   * Push is a real-time, send-only channel — only `SendSingleMessage` is supported.
   */
  public override getSupportedOperations(): ProviderOperation[] {
    return ['SendSingleMessage'];
  }

  /**
   * Resolves credentials by merging request credentials with environment fallback.
   * The access token is optional, so no required-field validation is performed.
   */
  private resolveCredentials(credentials?: ExpoPushCredentials): ResolvedExpoPushCredentials {
    const disableFallback = credentials?.disableEnvironmentFallback ?? false;
    const accessToken = resolveCredentialValue(credentials?.accessToken, Config.EXPO_ACCESS_TOKEN, disableFallback);
    return { accessToken: accessToken || '' };
  }

  /**
   * Extracts the optional JSON `data` payload from a message's context data.
   * Callers may set `ContextData.pushData` (preferred) or `ContextData.data`.
   */
  private extractData(message: ProcessedMessage): Record<string, unknown> | undefined {
    const context = message.ContextData as Record<string, unknown> | undefined;
    if (!context) {
      return undefined;
    }
    const data = (context.pushData ?? context.data) as Record<string, unknown> | undefined;
    return data && typeof data === 'object' ? data : undefined;
  }

  /**
   * Builds the Expo push payload from the framework message, attaching optional Expo fields
   * (`sound`, `badge`, `channelId`, `priority`) only when explicitly supplied in `ContextData`.
   */
  private buildPayload(message: ProcessedMessage): ExpoPushPayload {
    const context = message.ContextData as Record<string, unknown> | undefined;
    const isSilentContentAvailable = context?.pushContentAvailable === true;

    const payload: ExpoPushPayload = isSilentContentAvailable
      ? {
          to: message.To,
          _contentAvailable: true,
          data: this.extractData(message),
        }
      : {
          to: message.To,
          title: message.ProcessedSubject || message.Subject || undefined,
          body: message.ProcessedBody || message.Body || '',
          data: this.extractData(message),
        };
    if (!context) {
      return payload;
    }
    if (!isSilentContentAvailable && typeof context.pushSound === 'string' && context.pushSound.trim()) {
      payload.sound = context.pushSound;
    }
    if (typeof context.pushBadge === 'number' && Number.isFinite(context.pushBadge) && context.pushBadge >= 0) {
      payload.badge = Math.floor(context.pushBadge);
    }
    if (typeof context.pushChannelId === 'string' && context.pushChannelId.trim()) {
      payload.channelId = context.pushChannelId;
    }
    if (context.pushPriority === 'default' || context.pushPriority === 'normal' || context.pushPriority === 'high') {
      payload.priority = context.pushPriority;
    }
    if (
      !isSilentContentAvailable &&
      (context.pushInterruptionLevel === 'passive' ||
        context.pushInterruptionLevel === 'active' ||
        context.pushInterruptionLevel === 'time-sensitive' ||
        context.pushInterruptionLevel === 'critical')
    ) {
      payload.interruptionLevel = context.pushInterruptionLevel;
    }
    if (typeof context.pushCategoryId === 'string' && context.pushCategoryId.trim()) {
      payload.categoryId = context.pushCategoryId.trim();
    }
    if (typeof context.pushCollapseId === 'string' && context.pushCollapseId.trim()) {
      payload.collapseId = context.pushCollapseId.trim();
    }
    return payload;
  }

  /**
   * Builds the Expo Push API request headers, attaching the Bearer token when present.
   */
  private buildHeaders(creds: ResolvedExpoPushCredentials): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'Accept-Encoding': 'gzip, deflate'
    };
    if (creds.accessToken) {
      headers['Authorization'] = `Bearer ${creds.accessToken}`;
    }
    return headers;
  }

  /**
   * Normalizes the Expo response `data` (single ticket or array) to a single ticket.
   */
  private extractTicket(response: ExpoPushResponse): ExpoPushTicket | undefined {
    const data = response.data;
    if (Array.isArray(data)) {
      return data[0];
    }
    return data;
  }

  /**
   * Sends a single push notification via the Expo Push API.
   *
   * Maps the framework message model onto the Expo payload:
   * - `message.To` → the recipient Expo push token
   * - `message.ProcessedSubject` (fallback `message.Subject`) → `title`
   * - `message.ProcessedBody` (fallback `message.Body`) → `body`
   * - `message.ContextData.pushData` / `.data` → `data`
   *
   * @param message - The processed message to send.
   * @param credentials - Optional per-request credential override. When omitted,
   *                       the Expo access token (if any) is read from the environment.
   * @returns The framework's standard {@link MessageResult}.
   */
  public async SendSingleMessage(
    message: ProcessedMessage,
    credentials?: ExpoPushCredentials
  ): Promise<MessageResult> {
    try {
      if (!message.To) {
        return {
          Message: message,
          Success: false,
          Error: 'Recipient push token not specified'
        };
      }

      const creds = this.resolveCredentials(credentials);
      const payload = this.buildPayload(message);

      // DRY RUN: full pipeline ran (credential resolution + complete Expo payload and
      // headers construction) — stop at the transport boundary, never calling the Expo Push API.
      if (message.DryRun) {
        this.buildHeaders(creds); // exercise header construction (the last preflight step) too
        LogStatus(`[DryRun] Expo Push: payload constructed for ${payload.to} — external send skipped`);
        return {
          Message: message,
          Success: true,
          Error: '',
          DryRun: true
        };
      }

      const response = await fetch(Config.EXPO_PUSH_API_URL, {
        method: 'POST',
        headers: this.buildHeaders(creds),
        body: JSON.stringify(payload),
        redirect: 'manual',
        signal: AbortSignal.timeout(EXPO_PUSH_REQUEST_TIMEOUT_MS),
      });

      if (!response.ok) {
        const text = await response.text();
        return {
          Message: message,
          Success: false,
          Error: `Expo Push API returned HTTP ${response.status} ${response.statusText}: ${text}`
        };
      }

      const json = (await response.json()) as ExpoPushResponse;

      // Top-level request errors (e.g. malformed payload) take precedence over tickets
      if (json.errors && json.errors.length > 0) {
        const errorText = json.errors.map((e) => e.message || e.code || 'Unknown error').join('; ');
        LogError(`Expo Push API request error: ${errorText}`);
        return {
          Message: message,
          Success: false,
          Error: `Expo Push API request error: ${errorText}`
        };
      }

      const ticket = this.extractTicket(json);
      if (!ticket) {
        return {
          Message: message,
          Success: false,
          Error: 'Expo Push API returned no push ticket'
        };
      }

      if (ticket.status === 'error') {
        const detail = ticket.details?.error ? ` (${String(ticket.details.error)})` : '';
        const errorMessage = `${ticket.message || 'Expo push ticket returned an error'}${detail}`;
        LogError(`Expo push error ticket: ${errorMessage}`);
        return {
          Message: message,
          Success: false,
          Error: errorMessage
        };
      }

      if (ticket.id) {
        const ctx = (message.ContextData && typeof message.ContextData === 'object'
          ? message.ContextData
          : {}) as Record<string, unknown>;
        ctx.expoPushTicketId = ticket.id;
        message.ContextData = ctx;
      }
      LogStatus(`Push notification sent via Expo (receipt ID: ${ticket.id ?? 'n/a'})`);
      return {
        Message: message,
        Success: true,
        Error: ''
      };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Error sending push notification';
      LogError('Error sending push notification via Expo', undefined, error);
      return {
        Message: message,
        Success: false,
        Error: errorMessage
      };
    }
  }

  /**
   * Expo push is send-only; retrieving messages is not supported.
   */
  public async GetMessages(
    params: GetMessagesParams,
    credentials?: ExpoPushCredentials
  ): Promise<GetMessagesResult> {
    return {
      Success: false,
      Messages: [],
      ErrorMessage: `Expo Push does not support GetMessages (Identifier: ${params.Identifier ?? 'n/a'}, credentials provided: ${!!credentials})`
    };
  }

  /**
   * Expo push is send-only; forwarding is not supported.
   */
  public async ForwardMessage(
    params: ForwardMessageParams,
    credentials?: ExpoPushCredentials
  ): Promise<ForwardMessageResult> {
    return {
      Success: false,
      ErrorMessage: `Expo Push does not support ForwardMessage (MessageID: ${params.MessageID}, credentials provided: ${!!credentials})`
    };
  }

  /**
   * Expo push is send-only; replying is not supported.
   */
  public async ReplyToMessage(
    params: ReplyToMessageParams,
    credentials?: ExpoPushCredentials
  ): Promise<ReplyToMessageResult> {
    return {
      Success: false,
      ErrorMessage: `Expo Push does not support ReplyToMessage (MessageID: ${params.MessageID}, credentials provided: ${!!credentials})`
    };
  }

  /**
   * Expo push has no draft concept; creating drafts is not supported.
   */
  public async CreateDraft(
    params: CreateDraftParams,
    credentials?: ExpoPushCredentials
  ): Promise<CreateDraftResult> {
    return {
      Success: false,
      ErrorMessage: `Expo Push does not support creating draft messages (credentials provided: ${!!credentials}).`
    };
  }
}
