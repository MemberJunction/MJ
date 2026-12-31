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
    });

    it('still refuses explicit unverified claims even when AllowMissingClaim is true', () => {
        const result = EvaluateTokenEmailPolicy(
            { sub: 'entra-1', preferred_username: 'ada@contoso.com', xms_edov: false },
            { email: 'ada@contoso.com' },
            { Required: true, AllowMissingClaim: true, VerifiedInternalIdentity: false }
        );
        expect(result.Claims).toBeNull();
    });
});
