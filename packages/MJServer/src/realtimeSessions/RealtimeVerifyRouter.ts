/**
 * @fileoverview The PUBLIC verify-link routes of mid-session identity verification.
 *
 * Thin configuration wrapper around {@link CreateVerifyLinkRouter} binding MJServer's
 * `realtime.identityVerification` rate limits, {@link REALTIME_VERIFY_MOUNT_PATH}, and the
 * process-wide {@link RealtimeSessionVerificationService}.
 *
 * @module @memberjunction/server/realtimeSessions
 */

import type { Router } from 'express';
import { configInfo } from '../config.js';
import { RealtimeSessionVerificationService } from './RealtimeSessionVerificationService.js';
import { ApiRoute } from '../apiRoot.js';
import { CreateVerifyLinkRouter } from './verifyLinkRouter.js';

/** Mount path of the public verify routes. Under `/realtime`, which is already reserved against server extensions. */
export const REALTIME_VERIFY_MOUNT_PATH = '/realtime/verify';

/**
 * Builds the public verify router. Mount at {@link REALTIME_VERIFY_MOUNT_PATH} BEFORE the auth
 * middleware.
 *
 * @param service - the verification service (injectable for tests; defaults to the process singleton)
 */
export function CreateRealtimeVerifyRouter(
    service: Pick<RealtimeSessionVerificationService, 'RedeemLink'> = RealtimeSessionVerificationService.Instance,
): Router {
    const limits = configInfo.realtime?.identityVerification?.rateLimits;
    return CreateVerifyLinkRouter({
        RedeemLink: (token, clientIp) => service.RedeemLink(token, clientIp),
        ActionPath: ApiRoute(REALTIME_VERIFY_MOUNT_PATH),
        RateLimitWindowMs: limits?.redeemWindowMs ?? 60_000,
        RateLimitMaxRequests: limits?.redeemPerIp ?? 30,
        LogPrefix: 'RealtimeVerifyRouter',
    });
}
