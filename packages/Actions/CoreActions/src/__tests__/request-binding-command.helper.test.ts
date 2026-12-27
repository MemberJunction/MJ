import { describe, expect, it } from 'vitest';
import {
    BuildPolicyBlockedStructuredError,
    BuildRequestBindingCommandForStructuredError,
} from '../custom/ai/communication-structured-error.helper';

describe('BuildRequestBindingCommandForStructuredError', () => {
    it('builds request:binding for binding, scope, reconnect, and connect errors', () => {
        const scopesCmd = BuildRequestBindingCommandForStructuredError(
            {
                Code: 'INSUFFICIENT_PROVIDER_SCOPES',
                Message: 'Missing Mail.Send',
                UserActionMessage: 'Grant Mail.Send',
                AccountTypeCode: 'microsoft365',
                MissingScopes: ['Mail.Send'],
                RemediationKind: 'oauth_incremental_consent',
            },
            { PrincipalId: 'agent-1', PrincipalName: 'Pepper', OnSuccessPrompt: 'Retry send.' }
        );
        expect(scopesCmd).toMatchObject({
            type: 'request:binding',
            provider: 'microsoft365',
            requiredScopes: ['Mail.Send'],
            detectedStateHint: 'expand_scopes',
            principalId: 'agent-1',
            principalName: 'Pepper',
            onSuccessPrompt: 'Retry send.',
        });

        const reconnectCmd = BuildRequestBindingCommandForStructuredError({
            Code: 'TOKEN_EXPIRED_REAUTH_REQUIRED',
            Message: 'Expired',
            AccountTypeCode: 'google',
            RemediationKind: 'reauthenticate_account',
        });
        expect(reconnectCmd?.detectedStateHint).toBe('reconnect_required');

        const connectCmd = BuildRequestBindingCommandForStructuredError({
            Code: 'ACCOUNT_NOT_CONNECTED',
            Message: 'Not connected',
            AccountTypeCode: 'microsoft365',
            RemediationKind: 'connect_account',
        });
        expect(connectCmd?.detectedStateHint).toBe('connect_and_bind');

        const bindCmd = BuildRequestBindingCommandForStructuredError({
            Code: 'CHANNEL_POLICY_BLOCKED',
            Message: 'Not bound',
            PolicyField: 'ConnectedAccountBinding',
            AccountTypeCode: 'microsoft365',
        });
        expect(bindCmd?.detectedStateHint).toBe('ready_to_bind');
    });

    it('returns null for organization governance policy blocks', () => {
        const orgBlocked = BuildPolicyBlockedStructuredError({
            Message: 'Disabled by org policy',
            PolicyField: 'CommunicationProviderPolicy',
        });
        expect(BuildRequestBindingCommandForStructuredError(orgBlocked)).toBeNull();
    });
});
