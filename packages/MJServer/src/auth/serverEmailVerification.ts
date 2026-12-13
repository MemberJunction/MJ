import type { JwtPayload } from 'jsonwebtoken';
import { configInfo, type UserHandlingInfo } from '../config.js';
import {
    EvaluateRequiredExternalEmailVerification,
    type ExternalEmailVerificationResult,
} from './inviteOnlyPolicy.js';

/** Input to {@link EvaluateServerExternalEmailVerification}. */
export interface ServerExternalEmailVerificationInput {
    /** Verified JWT payload from the identity provider. */
    Payload: JwtPayload | Record<string, unknown>;
    /** Registered MJ auth provider name (e.g. `'azure'`, `'auth0'`), if known. */
    ProviderName?: string;
    /** Token issuer (`iss` claim). */
    Issuer?: string;
    /** Optional `userHandling` override; defaults to `configInfo.userHandling`. */
    UserHandling?: Partial<UserHandlingInfo>;
}

/**
 * Evaluates the server's global verified-email / invite-only gate for an external JWT.
 * Defaults `UserHandling` to `configInfo.userHandling` and returns `{ Allowed: true }`
 * when neither `requireVerifiedEmail` nor `inviteOnly` is active.
 */
export function EvaluateServerExternalEmailVerification(
    params: ServerExternalEmailVerificationInput
): ExternalEmailVerificationResult {
    return EvaluateRequiredExternalEmailVerification({
        Payload: params.Payload,
        UserHandling: params.UserHandling ?? configInfo.userHandling,
        ProviderName: params.ProviderName,
        Issuer: params.Issuer,
    });
}
