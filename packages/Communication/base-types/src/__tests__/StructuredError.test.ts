import { describe, it, expect } from 'vitest';
import {
    ComputeMissingScopes,
    DEFAULT_MAILBOX_BATCH_CONCURRENCY,
    NormalizeProviderError,
    ParseScopeList,
    RedactProviderErrorText,
    ResolveBatchMessageIDs,
    RunBoundedConcurrency,
} from '../StructuredError';

describe('StructuredError helpers', () => {
    describe('ParseScopeList', () => {
        it('parses whitespace and comma-delimited scope strings with deduplication', () => {
            expect(ParseScopeList('Mail.Read Mail.ReadWrite, mail.read  Calendars.Read')).toEqual([
                'Mail.Read',
                'Mail.ReadWrite',
                'Calendars.Read',
            ]);
            expect(ParseScopeList(['Mail.Read', '  Mail.ReadWrite  ', 'mail.read'])).toEqual([
                'Mail.Read',
                'Mail.ReadWrite',
            ]);
            expect(ParseScopeList(null)).toEqual([]);
        });
    });

    describe('ComputeMissingScopes', () => {
        it('recognizes scope hierarchy for MS Graph and Google', () => {
            expect(ComputeMissingScopes(['Mail.Read'], 'Mail.ReadWrite User.Read')).toEqual([]);
            expect(ComputeMissingScopes(['Mail.ReadWrite'], 'Mail.Read User.Read')).toEqual(['Mail.ReadWrite']);
            expect(
                ComputeMissingScopes(
                    ['https://www.googleapis.com/auth/gmail.modify'],
                    'https://www.googleapis.com/auth/gmail.readonly'
                )
            ).toEqual(['https://www.googleapis.com/auth/gmail.modify']);
            expect(
                ComputeMissingScopes(
                    ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.compose'],
                    'https://www.googleapis.com/auth/gmail.modify'
                )
            ).toEqual([]);
            expect(
                ComputeMissingScopes(
                    ['https://www.googleapis.com/auth/calendar.events'],
                    'https://www.googleapis.com/auth/calendar'
                )
            ).toEqual([]);
        });

        it('normalizes Google shorthand scopes against full Google OAuth URLs in both directions', () => {
            expect(
                ComputeMissingScopes(
                    ['https://www.googleapis.com/auth/gmail.modify'],
                    'gmail.modify'
                )
            ).toEqual([]);
            expect(
                ComputeMissingScopes(
                    ['gmail.readonly', 'calendar.events'],
                    'https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/calendar'
                )
            ).toEqual([]);
            expect(
                ComputeMissingScopes(
                    ['gmail.modify'],
                    'gmail.readonly'
                )
            ).toEqual(['gmail.modify']);
        });
    });

    describe('NormalizeProviderError', () => {
        it('normalizes MS Graph 403 ErrorAccessDenied into INSUFFICIENT_PROVIDER_SCOPES', () => {
            const graphErr = {
                statusCode: 403,
                code: 'ErrorAccessDenied',
                body: JSON.stringify({
                    error: {
                        code: 'ErrorAccessDenied',
                        message: 'Access is denied. Check credentials and try again.',
                    },
                }),
            };
            const structured = NormalizeProviderError({
                ProviderSlug: 'microsoft365',
                Operation: 'MoveMessage',
                Channel: 'Mail',
                Error: graphErr,
                RequiredScopes: ['Mail.ReadWrite'],
                GrantedScopes: 'User.Read Mail.Read',
            });
            expect(structured.Code).toBe('INSUFFICIENT_PROVIDER_SCOPES');
            expect(structured.RemediationKind).toBe('oauth_incremental_consent');
            expect(structured.ProviderSlug).toBe('microsoft365');
            expect(structured.AccountTypeCode).toBe('microsoft365');
            expect(structured.MissingScopes).toEqual(['Mail.ReadWrite']);
            expect(structured.GrantedScopes).toEqual(['User.Read', 'Mail.Read']);
            expect(structured.HttpStatus).toBe(403);
            expect(structured.ProviderErrorCode).toBe('ErrorAccessDenied');
        });

        it('normalizes MS Graph 401 InvalidAuthenticationToken into TOKEN_EXPIRED_REAUTH_REQUIRED', () => {
            const graphErr = {
                statusCode: 401,
                code: 'InvalidAuthenticationToken',
                message: 'CompactToken parsing failed',
            };
            const structured = NormalizeProviderError({
                ProviderSlug: 'microsoft365',
                Operation: 'ListFolders',
                Channel: 'Mail',
                Error: graphErr,
                RequiredScopes: ['Mail.Read'],
            });
            expect(structured.Code).toBe('TOKEN_EXPIRED_REAUTH_REQUIRED');
            expect(structured.RemediationKind).toBe('reauthenticate_account');
            expect(structured.HttpStatus).toBe(401);
        });

        it('normalizes Gmail 403 insufficientPermissions / ACCESS_TOKEN_SCOPE_INSUFFICIENT into INSUFFICIENT_PROVIDER_SCOPES', () => {
            const gmailErr = {
                code: 403,
                response: {
                    status: 403,
                    data: {
                        error: {
                            code: 403,
                            status: 'PERMISSION_DENIED',
                            message: 'Request had insufficient authentication scopes.',
                            errors: [{ reason: 'insufficientPermissions' }],
                            details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }],
                        },
                    },
                },
            };
            const structured = NormalizeProviderError({
                ProviderSlug: 'google',
                Operation: 'CreateFolder',
                Channel: 'Mail',
                Error: gmailErr,
                RequiredScopes: ['https://www.googleapis.com/auth/gmail.modify'],
                GrantedScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
            });
            expect(structured.Code).toBe('INSUFFICIENT_PROVIDER_SCOPES');
            expect(structured.RemediationKind).toBe('oauth_incremental_consent');
            expect(structured.MissingScopes).toEqual(['https://www.googleapis.com/auth/gmail.modify']);
            expect(structured.HttpStatus).toBe(403);
        });

        it('normalizes Gmail 401 invalid_grant into TOKEN_EXPIRED_REAUTH_REQUIRED', () => {
            const gmailErr = {
                response: {
                    status: 401,
                    data: { error: 'invalid_grant' },
                },
                message: 'invalid_grant: Token has been expired or revoked.',
            };
            const structured = NormalizeProviderError({
                ProviderSlug: 'google',
                Operation: 'ArchiveMessage',
                Channel: 'Mail',
                Error: gmailErr,
            });
            expect(structured.Code).toBe('TOKEN_EXPIRED_REAUTH_REQUIRED');
            expect(structured.RemediationKind).toBe('reauthenticate_account');
        });

        it('redacts OAuth Bearer tokens, JWTs, and secret params from upstream error messages', () => {
            const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEyMyJ9.sigTokenValue123';
            const leakyErr = {
                statusCode: 500,
                message: `Request failed with Bearer secret-token-abc123&access_token=ya29.supersecret&client_secret=cs_999 and jwt ${jwt}`,
            };
            const structured = NormalizeProviderError({
                ProviderSlug: 'google',
                Operation: 'MoveMessage',
                Channel: 'Mail',
                Error: leakyErr,
            });
            expect(structured.Message).not.toContain('secret-token-abc123');
            expect(structured.Message).not.toContain('ya29.supersecret');
            expect(structured.Message).not.toContain('cs_999');
            expect(structured.Message).not.toContain(jwt);
            expect(structured.UserActionMessage).not.toContain('ya29.supersecret');
            expect(RedactProviderErrorText('Bearer tok_123')).toBe('Bearer [REDACTED]');
            expect(RedactProviderErrorText('Authorization: Bearer tok_123')).not.toContain('tok_123');
        });
    });

    describe('ResolveBatchMessageIDs & RunBoundedConcurrency', () => {
        it('deduplicates single and batch IDs preserving order', () => {
            expect(ResolveBatchMessageIDs('m1', ['m2', 'm1', '  m3 ', ''])).toEqual(['m1', 'm2', 'm3']);
            expect(ResolveBatchMessageIDs(undefined, ['m1', 'm2'])).toEqual(['m1', 'm2']);
            expect(ResolveBatchMessageIDs('m1')).toEqual(['m1']);
        });

        it('respects concurrency bound and preserves item order', async () => {
            expect(DEFAULT_MAILBOX_BATCH_CONCURRENCY).toBeGreaterThan(0);
            let active = 0;
            let maxActive = 0;
            const items = [1, 2, 3, 4, 5, 6, 7];
            const out = await RunBoundedConcurrency(items, 2, async (n) => {
                active++;
                maxActive = Math.max(maxActive, active);
                await new Promise((r) => setTimeout(r, 5));
                active--;
                return n * 10;
            });
            expect(maxActive).toBeLessThanOrEqual(2);
            expect(out).toEqual([10, 20, 30, 40, 50, 60, 70]);
        });
    });
});
