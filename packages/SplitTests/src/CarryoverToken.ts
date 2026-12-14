import { createHmac, timingSafeEqual } from 'node:crypto';

import { TrimTrailingChars } from '@memberjunction/global';
import {
  AppendCarryoverTokenToURL,
  ExtractCarryoverTokenFromURL,
  ParseCarryoverTokenParts,
  SPLIT_TEST_CARRYOVER_QUERY_PARAM,
} from '@memberjunction/split-tests-client';

/** Error codes produced during HMAC carryover token verification. */
export type CarryoverTokenErrorCode =
  | 'MALFORMED_TOKEN'
  | 'INVALID_SIGNATURE'
  | 'EXPIRED_TOKEN'
  | 'MISSING_SECRET';

/** Options for signing a cross-channel `?mj_stg=<groupId>:<variantKey>:<sig>` token. */
export interface SignCarryoverTokenOptions {
  /** Explicit HMAC secret; falls back to configured process secret or `MJ_SPLIT_TEST_CARRYOVER_SECRET`. */
  Secret?: string;
  /** Optional token TTL in hours (binds signed expiration into `<sig>` while preserving 3-part format). */
  TTLHours?: number | null;
  /** Optional wall-clock override in epoch milliseconds for deterministic tests. */
  NowMs?: number;
}

/** Options for verifying an inbound `?mj_stg=<groupId>:<variantKey>:<sig>` token. */
export interface VerifyCarryoverTokenOptions {
  /** Explicit HMAC secret; falls back to configured process secret or `MJ_SPLIT_TEST_CARRYOVER_SECRET`. */
  Secret?: string;
  /** Optional wall-clock override in epoch milliseconds for deterministic expiry checks. */
  NowMs?: number;
}

/** Structured verification outcome for an HMAC carryover token. */
export interface VerifyCarryoverTokenResult {
  /** True only when structural shape, HMAC signature, and optional expiration all verify cleanly. */
  Valid: boolean;
  /** Verified group ID / cohesion key when `Valid` is true. */
  GroupID?: string;
  /** Verified variant key when `Valid` is true. */
  VariantKey?: string;
  /** Verified expiration timestamp in epoch milliseconds when TTL was encoded, or `null`. */
  ExpiresAtMs?: number | null;
  /** Error code when `Valid` is false. */
  ErrorCode?: CarryoverTokenErrorCode;
  /** Human-readable error message when `Valid` is false. */
  ErrorMessage?: string;
}

const MS_PER_HOUR = 60 * 60 * 1000; // Standard millisecond conversion factor for CarryoverTokenTTLHours
const MS_PER_SECOND = 1000; // Milliseconds per Unix epoch second for compact hex expiry encoding
const EXPIRY_HEX_PATTERN = /^[0-9a-f]+$/;
const HMAC_DOMAIN_PREFIX = 'mj_stg_v1';

let configuredCarryoverSecret: string | undefined;

/**
 * Sets or clears the process-level HMAC secret used for signing and verifying
 * `?mj_stg=` cross-channel carryover tokens. Intended for server boot and tests.
 */
export function SetCarryoverTokenSecret(secret: string | undefined): void {
  configuredCarryoverSecret = secret && secret.trim().length > 0 ? secret : undefined;
}

/**
 * Resolves the active HMAC secret, returning `null` if none is configured.
 * Refuses to fall back to a hardcoded default secret (fail-closed security).
 */
export function ResolveCarryoverTokenSecret(overrideSecret?: string): string | null {
  if (overrideSecret && overrideSecret.trim().length > 0) {
    return overrideSecret;
  }
  if (configuredCarryoverSecret) {
    return configuredCarryoverSecret;
  }
  const envSecret = process?.env?.MJ_SPLIT_TEST_CARRYOVER_SECRET;
  return envSecret && envSecret.trim().length > 0 ? envSecret : null;
}

function bufferToBase64Url(buf: Buffer): string {
  return TrimTrailingChars(buf.toString('base64'), '=').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlToBuffer(encoded: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) {
    return null;
  }
  const padded = encoded + '='.repeat((4 - (encoded.length % 4)) % 4);
  const standard = padded.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(standard, 'base64');
}

function computeHmacDigest(secret: string, signingInput: string): Buffer {
  return createHmac('sha256', secret).update(signingInput, 'utf8').digest();
}

function validateTokenSegment(label: string, value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error(`${label} must be a non-empty string.`);
  }
  if (trimmed.includes(':')) {
    throw new Error(`${label} must not contain ':' characters.`);
  }
  return trimmed;
}

/**
 * Generates an HMAC-SHA256 signed cross-channel carryover token in canonical
 * `<groupId>:<variantKey>:<sig>` wire format for `?mj_stg=<groupId>:<variantKey>:<sig>`.
 *
 * When `TTLHours` is specified, the expiration epoch second (hex) is authenticated inside
 * `<sig>` as `<expHex>.<hmacBase64Url>`, preserving the exact 3-part colon wire grammar.
 */
export function GenerateCarryoverToken(
  groupId: string,
  variantKey: string,
  options: SignCarryoverTokenOptions = {},
): string {
  const secret = ResolveCarryoverTokenSecret(options.Secret);
  if (!secret) {
    throw new Error(
      'MJ_SPLIT_TEST_CARRYOVER_SECRET is not configured. Provide options.Secret, set MJ_SPLIT_TEST_CARRYOVER_SECRET, or call SetCarryoverTokenSecret().',
    );
  }
  const safeGroupId = validateTokenSegment('GroupID', groupId);
  const safeVariantKey = validateTokenSegment('VariantKey', variantKey);

  if (options.TTLHours != null && Number.isFinite(options.TTLHours) && options.TTLHours > 0) {
    const nowMs = options.NowMs ?? Date.now();
    const expiresAtSec = Math.floor((nowMs + options.TTLHours * MS_PER_HOUR) / MS_PER_SECOND);
    const expHex = expiresAtSec.toString(16);
    const signingInput = `${HMAC_DOMAIN_PREFIX}:${safeGroupId}:${safeVariantKey}:${expHex}`;
    const sig = bufferToBase64Url(computeHmacDigest(secret, signingInput));
    return `${safeGroupId}:${safeVariantKey}:${expHex}.${sig}`;
  }

  const signingInput = `${HMAC_DOMAIN_PREFIX}:${safeGroupId}:${safeVariantKey}`;
  const sig = bufferToBase64Url(computeHmacDigest(secret, signingInput));
  return `${safeGroupId}:${safeVariantKey}:${sig}`;
}

/**
 * Verifies an HMAC-SHA256 signed `<groupId>:<variantKey>:<sig>` carryover token
 * using constant-time digest comparison (`timingSafeEqual`).
 *
 * Rejects tampered group IDs, tampered variant keys, tampered expirations,
 * tampered signatures, wrong secrets, expired tokens, and malformed strings.
 */
export function VerifyCarryoverToken(
  token: string,
  options: VerifyCarryoverTokenOptions = {},
): VerifyCarryoverTokenResult {
  const secret = ResolveCarryoverTokenSecret(options.Secret);
  if (!secret) {
    return {
      Valid: false,
      ErrorCode: 'MISSING_SECRET',
      ErrorMessage: 'Carryover token secret is not configured.',
    };
  }

  const parsed = ParseCarryoverTokenParts(token);
  if (!parsed) {
    return {
      Valid: false,
      ErrorCode: 'MALFORMED_TOKEN',
      ErrorMessage: 'Carryover token must have the format <groupId>:<variantKey>:<sig>.',
    };
  }

  const { GroupID, VariantKey, Signature } = parsed;
  let expiresAtMs: number | null = null;
  let sigBase64Url = Signature;
  let signingInput = `${HMAC_DOMAIN_PREFIX}:${GroupID}:${VariantKey}`;

  if (Signature.includes('.')) {
    const dotParts = Signature.split('.');
    if (dotParts.length !== 2 || !EXPIRY_HEX_PATTERN.test(dotParts[0]) || !dotParts[1]) {
      return {
        Valid: false,
        ErrorCode: 'MALFORMED_TOKEN',
        ErrorMessage: 'Carryover token expiration segment is malformed.',
      };
    }
    const [expHex, rawSig] = dotParts;
    const expSec = Number.parseInt(expHex, 16);
    if (!Number.isFinite(expSec) || expSec <= 0) {
      return {
        Valid: false,
        ErrorCode: 'MALFORMED_TOKEN',
        ErrorMessage: 'Carryover token expiration timestamp is invalid.',
      };
    }
    expiresAtMs = expSec * MS_PER_SECOND;
    sigBase64Url = rawSig;
    signingInput = `${HMAC_DOMAIN_PREFIX}:${GroupID}:${VariantKey}:${expHex}`;
  }

  const providedDigest = base64UrlToBuffer(sigBase64Url);
  if (!providedDigest) {
    return {
      Valid: false,
      ErrorCode: 'INVALID_SIGNATURE',
      ErrorMessage: 'Carryover token signature is not valid base64url.',
    };
  }

  const expectedDigest = computeHmacDigest(secret, signingInput);
  if (
    providedDigest.length !== expectedDigest.length ||
    !timingSafeEqual(Uint8Array.from(providedDigest), Uint8Array.from(expectedDigest))
  ) {
    return {
      Valid: false,
      ErrorCode: 'INVALID_SIGNATURE',
      ErrorMessage: 'Carryover token HMAC signature verification failed.',
    };
  }

  if (expiresAtMs !== null) {
    const nowMs = options.NowMs ?? Date.now();
    if (nowMs > expiresAtMs) {
      return {
        Valid: false,
        ErrorCode: 'EXPIRED_TOKEN',
        ErrorMessage: 'Carryover token has expired.',
      };
    }
  }

  return {
    Valid: true,
    GroupID,
    VariantKey,
    ExpiresAtMs: expiresAtMs,
  };
}

/**
 * Generates an HMAC carryover token and appends `?mj_stg=<groupId>:<variantKey>:<sig>`
 * to the supplied URL while preserving existing query parameters and hash fragments.
 */
export function BuildCarryoverURL(
  baseUrl: string,
  groupId: string,
  variantKey: string,
  options: SignCarryoverTokenOptions = {},
): string {
  const token = GenerateCarryoverToken(groupId, variantKey, options);
  return AppendCarryoverTokenToURL(baseUrl, token, SPLIT_TEST_CARRYOVER_QUERY_PARAM);
}

/**
 * Extracts and verifies the `?mj_stg=<groupId>:<variantKey>:<sig>` carryover token
 * from a full URL or query string.
 */
export function VerifyCarryoverURL(
  urlOrQuery: string,
  options: VerifyCarryoverTokenOptions = {},
): VerifyCarryoverTokenResult {
  const rawToken = ExtractCarryoverTokenFromURL(urlOrQuery, SPLIT_TEST_CARRYOVER_QUERY_PARAM);
  if (!rawToken) {
    return {
      Valid: false,
      ErrorCode: 'MALFORMED_TOKEN',
      ErrorMessage: `Query parameter '${SPLIT_TEST_CARRYOVER_QUERY_PARAM}' was not found in URL.`,
    };
  }
  return VerifyCarryoverToken(rawToken, options);
}
