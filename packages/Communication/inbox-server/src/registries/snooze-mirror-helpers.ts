import { LogError } from '@memberjunction/core';
import type { MJInboxMessageEntity } from '@memberjunction/core-entities';

/** Dedicated provider folder (Outlook) / label (Gmail) name for opt-in snooze mirroring. */
export const INBOX_SNOOZE_MIRROR_FOLDER_NAME = 'MJ Snoozed';

/** Standalone `MJ: User Settings` preference key for opt-in mailbox snooze folder mirroring (default `false`). */
export const INBOX_MIRROR_SNOOZE_SETTING_KEY = 'Inbox.MirrorSnoozeToFolder';

/** Per-request HTTP timeout for external mailbox snooze mirror/restore calls (bounds latency so sweeps never stall). */
export const SNOOZE_MIRROR_HTTP_TIMEOUT_MS = 10_000; // 10s per provider request

/** Bounded cache TTL for ensured `MJ Snoozed` folder/label IDs and Graph protected folder IDs so renamed folders recover. */
export const SNOOZE_FOLDER_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

/** Maximum automatic retry attempts for a pending snooze mirror/restore before pausing automatic retries. */
export const MAX_SNOOZE_MIRROR_RETRY_ATTEMPTS = 12; // ~10+ hours with exponential backoff cap

/** Base exponential backoff delay for retrying failed snooze mirror/restore operations. */
const SNOOZE_MIRROR_INITIAL_BACKOFF_MS = 30_000; // 30 seconds initial backoff

/** Ceiling on exponential backoff delay for retrying failed snooze mirror/restore operations. */
const SNOOZE_MIRROR_MAX_BACKOFF_MS = 60 * 60 * 1000; // 60 minutes max backoff

/** Safety ceiling on Microsoft Graph `/mailFolders` pages scanned while locating `MJ Snoozed`. */
const MAX_GRAPH_FOLDER_PAGES = 20; // prevents unbounded pagination loops on very large folder trees

/** Maximum error snippet length captured from provider HTTP responses for diagnostic messages. */
const MAX_PROVIDER_ERROR_SNIPPET_CHARS = 200; // bounds diagnostic log lines without truncating core codes

/** Microsoft Graph well-known folders whose messages must NEVER be moved into `MJ Snoozed`. */
const GRAPH_PROTECTED_WELL_KNOWN_FOLDERS: ReadonlyArray<string> = [
  'sentitems',
  'deleteditems',
  'junkemail',
  'drafts',
  'outbox',
];

/** Gmail system labels whose messages must NEVER be mirrored into `MJ Snoozed`. */
const GMAIL_EXCLUDED_SYSTEM_LABELS = new Set<string>(['SENT', 'DRAFT', 'TRASH', 'SPAM']);

/** Durable lifecycle state recorded inside `MJ: Inbox Messages.MetadataJSON.snoozeMirror`. */
export type InboxSnoozeMirrorState =
  | 'pending_mirror'
  | 'mirrored'
  | 'pending_restore'
  | 'pending_archive_cleanup'
  | 'exhausted';

/** Persisted per-message metadata recorded inside `MJ: Inbox Messages.MetadataJSON.snoozeMirror`. */
export interface InboxSnoozeMirrorMetadata {
  Provider: string;
  FolderName: string;
  MirroredFolderID: string;
  OriginalFolderID: string;
  MirroredMessageID: string;
  OriginalMessageID: string;
  MirroredAt: string;
  /** Durable operation state; omitted in legacy rows is treated as `'mirrored'`. */
  State?: InboxSnoozeMirrorState;
  /** Per-operation generation token preventing stale/raced operations from clobbering newer state. */
  Generation?: string;
  /** Gmail-specific: true when MJ actually removed the `INBOX` label during mirroring. */
  RemovedInboxLabel?: boolean;
  /** Number of failed provider attempts recorded for bounded backoff retry. */
  AttemptCount?: number;
  /** ISO-8601 timestamp before which automatic retry reconciliation should wait. */
  NextRetryAt?: string | null;
  /** Last non-fatal provider error snippet for diagnostics. */
  LastError?: string | null;
}

/** Per-message context supplied to `BaseInboxChannelProvider.ApplyAction` for snooze mirroring/restore. */
export interface InboxSnoozeMirrorTarget {
  MessageID: string;
  ProviderMessageID: string;
  Direction?: MJInboxMessageEntity['Direction'];
  SourceFolderID?: string | null;
  ExistingMirror?: InboxSnoozeMirrorMetadata | null;
  /** Generation token stamped onto the durable pending operation prior to provider I/O. */
  Generation?: string;
  /**
   * True ONLY when retrying a pre-existing `pending_mirror` record from a prior crashed/failed attempt.
   * Fresh snooze attempts MUST leave this false so an unrelated existing `MJ Snoozed` label/folder
   * on an archived message is never misclassified as a completed MJ move (R2-H7).
   */
  IsRecoveryRetry?: boolean;
}

/** Outcome per message returned by `ApplyAction` so `InboxService` can persist or clear mirror metadata. */
export interface InboxSnoozeMirrorOutcome {
  MessageID: string;
  Action: 'mirrored' | 'restored' | 'cleared' | 'skipped' | 'failed';
  Mirror?: InboxSnoozeMirrorMetadata | null;
  ErrorMessage?: string;
}

/** Minimal Gmail label descriptor used by {@link EnsureGmailSnoozeLabelId}. */
export interface GmailSnoozeLabelDescriptor {
  ID: string;
  Name: string;
}

/** Live Gmail label probe result returned by `messages.get(format=minimal)`. */
export interface GmailMessageLabelsProbe {
  Exists: boolean;
  LabelIds: string[];
}

interface CachedFolderEntry {
  FolderId: string;
  ExpiresAtMs: number;
}

interface CachedProtectedFoldersEntry {
  ProtectedIds: ReadonlySet<string>;
  ExpiresAtMs: number;
}

const snoozeFolderCache = new Map<string, CachedFolderEntry>();
const graphProtectedFoldersCache = new Map<string, CachedProtectedFoldersEntry>();
const providerTenantIds = new WeakMap<object, number>();
let nextProviderTenantSeq = 1;

/** Derive an isolated in-process tenant/provider scope tag so multi-tenant providers never share folder caches. */
export function GetSnoozeMirrorProviderScope(provider: object | null | undefined): string {
  if (!provider || typeof provider !== 'object') {
    return 'default';
  }
  let seq = providerTenantIds.get(provider);
  if (seq === undefined) {
    seq = nextProviderTenantSeq++;
    providerTenantIds.set(provider, seq);
  }
  return `p${seq}`;
}

/** Build a stable per-tenant/per-account cache key for the ensured `MJ Snoozed` folder/label ID. */
export function BuildSnoozeMirrorCacheKey(
  provider: string,
  accountId: string,
  mailbox: string,
  tenantScope?: string,
): string {
  const scope = (tenantScope ?? 'default').trim().toLowerCase() || 'default';
  return `${scope}::${provider.trim().toLowerCase()}::${accountId.trim().toLowerCase()}::${mailbox.trim().toLowerCase()}`;
}

/** Clear cached `MJ Snoozed` folder/label IDs and Graph protected folder IDs (specific key or all entries). */
export function ClearSnoozeMirrorFolderCache(cacheKey?: string): void {
  if (cacheKey) {
    snoozeFolderCache.delete(cacheKey);
    graphProtectedFoldersCache.delete(cacheKey);
    return;
  }
  snoozeFolderCache.clear();
  graphProtectedFoldersCache.clear();
}

/** Return true when a folder or label name matches `MJ Snoozed` (case-insensitive). */
export function IsSnoozeMirrorFolderName(name: string | null | undefined): boolean {
  return typeof name === 'string' && name.trim().toLowerCase() === INBOX_SNOOZE_MIRROR_FOLDER_NAME.toLowerCase();
}

/** Resolve the effective lifecycle state of a persisted mirror record (`'mirrored'` when omitted). */
export function GetSnoozeMirrorState(mirror: InboxSnoozeMirrorMetadata): InboxSnoozeMirrorState {
  return mirror.State ?? 'mirrored';
}

/** Compute bounded exponential backoff retry timestamp for a failed snooze mirror/restore attempt. */
export function ComputeNextSnoozeMirrorRetryIso(attemptCount: number, nowMs: number = Date.now()): string {
  const safeAttempt = Math.max(1, Math.floor(attemptCount));
  const multiplier = Math.pow(2, Math.min(safeAttempt - 1, 10));
  const delayMs = Math.min(SNOOZE_MIRROR_INITIAL_BACKOFF_MS * multiplier, SNOOZE_MIRROR_MAX_BACKOFF_MS);
  return new Date(nowMs + delayMs).toISOString();
}

/** Return true when a pending mirror record is eligible for an automatic retry sweep at `nowMs`. */
export function IsSnoozeMirrorDueForRetry(
  mirror: InboxSnoozeMirrorMetadata,
  nowMs: number = Date.now(),
): boolean {
  const state = GetSnoozeMirrorState(mirror);
  if (state === 'mirrored' || state === 'exhausted') {
    return false;
  }
  const attempts = typeof mirror.AttemptCount === 'number' && Number.isFinite(mirror.AttemptCount) ? mirror.AttemptCount : 0;
  if (attempts >= MAX_SNOOZE_MIRROR_RETRY_ATTEMPTS) {
    return false;
  }
  if (!mirror.NextRetryAt) {
    return true;
  }
  const nextMs = Date.parse(mirror.NextRetryAt);
  return !Number.isFinite(nextMs) || nextMs <= nowMs;
}

/** Parse a boolean user-setting string (`'true'`, `'1'`, `'false'`, `'0'`) or JSON boolean. */
export function ParseBooleanSettingValue(raw: string | null | undefined): boolean | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'true' || trimmed === '1') return true;
  if (trimmed === 'false' || trimmed === '0') return false;
  return null;
}

/** Extract persisted {@link InboxSnoozeMirrorMetadata} from a message's `MetadataJSON`, if present and valid. */
export function ParseMessageSnoozeMirror(
  metadataJson: string | null | undefined,
): InboxSnoozeMirrorMetadata | null {
  const parsed = parseMetadataObject(metadataJson);
  const raw = parsed?.['snoozeMirror'];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const provider = readNonEmptyString(obj['Provider']);
  const folderName = readNonEmptyString(obj['FolderName']) ?? INBOX_SNOOZE_MIRROR_FOLDER_NAME;
  const rawState = readSnoozeMirrorState(obj['State']);
  const mirroredFolderId = readOptionalTrimmedString(obj['MirroredFolderID']) ?? '';
  const originalFolderId = readOptionalTrimmedString(obj['OriginalFolderID']) ?? '';
  const mirroredMessageId = readNonEmptyString(obj['MirroredMessageID']);
  const originalMessageId = readNonEmptyString(obj['OriginalMessageID']);
  const mirroredAt = readNonEmptyString(obj['MirroredAt']);

  // Pending/exhausted rows may carry an empty MirroredFolderID when a prior snooze move crashed
  // before DB finalization and was subsequently transitioned to pending_restore/pending_archive_cleanup (R2-H1).
  // Only finalized 'mirrored' rows require a non-empty MirroredFolderID.
  if (!provider || !mirroredMessageId || !originalMessageId || !mirroredAt) {
    return null;
  }
  if ((rawState === undefined || rawState === 'mirrored') && !mirroredFolderId) {
    return null;
  }

  const generation = readNonEmptyString(obj['Generation']) ?? undefined;
  const removedInboxLabel = typeof obj['RemovedInboxLabel'] === 'boolean' ? obj['RemovedInboxLabel'] : undefined;
  const attemptCount =
    typeof obj['AttemptCount'] === 'number' && Number.isFinite(obj['AttemptCount']) && obj['AttemptCount'] >= 0
      ? Math.floor(obj['AttemptCount'])
      : undefined;
  const nextRetryAt =
    obj['NextRetryAt'] === null
      ? null
      : (readNonEmptyString(obj['NextRetryAt']) ?? undefined);
  const lastError =
    obj['LastError'] === null
      ? null
      : (readNonEmptyString(obj['LastError']) ?? undefined);

  return {
    Provider: provider,
    FolderName: folderName,
    MirroredFolderID: mirroredFolderId,
    OriginalFolderID: originalFolderId,
    MirroredMessageID: mirroredMessageId,
    OriginalMessageID: originalMessageId,
    MirroredAt: mirroredAt,
    ...(rawState ? { State: rawState } : {}),
    ...(generation ? { Generation: generation } : {}),
    ...(removedInboxLabel !== undefined ? { RemovedInboxLabel: removedInboxLabel } : {}),
    ...(attemptCount !== undefined ? { AttemptCount: attemptCount } : {}),
    ...(nextRetryAt !== undefined ? { NextRetryAt: nextRetryAt } : {}),
    ...(lastError !== undefined ? { LastError: lastError } : {}),
  };
}

/** Extract optional `sourceFolderId` stamped during sync into `MetadataJSON`. */
export function ParseMessageSourceFolderId(metadataJson: string | null | undefined): string | null {
  const parsed = parseMetadataObject(metadataJson);
  return parsed ? readNonEmptyString(parsed['sourceFolderId']) : null;
}

/**
 * Return updated `MetadataJSON` setting or deleting the `snoozeMirror` property
 * while preserving all other metadata keys cleanly.
 */
export function UpdateMetadataJsonWithSnoozeMirror(
  existingJson: string | null | undefined,
  mirror: InboxSnoozeMirrorMetadata | null,
): string | null {
  const base = parseMetadataObject(existingJson) ?? {};
  if (mirror) {
    base['snoozeMirror'] = mirror;
    return JSON.stringify(base);
  }
  if (!('snoozeMirror' in base)) {
    return existingJson ?? null;
  }
  delete base['snoozeMirror'];
  return Object.keys(base).length > 0 ? JSON.stringify(base) : null;
}

/**
 * Ensure the `MJ Snoozed` mail folder exists in a Microsoft Graph mailbox and cache its folder ID
 * with a bounded TTL so renamed/deleted folders recover automatically.
 * Handles concurrent creation races (HTTP 409) by re-listing `/mailFolders`.
 */
export async function EnsureGraphSnoozeFolderId(params: {
  CacheKey: string;
  MessagesBaseUrl: string;
  AccessToken: string;
  ForceRefresh?: boolean;
  NowMs?: number;
}): Promise<string> {
  const nowMs = params.NowMs ?? Date.now();
  if (!params.ForceRefresh) {
    const cached = snoozeFolderCache.get(params.CacheKey);
    if (cached && cached.ExpiresAtMs > nowMs) {
      return cached.FolderId;
    }
  } else {
    snoozeFolderCache.delete(params.CacheKey);
  }

  const mailFoldersBaseUrl = deriveGraphMailFoldersBaseUrl(params.MessagesBaseUrl);
  const existingId = await findGraphSnoozeFolderId(mailFoldersBaseUrl, params.AccessToken);
  if (existingId) {
    snoozeFolderCache.set(params.CacheKey, {
      FolderId: existingId,
      ExpiresAtMs: nowMs + SNOOZE_FOLDER_CACHE_TTL_MS,
    });
    return existingId;
  }

  const createRes = await fetchWithTimeout(mailFoldersBaseUrl, {
    method: 'POST',
    headers: buildGraphJsonHeaders(params.AccessToken),
    body: JSON.stringify({ displayName: INBOX_SNOOZE_MIRROR_FOLDER_NAME }),
  });

  if (createRes.ok) {
    const created = (await createRes.json().catch(() => null)) as { id?: unknown } | null;
    const createdId = readNonEmptyString(created?.id);
    if (createdId) {
      snoozeFolderCache.set(params.CacheKey, {
        FolderId: createdId,
        ExpiresAtMs: nowMs + SNOOZE_FOLDER_CACHE_TTL_MS,
      });
      return createdId;
    }
  } else if (createRes.status === 409) {
    // Concurrent creation race across tabs/workers: re-list to recover the winning folder ID.
    const racedId = await findGraphSnoozeFolderId(mailFoldersBaseUrl, params.AccessToken);
    if (racedId) {
      snoozeFolderCache.set(params.CacheKey, {
        FolderId: racedId,
        ExpiresAtMs: nowMs + SNOOZE_FOLDER_CACHE_TTL_MS,
      });
      return racedId;
    }
  } else {
    const errBody = await createRes.text().catch(() => '');
    throw new Error(
      `Microsoft Graph create folder '${INBOX_SNOOZE_MIRROR_FOLDER_NAME}' failed (HTTP ${createRes.status}): ${errBody.slice(0, MAX_PROVIDER_ERROR_SNIPPET_CHARS).trim() || createRes.statusText}`,
    );
  }

  throw new Error(`Microsoft Graph failed to return an ID for folder '${INBOX_SNOOZE_MIRROR_FOLDER_NAME}'.`);
}

/**
 * Mirror eligible inbound Outlook/Graph messages into the `MJ Snoozed` folder.
 * Resolves real mailbox protected folder IDs and verifies live `parentFolderId` before every move;
 * never substitutes `'inbox'` on lookup failure and fails soft per message.
 */
export async function MirrorGraphMessagesToSnoozeFolder(params: {
  ProviderName: string;
  CacheKey: string;
  MessagesBaseUrl: string;
  AccessToken: string;
  Targets: ReadonlyArray<InboxSnoozeMirrorTarget>;
  NowIso?: string;
}): Promise<{
  Success: boolean;
  PropagatedToSource: boolean;
  UpdatedCount: number;
  Outcomes: InboxSnoozeMirrorOutcome[];
  ErrorMessage?: string;
}> {
  const nowMs = params.NowIso ? Date.parse(params.NowIso) || Date.now() : Date.now();
  const mailFoldersBaseUrl = deriveGraphMailFoldersBaseUrl(params.MessagesBaseUrl);
  let snoozeFolderId: string;
  let protectedFolderIds: ReadonlySet<string>;
  try {
    [snoozeFolderId, protectedFolderIds] = await Promise.all([
      EnsureGraphSnoozeFolderId({
        CacheKey: params.CacheKey,
        MessagesBaseUrl: params.MessagesBaseUrl,
        AccessToken: params.AccessToken,
        NowMs: nowMs,
      }),
      resolveGraphProtectedFolderIds(params.CacheKey, mailFoldersBaseUrl, params.AccessToken, nowMs),
    ]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    LogError(`MirrorGraphMessagesToSnoozeFolder setup failed: ${msg}`);
    return {
      Success: false,
      PropagatedToSource: false,
      UpdatedCount: 0,
      Outcomes: params.Targets.map((t) => ({ MessageID: t.MessageID, Action: 'failed', ErrorMessage: msg })),
      ErrorMessage: msg,
    };
  }

  const nowIso = params.NowIso ?? new Date(nowMs).toISOString();
  const outcomes: InboxSnoozeMirrorOutcome[] = [];
  const errors: string[] = [];
  let updatedCount = 0;

  for (const target of params.Targets) {
    const existingState = target.ExistingMirror ? GetSnoozeMirrorState(target.ExistingMirror) : null;
    if (target.Direction === 'Outbound' || existingState === 'mirrored') {
      outcomes.push({ MessageID: target.MessageID, Action: 'skipped' });
      continue;
    }
    const msgId = target.ProviderMessageID.trim();
    if (!msgId) {
      outcomes.push({ MessageID: target.MessageID, Action: 'skipped' });
      continue;
    }

    // Always verify live parentFolderId from Graph before moving; never trust stale sync folder metadata
    // and never fall back to 'inbox' on lookup failure.
    const liveParent = await fetchGraphMessageParentFolder(params.MessagesBaseUrl, params.AccessToken, msgId);
    if (liveParent.Status === 'not_found') {
      outcomes.push({ MessageID: target.MessageID, Action: 'skipped' });
      continue;
    }
    if (liveParent.Status === 'error' || !liveParent.ParentFolderId) {
      const errMsg =
        liveParent.ErrorMessage ||
        `Microsoft Graph could not verify current parentFolderId for '${msgId}'; skipping snooze move.`;
      LogError(`MirrorGraphMessagesToSnoozeFolder origin lookup failed for '${msgId}': ${errMsg}`);
      errors.push(errMsg);
      outcomes.push({ MessageID: target.MessageID, Action: 'failed', ErrorMessage: errMsg });
      continue;
    }

    const originalFolderId = liveParent.ParentFolderId;
    if (originalFolderId === snoozeFolderId) {
      if (target.IsRecoveryRetry && existingState === 'pending_mirror') {
        // Crash/timeout recovery: the message already reached MJ Snoozed before metadata finalized.
        const recordedOrigin = target.ExistingMirror?.OriginalFolderID?.trim() || 'inbox';
        updatedCount++;
        outcomes.push({
          MessageID: target.MessageID,
          Action: 'mirrored',
          Mirror: {
            Provider: params.ProviderName,
            FolderName: INBOX_SNOOZE_MIRROR_FOLDER_NAME,
            MirroredFolderID: snoozeFolderId,
            OriginalFolderID: recordedOrigin === snoozeFolderId ? 'inbox' : recordedOrigin,
            MirroredMessageID: msgId,
            OriginalMessageID: msgId,
            MirroredAt: target.ExistingMirror?.MirroredAt ?? nowIso,
            State: 'mirrored',
            ...(target.Generation || target.ExistingMirror?.Generation
              ? { Generation: target.Generation ?? target.ExistingMirror?.Generation }
              : {}),
          },
        });
      } else {
        outcomes.push({ MessageID: target.MessageID, Action: 'skipped' });
      }
      continue;
    }

    if (isProtectedGraphFolder(originalFolderId, protectedFolderIds)) {
      outcomes.push({ MessageID: target.MessageID, Action: 'skipped' });
      continue;
    }

    const moveAttempt = await moveGraphMessageWithFolderRetry(
      params.MessagesBaseUrl,
      params.AccessToken,
      msgId,
      snoozeFolderId,
      params.CacheKey,
      protectedFolderIds,
    );
    if (moveAttempt.RefreshedFolderId) {
      snoozeFolderId = moveAttempt.RefreshedFolderId;
    }
    if (moveAttempt.Ok) {
      updatedCount++;
      outcomes.push({
        MessageID: target.MessageID,
        Action: 'mirrored',
        Mirror: {
          Provider: params.ProviderName,
          FolderName: INBOX_SNOOZE_MIRROR_FOLDER_NAME,
          MirroredFolderID: snoozeFolderId,
          OriginalFolderID: originalFolderId,
          MirroredMessageID: moveAttempt.MovedMessageId || msgId,
          OriginalMessageID: msgId,
          MirroredAt: nowIso,
          State: 'mirrored',
          ...(target.Generation ? { Generation: target.Generation } : {}),
        },
      });
    } else if (moveAttempt.MessageNotFound) {
      outcomes.push({ MessageID: target.MessageID, Action: 'skipped' });
    } else {
      const errMsg = moveAttempt.ErrorMessage ?? 'Microsoft Graph snooze move failed.';
      LogError(`MirrorGraphMessagesToSnoozeFolder failed for '${msgId}': ${errMsg}`);
      errors.push(errMsg);
      outcomes.push({ MessageID: target.MessageID, Action: 'failed', ErrorMessage: errMsg });
    }
  }

  return {
    Success: errors.length === 0,
    PropagatedToSource: updatedCount > 0,
    UpdatedCount: updatedCount,
    Outcomes: outcomes,
    ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
  };
}

/**
 * Restore mirrored snoozed Microsoft Graph messages back to their original folder (or `inbox` fallback
 * only when the message is confirmed present and the original folder no longer exists).
 * Verifies live `parentFolderId` first so messages moved externally out of `MJ Snoozed` are respected.
 */
export async function RestoreGraphMirroredSnoozedMessages(params: {
  MessagesBaseUrl: string;
  AccessToken: string;
  Targets: ReadonlyArray<InboxSnoozeMirrorTarget>;
  ArchiveInsteadOfInbox?: boolean;
}): Promise<{
  Success: boolean;
  PropagatedToSource: boolean;
  UpdatedCount: number;
  Outcomes: InboxSnoozeMirrorOutcome[];
  ErrorMessage?: string;
}> {
  const outcomes: InboxSnoozeMirrorOutcome[] = [];
  const errors: string[] = [];
  let updatedCount = 0;
  let lazilyLookedUpSnoozeFolderId: string | null | undefined = undefined;
  const mailFoldersBaseUrl = deriveGraphMailFoldersBaseUrl(params.MessagesBaseUrl);

  for (const target of params.Targets) {
    const mirror = target.ExistingMirror;
    if (!mirror) {
      outcomes.push({ MessageID: target.MessageID, Action: 'skipped' });
      continue;
    }
    const targetMsgId = (mirror.MirroredMessageID || target.ProviderMessageID).trim();
    if (!targetMsgId) {
      outcomes.push({ MessageID: target.MessageID, Action: 'cleared', Mirror: null });
      continue;
    }

    let expectedMirrorFolderId = mirror.MirroredFolderID.trim();
    // R2-H1: Rediscover MJ Snoozed folder ID whenever MirroredFolderID is missing (e.g. crashed pending_mirror transitioned to pending_restore).
    if (!expectedMirrorFolderId) {
      if (lazilyLookedUpSnoozeFolderId === undefined) {
        try {
          lazilyLookedUpSnoozeFolderId = await findGraphSnoozeFolderId(mailFoldersBaseUrl, params.AccessToken);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          LogError(`RestoreGraphMirroredSnoozedMessages pending_mirror folder lookup failed: ${msg}`);
          errors.push(msg);
          outcomes.push({ MessageID: target.MessageID, Action: 'failed', ErrorMessage: msg });
          continue;
        }
      }
      expectedMirrorFolderId = lazilyLookedUpSnoozeFolderId ?? '';
    }

    const outcome = await restoreSingleGraphMessage({
      LocalMessageId: target.MessageID,
      TargetMessageId: targetMsgId,
      ExpectedMirrorFolderId: expectedMirrorFolderId,
      OriginalFolderId: mirror.OriginalFolderID,
      MessagesBaseUrl: params.MessagesBaseUrl,
      AccessToken: params.AccessToken,
      ArchiveInsteadOfInbox: Boolean(params.ArchiveInsteadOfInbox),
    });
    outcomes.push(outcome);
    if (outcome.Action === 'restored' || outcome.Action === 'cleared') {
      updatedCount++;
    } else if (outcome.Action === 'failed' && outcome.ErrorMessage) {
      errors.push(outcome.ErrorMessage);
    }
  }

  return {
    Success: errors.length === 0,
    PropagatedToSource: updatedCount > 0,
    UpdatedCount: updatedCount,
    Outcomes: outcomes,
    ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
  };
}

/**
 * Ensure the `MJ Snoozed` label exists in a Gmail mailbox and cache its label ID with bounded TTL.
 * Handles concurrent creation races (HTTP 409) by re-listing labels.
 */
export async function EnsureGmailSnoozeLabelId(params: {
  CacheKey: string;
  ListLabels: () => Promise<ReadonlyArray<GmailSnoozeLabelDescriptor>>;
  CreateLabel: (name: string) => Promise<GmailSnoozeLabelDescriptor>;
  ForceRefresh?: boolean;
  NowMs?: number;
}): Promise<string> {
  const nowMs = params.NowMs ?? Date.now();
  if (!params.ForceRefresh) {
    const cached = snoozeFolderCache.get(params.CacheKey);
    if (cached && cached.ExpiresAtMs > nowMs) {
      return cached.FolderId;
    }
  } else {
    snoozeFolderCache.delete(params.CacheKey);
  }

  const labels = await params.ListLabels();
  const existing = labels.find((l) => IsSnoozeMirrorFolderName(l.Name));
  if (existing?.ID) {
    snoozeFolderCache.set(params.CacheKey, {
      FolderId: existing.ID,
      ExpiresAtMs: nowMs + SNOOZE_FOLDER_CACHE_TTL_MS,
    });
    return existing.ID;
  }

  try {
    const created = await params.CreateLabel(INBOX_SNOOZE_MIRROR_FOLDER_NAME);
    if (created.ID) {
      snoozeFolderCache.set(params.CacheKey, {
        FolderId: created.ID,
        ExpiresAtMs: nowMs + SNOOZE_FOLDER_CACHE_TTL_MS,
      });
      return created.ID;
    }
  } catch (err) {
    const status = (err as { StatusCode?: number }).StatusCode;
    if (status === 409) {
      const racedLabels = await params.ListLabels();
      const raced = racedLabels.find((l) => IsSnoozeMirrorFolderName(l.Name));
      if (raced?.ID) {
        snoozeFolderCache.set(params.CacheKey, {
          FolderId: raced.ID,
          ExpiresAtMs: nowMs + SNOOZE_FOLDER_CACHE_TTL_MS,
        });
        return raced.ID;
      }
    }
    throw err;
  }

  throw new Error(`Gmail failed to return an ID for label '${INBOX_SNOOZE_MIRROR_FOLDER_NAME}'.`);
}

/**
 * Mirror eligible inbound Inbox Gmail messages onto the `MJ Snoozed` label and remove `INBOX`.
 * Verifies live message labels first so archived/label-only/sent/trash/spam messages are never pulled into Inbox later.
 */
export async function MirrorGmailMessagesToSnoozeLabel(params: {
  CacheKey: string;
  Targets: ReadonlyArray<InboxSnoozeMirrorTarget>;
  ListLabels: () => Promise<ReadonlyArray<GmailSnoozeLabelDescriptor>>;
  CreateLabel: (name: string) => Promise<GmailSnoozeLabelDescriptor>;
  GetMessageLabels: (providerMessageId: string) => Promise<GmailMessageLabelsProbe>;
  ModifyMessage: (
    providerMessageId: string,
    body: { addLabelIds?: string[]; removeLabelIds?: string[] },
  ) => Promise<void>;
  NowIso?: string;
}): Promise<{
  Success: boolean;
  PropagatedToSource: boolean;
  UpdatedCount: number;
  Outcomes: InboxSnoozeMirrorOutcome[];
  ErrorMessage?: string;
}> {
  const nowMs = params.NowIso ? Date.parse(params.NowIso) || Date.now() : Date.now();
  let labelId: string;
  try {
    labelId = await EnsureGmailSnoozeLabelId({
      CacheKey: params.CacheKey,
      ListLabels: params.ListLabels,
      CreateLabel: params.CreateLabel,
      NowMs: nowMs,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    LogError(`MirrorGmailMessagesToSnoozeLabel ensure label failed: ${msg}`);
    return {
      Success: false,
      PropagatedToSource: false,
      UpdatedCount: 0,
      Outcomes: params.Targets.map((t) => ({ MessageID: t.MessageID, Action: 'failed', ErrorMessage: msg })),
      ErrorMessage: msg,
    };
  }

  const nowIso = params.NowIso ?? new Date(nowMs).toISOString();
  const outcomes: InboxSnoozeMirrorOutcome[] = [];
  const errors: string[] = [];
  let updatedCount = 0;

  for (const target of params.Targets) {
    const existingState = target.ExistingMirror ? GetSnoozeMirrorState(target.ExistingMirror) : null;
    if (target.Direction === 'Outbound' || existingState === 'mirrored') {
      outcomes.push({ MessageID: target.MessageID, Action: 'skipped' });
      continue;
    }
    const msgId = target.ProviderMessageID.trim();
    if (!msgId) {
      outcomes.push({ MessageID: target.MessageID, Action: 'skipped' });
      continue;
    }

    let live: GmailMessageLabelsProbe;
    try {
      live = await params.GetMessageLabels(msgId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      LogError(`MirrorGmailMessagesToSnoozeLabel label probe failed for '${msgId}': ${msg}`);
      errors.push(msg);
      outcomes.push({ MessageID: target.MessageID, Action: 'failed', ErrorMessage: msg });
      continue;
    }

    if (!live.Exists) {
      outcomes.push({ MessageID: target.MessageID, Action: 'skipped' });
      continue;
    }

    // R2-H7: NEVER mirror or recover messages carrying excluded system labels (SENT, DRAFT, TRASH, SPAM).
    const hasExcluded = live.LabelIds.some((id) => GMAIL_EXCLUDED_SYSTEM_LABELS.has(id));
    if (hasExcluded) {
      outcomes.push({ MessageID: target.MessageID, Action: 'skipped' });
      continue;
    }

    // Crash/timeout recovery ONLY when retrying a pre-existing pending_mirror (target.IsRecoveryRetry === true),
    // NEVER on a fresh snooze where an archived message happened to already carry an unrelated MJ Snoozed label (R2-H7).
    if (target.IsRecoveryRetry && existingState === 'pending_mirror' && live.LabelIds.includes(labelId)) {
      updatedCount++;
      outcomes.push({
        MessageID: target.MessageID,
        Action: 'mirrored',
        Mirror: {
          Provider: 'GmailOAuth',
          FolderName: INBOX_SNOOZE_MIRROR_FOLDER_NAME,
          MirroredFolderID: labelId,
          OriginalFolderID: 'INBOX',
          MirroredMessageID: msgId,
          OriginalMessageID: msgId,
          MirroredAt: target.ExistingMirror?.MirroredAt ?? nowIso,
          State: 'mirrored',
          RemovedInboxLabel: !live.LabelIds.includes('INBOX'),
          ...(target.Generation || target.ExistingMirror?.Generation
            ? { Generation: target.Generation ?? target.ExistingMirror?.Generation }
            : {}),
        },
      });
      continue;
    }

    // Restrict mirroring strictly to messages currently in INBOX so archived/label-only messages
    // are never unexpectedly resurrected into Inbox on wake-up (M1 + R2-H7).
    if (!live.LabelIds.includes('INBOX')) {
      outcomes.push({ MessageID: target.MessageID, Action: 'skipped' });
      continue;
    }

    const attempt = await modifyGmailWithLabelRetry(
      msgId,
      labelId,
      params.CacheKey,
      params.ListLabels,
      params.CreateLabel,
      params.GetMessageLabels,
      params.ModifyMessage,
    );
    if (attempt.RefreshedLabelId) {
      labelId = attempt.RefreshedLabelId;
    }
    if (attempt.Ok) {
      updatedCount++;
      outcomes.push({
        MessageID: target.MessageID,
        Action: 'mirrored',
        Mirror: {
          Provider: 'GmailOAuth',
          FolderName: INBOX_SNOOZE_MIRROR_FOLDER_NAME,
          MirroredFolderID: labelId,
          OriginalFolderID: 'INBOX',
          MirroredMessageID: msgId,
          OriginalMessageID: msgId,
          MirroredAt: nowIso,
          State: 'mirrored',
          RemovedInboxLabel: true,
          ...(target.Generation ? { Generation: target.Generation } : {}),
        },
      });
    } else if (attempt.MessageNotFound) {
      outcomes.push({ MessageID: target.MessageID, Action: 'skipped' });
    } else {
      const msg = attempt.ErrorMessage ?? 'Gmail snooze mirror modify failed.';
      LogError(`MirrorGmailMessagesToSnoozeLabel failed for '${msgId}': ${msg}`);
      errors.push(msg);
      outcomes.push({ MessageID: target.MessageID, Action: 'failed', ErrorMessage: msg });
    }
  }

  return {
    Success: errors.length === 0,
    PropagatedToSource: updatedCount > 0,
    UpdatedCount: updatedCount,
    Outcomes: outcomes,
    ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
  };
}

/**
 * Restore mirrored snoozed Gmail messages by removing `MJ Snoozed` and restoring `INBOX` ONLY when MJ
 * removed it and the message still carries the recorded `MJ Snoozed` label.
 * Probes message existence on ambiguous 400/404 failures before clearing metadata or retrying without stale labels.
 */
export async function RestoreGmailMirroredSnoozedMessages(params: {
  Targets: ReadonlyArray<InboxSnoozeMirrorTarget>;
  GetMessageLabels: (providerMessageId: string) => Promise<GmailMessageLabelsProbe>;
  ModifyMessage: (
    providerMessageId: string,
    body: { addLabelIds?: string[]; removeLabelIds?: string[] },
  ) => Promise<void>;
  FindSnoozeLabelId?: () => Promise<string | null>;
  ArchiveInsteadOfInbox?: boolean;
}): Promise<{
  Success: boolean;
  PropagatedToSource: boolean;
  UpdatedCount: number;
  Outcomes: InboxSnoozeMirrorOutcome[];
  ErrorMessage?: string;
}> {
  const outcomes: InboxSnoozeMirrorOutcome[] = [];
  const errors: string[] = [];
  let updatedCount = 0;
  let lazilyResolvedSnoozeLabelId: string | null | undefined = undefined;

  for (const target of params.Targets) {
    const mirror = target.ExistingMirror;
    if (!mirror) {
      outcomes.push({ MessageID: target.MessageID, Action: 'skipped' });
      continue;
    }
    const msgId = (mirror.MirroredMessageID || target.ProviderMessageID).trim();
    if (!msgId) {
      outcomes.push({ MessageID: target.MessageID, Action: 'cleared', Mirror: null });
      continue;
    }

    let effectiveLabelId = mirror.MirroredFolderID.trim();
    // R2-H1: Rediscover MJ Snoozed label ID whenever MirroredFolderID is missing (e.g. crashed pending_mirror transitioned to pending_restore).
    if (!effectiveLabelId && params.FindSnoozeLabelId) {
      if (lazilyResolvedSnoozeLabelId === undefined) {
        try {
          lazilyResolvedSnoozeLabelId = await params.FindSnoozeLabelId();
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          LogError(`RestoreGmailMirroredSnoozedMessages pending_mirror label lookup failed: ${msg}`);
          errors.push(msg);
          outcomes.push({ MessageID: target.MessageID, Action: 'failed', ErrorMessage: msg });
          continue;
        }
      }
      effectiveLabelId = lazilyResolvedSnoozeLabelId ?? '';
    }

    const outcome = await restoreSingleGmailMessage({
      LocalMessageId: target.MessageID,
      ProviderMessageId: msgId,
      SnoozeLabelId: effectiveLabelId,
      // Final-H1: Gmail ONLY mirrors messages currently in INBOX; an empty OriginalFolderID from
      // a crashed pending_mirror therefore still requires restoring INBOX when the mirror label is present.
      ShouldRestoreInbox:
        !params.ArchiveInsteadOfInbox &&
        mirror.RemovedInboxLabel !== false &&
        (mirror.OriginalFolderID.trim() === '' || mirror.OriginalFolderID.trim().toUpperCase() === 'INBOX'),
      ArchiveInsteadOfInbox: Boolean(params.ArchiveInsteadOfInbox),
      GetMessageLabels: params.GetMessageLabels,
      ModifyMessage: params.ModifyMessage,
    });
    outcomes.push(outcome);
    if (outcome.Action === 'restored' || outcome.Action === 'cleared') {
      updatedCount++;
    } else if (outcome.Action === 'failed' && outcome.ErrorMessage) {
      errors.push(outcome.ErrorMessage);
    }
  }

  return {
    Success: errors.length === 0,
    PropagatedToSource: updatedCount > 0,
    UpdatedCount: updatedCount,
    Outcomes: outcomes,
    ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
  };
}

// ---------------------------------------------------------------------------
// Private helpers (decomposed, single-responsibility)
// ---------------------------------------------------------------------------

function parseMetadataObject(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readOptionalTrimmedString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value.trim();
}

function readSnoozeMirrorState(value: unknown): InboxSnoozeMirrorState | undefined {
  if (
    value === 'pending_mirror' ||
    value === 'mirrored' ||
    value === 'pending_restore' ||
    value === 'pending_archive_cleanup' ||
    value === 'exhausted'
  ) {
    return value;
  }
  return undefined;
}

function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const signal =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(SNOOZE_MIRROR_HTTP_TIMEOUT_MS)
      : undefined;
  return fetch(url, signal ? { ...init, signal } : init);
}

function buildGraphJsonHeaders(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Prefer: 'IdType="ImmutableId"',
  };
}

function isProtectedGraphFolder(folderId: string, protectedIds: ReadonlySet<string>): boolean {
  return protectedIds.has(folderId) || protectedIds.has(folderId.toLowerCase());
}

async function resolveGraphProtectedFolderIds(
  cacheKey: string,
  mailFoldersBaseUrl: string,
  accessToken: string,
  nowMs: number,
): Promise<ReadonlySet<string>> {
  const cached = graphProtectedFoldersCache.get(cacheKey);
  if (cached && cached.ExpiresAtMs > nowMs) {
    return cached.ProtectedIds;
  }

  const protectedIds = new Set<string>(GRAPH_PROTECTED_WELL_KNOWN_FOLDERS);
  for (const wellKnown of GRAPH_PROTECTED_WELL_KNOWN_FOLDERS) {
    const res = await fetchWithTimeout(
      `${mailFoldersBaseUrl}/${encodeURIComponent(wellKnown)}?$select=id`,
      {
        method: 'GET',
        headers: buildGraphJsonHeaders(accessToken),
      },
    );
    if (res.status === 404) {
      continue;
    }
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(
        `Microsoft Graph resolve protected folder '${wellKnown}' failed (HTTP ${res.status}): ${errBody.slice(0, MAX_PROVIDER_ERROR_SNIPPET_CHARS).trim() || res.statusText}`,
      );
    }
    const payload = (await res.json().catch(() => null)) as { id?: unknown } | null;
    const id = readNonEmptyString(payload?.id);
    if (id) {
      protectedIds.add(id);
      protectedIds.add(id.toLowerCase());
    }
  }

  graphProtectedFoldersCache.set(cacheKey, {
    ProtectedIds: protectedIds,
    ExpiresAtMs: nowMs + SNOOZE_FOLDER_CACHE_TTL_MS,
  });
  return protectedIds;
}

async function findGraphSnoozeFolderId(
  mailFoldersBaseUrl: string,
  accessToken: string,
): Promise<string | null> {
  const origin = extractSafeOrigin(mailFoldersBaseUrl);
  let nextUrl: string | null = `${mailFoldersBaseUrl}?$select=id,displayName&$top=100`;

  for (let page = 0; page < MAX_GRAPH_FOLDER_PAGES && nextUrl; page++) {
    const res = await fetchWithTimeout(nextUrl, {
      method: 'GET',
      headers: buildGraphJsonHeaders(accessToken),
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(
        `Microsoft Graph list mailFolders failed (HTTP ${res.status}): ${errBody.slice(0, MAX_PROVIDER_ERROR_SNIPPET_CHARS).trim() || res.statusText}`,
      );
    }
    const payload = (await res.json().catch(() => null)) as {
      value?: Array<{ id?: unknown; displayName?: unknown }>;
      '@odata.nextLink'?: unknown;
    } | null;
    for (const folder of payload?.value ?? []) {
      const name = readNonEmptyString(folder.displayName);
      const id = readNonEmptyString(folder.id);
      if (id && IsSnoozeMirrorFolderName(name)) {
        return id;
      }
    }
    const rawNext = readNonEmptyString(payload?.['@odata.nextLink']);
    if (!rawNext || (origin && extractSafeOrigin(rawNext) !== origin)) {
      break;
    }
    nextUrl = rawNext;
  }
  return null;
}

function deriveGraphMailFoldersBaseUrl(messagesBaseUrl: string): string {
  let endIndex = messagesBaseUrl.length;
  while (endIndex > 0 && messagesBaseUrl[endIndex - 1] === '/') {
    endIndex--;
  }
  const trimmed = messagesBaseUrl.slice(0, endIndex);
  if (trimmed.endsWith('/messages')) {
    return `${trimmed.slice(0, -'/messages'.length)}/mailFolders`;
  }
  return `${trimmed}/mailFolders`;
}

function extractSafeOrigin(url: string): string | null {
  try {
    return new URL(url).origin.toLowerCase();
  } catch {
    return null;
  }
}

async function fetchGraphMessageParentFolder(
  messagesBaseUrl: string,
  accessToken: string,
  providerMessageId: string,
): Promise<{ Status: 'found' | 'not_found' | 'error'; ParentFolderId?: string; ErrorMessage?: string }> {
  try {
    const res = await fetchWithTimeout(
      `${messagesBaseUrl}/${encodeURIComponent(providerMessageId)}?$select=id,parentFolderId`,
      {
        method: 'GET',
        headers: buildGraphJsonHeaders(accessToken),
      },
    );
    if (res.status === 404) {
      return { Status: 'not_found' };
    }
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      return {
        Status: 'error',
        ErrorMessage: `HTTP ${res.status}: ${errBody.slice(0, MAX_PROVIDER_ERROR_SNIPPET_CHARS).trim() || res.statusText}`,
      };
    }
    const payload = (await res.json().catch(() => null)) as { parentFolderId?: unknown } | null;
    const parentId = readNonEmptyString(payload?.parentFolderId);
    if (!parentId) {
      return { Status: 'error', ErrorMessage: 'Microsoft Graph response omitted parentFolderId.' };
    }
    return { Status: 'found', ParentFolderId: parentId };
  } catch (err) {
    return { Status: 'error', ErrorMessage: err instanceof Error ? err.message : String(err) };
  }
}

async function postGraphMoveMessage(
  messagesBaseUrl: string,
  accessToken: string,
  providerMessageId: string,
  destinationFolderId: string,
): Promise<{ Ok: boolean; Status: number; MovedMessageId?: string; ErrorText?: string }> {
  const res = await fetchWithTimeout(
    `${messagesBaseUrl}/${encodeURIComponent(providerMessageId)}/move`,
    {
      method: 'POST',
      headers: buildGraphJsonHeaders(accessToken),
      body: JSON.stringify({ destinationId: destinationFolderId }),
    },
  );
  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    return {
      Ok: false,
      Status: res.status,
      ErrorText: errBody.slice(0, MAX_PROVIDER_ERROR_SNIPPET_CHARS).trim() || res.statusText,
    };
  }
  const payload = (await res.json().catch(() => null)) as { id?: unknown } | null;
  return {
    Ok: true,
    Status: res.status,
    MovedMessageId: readNonEmptyString(payload?.id) ?? providerMessageId,
  };
}

async function moveGraphMessageWithFolderRetry(
  messagesBaseUrl: string,
  accessToken: string,
  providerMessageId: string,
  snoozeFolderId: string,
  cacheKey: string,
  protectedFolderIds: ReadonlySet<string>,
): Promise<{
  Ok: boolean;
  MovedMessageId?: string;
  RefreshedFolderId?: string;
  MessageNotFound?: boolean;
  ErrorMessage?: string;
}> {
  try {
    let moveRes = await postGraphMoveMessage(messagesBaseUrl, accessToken, providerMessageId, snoozeFolderId);
    let refreshedFolderId: string | undefined;
    if (!moveRes.Ok && moveRes.Status === 404) {
      // Distinguish deleted message, mid-flight move to protected folder (Final-H3), vs stale MJ Snoozed folder.
      const probe = await fetchGraphMessageParentFolder(messagesBaseUrl, accessToken, providerMessageId);
      if (probe.Status === 'not_found') {
        return { Ok: false, MessageNotFound: true };
      }
      if (probe.Status === 'found') {
        if (!probe.ParentFolderId || isProtectedGraphFolder(probe.ParentFolderId, protectedFolderIds)) {
          return { Ok: false, MessageNotFound: true };
        }
        if (probe.ParentFolderId === snoozeFolderId) {
          return { Ok: true, MovedMessageId: providerMessageId };
        }
        refreshedFolderId = await EnsureGraphSnoozeFolderId({
          CacheKey: cacheKey,
          MessagesBaseUrl: messagesBaseUrl,
          AccessToken: accessToken,
          ForceRefresh: true,
        });
        if (probe.ParentFolderId === refreshedFolderId) {
          return { Ok: true, MovedMessageId: providerMessageId, RefreshedFolderId: refreshedFolderId };
        }
        moveRes = await postGraphMoveMessage(messagesBaseUrl, accessToken, providerMessageId, refreshedFolderId);
      }
    }
    if (moveRes.Ok) {
      return {
        Ok: true,
        MovedMessageId: moveRes.MovedMessageId,
        ...(refreshedFolderId ? { RefreshedFolderId: refreshedFolderId } : {}),
      };
    }
    return {
      Ok: false,
      ErrorMessage: `Microsoft Graph move to '${INBOX_SNOOZE_MIRROR_FOLDER_NAME}' failed (HTTP ${moveRes.Status}): ${moveRes.ErrorText}`,
    };
  } catch (err) {
    return { Ok: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
  }
}

async function restoreSingleGraphMessage(params: {
  LocalMessageId: string;
  TargetMessageId: string;
  ExpectedMirrorFolderId: string;
  OriginalFolderId: string;
  MessagesBaseUrl: string;
  AccessToken: string;
  ArchiveInsteadOfInbox: boolean;
}): Promise<InboxSnoozeMirrorOutcome> {
  try {
    // Verify live location before moving so we never yank back messages the user filed/archived externally
    // and never erase recoverable metadata on transient errors.
    const live = await fetchGraphMessageParentFolder(
      params.MessagesBaseUrl,
      params.AccessToken,
      params.TargetMessageId,
    );
    if (live.Status === 'not_found') {
      return { MessageID: params.LocalMessageId, Action: 'cleared', Mirror: null };
    }
    if (live.Status === 'error' || !live.ParentFolderId) {
      const errMsg = live.ErrorMessage || 'Microsoft Graph failed to inspect message parent folder before restore.';
      LogError(`Microsoft Graph snooze restore probe failed for '${params.TargetMessageId}': ${errMsg}`);
      return { MessageID: params.LocalMessageId, Action: 'failed', ErrorMessage: errMsg };
    }

    const stillInMirrorFolder =
      params.ExpectedMirrorFolderId.length > 0 && live.ParentFolderId === params.ExpectedMirrorFolderId;

    if (!stillInMirrorFolder) {
      // R2-H6: Message is no longer inside MJ Snoozed (e.g., externally moved to Deleted Items, Archive,
      // or a custom folder, or a crashed pending_mirror never moved). Respect the user's mailbox placement
      // for BOTH Reopen and Archive cleanup and simply clear mirror metadata without moving it.
      return { MessageID: params.LocalMessageId, Action: 'cleared', Mirror: null };
    }

    const cleanedOriginal = params.OriginalFolderId.trim();
    const primaryDest = params.ArchiveInsteadOfInbox
      ? 'archive'
      : cleanedOriginal && cleanedOriginal !== params.ExpectedMirrorFolderId
        ? cleanedOriginal
        : 'inbox';

    let moveRes = await postGraphMoveMessage(
      params.MessagesBaseUrl,
      params.AccessToken,
      params.TargetMessageId,
      primaryDest,
    );
    if (!moveRes.Ok && moveRes.Status === 404) {
      // Probe message existence AND current folder to distinguish deleted message, external move,
      // vs deleted destination folder (M3 + R2-H6).
      const probe = await fetchGraphMessageParentFolder(
        params.MessagesBaseUrl,
        params.AccessToken,
        params.TargetMessageId,
      );
      if (probe.Status === 'not_found') {
        return { MessageID: params.LocalMessageId, Action: 'cleared', Mirror: null };
      }
      if (probe.Status === 'found' && probe.ParentFolderId !== params.ExpectedMirrorFolderId) {
        // User moved the message out of MJ Snoozed while restore was in flight; respect external move.
        return { MessageID: params.LocalMessageId, Action: 'cleared', Mirror: null };
      }
      if (probe.Status === 'found' && !params.ArchiveInsteadOfInbox && primaryDest.toLowerCase() !== 'inbox') {
        moveRes = await postGraphMoveMessage(
          params.MessagesBaseUrl,
          params.AccessToken,
          params.TargetMessageId,
          'inbox',
        );
      }
    }
    if (moveRes.Ok) {
      return {
        MessageID: params.LocalMessageId,
        Action: params.ArchiveInsteadOfInbox ? 'cleared' : 'restored',
        Mirror: null,
      };
    }
    const errMsg = `Microsoft Graph snooze restore failed for '${params.TargetMessageId}' (HTTP ${moveRes.Status}): ${moveRes.ErrorText}`;
    LogError(errMsg);
    return { MessageID: params.LocalMessageId, Action: 'failed', ErrorMessage: errMsg };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    LogError(`Microsoft Graph snooze restore exception for '${params.TargetMessageId}': ${errMsg}`);
    return { MessageID: params.LocalMessageId, Action: 'failed', ErrorMessage: errMsg };
  }
}

async function modifyGmailWithLabelRetry(
  msgId: string,
  labelId: string,
  cacheKey: string,
  listLabels: () => Promise<ReadonlyArray<GmailSnoozeLabelDescriptor>>,
  createLabel: (name: string) => Promise<GmailSnoozeLabelDescriptor>,
  getMessageLabels: (providerMessageId: string) => Promise<GmailMessageLabelsProbe>,
  modifyMessage: (
    providerMessageId: string,
    body: { addLabelIds?: string[]; removeLabelIds?: string[] },
  ) => Promise<void>,
): Promise<{ Ok: boolean; RefreshedLabelId?: string; MessageNotFound?: boolean; ErrorMessage?: string }> {
  try {
    await modifyMessage(msgId, { addLabelIds: [labelId], removeLabelIds: ['INBOX'] });
    return { Ok: true };
  } catch (err) {
    const status = (err as { StatusCode?: number }).StatusCode;
    if (status === 400 || status === 404) {
      try {
        const probe = await getMessageLabels(msgId);
        // Final-M3: Abort retry if message was deleted, moved to TRASH/SPAM/SENT/DRAFT, or archived mid-flight.
        if (
          !probe.Exists ||
          probe.LabelIds.some((id) => GMAIL_EXCLUDED_SYSTEM_LABELS.has(id)) ||
          !probe.LabelIds.includes('INBOX')
        ) {
          return { Ok: false, MessageNotFound: true };
        }
        const refreshed = await EnsureGmailSnoozeLabelId({
          CacheKey: cacheKey,
          ListLabels: listLabels,
          CreateLabel: createLabel,
          ForceRefresh: true,
        });
        await modifyMessage(msgId, { addLabelIds: [refreshed], removeLabelIds: ['INBOX'] });
        return { Ok: true, RefreshedLabelId: refreshed };
      } catch (retryErr) {
        return {
          Ok: false,
          ErrorMessage: retryErr instanceof Error ? retryErr.message : String(retryErr),
        };
      }
    }
    return { Ok: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
  }
}

async function restoreSingleGmailMessage(params: {
  LocalMessageId: string;
  ProviderMessageId: string;
  SnoozeLabelId: string;
  ShouldRestoreInbox: boolean;
  ArchiveInsteadOfInbox: boolean;
  GetMessageLabels: (providerMessageId: string) => Promise<GmailMessageLabelsProbe>;
  ModifyMessage: (
    providerMessageId: string,
    body: { addLabelIds?: string[]; removeLabelIds?: string[] },
  ) => Promise<void>;
}): Promise<InboxSnoozeMirrorOutcome> {
  let live: GmailMessageLabelsProbe;
  try {
    live = await params.GetMessageLabels(params.ProviderMessageId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    LogError(`Gmail snooze restore label probe failed for '${params.ProviderMessageId}': ${msg}`);
    return { MessageID: params.LocalMessageId, Action: 'failed', ErrorMessage: msg };
  }

  if (!live.Exists) {
    return { MessageID: params.LocalMessageId, Action: 'cleared', Mirror: null };
  }

  // R2-H7: If the user moved the message to TRASH or SPAM (or it carries SENT/DRAFT), NEVER resurrect it into INBOX!
  if (live.LabelIds.some((id) => GMAIL_EXCLUDED_SYSTEM_LABELS.has(id))) {
    return { MessageID: params.LocalMessageId, Action: 'cleared', Mirror: null };
  }

  const hasMirrorLabel = Boolean(params.SnoozeLabelId) && live.LabelIds.includes(params.SnoozeLabelId);
  if (!hasMirrorLabel) {
    // Label was already removed externally (or pending_mirror never took effect); respect external state.
    return { MessageID: params.LocalMessageId, Action: 'cleared', Mirror: null };
  }

  const primaryBody: { addLabelIds?: string[]; removeLabelIds?: string[] } = params.ArchiveInsteadOfInbox
    ? { removeLabelIds: ['INBOX', params.SnoozeLabelId] }
    : params.ShouldRestoreInbox
      ? { addLabelIds: ['INBOX'], removeLabelIds: [params.SnoozeLabelId] }
      : { removeLabelIds: [params.SnoozeLabelId] };

  try {
    await params.ModifyMessage(params.ProviderMessageId, primaryBody);
    return {
      MessageID: params.LocalMessageId,
      Action: params.ArchiveInsteadOfInbox ? 'cleared' : 'restored',
      Mirror: null,
    };
  } catch (err) {
    const status = (err as { StatusCode?: number }).StatusCode;
    if (status === 400 || status === 404) {
      // Ambiguous 400/404: probe live message labels to confirm whether the message or snooze label was deleted (R2-M3).
      try {
        const probe = await params.GetMessageLabels(params.ProviderMessageId);
        if (!probe.Exists || probe.LabelIds.some((id) => GMAIL_EXCLUDED_SYSTEM_LABELS.has(id))) {
          return { MessageID: params.LocalMessageId, Action: 'cleared', Mirror: null };
        }
        // R2-M3: If the snooze label is STILL present on the message, the 400/404 was NOT a deleted label;
        // fail cleanly so pending_restore is retained instead of stranding the MJ Snoozed label!
        if (probe.LabelIds.includes(params.SnoozeLabelId)) {
          const msg = err instanceof Error ? err.message : String(err);
          LogError(`Gmail snooze restore failed while snooze label still attached on '${params.ProviderMessageId}': ${msg}`);
          return { MessageID: params.LocalMessageId, Action: 'failed', ErrorMessage: msg };
        }
        const fallbackBody: { addLabelIds?: string[]; removeLabelIds?: string[] } = {};
        if (params.ArchiveInsteadOfInbox) {
          if (probe.LabelIds.includes('INBOX')) {
            fallbackBody.removeLabelIds = ['INBOX'];
          }
        } else if (params.ShouldRestoreInbox && !probe.LabelIds.includes('INBOX')) {
          fallbackBody.addLabelIds = ['INBOX'];
        }
        if (fallbackBody.addLabelIds || fallbackBody.removeLabelIds) {
          await params.ModifyMessage(params.ProviderMessageId, fallbackBody);
        }
        return {
          MessageID: params.LocalMessageId,
          Action: params.ArchiveInsteadOfInbox ? 'cleared' : 'restored',
          Mirror: null,
        };
      } catch (retryErr) {
        const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
        LogError(`Gmail snooze restore fallback failed for '${params.ProviderMessageId}': ${retryMsg}`);
        return { MessageID: params.LocalMessageId, Action: 'failed', ErrorMessage: retryMsg };
      }
    }
    const msg = err instanceof Error ? err.message : String(err);
    LogError(`Gmail snooze restore failed for '${params.ProviderMessageId}': ${msg}`);
    return { MessageID: params.LocalMessageId, Action: 'failed', ErrorMessage: msg };
  }
}
