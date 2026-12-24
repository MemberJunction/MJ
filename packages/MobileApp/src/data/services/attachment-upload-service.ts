/**
 * @fileoverview Portable (Expo-free) attachment upload service for MJ Mobile.
 *
 * Routes small attachments inline via `ConversationUtility.ShouldStoreInline` (respecting
 * agent overrides and the 1 MB system default), and routes non-inline files through either:
 *   - **Signed-URL direct upload** (`mode: 'signed-url'`): server mints a short-lived
 *     upload URL and the client PUTs raw bytes directly to storage.
 *   - **MJAPI proxy upload** (`mode: 'proxy'`): client POSTs raw bytes to MJAPI's
 *     configured staging/proxy endpoint using a short-lived scoped upload ticket from
 *     `CreateScopedAttachmentUploadToken`, then commits and links the file server-side via
 *     `FinalizeScopedAttachmentUpload` — unblocking `UI`-role users without granting them
 *     direct `CanCreate` on `MJ: Files` or `MJ: File Entity Record Links`.
 *
 * Features:
 *   - Normalized MIME allowlist validation
 *   - Configurable max byte size validation
 *   - Phase- & byte-level progress callbacks (`AbortSignal`-aware)
 *   - Clean, retry-aware error classification
 *   - Supports both chat message attachments (`MJ: Conversation Detail Attachments`) and
 *     entity record attachments (`MJ: File Entity Record Links`)
 */

import { ConversationUtility, DEFAULT_INLINE_STORAGE_THRESHOLD_BYTES } from '@memberjunction/ai-core-plus';
import type { CompositeKey, UserInfo } from '@memberjunction/core';
import type { CapturedAttachment } from './attachment-meta';
import { AreSameMobileServerEndpoints, BuildMobileApiBaseUrl } from '@/brand/runtime-brand-hydration';
import {
    AttachCapturedFileToMessage,
    AttachFileIdToMessage,
    LinkFileToRecord,
    type AttachResult,
} from './attachment-storage';

/** Default maximum allowed size for non-inline mobile uploads (25 MB). */
export const DEFAULT_MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024; // 25 MB fallback ceiling for mobile uploads when unconfigured

/** Default HTTP upload request timeout in milliseconds (60 seconds). */
export const DEFAULT_UPLOAD_TIMEOUT_MS = 60_000; // 60s fallback timeout accommodates large files on cellular links

/** Default relative path for MJAPI proxy upload staging (joined onto explicit `ApiBaseUrl`). */
export const DEFAULT_PROXY_UPLOAD_STAGE_PATH = '/media/upload-stage';

/** Default MIME allowlist for mobile chat & record attachments. */
export const DEFAULT_ALLOWED_MIME_TYPES: readonly string[] = [
    'image/jpeg',
    'image/png',
    'image/gif',
    'image/webp',
    'image/heic',
    'image/heif',
    'audio/mpeg',
    'audio/mp4',
    'audio/aac',
    'audio/wav',
    'audio/ogg',
    'audio/webm',
    'video/mp4',
    'video/quicktime',
    'video/webm',
    'application/pdf',
    'text/plain',
    'text/csv',
    'text/markdown',
    'application/json',
    'application/msword',
    'application/vnd.ms-excel',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/rtf',
    'text/rtf',
    'application/zip',
];

/** Lifecycle phase reported via upload progress callbacks. */
export type AttachmentUploadPhase =
    | 'validating'
    | 'inline'
    | 'negotiating'
    | 'uploading'
    | 'finalizing'
    | 'completed'
    | 'cancelled'
    | 'failed';

/** Upload routing mode selected for a completed attachment. */
export type AttachmentUploadMode = 'inline' | 'signed-url' | 'proxy';

/** Machine-readable failure reason returned by {@link AttachmentUploadService.Upload}. */
export type AttachmentUploadFailureReason =
    | 'too-large'
    | 'invalid-mime'
    | 'invalid'
    | 'cancelled'
    | 'permission-denied'
    | 'network-error'
    | 'save-failed';

/** Progress payload emitted during validation, negotiation, transfer, and finalization. */
export interface AttachmentUploadProgress {
    readonly Phase: AttachmentUploadPhase;
    readonly LoadedBytes: number;
    readonly TotalBytes: number;
    /** Integer percentage clamped to `[0, 100]`. */
    readonly Percent: number;
}

/** Callback notified as upload progress advances. */
export type AttachmentUploadProgressCallback = (progress: AttachmentUploadProgress) => void;

/** Entity record target for non-conversation record attachments. */
export interface AttachmentRecordTarget {
    readonly EntityName: string;
    readonly RecordKey: CompositeKey;
}

/** Upload request accepted by {@link AttachmentUploadService.Upload}. */
export interface AttachmentUploadRequest {
    readonly Attachment: CapturedAttachment;
    readonly SizeBytes: number;
    /** Lazy base64 reader invoked only on the inline branch (avoids encoding huge files). */
    readonly GetBase64?: () => Promise<string | null>;
    /** Lazy binary reader invoked only on the signed-URL / proxy branch. */
    readonly GetBytes?: () => Promise<Uint8Array | null>;
    /** Optional agent-level inline threshold override (bytes). */
    readonly AgentInlineThresholdBytes?: number | null;
    /** Target `MJ: Conversation Details` row ID for chat attachments. */
    readonly ConversationDetailId?: string;
    /** Target entity record for non-conversation record attachments. */
    readonly EntityRecordTarget?: AttachmentRecordTarget;
    /** Optional context user; defaults to signed-in user. */
    readonly ContextUser?: UserInfo;
    /** Optional progress listener. */
    readonly OnProgress?: AttachmentUploadProgressCallback;
    /** Optional cancellation signal. */
    readonly Signal?: AbortSignal;
}

/** Successful outcome returned by {@link AttachmentUploadService.Upload}. */
export interface AttachmentUploadSuccess {
    readonly Ok: true;
    readonly Mode: AttachmentUploadMode;
    readonly AttachmentId?: string;
    readonly FileId?: string;
    readonly ProviderKey?: string;
    readonly SizeBytes: number;
    readonly MimeType: string;
}

/** Failed outcome returned by {@link AttachmentUploadService.Upload}. */
export interface AttachmentUploadFailure {
    readonly Ok: false;
    readonly Reason: AttachmentUploadFailureReason;
    readonly Message: string;
    readonly Retryable: boolean;
}

/** Discriminated union returned by {@link AttachmentUploadService.Upload}. */
export type AttachmentUploadResult = AttachmentUploadSuccess | AttachmentUploadFailure;

/** Validation outcome for MIME type and byte size checks. */
export type AttachmentValidationResult =
    | { readonly Valid: true; readonly NormalizedMimeType: string }
    | {
          readonly Valid: false;
          readonly Reason: 'invalid-mime' | 'too-large' | 'invalid';
          readonly Message: string;
      };

/** Parameters sent to {@link IAttachmentUploadTransport.RequestUploadSlot}. */
export interface UploadSlotRequest {
    readonly FileName: string;
    readonly MimeType: string;
    readonly SizeBytes: number;
    readonly ConversationDetailId?: string;
    readonly EntityRecordTarget?: AttachmentRecordTarget;
    readonly ContextUser?: UserInfo;
    readonly Signal?: AbortSignal;
}

/** Upload slot returned by MJAPI for either direct signed-URL PUT or MJAPI proxy upload. */
export interface UploadSlotResponse {
    readonly Mode: 'signed-url' | 'proxy';
    readonly UploadUrl: string;
    readonly Method?: 'PUT' | 'POST';
    readonly Headers?: Readonly<Record<string, string>>;
    readonly FileId?: string;
    readonly ProviderKey?: string;
    /** Ephemeral auth token or ticket used only for uploading bytes to `UploadUrl`. */
    readonly UploadTicket?: string;
}

/** Parameters sent to {@link IAttachmentUploadTransport.FinalizeUpload}. */
export interface FinalizeUploadRequest {
    readonly Slot: UploadSlotResponse;
    readonly ResponseBody?: string;
    readonly FileName: string;
    readonly MimeType: string;
    readonly SizeBytes: number;
    readonly ConversationDetailId?: string;
    readonly EntityRecordTarget?: AttachmentRecordTarget;
    readonly ContextUser?: UserInfo;
    readonly Signal?: AbortSignal;
}

/** Result returned by {@link IAttachmentUploadTransport.FinalizeUpload}. */
export interface FinalizeUploadResponse {
    readonly FileId: string;
    readonly ProviderKey?: string;
    /** Server-created `MJ: Conversation Detail Attachments` ID when finalized server-side. */
    readonly AttachmentId?: string;
    /** Server-created `MJ: File Entity Record Links` ID when finalized server-side. */
    readonly LinkId?: string;
    /** When `true`, the server already created the attachment/link row and the client must not duplicate it. */
    readonly AlreadyLinked?: boolean;
}

/** Input passed to the binary HTTP uploader function. */
export interface BinaryHttpUploadRequest {
    readonly Url: string;
    readonly Method: 'PUT' | 'POST';
    readonly Headers: Readonly<Record<string, string>>;
    readonly Body: Uint8Array;
    readonly TimeoutMs: number;
    readonly Signal?: AbortSignal;
    readonly OnByteProgress?: (loadedBytes: number, totalBytes: number) => void;
}

/** Output returned by the binary HTTP uploader function. */
export interface BinaryHttpUploadResponse {
    readonly Ok: boolean;
    readonly Status: number;
    readonly BodyText: string;
}

/** Injectable binary HTTP uploader signature. */
export type BinaryHttpUploadFn = (request: BinaryHttpUploadRequest) => Promise<BinaryHttpUploadResponse>;

/**
 * Backend transport contract for negotiating and finalizing non-inline uploads.
 * Implement this to plug in signed-URL S3/Azure/GCS uploads or MJAPI proxy staging.
 */
export interface IAttachmentUploadTransport {
    RequestUploadSlot(request: UploadSlotRequest): Promise<UploadSlotResponse>;
    FinalizeUpload(request: FinalizeUploadRequest): Promise<FinalizeUploadResponse>;
}

/** Configuration options for {@link AttachmentUploadService}. */
export interface AttachmentUploadServiceOptions {
    /** Backend transport handling signed-URL / proxy upload slots for non-inline files. */
    readonly Transport?: IAttachmentUploadTransport;
    /** Allowed MIME types (exact values or type wildcards like `image/*`). */
    readonly AllowedMimeTypes?: readonly string[];
    /** Maximum allowed upload size in bytes (default 25 MB). */
    readonly MaxBytes?: number;
    /** Fallback inline threshold in bytes when no agent override is provided (default 1 MB). */
    readonly DefaultInlineThresholdBytes?: number;
    /** HTTP upload timeout in milliseconds (default 60s). */
    readonly TimeoutMs?: number;
    /** Optional binary HTTP upload override for tests or custom transports. */
    readonly HttpUploadFn?: BinaryHttpUploadFn;
    /** Optional inline persistence override for tests. */
    readonly InlineSaveFn?: (
        conversationDetailId: string,
        att: CapturedAttachment,
        base64: string,
        agentInlineThresholdBytes?: number | null,
        contextUser?: UserInfo,
    ) => Promise<AttachResult>;
    /** Optional non-inline chat message attachment linker override for tests. */
    readonly AttachFileIdFn?: (
        conversationDetailId: string,
        att: CapturedAttachment,
        fileId: string,
        sizeBytes: number,
        contextUser?: UserInfo,
    ) => Promise<AttachResult>;
    /** Optional entity record link override for tests. */
    readonly LinkRecordFn?: (
        fileId: string,
        entityName: string,
        recordKey: CompositeKey,
        contextUser?: UserInfo,
    ) => Promise<boolean>;
}

/** Common filename extension -> MIME type mapping used when pickers omit MIME or emit `application/octet-stream`. */
const EXTENSION_MIME_MAP: Readonly<Record<string, string>> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
    heic: 'image/heic',
    heif: 'image/heif',
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    mp4: 'video/mp4',
    mov: 'video/quicktime',
    webm: 'video/webm',
    pdf: 'application/pdf',
    txt: 'text/plain',
    csv: 'text/csv',
    md: 'text/markdown',
    markdown: 'text/markdown',
    json: 'application/json',
    doc: 'application/msword',
    xls: 'application/vnd.ms-excel',
    ppt: 'application/vnd.ms-powerpoint',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    rtf: 'application/rtf',
    zip: 'application/zip',
};

/** Infers a MIME type from a filename extension, or returns `null` when unknown. */
export function InferMimeTypeFromFileName(fileName: string | undefined | null): string | null {
    if (typeof fileName !== 'string') {
        return null;
    }
    const clean = fileName.trim().split(/[?#]/)[0];
    const dotIdx = clean.lastIndexOf('.');
    if (dotIdx <= 0 || dotIdx === clean.length - 1) {
        return null;
    }
    const ext = clean.slice(dotIdx + 1).toLowerCase();
    return EXTENSION_MIME_MAP[ext] ?? null;
}

/** Normalizes a MIME type by lowercasing and stripping parameters (e.g. `; charset=utf-8`). */
export function NormalizeMimeType(raw: string | undefined | null): string {
    if (typeof raw !== 'string') {
        return '';
    }
    return raw.split(';')[0].trim().toLowerCase();
}

/** Returns `true` when `mimeType` matches any entry in `allowlist` (supports `type/*`). */
export function IsMimeTypeAllowed(
    mimeType: string,
    allowlist: readonly string[] = DEFAULT_ALLOWED_MIME_TYPES,
): boolean {
    const normalized = NormalizeMimeType(mimeType);
    if (!normalized || !normalized.includes('/')) {
        return false;
    }
    const [typePart] = normalized.split('/');
    for (const candidate of allowlist) {
        const rule = NormalizeMimeType(candidate);
        if (!rule) {
            continue;
        }
        if (rule === normalized) {
            return true;
        }
        if (rule === `${typePart}/*` || rule === '*/*') {
            return true;
        }
    }
    return false;
}

/** Validates MIME allowlist and configured byte-size ceiling before any upload work begins. */
export function ValidateAttachmentForUpload(
    attachment: CapturedAttachment,
    sizeBytes: number,
    options?: {
        readonly AllowedMimeTypes?: readonly string[];
        readonly MaxBytes?: number;
    },
): AttachmentValidationResult {
    const maxBytes = options?.MaxBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
    const allowlist = options?.AllowedMimeTypes ?? DEFAULT_ALLOWED_MIME_TYPES;
    const normalizedMime = NormalizeMimeType(attachment.mimeType);

    if (!normalizedMime || !IsMimeTypeAllowed(normalizedMime, allowlist)) {
        return {
            Valid: false,
            Reason: 'invalid-mime',
            Message: normalizedMime
                ? `File type "${normalizedMime}" is not supported for mobile attachments.`
                : 'The attachment has a missing or invalid file type.',
        };
    }

    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
        return {
            Valid: false,
            Reason: 'invalid',
            Message: 'The attachment is empty or has an invalid file size.',
        };
    }

    if (sizeBytes > maxBytes) {
        const maxMb = (maxBytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '');
        return {
            Valid: false,
            Reason: 'too-large',
            Message: `This file exceeds the maximum allowed upload size of ${maxMb} MB.`,
        };
    }

    return { Valid: true, NormalizedMimeType: normalizedMime };
}

/** Clamps a progress percentage to an integer in `[0, 100]`. */
function computePercent(loaded: number, total: number): number {
    if (!Number.isFinite(total) || total <= 0) {
        return 0;
    }
    return Math.min(100, Math.max(0, Math.round((loaded / total) * 100)));
}

/** Emits a progress update safely (subscriber errors must not abort uploads). */
function emitProgress(
    callback: AttachmentUploadProgressCallback | undefined,
    phase: AttachmentUploadPhase,
    loadedBytes: number,
    totalBytes: number,
): void {
    if (!callback) {
        return;
    }
    try {
        callback({
            Phase: phase,
            LoadedBytes: Math.max(0, loadedBytes),
            TotalBytes: Math.max(0, totalBytes),
            Percent: computePercent(loadedBytes, totalBytes),
        });
    } catch {
        // Isolate progress listener failures from upload execution.
    }
}

/** Creates an abort-shaped error for consistent cancellation handling. */
function isAbortError(error: unknown): boolean {
    if (!error || typeof error !== 'object') {
        return false;
    }
    const name = Reflect.get(error, 'name');
    if (name === 'AbortError') {
        return true;
    }
    const message = Reflect.get(error, 'message');
    return typeof message === 'string' && /abort|cancel/i.test(message);
}

/** Returns a standardized cancellation failure result. */
function cancelledResult(): AttachmentUploadFailure {
    return {
        Ok: false,
        Reason: 'cancelled',
        Message: 'The upload was cancelled.',
        Retryable: false,
    };
}

/** Maps an HTTP error status code into a clean user-facing {@link AttachmentUploadFailure}. */
export function ClassifyUploadHttpFailure(status: number, fallbackMessage?: string): AttachmentUploadFailure {
    if (status === 401 || status === 403) {
        return {
            Ok: false,
            Reason: 'permission-denied',
            Message: 'You do not have permission to upload this file.',
            Retryable: false,
        };
    }
    if (status === 413) {
        return {
            Ok: false,
            Reason: 'too-large',
            Message: 'This file is too large for the server to accept.',
            Retryable: false,
        };
    }
    if (status === 415) {
        return {
            Ok: false,
            Reason: 'invalid-mime',
            Message: 'The server rejected this file type.',
            Retryable: false,
        };
    }
    const retryable = status === 408 || status === 429 || (status >= 500 && status <= 599);
    return {
        Ok: false,
        Reason: 'network-error',
        Message: fallbackMessage ?? `Upload failed with server status ${status}.`,
        Retryable: retryable,
    };
}

/** Classifies a thrown error from negotiation, byte upload, or finalization. */
function classifyThrownUploadError(error: unknown, signal?: AbortSignal): AttachmentUploadFailure {
    if (signal?.aborted || isAbortError(error)) {
        return cancelledResult();
    }
    const message = error instanceof Error ? error.message : String(error);
    if (/\b(permission|forbidden|unauthorized|403|401|access denied)\b/i.test(message)) {
        return {
            Ok: false,
            Reason: 'permission-denied',
            Message: 'You do not have permission to upload this file.',
            Retryable: false,
        };
    }
    return {
        Ok: false,
        Reason: 'network-error',
        Message: message || 'Network error while uploading the attachment.',
        Retryable: true,
    };
}

/**
 * Uploads binary bytes via `XMLHttpRequest` when available (giving React Native real
 * byte-level `upload.onprogress` events and abort support), falling back to `fetch`.
 */
export async function DefaultBinaryHttpUpload(request: BinaryHttpUploadRequest): Promise<BinaryHttpUploadResponse> {
    if (request.Signal?.aborted) {
        const abortErr = new Error('Upload aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
    }

    if (typeof XMLHttpRequest === 'function') {
        return uploadViaXhr(request);
    }
    return uploadViaFetch(request);
}

function toArrayBufferBody(bytes: Uint8Array): ArrayBuffer {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy.buffer;
}

/** XHR-based binary upload with real byte-level progress events and cancellation. */
function uploadViaXhr(request: BinaryHttpUploadRequest): Promise<BinaryHttpUploadResponse> {
    return new Promise<BinaryHttpUploadResponse>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const onAbort = (): void => {
            xhr.abort();
        };
        const cleanup = (): void => {
            request.Signal?.removeEventListener('abort', onAbort);
        };

        xhr.open(request.Method, request.Url, true);
        xhr.timeout = request.TimeoutMs;
        for (const [key, value] of Object.entries(request.Headers)) {
            xhr.setRequestHeader(key, value);
        }

        if (xhr.upload && request.OnByteProgress) {
            xhr.upload.onprogress = (event) => {
                const total = event.lengthComputable && event.total > 0 ? event.total : request.Body.byteLength;
                request.OnByteProgress?.(event.loaded, total);
            };
        }

        xhr.onload = () => {
            cleanup();
            resolve({
                Ok: xhr.status >= 200 && xhr.status < 300,
                Status: xhr.status,
                BodyText: typeof xhr.responseText === 'string' ? xhr.responseText : '',
            });
        };
        xhr.onerror = () => {
            cleanup();
            reject(new Error('Network error during file upload.'));
        };
        xhr.ontimeout = () => {
            cleanup();
            reject(new Error(`File upload timed out after ${request.TimeoutMs}ms.`));
        };
        xhr.onabort = () => {
            cleanup();
            const abortErr = new Error('Upload aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
        };

        request.Signal?.addEventListener('abort', onAbort, { once: true });
        xhr.send(toArrayBufferBody(request.Body));
    });
}

/** Fetch-based binary upload fallback (Node / environments without `XMLHttpRequest`). */
async function uploadViaFetch(request: BinaryHttpUploadRequest): Promise<BinaryHttpUploadResponse> {
    const controller = new AbortController();
    let timedOut = false;
    const onExternalAbort = (): void => controller.abort();
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, request.TimeoutMs);
    request.Signal?.addEventListener('abort', onExternalAbort, { once: true });
    try {
        request.OnByteProgress?.(0, request.Body.byteLength);
        const response = await fetch(request.Url, {
            method: request.Method,
            headers: request.Headers,
            body: toArrayBufferBody(request.Body),
            signal: controller.signal,
        });
        const bodyText = await response.text().catch(() => '');
        if (response.ok) {
            request.OnByteProgress?.(request.Body.byteLength, request.Body.byteLength);
        }
        return { Ok: response.ok, Status: response.status, BodyText: bodyText };
    } catch (error) {
        if (timedOut && !request.Signal?.aborted) {
            throw new Error(`File upload timed out after ${request.TimeoutMs}ms.`);
        }
        throw error;
    } finally {
        clearTimeout(timer);
        request.Signal?.removeEventListener('abort', onExternalAbort);
    }
}

/** Joins an explicit API base URL and route path without ever stripping `/graphql`. */
export function JoinAttachmentApiUrl(apiBaseUrl: string, routePath: string): string {
    const cleanBase = apiBaseUrl.trim().replace(/\/+$/, '');
    const cleanPath = routePath.trim().replace(/^\/+/, '');
    if (!cleanBase) {
        throw new Error('Explicit ApiBaseUrl is required for MJAPI proxy attachment uploads.');
    }
    return cleanPath ? `${cleanBase}/${cleanPath}` : cleanBase;
}

/** Inputs for {@link ResolveAttachmentApiBaseUrl}. */
export interface ResolveAttachmentApiBaseUrlOptions {
    /** Explicit `EXPO_PUBLIC_MJ_API_BASE_URL` override (used while active server matches the build default). */
    readonly ExplicitApiBaseUrl?: string | null;
    /** Stamped brand `api.defaultServerUrl` from `brand-app.config.json` / `expoConfig.extra.mjBrand`. */
    readonly StampedDefaultServerUrl?: string | null;
    /** Active GraphQL URL (switched tenant, explicit `EXPO_PUBLIC_MJ_GRAPHQL_URL`, or local dev default). */
    readonly ActiveGraphqlUrl?: string | null;
    /** Build default server/GraphQL URL used to detect runtime tenant switching. */
    readonly DefaultServerUrl?: string | null;
}

/** Returns true when two URLs parse cleanly and target different origins (scheme + host + port). */
function hasDifferentOrigin(urlA: string, urlB: string): boolean {
    try {
        return new URL(urlA).origin.toLowerCase() !== new URL(urlB).origin.toLowerCase();
    } catch {
        return false;
    }
}

/**
 * Resolves the MJAPI HTTP base URL used for non-inline attachment uploads:
 * 1. When a default server is known (`DefaultServerUrl` or `StampedDefaultServerUrl`),
 *    detect a Tier 1 tenant switch strictly by `!AreSameMobileServerEndpoints(ActiveGraphqlUrl, defaultServer)`;
 *    when no default server is known, fall back to comparing origins against `ExplicitApiBaseUrl`.
 *    If switched, resolve from `ActiveGraphqlUrl` so bytes never post to a prior tenant.
 * 2. Otherwise, when `ExplicitApiBaseUrl` (`EXPO_PUBLIC_MJ_API_BASE_URL`) is configured,
 *    return it verbatim (preserving custom hosts/origins and arbitrary `MJAPI_BASE_PATH`).
 * 3. Otherwise normalize `ActiveGraphqlUrl` or `StampedDefaultServerUrl` via {@link BuildMobileApiBaseUrl}
 *    (cleanly handling `defaultServerUrl` values with or without a trailing `/graphql`).
 */
export function ResolveAttachmentApiBaseUrl(options: ResolveAttachmentApiBaseUrlOptions): string {
    const explicit = options.ExplicitApiBaseUrl?.trim() ?? '';
    const activeGraphql = options.ActiveGraphqlUrl?.trim() ?? '';
    const stamped = options.StampedDefaultServerUrl?.trim() ?? '';
    const defaultServer = options.DefaultServerUrl?.trim() || stamped;

    const switchedTenant =
        Boolean(activeGraphql) &&
        (Boolean(defaultServer)
            ? !AreSameMobileServerEndpoints(activeGraphql, defaultServer)
            : Boolean(explicit) && hasDifferentOrigin(activeGraphql, explicit));

    if (switchedTenant) {
        return BuildMobileApiBaseUrl(activeGraphql);
    }

    if (explicit) {
        return explicit.replace(/\/+$/, '');
    }
    if (activeGraphql) {
        return BuildMobileApiBaseUrl(activeGraphql, stamped || undefined);
    }
    if (stamped) {
        return BuildMobileApiBaseUrl('', stamped);
    }
    return '';
}

/** Configuration for {@link MjApiAttachmentUploadTransport}. */
export interface MjApiAttachmentUploadTransportOptions {
    /** Explicit MJAPI base URL (or dynamic getter) including any deployment base path. */
    readonly ApiBaseUrl: string | (() => string);
    /** Optional relative path for raw binary staging (default `/media/upload-stage`). */
    readonly StagePath?: string;
    /** Executes a GraphQL mutation/query against MJAPI. */
    readonly ExecuteGql: (query: string, variables?: Record<string, unknown>) => Promise<Record<string, unknown>>;
    /** Optional callback returning the active Bearer token when needed. */
    readonly GetAuthToken?: () => Promise<string | null> | string | null;
}

/**
 * Concrete MJAPI proxy upload transport backed by the narrowly scoped server-side
 * `CreateScopedAttachmentUploadToken` → `POST <ApiBaseUrl>/media/upload-stage` →
 * `FinalizeScopedAttachmentUpload` pipeline.
 *
 * - Authorizes caller ownership of the target conversation detail (or Read+Update on
 *   the target record) on the server, unblocking `UI`-role users without granting
 *   direct `CanCreate` on `MJ: Files` or `MJ: File Entity Record Links`.
 * - Always posts to explicit `ApiBaseUrl` + `StagePath` (ignores server `Url` so
 *   deployments with `MJAPI_BASE_PATH` never double-prefix and prefix-stripping
 *   proxies preserve the public prefix).
 */
export class MjApiAttachmentUploadTransport implements IAttachmentUploadTransport {
    private readonly options: MjApiAttachmentUploadTransportOptions;

    public constructor(options: MjApiAttachmentUploadTransportOptions) {
        this.options = options;
    }

    /** Resolves the active MJAPI base URL (supports static string or dynamic provider). */
    public ResolveApiBaseUrl(): string {
        const raw = typeof this.options.ApiBaseUrl === 'function' ? this.options.ApiBaseUrl() : this.options.ApiBaseUrl;
        return typeof raw === 'string' ? raw.trim() : '';
    }

    /** Resolves the staging URL from `ApiBaseUrl` + `StagePath`. */
    public GetStageUrl(): string {
        return JoinAttachmentApiUrl(
            this.ResolveApiBaseUrl(),
            this.options.StagePath ?? DEFAULT_PROXY_UPLOAD_STAGE_PATH,
        );
    }

    public async RequestUploadSlot(request: UploadSlotRequest): Promise<UploadSlotResponse> {
        const mutation = `
            mutation CreateScopedAttachmentUploadToken($input: ScopedAttachmentUploadTokenInput!) {
                CreateScopedAttachmentUploadToken(input: $input) {
                    Success
                    Token
                    Url
                    ErrorMessage
                }
            }
        `;
        const gqlResult = await this.options.ExecuteGql(mutation, {
            input: {
                FileName: request.FileName,
                MimeType: request.MimeType,
                SizeBytes: request.SizeBytes,
                ...(request.ConversationDetailId
                    ? { ConversationDetailID: request.ConversationDetailId }
                    : {}),
                ...(request.EntityRecordTarget
                    ? {
                          EntityName: request.EntityRecordTarget.EntityName,
                          RecordID: request.EntityRecordTarget.RecordKey.ToCompactURLSegment(),
                      }
                    : {}),
            },
        });
        const payload = gqlResult.CreateScopedAttachmentUploadToken as
            | { Success?: boolean; Token?: string; Url?: string; ErrorMessage?: string }
            | undefined;

        if (!payload?.Success || !payload.Token) {
            throw new Error(payload?.ErrorMessage ?? 'Failed to mint upload token.');
        }

        // Always compose from explicit ApiBaseUrl + StagePath:
        // - Prevents doubling when the server returns ApiRoute('/media/upload-stage') with base path.
        // - Preserves the public prefix when behind a prefix-stripping reverse proxy.
        const uploadUrl = this.GetStageUrl();

        return {
            Mode: 'proxy',
            UploadUrl: uploadUrl,
            Method: 'POST',
            UploadTicket: payload.Token,
            Headers: {
                Authorization: `Bearer ${payload.Token}`,
                'Content-Type': request.MimeType,
                'x-file-name': encodeURIComponent(request.FileName),
            },
        };
    }

    public async FinalizeUpload(request: FinalizeUploadRequest): Promise<FinalizeUploadResponse> {
        const parsedStage = parseJsonRecord(request.ResponseBody);
        const stagedToken = typeof parsedStage?.UploadToken === 'string' ? parsedStage.UploadToken : undefined;
        if (!stagedToken) {
            throw new Error('MJAPI upload stage response did not include an UploadToken.');
        }

        const mutation = `
            mutation FinalizeScopedAttachmentUpload($input: FinalizeScopedAttachmentUploadInput!) {
                FinalizeScopedAttachmentUpload(input: $input) {
                    Success
                    FileID
                    AttachmentID
                    LinkID
                    ErrorMessage
                }
            }
        `;
        const gqlResult = await this.options.ExecuteGql(mutation, {
            input: {
                UploadToken: stagedToken,
                FileName: request.FileName,
                MimeType: request.MimeType,
                ...(request.ConversationDetailId
                    ? { ConversationDetailID: request.ConversationDetailId }
                    : {}),
                ...(request.EntityRecordTarget
                    ? {
                          EntityName: request.EntityRecordTarget.EntityName,
                          RecordID: request.EntityRecordTarget.RecordKey.ToCompactURLSegment(),
                      }
                    : {}),
            },
        });
        const payload = gqlResult.FinalizeScopedAttachmentUpload as
            | {
                  Success?: boolean;
                  FileID?: string;
                  AttachmentID?: string;
                  LinkID?: string;
                  ErrorMessage?: string;
              }
            | undefined;

        if (!payload?.Success || !payload.FileID) {
            throw new Error(payload?.ErrorMessage ?? 'Failed to finalize uploaded file.');
        }

        return {
            FileId: payload.FileID,
            AttachmentId: payload.AttachmentID,
            LinkId: payload.LinkID,
            AlreadyLinked: Boolean(payload.AttachmentID || payload.LinkID),
        };
    }
}

/** Safely parses a JSON object body returned from an upload stage endpoint. */
function parseJsonRecord(raw: string | undefined): Record<string, unknown> | null {
    if (!raw || !raw.trim()) {
        return null;
    }
    try {
        const parsed: Record<string, unknown> | string | number | boolean | null = JSON.parse(raw);
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed;
        }
        return null;
    } catch {
        return null;
    }
}

/**
 * Coordinates attachment validation, inline-vs-storage routing, signed-URL / MJAPI proxy
 * binary upload, progress reporting, cancellation, and record linking.
 */
export class AttachmentUploadService {
    private readonly transport?: IAttachmentUploadTransport;
    private readonly allowedMimeTypes: readonly string[];
    private readonly explicitAllowedMimeTypes?: readonly string[];
    private readonly maxBytes: number;
    private readonly defaultInlineThresholdBytes: number;
    private readonly timeoutMs: number;
    private readonly httpUploadFn: BinaryHttpUploadFn;
    private readonly inlineSaveFn: NonNullable<AttachmentUploadServiceOptions['InlineSaveFn']>;
    private readonly attachFileIdFn: NonNullable<AttachmentUploadServiceOptions['AttachFileIdFn']>;
    private readonly linkRecordFn: NonNullable<AttachmentUploadServiceOptions['LinkRecordFn']>;

    public constructor(options: AttachmentUploadServiceOptions = {}) {
        this.transport = options.Transport;
        this.explicitAllowedMimeTypes = options.AllowedMimeTypes;
        this.allowedMimeTypes = options.AllowedMimeTypes ?? DEFAULT_ALLOWED_MIME_TYPES;
        this.maxBytes = options.MaxBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
        this.defaultInlineThresholdBytes =
            options.DefaultInlineThresholdBytes ?? DEFAULT_INLINE_STORAGE_THRESHOLD_BYTES;
        this.timeoutMs = options.TimeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS;
        this.httpUploadFn = options.HttpUploadFn ?? DefaultBinaryHttpUpload;
        this.inlineSaveFn = options.InlineSaveFn ?? AttachCapturedFileToMessage;
        this.attachFileIdFn = options.AttachFileIdFn ?? AttachFileIdToMessage;
        this.linkRecordFn = options.LinkRecordFn ?? LinkFileToRecord;
    }

    /** Returns `true` when a non-inline upload transport is configured. */
    public get SupportsNonInlineUpload(): boolean {
        return this.transport !== undefined;
    }

    /**
     * Validates, routes, and persists a captured attachment (inline for small chat
     * attachments; signed-URL or MJAPI proxy upload for large files and record attachments).
     *
     * Routing runs before MIME enforcement so small inline chat attachments preserve full
     * compatibility with arbitrary document types (including `application/octet-stream` when
     * OS pickers omit MIME types), while non-inline proxy/storage uploads enforce the strict
     * server-aligned MIME allowlist (inferring MIME from filename extension when missing or
     * `application/octet-stream`). Never throws.
     */
    public async Upload(request: AttachmentUploadRequest): Promise<AttachmentUploadResult> {
        const { Attachment, SizeBytes, OnProgress, Signal } = request;

        if (Signal?.aborted) {
            emitProgress(OnProgress, 'cancelled', 0, SizeBytes);
            return cancelledResult();
        }

        emitProgress(OnProgress, 'validating', 0, SizeBytes);
        if (!Number.isFinite(SizeBytes) || SizeBytes <= 0) {
            emitProgress(OnProgress, 'failed', 0, SizeBytes);
            return {
                Ok: false,
                Reason: 'invalid',
                Message: 'The attachment is empty or has an invalid file size.',
                Retryable: false,
            };
        }
        if (SizeBytes > this.maxBytes) {
            const maxMb = (this.maxBytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '');
            emitProgress(OnProgress, 'failed', 0, SizeBytes);
            return {
                Ok: false,
                Reason: 'too-large',
                Message: `This file exceeds the maximum allowed upload size of ${maxMb} MB.`,
                Retryable: false,
            };
        }

        const shouldInline =
            Boolean(request.ConversationDetailId) &&
            !request.EntityRecordTarget &&
            ConversationUtility.ShouldStoreInline(
                SizeBytes,
                request.AgentInlineThresholdBytes ?? null,
                this.defaultInlineThresholdBytes,
            );

        const rawNormalizedMime = NormalizeMimeType(Attachment.mimeType);
        const inferredMime =
            !rawNormalizedMime || rawNormalizedMime === 'application/octet-stream'
                ? InferMimeTypeFromFileName(Attachment.name)
                : null;
        const resolvedMime = inferredMime ?? rawNormalizedMime;

        if (shouldInline && request.ConversationDetailId) {
            const inlineMime = resolvedMime || 'application/octet-stream';
            if (this.explicitAllowedMimeTypes && !IsMimeTypeAllowed(inlineMime, this.explicitAllowedMimeTypes)) {
                emitProgress(OnProgress, 'failed', 0, SizeBytes);
                return {
                    Ok: false,
                    Reason: 'invalid-mime',
                    Message: `File type "${inlineMime}" is not supported for mobile attachments.`,
                    Retryable: false,
                };
            }
            const inlineAtt: CapturedAttachment = {
                ...Attachment,
                mimeType: inlineMime,
                size: SizeBytes,
            };
            return this.uploadInline(request, inlineAtt);
        }

        const nonInlineValidation = ValidateAttachmentForUpload(
            { ...Attachment, mimeType: resolvedMime },
            SizeBytes,
            {
                AllowedMimeTypes: this.allowedMimeTypes,
                MaxBytes: this.maxBytes,
            },
        );
        if (!nonInlineValidation.Valid) {
            emitProgress(OnProgress, 'failed', 0, SizeBytes);
            return {
                Ok: false,
                Reason: nonInlineValidation.Reason,
                Message: nonInlineValidation.Message,
                Retryable: false,
            };
        }

        const normalizedAtt: CapturedAttachment = {
            ...Attachment,
            mimeType: nonInlineValidation.NormalizedMimeType,
            size: SizeBytes,
        };
        return this.uploadNonInline(request, normalizedAtt);
    }

    private async uploadInline(
        request: AttachmentUploadRequest,
        attachment: CapturedAttachment,
    ): Promise<AttachmentUploadResult> {
        const { SizeBytes, OnProgress, Signal } = request;
        if (Signal?.aborted) {
            emitProgress(OnProgress, 'cancelled', 0, SizeBytes);
            return cancelledResult();
        }

        emitProgress(OnProgress, 'inline', 0, SizeBytes);
        const base64 = request.GetBase64 ? await request.GetBase64() : null;
        if (Signal?.aborted) {
            emitProgress(OnProgress, 'cancelled', 0, SizeBytes);
            return cancelledResult();
        }
        if (!base64) {
            emitProgress(OnProgress, 'failed', 0, SizeBytes);
            return {
                Ok: false,
                Reason: 'invalid',
                Message: 'The file could not be read from this device.',
                Retryable: false,
            };
        }

        const result = await this.inlineSaveFn(
            request.ConversationDetailId!,
            attachment,
            base64,
            request.AgentInlineThresholdBytes ?? null,
            request.ContextUser,
        );
        if (!result.ok) {
            emitProgress(OnProgress, 'failed', 0, SizeBytes);
            return {
                Ok: false,
                Reason: result.reason,
                Message: result.message,
                Retryable: result.reason === 'save-failed',
            };
        }

        emitProgress(OnProgress, 'completed', SizeBytes, SizeBytes);
        return {
            Ok: true,
            Mode: 'inline',
            AttachmentId: result.attachmentId,
            SizeBytes,
            MimeType: attachment.mimeType,
        };
    }

    private async uploadNonInline(
        request: AttachmentUploadRequest,
        attachment: CapturedAttachment,
    ): Promise<AttachmentUploadResult> {
        const { SizeBytes, OnProgress, Signal } = request;
        if (!this.transport) {
            emitProgress(OnProgress, 'failed', 0, SizeBytes);
            return {
                Ok: false,
                Reason: 'too-large',
                Message: 'This file is too large to attach inline and no upload transport is configured.',
                Retryable: false,
            };
        }

        const bytes = request.GetBytes ? await request.GetBytes() : null;
        if (Signal?.aborted) {
            emitProgress(OnProgress, 'cancelled', 0, SizeBytes);
            return cancelledResult();
        }
        if (!bytes || bytes.byteLength === 0) {
            emitProgress(OnProgress, 'failed', 0, SizeBytes);
            return {
                Ok: false,
                Reason: 'invalid',
                Message: 'The file bytes could not be read from this device.',
                Retryable: false,
            };
        }

        const effectiveSizeBytes = bytes.byteLength;
        if (effectiveSizeBytes > this.maxBytes) {
            const maxMb = (this.maxBytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '');
            emitProgress(OnProgress, 'failed', 0, effectiveSizeBytes);
            return {
                Ok: false,
                Reason: 'too-large',
                Message: `This file exceeds the maximum allowed upload size of ${maxMb} MB.`,
                Retryable: false,
            };
        }

        let slot: UploadSlotResponse;
        try {
            emitProgress(OnProgress, 'negotiating', 0, effectiveSizeBytes);
            slot = await this.transport.RequestUploadSlot({
                FileName: attachment.name,
                MimeType: attachment.mimeType,
                SizeBytes: effectiveSizeBytes,
                ConversationDetailId: request.ConversationDetailId,
                EntityRecordTarget: request.EntityRecordTarget,
                ContextUser: request.ContextUser,
                Signal,
            });
        } catch (error) {
            const failure = classifyThrownUploadError(error, Signal);
            emitProgress(OnProgress, failure.Reason === 'cancelled' ? 'cancelled' : 'failed', 0, effectiveSizeBytes);
            return failure;
        }

        if (Signal?.aborted) {
            emitProgress(OnProgress, 'cancelled', 0, effectiveSizeBytes);
            return cancelledResult();
        }

        let uploadResponse: BinaryHttpUploadResponse;
        try {
            emitProgress(OnProgress, 'uploading', 0, effectiveSizeBytes);
            const headers: Record<string, string> = {
                'Content-Type': attachment.mimeType,
                ...(slot.Headers ?? {}),
            };
            uploadResponse = await this.httpUploadFn({
                Url: slot.UploadUrl,
                Method: slot.Method ?? (slot.Mode === 'proxy' ? 'POST' : 'PUT'),
                Headers: headers,
                Body: bytes,
                TimeoutMs: this.timeoutMs,
                Signal,
                OnByteProgress: (loaded, total) => emitProgress(OnProgress, 'uploading', loaded, total || effectiveSizeBytes),
            });
        } catch (error) {
            const failure = classifyThrownUploadError(error, Signal);
            emitProgress(OnProgress, failure.Reason === 'cancelled' ? 'cancelled' : 'failed', 0, effectiveSizeBytes);
            return failure;
        }

        if (!uploadResponse.Ok) {
            const failure = ClassifyUploadHttpFailure(uploadResponse.Status);
            emitProgress(OnProgress, 'failed', 0, effectiveSizeBytes);
            return failure;
        }

        if (Signal?.aborted) {
            emitProgress(OnProgress, 'cancelled', 0, effectiveSizeBytes);
            return cancelledResult();
        }

        return this.finalizeAndLink(
            { ...request, SizeBytes: effectiveSizeBytes },
            { ...attachment, size: effectiveSizeBytes },
            slot,
            uploadResponse.BodyText,
        );
    }

    private async finalizeAndLink(
        request: AttachmentUploadRequest,
        attachment: CapturedAttachment,
        slot: UploadSlotResponse,
        responseBody: string,
    ): Promise<AttachmentUploadResult> {
        const { SizeBytes, OnProgress, Signal } = request;
        let finalized: FinalizeUploadResponse;
        try {
            emitProgress(OnProgress, 'finalizing', SizeBytes, SizeBytes);
            finalized = await this.transport!.FinalizeUpload({
                Slot: slot,
                ResponseBody: responseBody,
                FileName: attachment.name,
                MimeType: attachment.mimeType,
                SizeBytes,
                ConversationDetailId: request.ConversationDetailId,
                EntityRecordTarget: request.EntityRecordTarget,
                ContextUser: request.ContextUser,
                Signal,
            });
        } catch (error) {
            const failure = classifyThrownUploadError(error, Signal);
            emitProgress(OnProgress, failure.Reason === 'cancelled' ? 'cancelled' : 'failed', 0, SizeBytes);
            return failure;
        }

        if (!finalized.FileId) {
            emitProgress(OnProgress, 'failed', 0, SizeBytes);
            return {
                Ok: false,
                Reason: 'save-failed',
                Message: 'Upload completed but the server did not return a file ID.',
                Retryable: false,
            };
        }

        let attachmentId: string | undefined = finalized.AttachmentId;
        if (!finalized.AlreadyLinked) {
            if (request.ConversationDetailId) {
                const linked = await this.attachFileIdFn(
                    request.ConversationDetailId,
                    attachment,
                    finalized.FileId,
                    SizeBytes,
                    request.ContextUser,
                );
                if (!linked.ok) {
                    emitProgress(OnProgress, 'failed', 0, SizeBytes);
                    return {
                        Ok: false,
                        Reason: linked.reason,
                        Message: linked.message,
                        Retryable: linked.reason === 'save-failed',
                    };
                }
                attachmentId = linked.attachmentId;
            }

            if (request.EntityRecordTarget) {
                const ok = await this.linkRecordFn(
                    finalized.FileId,
                    request.EntityRecordTarget.EntityName,
                    request.EntityRecordTarget.RecordKey,
                    request.ContextUser,
                );
                if (!ok) {
                    emitProgress(OnProgress, 'failed', 0, SizeBytes);
                    return {
                        Ok: false,
                        Reason: 'save-failed',
                        Message: 'The file uploaded, but linking it to the record failed.',
                        Retryable: true,
                    };
                }
            }
        }

        emitProgress(OnProgress, 'completed', SizeBytes, SizeBytes);
        return {
            Ok: true,
            Mode: slot.Mode,
            AttachmentId: attachmentId,
            FileId: finalized.FileId,
            ProviderKey: finalized.ProviderKey ?? slot.ProviderKey,
            SizeBytes,
            MimeType: attachment.mimeType,
        };
    }
}

/**
 * Composition helper constructing an {@link AttachmentUploadService} backed by
 * {@link MjApiAttachmentUploadTransport} when `ApiBaseUrl` is configured, or an
 * inline-only service when `ApiBaseUrl` is empty.
 */
export function CreateMobileAttachmentUploadService(options: {
    readonly ApiBaseUrl: string | (() => string);
    readonly ExecuteGql: (query: string, variables?: Record<string, unknown>) => Promise<Record<string, unknown>>;
    readonly GetAuthToken?: () => Promise<string | null> | string | null;
    readonly HttpUploadFn?: BinaryHttpUploadFn;
    readonly InlineSaveFn?: AttachmentUploadServiceOptions['InlineSaveFn'];
}): AttachmentUploadService {
    const hasConfiguredBase =
        typeof options.ApiBaseUrl === 'function'
            ? options.ApiBaseUrl().trim().length > 0
            : options.ApiBaseUrl.trim().length > 0;
    const transport =
        typeof options.ApiBaseUrl === 'function' || hasConfiguredBase
            ? new MjApiAttachmentUploadTransport({
                  ApiBaseUrl: typeof options.ApiBaseUrl === 'function' ? options.ApiBaseUrl : options.ApiBaseUrl.trim(),
                  ExecuteGql: options.ExecuteGql,
                  GetAuthToken: options.GetAuthToken,
              })
            : undefined;
    return new AttachmentUploadService({
        Transport: transport,
        HttpUploadFn: options.HttpUploadFn,
        InlineSaveFn: options.InlineSaveFn,
    });
}

/** Returns `true` when an upload progress phase represents active in-flight work. */
export function IsActiveUploadPhase(phase: AttachmentUploadPhase): boolean {
    return (
        phase === 'validating' ||
        phase === 'inline' ||
        phase === 'negotiating' ||
        phase === 'uploading' ||
        phase === 'finalizing'
    );
}

/** Returns a human-readable status label for an active attachment upload progress update. */
export function FormatUploadProgressLabel(progress: AttachmentUploadProgress): string {
    switch (progress.Phase) {
        case 'validating':
            return 'Checking attachment…';
        case 'inline':
            return 'Attaching file…';
        case 'negotiating':
            return 'Preparing upload…';
        case 'uploading':
            return `Uploading attachment… ${progress.Percent}%`;
        case 'finalizing':
            return 'Finalizing attachment…';
        case 'completed':
            return 'Attachment ready';
        case 'cancelled':
            return 'Upload cancelled';
        case 'failed':
            return 'Upload failed';
    }
}
