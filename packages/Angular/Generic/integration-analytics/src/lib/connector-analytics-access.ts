import { AuthorizationEvaluator, type AuthorizationInfo, type UserInfo } from '@memberjunction/core';

/** Authorizations that let a user see connector analytics. A parent of either one also counts. */
export const CONNECTOR_ANALYTICS_AUTHORIZATIONS: readonly string[] = ['Diagnostics: Run Sessions', 'System Administrator'];

/** The part of a metadata provider that the access check reads. An `IMetadataProvider` satisfies it. */
export interface ConnectorAnalyticsAccessSource {
    CurrentUser: UserInfo | null | undefined;
    Authorizations: AuthorizationInfo[] | null | undefined;
}

/**
 * True when the provider's current user may see connector analytics: an Owner user, or a user
 * who holds one of {@link CONNECTOR_ANALYTICS_AUTHORIZATIONS} or one of its parents. This is the
 * same rule as the health operations of the telemetry share layer.
 */
export function UserCanViewConnectorAnalytics(provider: ConnectorAnalyticsAccessSource): boolean {
    const user = provider.CurrentUser;
    if (!user) return false;
    if (user.Type?.trim().toLowerCase() === 'owner') return true;

    const authorizations = provider.Authorizations ?? [];
    const evaluator = new AuthorizationEvaluator();
    return CONNECTOR_ANALYTICS_AUTHORIZATIONS.some(name => {
        const target = name.toLowerCase();
        const auth = authorizations.find(a => a.Name?.trim().toLowerCase() === target);
        return auth ? evaluator.UserCanExecuteWithAncestors(auth, user, authorizations) : false;
    });
}
