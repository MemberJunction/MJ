import { describe, expect, it } from 'vitest';
import { EvaluateTokenEmailPolicy } from '../auth/tokenEmailScreen.js';

describe('EvaluateTokenEmailPolicy Entra preferred_username fallback', () => {
    it('accepts preferred_username-only tokens for verifiedEmailOptionalProviders when AllowMissingClaim is true', () => {
        const result = EvaluateTokenEmailPolicy(
            { sub: 'entra-1', preferred_username: 'ada@contoso.com' },
            { email: 'ada@contoso.com' },
            { Required: true, AllowMissingClaim: true, VerifiedInternalIdentity: false }
        );
        expect(result.Claims).toEqual({ email: 'ada@contoso.com' });

        const preferredOnly = EvaluateTokenEmailPolicy(
            { sub: 'entra-2', preferred_username: 'grace@contoso.com' },
            { preferredUsername: 'grace@contoso.com' },
            { Required: true, AllowMissingClaim: true, VerifiedInternalIdentity: false }
        );
        expect(preferredOnly.Claims).toEqual({ preferredUsername: 'grace@contoso.com' });
    });

    it('still refuses explicit unverified claims even when AllowMissingClaim is true', () => {
        const result = EvaluateTokenEmailPolicy(
            { sub: 'entra-1', preferred_username: 'ada@contoso.com', xms_edov: false },
            { email: 'ada@contoso.com' },
            { Required: true, AllowMissingClaim: true, VerifiedInternalIdentity: false }
        );
        expect(result.Claims).toBeNull();
    });

    it('refuses missing verification claims when AllowMissingClaim is false and names the config settings', () => {
        const result = EvaluateTokenEmailPolicy(
            { sub: 'entra-1', preferred_username: 'ada@contoso.com' },
            { email: 'ada@contoso.com' },
            { Required: true, AllowMissingClaim: false, VerifiedInternalIdentity: false }
        );
        expect(result.Claims).toBeNull();
        expect(result.Reason).toContain('requireVerifiedEmail');
        expect(result.Reason).toContain('verifiedEmailOptionalProviders');
    });
});
