/**
 * @fileoverview Short-lived HS256 token manager for authenticated media streaming.
 *
 * Media-access tokens are minted by the `CreateMediaAccessToken` GraphQL mutation
 * (after a per-user permission check on the `MJ: Files` row) and verified by the
 * `/media/:fileId` streaming route. The token IS the capability: access is checked
 * once at mint time, and the route trusts a valid, unexpired, file-matching token.
 *
 * This is intentionally a SEPARATE, self-contained mechanism from the magic-link
 * RS256 manager: media streaming must work on EVERY deployment, whereas the
 * magic-link keypair is only initialized when `magicLink.enabled` is configured.
 * We sign HS256 with the deployment's symmetric secret (`MJ_BASE_ENCRYPTION_KEY`),
 * falling back to an ephemeral per-process secret (with a warning) when unset —
 * the same degradation MagicLinkKeyManager uses for its ephemeral keypair.
 *
 * @module @memberjunction/server/rest/MediaAccessKeys
 */

import { BaseSingleton } from '@memberjunction/global';
import { LogStatus } from '@memberjunction/core';
import { createHmac, randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';

/** The token's `typ` claim — the route rejects any token whose `typ` differs. */
export const MEDIA_ACCESS_TOKEN_TYPE = 'media-access';

/** The upload staging token's `typ` claim. */
export const MEDIA_UPLOAD_ACCESS_TOKEN_TYPE = 'media-upload';

/** Default media-access token lifetime (hours). Long enough to cover a full playback session. */
export const MEDIA_ACCESS_DEFAULT_TTL_HOURS = 4;

/** The claims carried by a media-access token. */
export interface MediaAccessTokenClaims {
  /** The `MJ: Files` id this token grants streaming access to. */
  fileId: string;
  /** The id of the user the token was minted for (audit/forensics only — access was already checked). */
  userId: string;
  /** Discriminator — always {@link MEDIA_ACCESS_TOKEN_TYPE}. */
  typ: typeof MEDIA_ACCESS_TOKEN_TYPE;
}

/** Outcome of verifying a media-access token. */
export type MediaTokenVerifyResult =
  | { Valid: true; Claims: MediaAccessTokenClaims }
  | { Valid: false };

/**
 * Signs and verifies short-lived HS256 media-access tokens. Singleton so the
 * signing secret is stable for the process lifetime. The secret is resolved
 * lazily on first use from `MJ_BASE_ENCRYPTION_KEY`; if unset, an ephemeral
 * 32-byte secret is generated (outstanding tokens die on restart — acceptable
 * for a 4h-TTL streaming credential).
 */
export class MediaAccessKeyManager extends BaseSingleton<MediaAccessKeyManager> {
  private secret = '';
  private _initialized = false;

  // Public to satisfy BaseSingleton.getInstance's `this: new () => T` constraint.
  public constructor() {
    super();
  }

  public static get Instance(): MediaAccessKeyManager {
    return MediaAccessKeyManager.getInstance<MediaAccessKeyManager>();
  }

  /** Resolves the signing secret once, preferring the deployment's symmetric key. */
  private ensureSecret(): void {
    if (this._initialized && this.secret) {
      return;
    }
    const store = this.GetGlobalObjectStore();
    if (store && typeof store['___MEDIA_ACCESS_SECRET___'] === 'string') {
      this.secret = store['___MEDIA_ACCESS_SECRET___'];
      this._initialized = true;
      return;
    }
    const configured = process.env.MJ_BASE_ENCRYPTION_KEY?.trim();
    if (configured) {
      // Key separation: never sign tokens with the field-encryption master key itself. Derive a
      // dedicated HS256 signing key (HKDF-style HMAC expand) so a token-signing compromise and the
      // data-at-rest key stay decoupled. Tokens are short-lived, so changing the derivation only
      // invalidates in-flight URLs, exactly like a restart on the ephemeral path below.
      this.secret = createHmac('sha256', configured).update('mj-media-access-token-signing-v1').digest('base64');
    } else {
      this.secret = randomBytes(32).toString('base64');
      LogStatus(
        '[MediaAccess] No MJ_BASE_ENCRYPTION_KEY configured — generated an EPHEMERAL HS256 secret for ' +
        'media-access tokens. Outstanding media URLs will be invalidated on restart. Set ' +
        'MJ_BASE_ENCRYPTION_KEY for stable signing.',
      );
    }
    if (store) {
      store['___MEDIA_ACCESS_SECRET___'] = this.secret;
    }
    this._initialized = true;
  }

  /**
   * Mints a signed media-access token for a file + user, expiring after `ttlHours`.
   *
   * @returns `{ Token, ExpiresAt }` — the compact JWT and its absolute expiry.
   */
  public Sign(fileId: string, userId: string, ttlHours: number = MEDIA_ACCESS_DEFAULT_TTL_HOURS): { Token: string; ExpiresAt: Date } {
    this.ensureSecret();
    const claims: MediaAccessTokenClaims = { fileId, userId, typ: MEDIA_ACCESS_TOKEN_TYPE };
    const expiresInSeconds = Math.floor(ttlHours * 3600);
    const token = jwt.sign(claims, this.secret, { algorithm: 'HS256', expiresIn: expiresInSeconds });
    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);
    return { Token: token, ExpiresAt: expiresAt };
  }

  /**
   * Mints a signed upload staging token for a user, expiring after `ttlMinutes` (default 10 minutes).
   * When `maxBytes` is provided, the upload-stage route enforces that ceiling before and during body read.
   */
  public SignUpload(
    userId: string,
    ttlMinutes: number = 10,
    maxBytes?: number,
  ): { Token: string; ExpiresAt: Date } {
    this.ensureSecret();
    const claims: { fileId: string; userId: string; typ: typeof MEDIA_UPLOAD_ACCESS_TOKEN_TYPE; maxBytes?: number } = {
      fileId: '*',
      userId,
      typ: MEDIA_UPLOAD_ACCESS_TOKEN_TYPE,
    };
    if (maxBytes !== undefined) {
      if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
        throw new Error('maxBytes must be a positive finite number');
      }
      claims.maxBytes = Math.floor(maxBytes);
    }
    const expiresInSeconds = Math.floor(ttlMinutes * 60);
    const token = jwt.sign(claims, this.secret, { algorithm: 'HS256', expiresIn: expiresInSeconds });
    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);
    return { Token: token, ExpiresAt: expiresAt };
  }

  /**
   * Verifies an upload staging token, returning its bound `MaxBytes` cap when present.
   */
  public VerifyUpload(token: string): { Valid: boolean; UserId?: string; MaxBytes?: number; Error?: string } {
    this.ensureSecret();
    try {
      const decoded = jwt.verify(token, this.secret, { algorithms: ['HS256'] });
      if (
        typeof decoded === 'object' && decoded !== null &&
        (decoded as { typ?: unknown }).typ === MEDIA_UPLOAD_ACCESS_TOKEN_TYPE &&
        typeof (decoded as { userId?: unknown }).userId === 'string'
      ) {
        const rawMaxBytes = (decoded as { maxBytes?: unknown }).maxBytes;
        if (rawMaxBytes !== undefined) {
          if (typeof rawMaxBytes !== 'number' || !Number.isFinite(rawMaxBytes) || rawMaxBytes <= 0) {
            return { Valid: false, Error: 'Invalid maxBytes claim in upload token' };
          }
          return {
            Valid: true,
            UserId: (decoded as { userId: string }).userId,
            MaxBytes: Math.floor(rawMaxBytes),
          };
        }
        return { Valid: true, UserId: (decoded as { userId: string }).userId };
      }
      return { Valid: false, Error: 'Invalid token payload format or claim mismatch' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { Valid: false, Error: msg };
    }
  }

  /**
   * Verifies a token's signature, expiry, and `typ`. Returns the typed claims on
   * success. Never throws — an invalid/expired/malformed token returns `{ Valid: false }`.
   */
  public Verify(token: string): MediaTokenVerifyResult {
    this.ensureSecret();
    try {
      const decoded = jwt.verify(token, this.secret, { algorithms: ['HS256'] });
      if (
        typeof decoded === 'object' && decoded !== null &&
        (decoded as { typ?: unknown }).typ === MEDIA_ACCESS_TOKEN_TYPE &&
        typeof (decoded as { fileId?: unknown }).fileId === 'string' &&
        typeof (decoded as { userId?: unknown }).userId === 'string'
      ) {
        const d = decoded as { fileId: string; userId: string };
        return { Valid: true, Claims: { fileId: d.fileId, userId: d.userId, typ: MEDIA_ACCESS_TOKEN_TYPE } };
      }
      return { Valid: false };
    } catch {
      // Signature mismatch, expiry, or malformed token — all map to "not valid".
      return { Valid: false };
    }
  }
}

