/**
 * @fileoverview Authenticated HTTP-Range media streaming route (`GET /media/:fileId`).
 *
 * Streams an `MJ: Files` object's bytes (optionally a byte range) to the browser so
 * `<audio>`/`<video>` elements get native progressive playback + seek-before-download
 * for large media — instead of the whole file being base64'd over GraphQL.
 *
 * Auth model: the request carries a short-lived signed token (`?token=`) minted by
 * `CreateMediaAccessToken` AFTER a per-user permission check. On each request this route:
 * 1. Re-verifies the token signature, expiry, `typ`, and `:fileId` match.
 * 2. Re-checks per-(user, file) read permission via a 60-second TTL cache
 *    (`MEDIA_PERMISSION_CACHE_TTL_MS`) so revoked permissions halt playback mid-stream
 *    within 60s.
 * 3. Enforces a bounded per-request HTTP Range chunk ceiling (`MAX_MEDIA_RANGE_CHUNK_BYTES`,
 *    16 MiB) before locating and streaming the storage bytes under a SYSTEM context.
 *
 * Mount unauthenticated, BEFORE the unified auth middleware:
 *   `app.use('/media', cors<cors.CorsRequest>(), CreateMediaStreamRouter())`
 *
 * @module @memberjunction/server/rest/MediaStreamHandler
 */

import { CreateIsolatedProvider } from '../isolatedProvider.js';
import { ServeBoundMedia } from './BoundMediaStream.js';
import { OnGuestMediaRevoked, VerifyGuestMedia } from './GuestMediaRevocation.js';
import express, { type Router, type Request, type Response } from 'express';
import type { Readable } from 'node:stream';
import { IMetadataProvider, LogError, Metadata, UserInfo, UserRoleInfo } from '@memberjunction/core';
import type { MJFileEntity } from '@memberjunction/core-entities';
import { IndexByUUID, NormalizeUUID, UserScopedCacheKey, UUIDsEqual } from '@memberjunction/global';
import { FileStorageEngine, StorageAccessEvaluator, StorageObjectKeyOf } from '@memberjunction/storage';
import type { FileStorageBase, ByteRange } from '@memberjunction/storage';
import { GetSystemUser, GetUserByID } from '../auth/index.js';
import {
  ComputeMediaSessionContextKey,
  MediaAccessKeyManager,
  type MediaAccessSessionContext,
} from './MediaAccessKeys.js';
import { UploadTokenManager } from './UploadTokenManager.js';
import {
  ClampOpenRangeToMaxBytes,
  ClampRangeToMaxBytes,
  ClassifyMediaRangeHeader,
  ParseRange,
  ResolveSuffixRange,
} from './mediaRange.js';
import { ContentDispositionFor } from './mediaContentDisposition.js';
import { CreateRouteRateLimiter } from './routeRateLimit.js';
import type { RouteRateLimitSettings } from '../routeRateLimitConfigUnits.js';

/** Maximum bytes served per HTTP Range request (16 MiB) so streaming playback issues bounded chunk requests and re-checks revoked permissions between chunks. */
export const MAX_MEDIA_RANGE_CHUNK_BYTES = 16 * 1024 * 1024;

/** Cache TTL (60 seconds) for per-(user, file) permission re-checks on GET /media/:fileId so revoked permissions halt playback mid-stream within 60 seconds. */
export const MEDIA_PERMISSION_CACHE_TTL_MS = 60_000;

/** Per-(user, file, sessionContext) permission re-check hook evaluated on `GET /media/:fileId` and cached for {@link MEDIA_PERMISSION_CACHE_TTL_MS}. */
export type MediaFilePermissionCheckFn = (
  userId: string,
  fileId: string,
  sessionContext?: MediaAccessSessionContext
) => Promise<boolean>;

interface MediaPermissionCacheEntry {
  UserId: string;
  FileId: string;
  ExpiresAtMs: number;
  InviteID?: string;
  Unsubscribe?: () => void;
}

/**
 * Time-bounded positive permission cache keyed by `(userId, fileId, sessionContext)` via
 * {@link UserScopedCacheKey}. Positive decisions expire after `TtlMs` (default 60 s); denials
 * are never cached so permission revocations take effect within the TTL and re-grants work
 * immediately. Including `sessionContext` isolates guests sharing the Anonymous principal ID.
 */
export class MediaPermissionCache {
  private readonly entries = new Map<string, MediaPermissionCacheEntry>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  public constructor(ttlMs: number = MEDIA_PERMISSION_CACHE_TTL_MS, now: () => number = () => Date.now()) {
    this.ttlMs = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : MEDIA_PERMISSION_CACHE_TTL_MS;
    this.now = now;
  }

  /** Configured cache entry lifetime in milliseconds. */
  public get TtlMs(): number {
    return this.ttlMs;
  }

  /** Returns `true` when a non-expired positive grant is cached for `(userId, fileId, sessionContext)`, else `null`. */
  public GetAllowed(userId: string, fileId: string, sessionContext?: MediaAccessSessionContext): boolean | null {
    const key = this.buildKey(userId, fileId, sessionContext);
    if (!key) {
      return null;
    }
    const entry = this.entries.get(key);
    if (!entry) {
      return null;
    }
    if (this.now() >= entry.ExpiresAtMs) {
      this.removeEntry(key);
      return null;
    }
    return true;
  }

  /** Caches a positive grant for `(userId, fileId, sessionContext)` for `ttlMs`, pruning expired entries opportunistically. */
  public SetAllowed(userId: string, fileId: string, sessionContext?: MediaAccessSessionContext): void {
    const key = this.buildKey(userId, fileId, sessionContext);
    if (!key) {
      return;
    }
    const nowMs = this.now();
    this.pruneExpired(nowMs);
    this.removeEntry(key);
    const invite = sessionContext?.GuestShare?.InviteID;
    this.entries.set(key, {
      UserId: NormalizeUUID(userId),
      FileId: NormalizeUUID(fileId),
      ExpiresAtMs: nowMs + this.ttlMs,
      InviteID: invite,
      Unsubscribe: invite ? OnGuestMediaRevoked(invite, () => this.InvalidateInvite(invite)) : undefined,
    });
  }

  /**
   * Removes cached grants for a specific `(userId, fileId, sessionContext)`, all session variants
   * for `(userId, fileId)`, all entries for a user, or all entries.
   */
  public Invalidate(userId?: string, fileId?: string, sessionContext?: MediaAccessSessionContext): void {
    if (userId && fileId && sessionContext !== undefined) {
      const key = this.buildKey(userId, fileId, sessionContext);
      if (key) {
        this.removeEntry(key);
      }
      return;
    }
    if (userId && fileId) {
      for (const [key, entry] of this.entries) {
        if (UUIDsEqual(entry.UserId, userId) && UUIDsEqual(entry.FileId, fileId)) {
          this.removeEntry(key);
        }
      }
      return;
    }
    if (userId) {
      for (const [key, entry] of this.entries) {
        if (UUIDsEqual(entry.UserId, userId)) {
          this.removeEntry(key);
        }
      }
      return;
    }
    this.Clear();
  }

  public InvalidateInvite(inviteID: string): void {
    for (const [key, entry] of this.entries) {
      if (UUIDsEqual(entry.InviteID, inviteID)) this.removeEntry(key);
    }
  }

  /** Clears all cached permission decisions. */
  public Clear(): void {
    for (const key of this.entries.keys()) this.removeEntry(key);
  }

  private removeEntry(key: string): void {
    this.entries.get(key)?.Unsubscribe?.();
    this.entries.delete(key);
  }

  private buildKey(userId: string, fileId: string, sessionContext?: MediaAccessSessionContext): string | null {
    const normalizedUser = NormalizeUUID(userId);
    const normalizedFile = NormalizeUUID(fileId);
    const contextKey = ComputeMediaSessionContextKey(sessionContext);
    return contextKey
      ? UserScopedCacheKey(normalizedUser, normalizedFile, contextKey)
      : UserScopedCacheKey(normalizedUser, normalizedFile);
  }

  private pruneExpired(nowMs: number): void {
    for (const [key, entry] of this.entries) {
      if (nowMs >= entry.ExpiresAtMs) {
        this.removeEntry(key);
      }
    }
  }
}

/** A located bytes source for a file: the driver + the provider key to read. */
interface FileBytesSource {
  driver: FileStorageBase;
  providerKey: string;
  contentType: string;
  fileName: string;
}

/** Options for {@link CreateMediaStreamRouter}. */
export interface MediaStreamRouterOptions {
  /**
   * Per-route limiter settings (normally `configInfo.rateLimiting.routes`). Omitted groups use the
   * defaults in `routeRateLimitConfigUnits.ts`, which are on.
   */
  RateLimits?: {
    Upload?: Partial<RouteRateLimitSettings>;
    Read?: Partial<RouteRateLimitSettings>;
  };
  /**
   * Maximum bytes served per HTTP Range request. Defaults to {@link MAX_MEDIA_RANGE_CHUNK_BYTES} (16 MiB).
   */
  MaxRangeChunkBytes?: number;
  /**
   * TTL in milliseconds for cached per-(user, file) permission re-checks. Defaults to
   * {@link MEDIA_PERMISSION_CACHE_TTL_MS} (60 seconds).
   */
  PermissionCacheTtlMs?: number;
  /**
   * Optional per-(user, file) permission re-check hook invoked on `GET /media/:fileId` and cached
   * for `PermissionCacheTtlMs`. When omitted, re-verifies `MJ: Files` and `StorageAccessEvaluator`
   * read access as the token's user.
   */
  CheckFilePermission?: MediaFilePermissionCheckFn;
  /** Optional clock returning epoch ms (defaults to `Date.now`), intended for deterministic TTL tests. */
  Now?: () => number;
  /** Optional shared permission cache instance (defaults to a fresh router-scoped cache). */
  PermissionCache?: MediaPermissionCache;
}

interface MediaReadRuntimeConfig {
  MaxRangeChunkBytes: number;
  PermissionCache: MediaPermissionCache;
  CheckFilePermission: MediaFilePermissionCheckFn;
}

/**
 * Builds the Express router exposing:
 * - `GET /media/:fileId` and `GET /media/:fileId/:filename` (Range streaming with bounded chunk cap and 60s cached permission re-check)
 * - `POST /media/upload-stage` (Raw binary upload staging)
 */
export function CreateMediaStreamRouter(options?: MediaStreamRouterOptions): Router {
  const router = express.Router();
  // Per-IP limiters (on by default; see routeRateLimit.ts). The upload route takes 100 MB bodies,
  // so it has its own tighter budget, applied before the body is read.
  const uploadLimiter = CreateRouteRateLimiter('mediaUpload', options?.RateLimits?.Upload);
  const readLimiter = CreateRouteRateLimiter('mediaRead', options?.RateLimits?.Read);
  const maxRangeChunkBytes =
    options?.MaxRangeChunkBytes !== undefined && Number.isFinite(options.MaxRangeChunkBytes) && options.MaxRangeChunkBytes > 0
      ? Math.floor(options.MaxRangeChunkBytes)
      : MAX_MEDIA_RANGE_CHUNK_BYTES;
  const runtimeConfig: MediaReadRuntimeConfig = {
    MaxRangeChunkBytes: maxRangeChunkBytes,
    PermissionCache:
      options?.PermissionCache ?? new MediaPermissionCache(options?.PermissionCacheTtlMs ?? MEDIA_PERMISSION_CACHE_TTL_MS, options?.Now),
    CheckFilePermission: options?.CheckFilePermission ?? defaultCheckMediaFilePermission,
  };

  router.post(
    '/upload-stage',
    ...uploadLimiter,
    authenticateAndParseUploadBody,
    async (req: Request, res: Response) => {
      await handleUploadStageRequest(req, res);
    }
  );

  router.get('/:fileId', ...readLimiter, async (req: Request, res: Response) => {
    await handleMediaRequest(req, res, runtimeConfig);
  });
  router.get('/:fileId/:filename', ...readLimiter, async (req: Request, res: Response) => {
    await handleMediaRequest(req, res, runtimeConfig);
  });
  return router;
}

/** @deprecated Use {@link CreateMediaStreamRouter}. */
export function createMediaStreamRouter(): Router {
  return CreateMediaStreamRouter();
}

/** Reads the signed upload token from the Authorization header (Bearer or bare). */
function extractUploadToken(req: Request): string {
  const authHeader = req.headers.authorization || '';
  return authHeader.startsWith('Bearer ') ? authHeader.substring(7).trim() : authHeader.trim();
}

/**
 * Verifies the signed upload token and enforces its optional `maxBytes` claim BEFORE and DURING
 * body parsing. Rejects unauthenticated requests (401) and oversized `Content-Length` headers (413)
 * immediately without reading body bytes, and binds `express.raw({ limit })` to the token's cap
 * so chunked transfers without `Content-Length` are also aborted before buffering excess bytes.
 */
function authenticateAndParseUploadBody(req: Request, res: Response, next: express.NextFunction): void {
  const token = extractUploadToken(req);
  const verified = MediaAccessKeyManager.Instance.VerifyUpload(token);
  if (!verified.Valid || !verified.UserId) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(401).json({ Success: false, ErrorMessage: 'Authorization header with a valid Bearer upload token required.' });
    return;
  }

  const routeMaxBytes = UploadTokenManager.Instance.MaxFileSizeBytes;
  const effectiveMaxBytes =
    verified.MaxBytes !== undefined ? Math.min(verified.MaxBytes, routeMaxBytes) : routeMaxBytes;

  const rawContentLength = req.headers['content-length'];
  if (typeof rawContentLength === 'string' && rawContentLength.trim().length > 0) {
    const declaredLength = Number(rawContentLength);
    if (Number.isFinite(declaredLength) && declaredLength > effectiveMaxBytes) {
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(413).json({
        Success: false,
        ErrorMessage: `Upload payload exceeds the allowed limit of ${effectiveMaxBytes} bytes.`,
      });
      return;
    }
  }

  const rawParser = express.raw({ type: () => true, limit: effectiveMaxBytes });
  rawParser(req, res, (err?: unknown) => {
    if (err) {
      res.setHeader('Cache-Control', 'private, no-store');
      const status =
        typeof err === 'object' && err !== null && typeof Reflect.get(err, 'status') === 'number'
          ? (Reflect.get(err, 'status') as number)
          : 400;
      const errType = typeof err === 'object' && err !== null ? Reflect.get(err, 'type') : undefined;
      if (status === 413 || errType === 'entity.too.large') {
        res.status(413).json({
          Success: false,
          ErrorMessage: `Upload payload exceeds the allowed limit of ${effectiveMaxBytes} bytes.`,
        });
        return;
      }
      res.status(status).json({
        Success: false,
        ErrorMessage: err instanceof Error ? err.message : 'Invalid upload payload.',
      });
      return;
    }
    next();
  });
}

/**
 * Authenticated raw binary upload staging handler (`POST /media/upload-stage`).
 *
 * Accepts raw file binary bytes directly in request body, stages in UploadTokenManager
 * memory cache, and returns an ephemeral single-use upload token for the GraphQL mutation.
 *
 * Security: Requires a cryptographically signed media-upload token minted by `CreateUploadStageToken`
 * (verified via `MediaAccessKeyManager.Instance.VerifyUpload`).
 */
async function handleUploadStageRequest(req: Request, res: Response): Promise<void> {
  // Never let CDNs or shared caches retain upload endpoints
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  // 1. Resolve signed upload token strictly from Authorization header (avoids bearer token in URL logs)
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.substring(7).trim() : authHeader.trim();

  if (!token) {
    console.warn('[MediaStreamHandler] POST /media/upload-stage: Missing or empty Authorization header');
    res.status(401).json({ Success: false, ErrorMessage: 'Authorization header with Bearer token required.' });
    return;
  }

  // Cryptographically verify token signature, expiry, and 'media-upload' typ claim
  const uploadVerify = MediaAccessKeyManager.Instance.VerifyUpload(token);
  if (!uploadVerify.Valid || !uploadVerify.UserId) {
    console.warn(`[MediaStreamHandler] POST /media/upload-stage: Token verification failed: ${uploadVerify.Error || 'invalid or expired'}`);
    res.status(401).json({ Success: false, ErrorMessage: `Invalid or expired upload token: ${uploadVerify.Error || 'unauthorized'}` });
    return;
  }

  const userId = uploadVerify.UserId;

  // 2. Validate binary body (including defense-in-depth check against token maxBytes)
  const buffer = req.body as Buffer;
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
    res.status(400).json({ Success: false, ErrorMessage: 'Empty or invalid file payload.' });
    return;
  }
  if (uploadVerify.MaxBytes !== undefined && buffer.length > uploadVerify.MaxBytes) {
    res.status(413).json({
      Success: false,
      ErrorMessage: `Upload payload exceeds the allowed limit of ${uploadVerify.MaxBytes} bytes.`,
    });
    return;
  }

  // 3. Extract and sanitize metadata
  const rawFileName = (req.headers['x-file-name'] as string) || (req.query.fileName as string) || 'upload.bin';
  let fileName = 'upload.bin';
  try {
    fileName = decodeURIComponent(rawFileName);
  } catch {
    fileName = rawFileName;
  }
  // Sanitize filename: remove directory traversal, leading slashes, control chars
  fileName = fileName.replace(/[/\\]+/g, '_').replace(/^\.+/, '').replace(/[\x00-\x1f\x7f]/g, '').trim() || 'upload.bin';

  const mimeType = (req.headers['content-type'] as string) || (req.query.mimeType as string) || 'application/octet-stream';

  try {
    const uploadToken = UploadTokenManager.Instance.Stage({
      buffer,
      fileName,
      mimeType,
      userId,
    });

    res.status(200).json({
      Success: true,
      UploadToken: uploadToken,
      FileName: fileName,
      MimeType: mimeType,
      ContentLength: buffer.length,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    LogError(`[MediaStream] Upload staging failed for '${fileName}': ${message}`);
    res.status(400).json({ Success: false, ErrorMessage: message });
  }
}

function resolveSynthesizedRolesForMediaSession(
  baseUserId: string,
  sessionContext: MediaAccessSessionContext,
  provider: IMetadataProvider | undefined
): UserRoleInfo[] {
  const providerRoles = Array.isArray(provider?.Roles) ? provider.Roles : [];
  const liveRolesById = providerRoles.length > 0 ? IndexByUUID(providerRoles) : null;
  const resolved: UserRoleInfo[] = [];

  for (const claimed of sessionContext.SynthesizedRoles ?? []) {
    if (liveRolesById) {
      const liveRole = liveRolesById.Get(claimed.RoleID);
      if (!liveRole) {
        continue; // Role was removed from metadata — fail closed for that grant
      }
      const roleObj =
        typeof UserRoleInfo === 'function'
          ? new UserRoleInfo({ UserID: baseUserId, RoleID: liveRole.ID, Role: liveRole.Name })
          : ({ UserID: baseUserId, RoleID: liveRole.ID, Role: liveRole.Name } as UserRoleInfo);
      resolved.push(roleObj);
    } else {
      const roleObj =
        typeof UserRoleInfo === 'function'
          ? new UserRoleInfo({ UserID: baseUserId, RoleID: claimed.RoleID, Role: claimed.Role ?? '' })
          : ({ UserID: baseUserId, RoleID: claimed.RoleID, Role: claimed.Role ?? '' } as UserRoleInfo);
      resolved.push(roleObj);
    }
  }
  return resolved;
}

/**
 * Reconstructs the effective per-session {@link UserInfo} from a fresh DB/cached `baseUser` and
 * the signed `sessionContext` carried in the media token (without mutating the cached user).
 *
 * - For ordinary non-scoped users (`sessionContext === undefined`), returns `baseUser` as-is so
 *   live DB roles and active status always govern access.
 * - For anonymous magic-link / widget guest sessions (`IsMagicLinkAnonymous === true`), clones
 *   the shared Anonymous principal and re-attaches the signed synthesized roles, visitor ID,
 *   widget ID, and `MagicLinkScope` — matching `BuildMagicLinkSessionUser`.
 * - For named scoped sessions (e.g., `MagicLinkScope`, `TenantContext`, `APIKeyActingContext`,
 *   `APIKeyRowFilters`, `Impersonation`), clones `baseUser` keeping its LIVE DB roles and stamps
 *   the narrowing session context. Returns `null` (fail closed) if a `targetWithinActor`
 *   impersonation actor is missing or inactive.
 */
export async function ReconstructMediaSessionUser(
  baseUser: UserInfo,
  sessionContext: MediaAccessSessionContext | undefined,
  provider?: IMetadataProvider
): Promise<UserInfo | null> {
  if (!sessionContext) {
    return baseUser;
  }

  const effectiveRoles = sessionContext.IsMagicLinkAnonymous
    ? resolveSynthesizedRolesForMediaSession(baseUser.ID, sessionContext, provider)
    : baseUser.UserRoles;

  const clone: UserInfo =
    typeof UserInfo === 'function'
      ? new UserInfo(provider ?? null, {
          ...baseUser,
          _UserRoles: undefined,
          UserRoles: effectiveRoles,
        })
      : ({ ...baseUser, UserRoles: effectiveRoles } as unknown as UserInfo);

  if (sessionContext.IsMagicLinkAnonymous) {
    clone.IsMagicLinkAnonymous = true;
    if (sessionContext.AnonymousVisitorID) {
      clone.AnonymousVisitorID = sessionContext.AnonymousVisitorID;
    }
  }
  if (sessionContext.MagicLinkScope) {
    clone.MagicLinkScope = {
      ...(sessionContext.MagicLinkScope.ResourceID ? { ResourceID: sessionContext.MagicLinkScope.ResourceID } : {}),
      ...(sessionContext.MagicLinkScope.ResourceType ? { ResourceType: sessionContext.MagicLinkScope.ResourceType } : {}),
    };
  }
  if (sessionContext.WidgetID) {
    clone.WidgetGuestContext = { WidgetID: sessionContext.WidgetID };
  }
  if (sessionContext.TenantContext) {
    clone.TenantContext = {
      TenantID: sessionContext.TenantContext.TenantID,
      Source: sessionContext.TenantContext.Source,
    };
  }
  if (sessionContext.APIKeyActingContext) {
    clone.APIKeyActingContext = {
      ...sessionContext.APIKeyActingContext,
      ...(sessionContext.APIKeyActingContext.ActingCompanyIDs
        ? { ActingCompanyIDs: [...sessionContext.APIKeyActingContext.ActingCompanyIDs] }
        : {}),
    };
  }
  if (sessionContext.APIKeyRowFilters && sessionContext.APIKeyRowFilters.length > 0) {
    clone.APIKeyRowFilters = sessionContext.APIKeyRowFilters.map((f) => ({ ...f }));
  }
  if (sessionContext.Impersonation) {
    const imp = sessionContext.Impersonation;
    clone.ImpersonationContext = Object.freeze({
      ActorUserID: imp.ActorUserID,
      TargetUserID: imp.TargetUserID,
      APIKeyID: imp.APIKeyID,
      Mode: imp.Mode,
      ...(imp.ScopeMode ? { ScopeMode: imp.ScopeMode } : {}),
    });
    if (imp.ScopeMode === 'targetWithinActor') {
      if (!imp.ActorUserID) {
        return null;
      }
      const actorUser = await GetUserByID(imp.ActorUserID);
      if (!actorUser || actorUser.IsActive === false) {
        return null;
      }
      clone.ImpersonationActorUser = actorUser;
    }
  }

  return clone;
}

/**
 * Default per-(user, file, sessionContext) permission re-check invoked on `GET /media/:fileId`
 * after token verification and cached for {@link MEDIA_PERMISSION_CACHE_TTL_MS} (60 s).
 *
 * Reconstructs the same effective principal that minted the token (including anonymous magic-link
 * synthesized roles and `MagicLinkScope`) and fails closed (`false` → 403) when the user is
 * missing/inactive, when `MJ: Files` permissions or row-level security deny read access, or when
 * `StorageAccessEvaluator` / `FileStorageEngine` refuses read access to the storage object.
 */
async function defaultCheckMediaFilePermission(
  userId: string,
  fileId: string,
  sessionContext?: MediaAccessSessionContext
): Promise<boolean> {
  try {
    const baseUser: UserInfo | undefined = await GetUserByID(userId);
    if (!baseUser || baseUser.IsActive === false) {
      return false;
    }

    const md = new Metadata(); // global-provider-ok: pre-auth /media route runs on server default provider
    const provider = Metadata.Provider; // global-provider-ok: pre-auth /media route runs on server default provider
    const effectiveUser = await ReconstructMediaSessionUser(baseUser, sessionContext, provider);
    if (!effectiveUser) {
      return false;
    }

    const file = await md.GetEntityObject<MJFileEntity>('MJ: Files', effectiveUser);
    if (!(await file.Load(fileId))) {
      return false;
    }

    const location = {
      ProviderID: file.ProviderID,
      ProviderKey: file.ProviderKey ?? null,
      Name: file.Name,
    };
    const resolved = await FileStorageEngine.Instance.ResolveFileObject(location, effectiveUser, 'Read', provider);
    if (!resolved) {
      await StorageAccessEvaluator.Instance.AssertTrackedObjectsReadable(
        file.ProviderID,
        [StorageObjectKeyOf(location)],
        effectiveUser,
        provider,
      );
    }
    return true;
  } catch (error) {
    LogError(
      `[MediaStream] Permission re-check failed for user ${userId} on file ${fileId}: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return false;
  }
}

async function checkCachedMediaPermission(
  userId: string,
  fileId: string,
  sessionContext: MediaAccessSessionContext | undefined,
  config: MediaReadRuntimeConfig
): Promise<boolean> {
  const cached = config.PermissionCache.GetAllowed(userId, fileId, sessionContext);
  if (cached === true) {
    return true;
  }

  let allowed = false;
  try {
    allowed = await config.CheckFilePermission(userId, fileId, sessionContext);
  } catch (error) {
    LogError(
      `[MediaStream] Permission hook threw for user ${userId} on file ${fileId}: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    allowed = false;
  }

  if (allowed) {
    config.PermissionCache.SetAllowed(userId, fileId, sessionContext);
  }
  return allowed;
}

/** Top-level request handler: verify token → cached permission re-check → resolve bytes → stream/buffer with bounded Range support. */
async function handleMediaRequest(req: Request, res: Response, config: MediaReadRuntimeConfig): Promise<void> {
  // Express type defs allow req.params values to be string | string[]; normalize to string
  // so downstream consumers with moduleResolution:"node" type-check cleanly (see SignatureWebhookHandler).
  const rawFileId = req.params.fileId;
  const fileId: string = Array.isArray(rawFileId) ? rawFileId[0] : rawFileId;
  const token = typeof req.query.token === 'string' ? req.query.token : '';

  res.setHeader('Cache-Control', 'private, no-store');
  const claims = verifyMediaToken(token, fileId);
  if (!claims) {
    // No body leak — a bad/expired/mismatched token is indistinguishable from "forbidden".
    res.status(403).end();
    return;
  }


  // The capability token travels in the query string; never leak it via the Referer header.
  res.setHeader('Referrer-Policy', 'no-referrer');

  const session = claims.SessionContext;
  if (session?.GuestShare) {
    const inviteID = session.GuestShare.InviteID;
    const until = claims.ExpiresAtMs;
    if (!until || until <= Date.now()) { res.status(403).end(); return; }
    try {
      const provider = await CreateIsolatedProvider();
      const binding = await VerifyGuestMedia(provider, session, fileId);
      if (!binding) { res.status(403).end(); return; }
      await ServeBoundMedia(req, res, provider, binding, async () => {
        if (Date.now() >= until) return false;
        const current = await VerifyGuestMedia(provider, session, fileId);
        return !!current && UUIDsEqual(current.RenditionID, binding.RenditionID) &&
          current.StorageObjectDigest === binding.StorageObjectDigest;
      }, inviteID, until);
    } catch {
      if (res.headersSent) res.destroy();
      else res.status(403).end();
    }
    return;
  }
  if (session?.IsMagicLinkAnonymous && session.MagicLinkScope?.ResourceType === 'Artifacts') {
    res.status(403).end();
    return;
  }

  // Re-verify per-(user, file, sessionContext) permission via 60s TTL cache so revoked access halts mid-stream.
  const permitted = await checkCachedMediaPermission(claims.userId, fileId, claims.SessionContext, config);
  if (!permitted) {
    res.status(403).end();
    return;
  }

  try {
    const source = await resolveFileBytesSource(fileId);
    if (!source) {
      res.status(404).end();
      return;
    }
    await streamOrBuffer(req, res, source, claims.userId, fileId, claims.SessionContext, config);
  } catch (error) {
    LogError(`[MediaStream] Failed to serve file ${fileId}: ${error instanceof Error ? error.message : String(error)}`);
    if (!res.headersSent) {
      res.status(500).end();
    } else {
      res.destroy();
    }
  }
}

/**
 * Verifies the token and that it grants access to THIS file. Returns null on any failure
 * (signature, expiry, `typ`, or fileId mismatch) so the caller can 403 uniformly.
 */
function verifyMediaToken(
  token: string,
  fileId: string
): { fileId: string; userId: string; ExpiresAtMs?: number; SessionContext?: MediaAccessSessionContext } | null {
  if (!token) {
    return null;
  }
  const result = MediaAccessKeyManager.Instance.Verify(token);
  if (!result.Valid) {
    return null;
  }
  // The token's fileId must match the path — a token minted for file A cannot stream file B.
  if (!UUIDsEqual(result.Claims.fileId, fileId)) {
    return null;
  }
  return {
    fileId: result.Claims.fileId,
    userId: result.Claims.userId,
    ExpiresAtMs: result.Claims.ExpiresAtMs,
    ...(result.Claims.SessionContext ? { SessionContext: result.Claims.SessionContext } : {}),
  };
}

/**
 * Loads the file under a SYSTEM context and resolves its storage driver + provider key.
 * Returns null when the file row, its account, or its provider key can't be resolved
 * (→ 404). Mirrors `readRealtimeRecordingFile`'s account-resolution (engine config with
 * force-refresh fallback for newly-provisioned accounts).
 *
 * Each `null` return is LOGGED with which of those three distinct causes it was. The response
 * stays a bare 404 (no body — the route must not describe server config to an unauthenticated
 * caller), so the log is the only diagnostic there is; an unlogged 404 made a misconfigured
 * provider indistinguishable from a deleted file.
 */
async function resolveFileBytesSource(fileId: string): Promise<FileBytesSource | null> {
  const systemUser: UserInfo = await GetSystemUser();

  // The /media route runs pre-auth on the server's own provider; access was already authorized
  // at token-mint time, so this load only locates the bytes.
  const md = new Metadata(); // global-provider-ok: pre-auth system-context route, no per-request provider
  const file = await md.GetEntityObject<MJFileEntity>('MJ: Files', systemUser);
  if (!await file.Load(fileId)) {
    LogError(`[MediaStream] File ${fileId} could not be loaded (no such 'MJ: Files' row?) — responding 404.`);
    return null;
  }
  if (!file.ProviderKey) {
    LogError(`[MediaStream] File ${fileId} ('${file.Name}') has no ProviderKey, so its bytes cannot be located — responding 404.`);
    return null;
  }

  // Resolve the storage account for the file's provider; force-refresh once if a
  // newly-provisioned account isn't in the cache yet.
  await FileStorageEngine.Instance.Config(false, systemUser);
  let accounts = FileStorageEngine.Instance.GetAccountsByProviderID(file.ProviderID);
  if (accounts.length === 0) {
    await FileStorageEngine.Instance.Config(true, systemUser);
    accounts = FileStorageEngine.Instance.GetAccountsByProviderID(file.ProviderID);
  }
  const account = accounts[0];
  if (!account) {
    LogError(
      `[MediaStream] File ${fileId} points at storage provider ${file.ProviderID}, which has no ` +
        `'MJ: File Storage Accounts' row — nothing can read its bytes. Responding 404.`,
    );
    return null;
  }

  const driver = await FileStorageEngine.Instance.GetDriver(account.ID, systemUser);
  return {
    driver,
    providerKey: file.ProviderKey,
    contentType: file.ContentType ?? 'application/octet-stream',
    fileName: file.Name || 'file',
  };
}

/**
 * Streams the object honoring a bounded HTTP `Range` request. Prefers true streaming
 * (`GetObjectStream`) for streaming-capable drivers; gracefully falls back to a
 * full buffered `GetObject` (slicing for Range) for drivers that don't.
 */
async function streamOrBuffer(
  req: Request,
  res: Response,
  source: FileBytesSource,
  userId: string,
  fileId: string,
  sessionContext: MediaAccessSessionContext | undefined,
  config: MediaReadRuntimeConfig
): Promise<void> {
  const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;

  if (source.driver.SupportsStreaming) {
    await serveViaStream(res, source, rangeHeader, userId, fileId, sessionContext, config);
  } else {
    await serveViaBuffer(res, source, rangeHeader, config.MaxRangeChunkBytes);
  }
}

type StreamingRangeResolution =
  | { Kind: 'full' }
  | { Kind: 'range'; Range: ByteRange }
  | { Kind: 'unsatisfiable'; TotalBytes?: number };

async function resolveObjectTotalBytes(source: FileBytesSource): Promise<number | undefined> {
  if (typeof source.driver.GetObjectMetadata !== 'function') {
    return undefined;
  }
  try {
    const metadata = await source.driver.GetObjectMetadata({ fullPath: source.providerKey });
    if (metadata && Number.isFinite(metadata.size) && metadata.size >= 0) {
      return Math.floor(metadata.size);
    }
  } catch (error) {
    LogError(
      `[MediaStream] GetObjectMetadata failed while resolving suffix range for '${source.providerKey}': ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
  return undefined;
}

async function resolveStreamingRange(
  source: FileBytesSource,
  rangeHeader: string | undefined,
  maxRangeChunkBytes: number
): Promise<StreamingRangeResolution> {
  if (!rangeHeader) {
    return { Kind: 'full' };
  }
  const classified = ClassifyMediaRangeHeader(rangeHeader);
  if (classified.Kind === 'single') {
    const clamped = ClampOpenRangeToMaxBytes({ start: classified.Start, end: classified.End }, maxRangeChunkBytes);
    return { Kind: 'range', Range: { Start: clamped.start, End: clamped.end } };
  }
  if (classified.Kind === 'suffix') {
    const totalBytes = await resolveObjectTotalBytes(source);
    if (totalBytes === undefined) {
      return { Kind: 'unsatisfiable' };
    }
    const resolved = ResolveSuffixRange(classified.SuffixLength, totalBytes, maxRangeChunkBytes);
    if (!resolved) {
      return { Kind: 'unsatisfiable', TotalBytes: totalBytes };
    }
    return { Kind: 'range', Range: { Start: resolved.start, End: resolved.end } };
  }
  return { Kind: 'unsatisfiable' };
}

/**
 * Pumps `sourceStream` directly into `res` with native backpressure while re-checking
 * per-(user, file) permission whenever the TTL expires (both between chunks and via a
 * periodic TTL timer for stalled streams), destroying both streams immediately on denial.
 */
function pumpStreamWithPermissionRevalidation(
  sourceStream: Readable,
  res: Response,
  userId: string,
  fileId: string,
  sessionContext: MediaAccessSessionContext | undefined,
  config: MediaReadRuntimeConfig
): void {
  let stopped = false;
  let checking = false;
  let sourceEnded = false;
  let inFlightCheck: Promise<boolean> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  const pendingChunks: Buffer[] = [];

  const cleanup = (): void => {
    stopped = true;
    pendingChunks.length = 0;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };

  const abortOnRevocation = (): void => {
    cleanup();
    if (!sourceStream.destroyed) {
      sourceStream.destroy();
    }
    if (!res.destroyed) {
      res.destroy();
    }
  };

  const verifyStillAllowed = (): Promise<boolean> => {
    if (config.PermissionCache.GetAllowed(userId, fileId, sessionContext) === true) {
      return Promise.resolve(true);
    }
    if (!inFlightCheck) {
      inFlightCheck = checkCachedMediaPermission(userId, fileId, sessionContext, config).finally(() => {
        inFlightCheck = null;
      });
    }
    return inFlightCheck;
  };

  const flushPending = (): void => {
    if (stopped || res.destroyed || checking) {
      return;
    }
    while (pendingChunks.length > 0) {
      if (config.PermissionCache.GetAllowed(userId, fileId, sessionContext) !== true) {
        sourceStream.pause();
        checking = true;
        void verifyStillAllowed().then(
          (allowed) => {
            checking = false;
            if (stopped || res.destroyed) {
              return;
            }
            if (!allowed) {
              abortOnRevocation();
              return;
            }
            flushPending();
          },
          () => {
            checking = false;
            abortOnRevocation();
          }
        );
        return;
      }
      const chunk = pendingChunks.shift()!;
      if (!res.write(chunk)) {
        sourceStream.pause();
        return;
      }
    }
    if (sourceEnded) {
      cleanup();
      if (!res.destroyed && !res.writableEnded) {
        res.end();
      }
    } else if (!sourceStream.destroyed && sourceStream.isPaused()) {
      sourceStream.resume();
    }
  };

  res.once('close', () => {
    cleanup();
    if (!sourceStream.destroyed) {
      sourceStream.destroy();
    }
  });
  res.once('finish', cleanup);
  res.on('drain', () => {
    if (!stopped && !checking) {
      flushPending();
    }
  });

  sourceStream.on('data', (chunk: Buffer | string) => {
    if (stopped || res.destroyed) {
      return;
    }
    pendingChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    if (!checking) {
      flushPending();
    }
  });
  sourceStream.once('end', () => {
    sourceEnded = true;
    if (!stopped && !checking && pendingChunks.length === 0) {
      cleanup();
      if (!res.destroyed && !res.writableEnded) {
        res.end();
      }
    }
  });
  sourceStream.once('close', () => {
    if (!sourceEnded) {
      cleanup();
    }
  });
  sourceStream.on('error', (err) => {
    LogError(`[MediaStream] Source stream error: ${err instanceof Error ? err.message : String(err)}`);
    cleanup();
    res.destroy();
  });

  const checkIntervalMs = Math.max(1, config.PermissionCache.TtlMs);
  timer = setInterval(() => {
    if (stopped || res.destroyed || res.writableEnded) {
      cleanup();
      return;
    }
    void verifyStillAllowed().then(
      (allowed) => {
        if (!allowed && !stopped) {
          abortOnRevocation();
        }
      },
      () => {
        if (!stopped) {
          abortOnRevocation();
        }
      }
    );
  }, checkIntervalMs);
  timer.unref?.();
}

/**
 * True-streaming path: `GetObjectStream` + permission-guarded pump, enforcing bounded 206 Range
 * windows (including resolved suffix ranges), rejecting unsupported multi-range/malformed Range
 * headers with 416, and re-checking permission on the TTL during full 200 (and slow 206) transfers.
 */
async function serveViaStream(
  res: Response,
  source: FileBytesSource,
  rangeHeader: string | undefined,
  userId: string,
  fileId: string,
  sessionContext: MediaAccessSessionContext | undefined,
  config: MediaReadRuntimeConfig
): Promise<void> {
  const rangeResolution = await resolveStreamingRange(source, rangeHeader, config.MaxRangeChunkBytes);
  if (rangeResolution.Kind === 'unsatisfiable') {
    res.setHeader(
      'Content-Range',
      rangeResolution.TotalBytes !== undefined ? `bytes */${rangeResolution.TotalBytes}` : 'bytes */*'
    );
    res.status(416).end();
    return;
  }

  const streamRange: ByteRange | undefined =
    rangeResolution.Kind === 'range' ? rangeResolution.Range : undefined;
  const result = await source.driver.GetObjectStream({ fullPath: source.providerKey, Range: streamRange });

  // A seek or closed tab can end the response while the storage request is opening.
  if (res.destroyed) {
    result.Stream.destroy();
    return;
  }

  const streamContentType = result.ContentType ?? source.contentType;
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', streamContentType);
  res.setHeader('Content-Disposition', ContentDispositionFor(streamContentType, source.fileName));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (result.ContentLength != null) {
    res.setHeader('Content-Length', String(result.ContentLength));
  }
  if (result.ContentRange) {
    const { Start, End, Total } = result.ContentRange;
    res.setHeader('Content-Range', `bytes ${Start}-${End}/${Total}`);
    res.status(206);
  } else {
    res.status(200);
  }

  // Commit only after a successful open. This also tells response middleware to
  // pass every file type straight to the socket with native backpressure.
  res.flushHeaders();
  pumpStreamWithPermissionRevalidation(result.Stream, res, userId, fileId, sessionContext, config);
}

/** Fallback path: full buffered `GetObject`, slicing the buffer for bounded Range (206) or sending whole (200). */
async function serveViaBuffer(
  res: Response,
  source: FileBytesSource,
  rangeHeader: string | undefined,
  maxRangeChunkBytes: number
): Promise<void> {
  const buffer = await source.driver.GetObject({ fullPath: source.providerKey });
  const total = buffer.length;

  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', source.contentType);
  res.setHeader('Content-Disposition', ContentDispositionFor(source.contentType, source.fileName));
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (!rangeHeader) {
    res.status(200);
    res.setHeader('Content-Length', String(total));
    res.end(buffer);
    return;
  }

  const classified = ClassifyMediaRangeHeader(rangeHeader);
  let range: { start: number; end: number } | undefined;
  if (classified.Kind === 'single') {
    const parsedRange = ParseRange(rangeHeader, total);
    range = parsedRange ? ClampRangeToMaxBytes(parsedRange, maxRangeChunkBytes) : undefined;
  } else if (classified.Kind === 'suffix') {
    range = ResolveSuffixRange(classified.SuffixLength, total, maxRangeChunkBytes);
  }

  if (!range) {
    // Unsatisfiable or unsupported range — per RFC 7233, 416 + Content-Range with the total size.
    res.setHeader('Content-Range', `bytes */${total}`);
    res.status(416).end();
    return;
  }

  const slice = buffer.subarray(range.start, range.end + 1);
  res.status(206);
  res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${total}`);
  res.setHeader('Content-Length', String(slice.length));
  res.end(slice);
}

