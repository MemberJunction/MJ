/**
 * @fileoverview Generic HTTP LiveKit webhook verification and asynchronous event dispatching.
 *
 * Extracts signature verification, fast 200 acknowledgement, idempotent `egress_ended` routing,
 * and decoupled downstream dispatchers (SIP telephony, room registry synchronization, recording
 * registration) into `@memberjunction/livekit-room-server` so `@memberjunction/server` mounts
 * one canonical public endpoint via `ApiRoute('/livekit/webhook')` regardless of whether SIP
 * telephony extensions are enabled.
 *
 * @module @memberjunction/livekit-room-server
 */

import { BaseSingleton } from '@memberjunction/global';
import { LogError, LogStatus } from '@memberjunction/core';
import {
  LiveKitWebhookParser,
  type LiveKitRoomWebhookEvent,
  type WebhookEgressInfo,
} from './livekit-webhook';
import { LiveKitRoomRegistryService } from './livekit-room-registry';

/** HTTP status returned when LiveKit signature verification fails or Authorization is missing. */
export const HTTP_STATUS_UNAUTHORIZED = 401;

/** HTTP status returned when the webhook payload is not a raw UTF-8 string or Buffer. */
export const HTTP_STATUS_BAD_REQUEST = 400;

/** HTTP status returned when LiveKit webhook credentials are not configured on the server. */
export const HTTP_STATUS_SERVICE_UNAVAILABLE = 503;

/** HTTP status returned immediately after cryptographic verification succeeds, prior to background dispatch. */
export const HTTP_STATUS_OK = 200;

/** Bound on in-memory seen webhook EventIDs to avoid unbounded memory growth under steady traffic. */
const MAX_RECENT_WEBHOOK_EVENT_IDS = 1000;

/** Accepted raw or parsed request body values reaching {@link HandleLiveKitWebhookHttp}. */
export type LiveKitWebhookRawBody =
  | string
  | Buffer
  | Record<string, string | number | boolean | object | null | undefined>
  | null;

/** Structured JSON payload emitted by {@link HandleLiveKitWebhookHttp}. */
export interface LiveKitWebhookResponsePayload {
  received?: boolean;
  event?: string;
  eventId?: string;
  error?: string;
}

/** Minimal framework-agnostic HTTP request contract compatible with Express and unit test doubles. */
export interface LiveKitWebhookHttpRequest {
  body?: LiveKitWebhookRawBody;
  headers?: Record<string, string | string[] | undefined>;
  get?(headerName: string): string | undefined;
}

/** Minimal framework-agnostic HTTP response contract compatible with Express and unit test doubles. */
export interface LiveKitWebhookHttpResponse {
  status(code: number): LiveKitWebhookHttpResponse;
  json?(body: LiveKitWebhookResponsePayload): LiveKitWebhookHttpResponse | void;
  send?(body: string | Buffer | LiveKitWebhookResponsePayload): LiveKitWebhookHttpResponse | void;
}

/** Handler invoked asynchronously for generic webhook lifecycle events. */
export type LiveKitWebhookEventHandler = (event: LiveKitRoomWebhookEvent) => void | Promise<void>;

/** Host-provided callback invoked idempotently when an `egress_ended` webhook is dispatched. */
export type LiveKitEgressEndedHandler = (
  event: LiveKitRoomWebhookEvent,
  egress: WebhookEgressInfo,
) => Promise<LiveKitEgressDispatchOutcome | void> | LiveKitEgressDispatchOutcome | void;

/** Optional result returned by an `egress_ended` handler to record into `LiveKitRoomRegistry`. */
export interface LiveKitEgressDispatchOutcome {
  Success: boolean;
  RecordingFileID?: string;
  ConversationID?: string;
  SegmentID?: string;
  SegmentIndex?: number;
  ErrorMessage?: string;
}

/** Result returned by {@link LiveKitWebhookDispatcher.Dispatch}. */
export interface LiveKitWebhookDispatchResult {
  Event: string;
  EventID?: string;
  Deduplicated: boolean;
  DispatchedTargets: string[];
}

/** Options controlling {@link HandleLiveKitWebhookHttp}. */
export interface HandleLiveKitWebhookHttpOptions {
  /** Optional parser override (defaults to `CreateDefaultWebhookParser`). */
  Parser?: LiveKitWebhookParser;
  /** Optional dispatcher override (defaults to `LiveKitWebhookDispatcher.Instance`). */
  Dispatcher?: LiveKitWebhookDispatcher;
  /** Schedule dispatch asynchronously after sending HTTP 200 (default `true`). */
  DispatchAsync?: boolean;
  /** Explicit host instance identifier stamped on registry webhook touches. */
  HostInstanceID?: string | null;
}

/**
 * Builds a default {@link LiveKitWebhookParser} from environment variables when credentials exist,
 * returning `null` when LiveKit is not configured on this MJAPI process.
 */
export function CreateDefaultWebhookParser(env: Record<string, string | undefined> = process.env): LiveKitWebhookParser | null {
  try {
    return new LiveKitWebhookParser({
      ServerUrl: env.LIVEKIT_URL ?? '',
      ApiKey: env.LIVEKIT_API_KEY ?? '',
      ApiSecret: env.LIVEKIT_API_SECRET ?? '',
    });
  } catch {
    return null;
  }
}

/**
 * Central asynchronous dispatcher for verified LiveKit webhook events.
 * Routes events to:
 * - Room registry lifecycle tracking (recording completion/failure, host state touch)
 * - Registered `egress_ended` recording registration handler (with idempotency guard)
 * - Registered SIP telephony handler (`LiveKitSipExtension`)
 * - Additional named listeners
 */
export class LiveKitWebhookDispatcher extends BaseSingleton<LiveKitWebhookDispatcher> {
  private sipHandler: LiveKitWebhookEventHandler | null = null;
  private egressEndedHandler: LiveKitEgressEndedHandler | null = null;
  private registryHandler: LiveKitWebhookEventHandler | null = null;
  private readonly listeners = new Map<string, LiveKitWebhookEventHandler>();
  private readonly seenEventIDs: string[] = [];
  private readonly seenEventIDSet = new Set<string>();
  private readonly completedEgressIDs = new Set<string>();
  private readonly inflightEgressDispatches = new Map<string, Promise<void>>();

  protected constructor() {
    super();
  }

  public static get Instance(): LiveKitWebhookDispatcher {
    return super.getInstance<LiveKitWebhookDispatcher>();
  }

  /** Registers or clears the SIP telephony webhook consumer (e.g. `LiveKitSipExtension`). */
  public SetSipHandler(handler: LiveKitWebhookEventHandler | null): void {
    this.sipHandler = handler;
  }

  /** Registers or clears the idempotent `egress_ended` handler (e.g. `RegisterMeetingRecordingFile`). */
  public SetEgressEndedHandler(handler: LiveKitEgressEndedHandler | null): void {
    this.egressEndedHandler = handler;
  }

  /** Registers or clears a custom room-registry handler override. */
  public SetRegistryHandler(handler: LiveKitWebhookEventHandler | null): void {
    this.registryHandler = handler;
  }

  /** Adds a named event listener invoked on every non-deduplicated verified webhook event. */
  public AddListener(id: string, handler: LiveKitWebhookEventHandler): void {
    this.listeners.set(id, handler);
  }

  /** Removes a previously registered named listener. */
  public RemoveListener(id: string): void {
    this.listeners.delete(id);
  }

  /** Clears local idempotency caches (intended for test isolation). */
  public ResetForTesting(): void {
    this.seenEventIDs.length = 0;
    this.seenEventIDSet.clear();
    this.completedEgressIDs.clear();
    this.inflightEgressDispatches.clear();
    this.sipHandler = null;
    this.egressEndedHandler = null;
    this.registryHandler = null;
    this.listeners.clear();
  }

  /**
   * Dispatches a verified {@link LiveKitRoomWebhookEvent} across registered handlers,
   * suppressing duplicate deliveries by `EventID` and guarding `egress_ended` idempotently.
   */
  public async Dispatch(event: LiveKitRoomWebhookEvent): Promise<LiveKitWebhookDispatchResult> {
    if (event.EventID && this.seenEventIDSet.has(event.EventID)) {
      return {
        Event: event.Event,
        EventID: event.EventID,
        Deduplicated: true,
        DispatchedTargets: [],
      };
    }

    if (event.EventID) {
      this.rememberEventID(event.EventID);
    }

    const targets: string[] = [];

    if (event.Event === 'egress_ended' && event.Egress) {
      await this.dispatchEgressEnded(event, event.Egress);
      targets.push('egress_ended');
    }

    if (this.registryHandler) {
      try {
        await this.registryHandler(event);
        targets.push('registry');
      } catch (err) {
        LogError(`[LiveKitWebhookDispatcher] Registry handler failed for ${event.Event}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (this.sipHandler) {
      try {
        await this.sipHandler(event);
        targets.push('sip');
      } catch (err) {
        LogError(`[LiveKitWebhookDispatcher] SIP handler failed for ${event.Event}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    for (const [id, listener] of this.listeners.entries()) {
      try {
        await listener(event);
        targets.push(`listener:${id}`);
      } catch (err) {
        LogError(`[LiveKitWebhookDispatcher] Listener "${id}" failed for ${event.Event}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return {
      Event: event.Event,
      EventID: event.EventID,
      Deduplicated: false,
      DispatchedTargets: targets,
    };
  }

  private rememberEventID(eventID: string): void {
    this.seenEventIDSet.add(eventID);
    this.seenEventIDs.push(eventID);
    if (this.seenEventIDs.length > MAX_RECENT_WEBHOOK_EVENT_IDS) {
      const oldest = this.seenEventIDs.shift();
      if (oldest) {
        this.seenEventIDSet.delete(oldest);
      }
    }
  }

  private async dispatchEgressEnded(event: LiveKitRoomWebhookEvent, egress: WebhookEgressInfo): Promise<void> {
    if (this.completedEgressIDs.has(egress.EgressID)) {
      return;
    }

    const inflight = this.inflightEgressDispatches.get(egress.EgressID);
    if (inflight) {
      await inflight;
      return;
    }

    const work = (async (): Promise<void> => {
      try {
        if (egress.RoomName) {
          const claimed = await LiveKitRoomRegistryService.Instance.TryClaimEgressProcessing(
            egress.RoomName,
            egress.EgressID,
          );
          if (!claimed) {
            this.completedEgressIDs.add(egress.EgressID);
            return;
          }
        }

        if (egress.IsFailed && !egress.IsCompleted) {
          if (egress.RoomName) {
            await LiveKitRoomRegistryService.Instance.RecordEgressOutcome({
              RoomName: egress.RoomName,
              Outcome: {
                EgressID: egress.EgressID,
                Status: 'failed',
                Error: egress.Error ?? `Egress ended with status ${egress.Status}`,
                ProcessedAt: new Date().toISOString(),
              },
            });
          }
          if (this.egressEndedHandler) {
            await this.egressEndedHandler(event, egress);
          }
          this.completedEgressIDs.add(egress.EgressID);
          return;
        }

        if (this.egressEndedHandler) {
          const outcome = await this.egressEndedHandler(event, egress);
          if (egress.RoomName) {
            await LiveKitRoomRegistryService.Instance.RecordEgressOutcome({
              RoomName: egress.RoomName,
              Outcome: {
                EgressID: egress.EgressID,
                Status: outcome && !outcome.Success ? 'failed' : 'completed',
                OutputLocation: egress.OutputLocation,
                RecordingFileID: outcome?.RecordingFileID,
                ConversationID: outcome?.ConversationID,
                Error: outcome?.ErrorMessage,
                ProcessedAt: new Date().toISOString(),
              },
            });
          }
        } else if (egress.RoomName) {
          await LiveKitRoomRegistryService.Instance.RecordEgressOutcome({
            RoomName: egress.RoomName,
            Outcome: {
              EgressID: egress.EgressID,
              Status: 'completed',
              OutputLocation: egress.OutputLocation,
              ProcessedAt: new Date().toISOString(),
            },
          });
        }

        this.completedEgressIDs.add(egress.EgressID);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        LogError(`[LiveKitWebhookDispatcher] egress_ended dispatch failed for ${egress.EgressID}: ${message}`);
        if (egress.RoomName) {
          try {
            await LiveKitRoomRegistryService.Instance.RecordEgressOutcome({
              RoomName: egress.RoomName,
              Outcome: {
                EgressID: egress.EgressID,
                Status: 'failed',
                Error: message,
                ProcessedAt: new Date().toISOString(),
              },
            });
          } catch (recordErr) {
            LogStatus(
              `[LiveKitWebhookDispatcher] Unable to persist failed egress outcome for ${egress.EgressID}: ${recordErr instanceof Error ? recordErr.message : String(recordErr)}`,
            );
          }
        }
      } finally {
        this.inflightEgressDispatches.delete(egress.EgressID);
      }
    })();

    this.inflightEgressDispatches.set(egress.EgressID, work);
    await work;
  }
}

function readRawBody(body: LiveKitWebhookRawBody | undefined): string | null {
  if (typeof body === 'string') {
    return body;
  }
  if (Buffer.isBuffer(body)) {
    return body.toString('utf8');
  }
  return null;
}

function readAuthorizationHeader(req: LiveKitWebhookHttpRequest): string | undefined {
  if (typeof req.get === 'function') {
    return req.get('authorization') ?? req.get('Authorization') ?? undefined;
  }
  const raw = req.headers?.authorization ?? req.headers?.Authorization;
  if (Array.isArray(raw)) {
    return raw[0];
  }
  return typeof raw === 'string' ? raw : undefined;
}

function sendJson(res: LiveKitWebhookHttpResponse, statusCode: number, body: LiveKitWebhookResponsePayload): void {
  const target = res.status(statusCode);
  if (typeof target.json === 'function') {
    target.json(body);
    return;
  }
  if (typeof target.send === 'function') {
    target.send(JSON.stringify(body));
  }
}

/**
 * Verifies a signed LiveKit webhook HTTP request (`Authorization` JWT + raw body SHA-256),
 * returns `200 OK` immediately upon valid verification, and dispatches the parsed event
 * asynchronously via {@link LiveKitWebhookDispatcher}.
 *
 * Returns `400` if the body was not preserved as a raw string/`Buffer`, `503` if webhook
 * credentials are missing, and `401` on invalid or missing `WebhookReceiver` signatures.
 */
export async function HandleLiveKitWebhookHttp(
  req: LiveKitWebhookHttpRequest,
  res: LiveKitWebhookHttpResponse,
  options: HandleLiveKitWebhookHttpOptions = {},
): Promise<boolean> {
  const rawBody = readRawBody(req.body);
  if (rawBody === null) {
    sendJson(res, HTTP_STATUS_BAD_REQUEST, {
      error: 'LiveKit webhook body must be raw UTF-8 text or Buffer for signature verification.',
    });
    return false;
  }

  const parser = options.Parser ?? CreateDefaultWebhookParser();
  if (!parser) {
    sendJson(res, HTTP_STATUS_SERVICE_UNAVAILABLE, {
      error: 'LiveKit webhooks are not configured on this server.',
    });
    return false;
  }

  const authHeader = readAuthorizationHeader(req);
  let parsed: LiveKitRoomWebhookEvent;
  try {
    parsed = await parser.Parse(rawBody, authHeader);
  } catch (err) {
    LogStatus(`[LiveKitWebhook] Rejected invalid webhook signature: ${err instanceof Error ? err.message : String(err)}`);
    sendJson(res, HTTP_STATUS_UNAUTHORIZED, { error: 'Invalid LiveKit webhook signature.' });
    return false;
  }

  sendJson(res, HTTP_STATUS_OK, {
    received: true,
    event: parsed.Event,
    ...(parsed.EventID ? { eventId: parsed.EventID } : {}),
  });

  const dispatcher = options.Dispatcher ?? LiveKitWebhookDispatcher.Instance;
  const runDispatch = (): void => {
    void dispatcher.Dispatch(parsed).catch((err) => {
      LogError(`[LiveKitWebhook] Asynchronous dispatch error: ${err instanceof Error ? err.message : String(err)}`);
    });
  };

  if (options.DispatchAsync === false) {
    await dispatcher.Dispatch(parsed);
  } else {
    queueMicrotask(runDispatch);
  }
  return true;
}
