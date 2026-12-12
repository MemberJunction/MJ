import { AuthorizationEvaluator, type IMetadataProvider, type UserInfo } from '@memberjunction/core';

/**
 * Shared authorization verification for Health & Telemetry Remote Operations.
 * Enforces that callers hold either Owner privileges or the 'Diagnostics: Run Sessions' authorization.
 * Returns false when there is no user.
 */
export async function AuthorizeHealthOperation(user?: UserInfo, provider?: IMetadataProvider): Promise<boolean> {
    if (!user) {
        return false;
    }

    const userType = typeof user.Type === 'string' ? user.Type.trim().toLowerCase() : '';
    if (userType === 'owner') {
        return true;
    }

    const authorizations = provider?.Authorizations ?? [];
    const diagAuth = authorizations.find((a) => {
        const name = a.Name?.trim().toLowerCase();
        return name === 'diagnostics: run sessions' || name === 'system administrator';
    });

    if (diagAuth) {
        const evaluator = new AuthorizationEvaluator();
        if (evaluator.UserCanExecuteWithAncestors(diagAuth, user, authorizations)) {
            return true;
        }
    }

    return false;
}
