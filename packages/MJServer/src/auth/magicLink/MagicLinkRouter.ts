/**
 * @fileoverview Express wiring + auth-provider registration for magic links.
 *
 * Mirrors the OAuth handler pattern: a public router (unauthenticated — JWKS +
 * redeem) mounted BEFORE the unified auth middleware, and an authenticated
 * router (invite creation) mounted AFTER it so `req.userPayload` is available.
 *
 * @module @memberjunction/server/auth/magicLink
 */

import { Router, json, urlencoded, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { LogError, LogStatusEx, type AuthProviderConfig } from '@memberjunction/core';
import { AuthProviderFactory } from '@memberjunction/auth-providers';
import { configInfo, type MagicLinkConfig } from '../../config.js';
import { MagicLinkKeyManager } from './MagicLinkKeys.js';
import { MagicLinkService } from './MagicLinkService.js';
import { BuildEmbedFrameAncestorsCsp, DoesEmbedOriginMatchAllowedDomains } from './magicLinkCore.js';
import { BuildRedeemLandingHtml } from './redeemLanding.js';
import type { CreateMagicLinkInviteParams, RedeemMagicLinkResult } from './types.js';
import { ApiRoute } from '../../apiRoot.js';

/** The mount path for both routers (`/magic-link`). */
export const MAGIC_LINK_MOUNT_PATH = '/magic-link';

/** Canonical auth provider name & type for MJ-issued magic-link and widget guest JWTs. */
export const MAGIC_LINK_PROVIDER_NAME = 'magic-link';

let registeredMagicLinkIssuer: string | undefined;

/**
 * Returns the canonical issuer URL registered for MJ's `magic-link` auth provider, or `undefined`
 * if the magic-link provider has not been registered.
 */
export function GetMagicLinkIssuer(): string | undefined {
  if (registeredMagicLinkIssuer) {
    return registeredMagicLinkIssuer;
  }
  const active = MagicLinkService.GetActiveInstance();
  if (active?.PublicUrl) {
    return active.PublicUrl;
  }
  const provider = AuthProviderFactory.Instance.getAllProviders().find(
    (p) => p.name === MAGIC_LINK_PROVIDER_NAME
  );
  return provider?.issuer;
}

/** Test/reset helper to set or clear the recorded magic-link issuer. */
export function SetRegisteredMagicLinkIssuerForTesting(issuer: string | undefined): void {
  registeredMagicLinkIssuer = issuer;
}

/** Path of the JWKS endpoint relative to the public URL. */
export const MAGIC_LINK_JWKS_PATH = `${MAGIC_LINK_MOUNT_PATH}/jwks.json`;

/**
 * Builds the magic-link routers. The caller mounts `publicRouter` before the
 * auth middleware and `authenticatedRouter` after it (both at MAGIC_LINK_MOUNT_PATH).
 */
export function CreateMagicLinkHandler(publicUrl: string, config: MagicLinkConfig): {
  publicRouter: Router;
  authenticatedRouter: Router;
  service: MagicLinkService;
} {
  // Initialize the signing keypair once. Production deployments with magicLink or
  // artifactGuestSharing enabled must configure an explicit RS256 private key.
  MagicLinkKeyManager.Instance.Initialize(config.rsaPrivateKey, process.env, {
    requireExplicitKeyInProduction: Boolean(config.enabled || config.artifactGuestSharing?.enabled),
  });

  const service = new MagicLinkService(publicUrl, config);

  // Throttle the unauthenticated redemption endpoint and the authenticated
  // create endpoint. /redeem is a public surface that does a DB lookup +
  // (on a hit) user provisioning + token minting, so it must be rate-limited
  // against guessing/enumeration/resource-exhaustion. Keyed by IP.
  const redeemLimiter = rateLimit({
    windowMs: config.rateLimitWindowMs,
    limit: config.redeemRateLimitMax,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { success: false, errorCode: 'invalid', error: 'Too many redemption attempts. Try again later.' },
  });
  const createLimiter = rateLimit({
    windowMs: config.rateLimitWindowMs,
    limit: config.createRateLimitMax,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { success: false, error: 'Too many invite requests. Try again later.' },
  });

  // ── Public (unauthenticated) ──────────────────────────────────────────────
  const publicRouter = Router();

  publicRouter.get('/jwks.json', (_req: Request, res: Response) => {
    res.status(200).json(MagicLinkKeyManager.Instance.GetJWKS());
  });

  // Sends a completed redemption result: browser flow → 302 into a verified per-invite
  // RedirectUrl (when cryptographically bound + origin-allowed) or Explorer with
  // the session token in the URL fragment (never sent to a server, so it stays
  // out of access/proxy logs); API flow → JSON with an appropriate status.
  const sendRedeemResult = (
    res: Response,
    result: RedeemMagicLinkResult,
    wantsJson: boolean,
    verifiedRedirectUrl?: string,
  ): void => {
    if (verifiedRedirectUrl && !wantsJson) {
      const baseWithoutHash = verifiedRedirectUrl.split('#')[0];
      if (result.success && result.token) {
        res.redirect(302, `${baseWithoutHash}#token=${encodeURIComponent(result.token)}`);
      } else {
        const sep = baseWithoutHash.includes('?') ? '&' : '?';
        res.redirect(302, `${baseWithoutHash}${sep}mlError=${encodeURIComponent(result.errorCode ?? 'invalid')}`);
      }
      return;
    }

    const explorerUrl = config.explorerUrl?.replace(/\/$/, '');
    if (explorerUrl && !wantsJson) {
      if (result.success && result.token) {
        // Deep-link into RedirectPathTemplate when resolved, else the invited app's route
        // (/app/<slug>) rather than Explorer's root.
        let path: string;
        if (result.redirectPath) {
          path = result.redirectPath;
        } else {
          const appSlug = result.applicationPath
            ? result.applicationPath
            : result.applicationName
            ? result.applicationName.trim().toLowerCase().replace(/\s+/g, '-')
            : '';
          path = appSlug ? `/app/${encodeURIComponent(appSlug)}` : '/';
        }
        res.redirect(302, `${explorerUrl}${path}#token=${encodeURIComponent(result.token)}`);
      } else {
        res.redirect(302, `${explorerUrl}/?mlError=${encodeURIComponent(result.errorCode ?? 'invalid')}`);
      }
      return;
    }
    // API/JSON flow.
    // domain_not_allowed is 403 Forbidden;
    // not_found / expired / consumed / revoked are client-side conditions (410 Gone);
    // server_error / provisioning_failed are 500.
    const status = result.success
      ? 200
      : result.errorCode === 'domain_not_allowed'
      ? 403
      : result.errorCode === 'server_error' || result.errorCode === 'provisioning_failed'
      ? 500
      : 410;
    res.status(status).json(result);
  };

  // GET /redeem is SAFE (no side effects). Link prefetchers and email security
  // scanners routinely fetch URLs; a side-effectful GET would let them burn the
  // single-use token before the human clicks. So GET renders an interstitial and
  // the actual redemption happens only on POST (below), gated by a user click.
  publicRouter.get('/redeem', redeemLimiter, async (req: Request, res: Response) => {
    // Always fail-closed on framing until an active anonymous-embed invite proves otherwise
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");

    const token = typeof req.query.token === 'string' ? req.query.token : '';
    const rt = typeof req.query.rt === 'string' ? req.query.rt : undefined;
    if (!token) {
      res.status(400).json({ success: false, error: 'Missing token.' });
      return;
    }
    const embedPolicy = await service.GetEmbedFramePolicyForToken(token);
    res.setHeader('Content-Security-Policy', embedPolicy.CspHeader);

    let embedFrameNonce: string | undefined;
    if (embedPolicy.IsAnonymousEmbed) {
      // Fail closed when AllowedDomains is empty even if Origin and Referer are absent
      if (embedPolicy.AllowedDomains.length === 0) {
        res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
        res.status(403).json({
          success: false,
          errorCode: 'domain_not_allowed',
          error: 'No allowed framing domains configured for this anonymous-embed invite.',
        });
        return;
      }
      const originOrReferer = req.get('origin')?.trim() || req.get('referer')?.trim();
      if (originOrReferer && !DoesEmbedOriginMatchAllowedDomains(originOrReferer, embedPolicy.AllowedDomains)) {
        res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
        res.status(403).json({
          success: false,
          errorCode: 'domain_not_allowed',
          error: 'Framing origin is not permitted for this anonymous-embed invite.',
        });
        return;
      }
      // Embed a short-lived HMAC-signed framing nonce proving GET enforced frame-ancestors
      embedFrameNonce = service.SignEmbedFrameNonce(token);
    }
    // API callers must POST — GET never redeems.
    if (req.query.format === 'json') {
      res.status(405).json({ success: false, error: 'Redemption requires POST.', method: 'POST', path: ApiRoute(`${MAGIC_LINK_MOUNT_PATH}/redeem`) });
      return;
    }
    res
      .status(200)
      .type('html')
      .send(BuildRedeemLandingHtml(token, ApiRoute(`${MAGIC_LINK_MOUNT_PATH}/redeem`), rt, embedFrameNonce));
  });

  // POST /redeem performs the actual (side-effectful) redemption. Token arrives
  // from the interstitial form body, an API client's JSON body, or the query.
  publicRouter.post('/redeem', redeemLimiter, urlencoded({ extended: false }), json(), async (req: Request, res: Response) => {
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");

    const body = (req.body ?? {}) as { token?: string; rt?: string; efn?: string };
    const token =
      (typeof body.token === 'string' && body.token) ||
      (typeof req.query.token === 'string' ? req.query.token : '');
    const rt =
      (typeof body.rt === 'string' && body.rt) ||
      (typeof req.query.rt === 'string' ? req.query.rt : undefined);
    const efn = typeof body.efn === 'string' && body.efn.trim() ? body.efn.trim() : undefined;
    const wantsJson = req.query.format === 'json' || req.is('application/json') === 'application/json';

    if (!token) {
      res.status(400).json({ success: false, error: 'Missing token.' });
      return;
    }

    const verifiedRedirectUrl = service.ResolveVerifiedRedirectUrl(token, rt);

    // Forensic context for the redemption audit trail. `req.ip` honors the app's
    // trust-proxy setting; headers are best-effort and may be absent for API clients.
    const result = await service.RedeemInvite(token, {
      ipAddress: req.ip,
      userAgent: req.get('user-agent') ?? undefined,
      origin: req.get('origin') ?? undefined,
      referer: req.get('referer') ?? undefined,
      embedFrameNonce: efn,
    });
    if (result.kind === 'anonymous-embed' && result.allowedFrameDomains && result.allowedFrameDomains.length > 0) {
      res.setHeader('Content-Security-Policy', BuildEmbedFrameAncestorsCsp(result.allowedFrameDomains));
    }
    sendRedeemResult(res, result, wantsJson, verifiedRedirectUrl);
  });

  // ── Authenticated (invite creation) ───────────────────────────────────────
  const authenticatedRouter = Router();

  authenticatedRouter.post('/create', createLimiter, json(), async (req: Request, res: Response) => {
    const creatingUser = req.userPayload?.userRecord;
    if (!creatingUser) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }

    const body = (req.body ?? {}) as Partial<CreateMagicLinkInviteParams>;
    if (!body.email || !body.ApplicationId) {
      res.status(400).json({ success: false, error: 'email and applicationId are required.' });
      return;
    }

    const result = await service.CreateInvite(
      {
        email: body.email,
        ApplicationId: body.ApplicationId,
        RoleId: body.RoleId,
        ExpiresInHours: body.ExpiresInHours,
        MaxUses: body.MaxUses,
        firstName: body.firstName,
        lastName: body.lastName,
        RedirectUrl: body.RedirectUrl,
        SendEmail: body.SendEmail,
      },
      creatingUser,
    );
    // forbidden → 403 (caller not allowed to issue invites); invalid_role and
    // other validation failures → 400.
    const status = result.success ? 200 : result.errorCode === 'forbidden' ? 403 : 400;
    res.status(status).json(result);
  });

  return { publicRouter, authenticatedRouter, service };
}

/** @deprecated Use {@link CreateMagicLinkHandler}. */
export function createMagicLinkHandler(publicUrl: string, config: MagicLinkConfig): {
  publicRouter: Router;
  authenticatedRouter: Router;
  service: MagicLinkService;
} {
  return CreateMagicLinkHandler(publicUrl, config);
}

/**
 * A minimal PUBLIC router that serves ONLY the JWKS endpoint (the magic-link
 * signing key's public half). Mount this when the full magic-link flow is
 * disabled but another feature reuses the same RS256 key + `magic-link` auth
 * provider — today, the public web widget. Without the published public key the
 * unified auth middleware cannot validate the reused-key guest tokens and every
 * request 401s. Assumes the key is already initialized (the widget handler does
 * this via `MagicLinkKeyManager.Instance.Initialize` at startup).
 */
export function CreateMagicLinkJwksRouter(): Router {
  const router = Router();
  router.get('/jwks.json', (_req: Request, res: Response) => {
    res.status(200).json(MagicLinkKeyManager.Instance.GetJWKS());
  });
  return router;
}

/** @deprecated Use {@link CreateMagicLinkJwksRouter}. */
export function createMagicLinkJwksRouter(): Router {
  return CreateMagicLinkJwksRouter();
}

/**
 * Registers the `magic-link` auth provider so MJServer's issuer-driven JWT
 * validation accepts MJ-issued session tokens. Issuer = public URL, JWKS URL =
 * the public JWKS endpoint, audience = configured magic-link audience.
 *
 * Also appends the provider to `configInfo.authProviders` so a later
 * `initializeAuthProviders()` (which clears + repopulates from config) keeps it.
 */
export function RegisterMagicLinkAuthProvider(publicUrl: string, config: MagicLinkConfig): void {
  const base = publicUrl.replace(/\/$/, '');
  registeredMagicLinkIssuer = publicUrl;
  const providerConfig: AuthProviderConfig = {
    name: MAGIC_LINK_PROVIDER_NAME,
    type: MAGIC_LINK_PROVIDER_NAME,
    issuer: publicUrl,
    audience: config.audience,
    jwksUri: `${base}${MAGIC_LINK_JWKS_PATH}`,
  };

  try {
    configInfo.authProviders = configInfo.authProviders ?? [];
    if (!configInfo.authProviders.some((p) => p.type === 'magic-link')) {
      configInfo.authProviders.push(providerConfig);
    }
    const factory = AuthProviderFactory.Instance;
    factory.register(AuthProviderFactory.createProvider(providerConfig));
    LogStatusEx({ message: `[MagicLink] Registered auth provider (issuer: ${publicUrl}, jwks: ${providerConfig.jwksUri})`, verboseOnly: true });
  } catch (e) {
    LogError(`[MagicLink] Failed to register auth provider: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** @deprecated Use {@link RegisterMagicLinkAuthProvider}. */
export function registerMagicLinkAuthProvider(publicUrl: string, config: MagicLinkConfig): void {
  return RegisterMagicLinkAuthProvider(publicUrl, config);
}
