import { AuthorizationEvaluator, type IMetadataProvider, type UserInfo } from '@memberjunction/core';

export const TELEMETRY_MANAGE_AUTHORIZATION = 'Telemetry: Manage Consent';

/** True for an active Owner user, or a user who holds `Telemetry: Manage Consent` (or a parent of it). */
export function AuthorizeTelemetryConsent(user: UserInfo | undefined, provider?: IMetadataProvider): boolean {
    if (!user || !user.IsActive) return false;
    if (user.Type?.trim().toLowerCase() === 'owner') return true;
    const authorizations = provider?.Authorizations ?? [];
    const auth = authorizations.find(a => a.Name === TELEMETRY_MANAGE_AUTHORIZATION);
    return Boolean(auth && new AuthorizationEvaluator().UserCanExecuteWithAncestors(auth, user, authorizations));
}
