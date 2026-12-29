/**
 * @fileoverview Public unauthenticated `GET /client-version-policy` router.
 *
 * Mounted via `ApiRoute(CLIENT_VERSION_POLICY_MOUNT_PATH)` ahead of the unified auth middleware so
 * native mobile and desktop shells can evaluate `minSupportedVersion` / `forceUpdate` before sign-in.
 *
 * @module @memberjunction/server/clientVersionPolicy
 */

import { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { LogError } from '@memberjunction/core';
import type {
  ClientVersionPlatform,
  ClientVersionPolicyConfig,
  ClientVersionPolicyRule,
} from '../clientVersionPolicyConfigUnits.js';
import { NormalizeAppSlug } from '../auth/LoginScreenEngine.js';
import {
  DEFAULT_CLIENT_VERSION_POLICY_RESPONSE,
  EvaluateClientVersionPolicy,
  NormalizeClientPlatform,
} from './ClientVersionPolicyEngine.js';

/** Mount path for the public client version policy endpoint (composed under `MJAPI_BASE_PATH` via `ApiRoute()`). */
export const CLIENT_VERSION_POLICY_MOUNT_PATH = '/client-version-policy';

/** Requests per window per IP. Generous — a client makes one call per app boot/server switch. */
const DEFAULT_RATE_LIMIT_MAX = 60; // 60 req/min/IP balances app launches against unauthenticated abuse

/** Sliding rate-limit window duration in milliseconds. */
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000; // 1-minute sliding rate-limit window

/** Public HTTP cache TTL in seconds so operators can roll out or lift version gates quickly. */
const CACHE_MAX_AGE_SECONDS = 60; // 60s HTTP cache TTL for client version policy checks

/** Options controlling the unauthenticated `GET /client-version-policy` router. */
export interface ClientVersionPolicyRouterOptions {
  /** Base policy configuration (typically `configInfo.clientVersionPolicy`). */
  readonly Config?: ClientVersionPolicyConfig | null;
  /** Optional dynamic metadata resolver returning a per-(platform, appSlug) policy override. */
  readonly ResolveMetadataRule?: (params: {
    readonly Platform: ClientVersionPlatform;
    readonly AppSlug: string | null;
  }) => Promise<ClientVersionPolicyRule | null> | ClientVersionPolicyRule | null;
  /** Optional environment bag override (defaults to `process.env`; useful for deterministic tests). */
  readonly Env?: Readonly<Record<string, string | undefined>>;
}

/**
 * Builds the unauthenticated `GET /client-version-policy` router.
 *
 * Accepts `?platform=ios|android|macos|windows|linux&appSlug=<slug>&currentVersion=<semver>` and
 * returns strictly public JSON (`{ minSupportedVersion, recommendedVersion, updateUrl,
 * releaseNotesUrl, forceUpdate, message }`) with zero PII or secrets.
 */
export function CreateClientVersionPolicyRouter(options: ClientVersionPolicyRouterOptions = {}): Router {
  const router = Router();

  const limiter = rateLimit({
    windowMs: DEFAULT_RATE_LIMIT_WINDOW_MS,
    limit: DEFAULT_RATE_LIMIT_MAX,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: DEFAULT_CLIENT_VERSION_POLICY_RESPONSE,
  });

  router.get('/', limiter, async (req: Request, res: Response) => {
    try {
      const platform = NormalizeClientPlatform(req.query?.['platform']);
      const appSlug = NormalizeAppSlug(req.query?.['appSlug']);
      const metadataRule =
        platform && options.ResolveMetadataRule
          ? await options.ResolveMetadataRule({ Platform: platform, AppSlug: appSlug })
          : null;

      const body = EvaluateClientVersionPolicy(
        {
          Platform: req.query?.['platform'],
          AppSlug: req.query?.['appSlug'],
          CurrentVersion: req.query?.['currentVersion'],
        },
        {
          Config: options.Config,
          MetadataRule: metadataRule,
          Env: options.Env,
        },
      );

      res.set('Cache-Control', `public, max-age=${CACHE_MAX_AGE_SECONDS}`);
      res.set('X-Content-Type-Options', 'nosniff');
      res.status(200).json(body);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      LogError(`[ClientVersionPolicy] Failed to evaluate client version policy: ${message}`);
      res.set('X-Content-Type-Options', 'nosniff');
      res.status(200).json(DEFAULT_CLIENT_VERSION_POLICY_RESPONSE);
    }
  });

  return router;
}
