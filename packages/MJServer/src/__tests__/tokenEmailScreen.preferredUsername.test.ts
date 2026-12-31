import { describe, expect, it } from 'vitest';
import { EvaluateTokenEmailPolicy, IsOptionalVerifiedProvider, IsVerifiedEmailRequired } from '../auth/tokenEmailScreen.js';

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

    it('defaults global requireVerifiedEmail to false unless explicitly true', () => {
        expect(IsVerifiedEmailRequired(undefined)).toBe(false);
        expect(IsVerifiedEmailRequired({})).toBe(false);
        expect(IsVerifiedEmailRequired({ requireVerifiedEmail: false })).toBe(false);
        expect(IsVerifiedEmailRequired({ requireVerifiedEmail: true })).toBe(true);
    });

    it('matches verifiedEmailOptionalProviders by normalized provider name or issuer URL only', () => {
        const config = { verifiedEmailOptionalProviders: [' Azure ', 'https://login.microsoftonline.com/tenant/v2.0/'] };
        expect(IsOptionalVerifiedProvider(config, 'azure', 'https://other.example/')).toBe(true);
        expect(IsOptionalVerifiedProvider(config, 'msal', 'https://login.microsoftonline.com/tenant/v2.0')).toBe(true);
        expect(IsOptionalVerifiedProvider(config, 'auth0', 'https://tenant.auth0.com/')).toBe(false);
        expect(IsOptionalVerifiedProvider({ verifiedEmailOptionalProviders: [''] }, '', '')).toBe(false);
    });
});
