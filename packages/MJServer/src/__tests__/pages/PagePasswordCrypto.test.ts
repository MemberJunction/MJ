import { describe, expect, it } from 'vitest';
import {
    CreatePageUnlockCsrfToken,
    PagePasswordRateLimiter,
    PageUnlockCookieName,
    SignPageUnlockCookie,
    VerifyPageUnlockCookie,
    VerifyPageUnlockCsrfToken,
} from '../../pages/pagePasswordCrypto.js';

const TEST_SECRET = 'test-signing-secret-with-plenty-of-entropy-123456';
const PAGE_A = '11111111-1111-1111-1111-111111111111';
const PAGE_B = '22222222-2222-2222-2222-222222222222';

describe('pagePasswordCrypto', () => {
    describe('signed unlock cookies', () => {
        it('verifies valid cookies and rejects tampered, expired, cross-page, or rotated cookies', () => {
            const now = new Date('2026-12-30T12:00:00.000Z');
            const updatedAt = new Date('2026-12-30T11:00:00.000Z');
            const token = SignPageUnlockCookie({
                PageID: PAGE_A,
                PasswordUpdatedAt: updatedAt,
                TtlSeconds: 3600,
                Now: now,
                Secret: TEST_SECRET,
            });

            const verified = VerifyPageUnlockCookie({
                Token: token,
                ExpectedPageID: PAGE_A.toUpperCase(),
                ExpectedPasswordUpdatedAt: updatedAt.toISOString(),
                Now: new Date('2026-12-30T12:30:00.000Z'),
                Secret: TEST_SECRET,
            });
            expect(verified).not.toBeNull();
            expect(verified?.PageID).toBe(PAGE_A);

            expect(VerifyPageUnlockCookie({ Token: `${token}x`, ExpectedPageID: PAGE_A, ExpectedPasswordUpdatedAt: updatedAt, Now: now, Secret: TEST_SECRET })).toBeNull();
            expect(VerifyPageUnlockCookie({ Token: token, ExpectedPageID: PAGE_A, ExpectedPasswordUpdatedAt: updatedAt, Now: now, Secret: 'completely-different-signing-secret-abcdef' })).toBeNull();
            expect(VerifyPageUnlockCookie({ Token: token, ExpectedPageID: PAGE_B, ExpectedPasswordUpdatedAt: updatedAt, Now: now, Secret: TEST_SECRET })).toBeNull();
            expect(VerifyPageUnlockCookie({ Token: token, ExpectedPageID: PAGE_A, ExpectedPasswordUpdatedAt: new Date('2026-12-30T12:05:00.000Z'), Now: new Date('2026-12-30T12:06:00.000Z'), Secret: TEST_SECRET })).toBeNull();
            expect(VerifyPageUnlockCookie({ Token: token, ExpectedPageID: PAGE_A, ExpectedPasswordUpdatedAt: updatedAt, Now: new Date('2026-12-30T13:00:01.000Z'), Secret: TEST_SECRET })).toBeNull();

            expect(PageUnlockCookieName(PAGE_A)).not.toBe(PageUnlockCookieName(PAGE_B));
            expect(PageUnlockCookieName(PAGE_A)).toMatch(/^mj_page_unlock_[a-f0-9]{12}$/);
        });
    });

    describe('CSRF token sign/verify', () => {
        it('accepts valid page-scoped CSRF tokens and rejects cross-page, tampered, or expired tokens', () => {
            const now = new Date('2026-12-30T12:00:00.000Z');
            const csrf = CreatePageUnlockCsrfToken({ PageID: PAGE_A, Now: now, Secret: TEST_SECRET });

            expect(VerifyPageUnlockCsrfToken({ Token: csrf, ExpectedPageID: PAGE_A, Now: new Date('2026-12-30T12:05:00.000Z'), Secret: TEST_SECRET })).toBe(true);
            expect(VerifyPageUnlockCsrfToken({ Token: csrf, ExpectedPageID: PAGE_B, Now: now, Secret: TEST_SECRET })).toBe(false);
            expect(VerifyPageUnlockCsrfToken({ Token: `${csrf}0`, ExpectedPageID: PAGE_A, Now: now, Secret: TEST_SECRET })).toBe(false);
            expect(VerifyPageUnlockCsrfToken({ Token: csrf, ExpectedPageID: PAGE_A, TtlSeconds: 60, Now: new Date('2026-12-30T12:02:00.000Z'), Secret: TEST_SECRET })).toBe(false);
        });
    });

    describe('PagePasswordRateLimiter', () => {
        it('blocks after maxAttempts failed tries per IP+page, isolates other pages/IPs, resets on success, and expires after window', () => {
            const limiter = new PagePasswordRateLimiter({ MaxAttempts: 3, WindowMs: 60_000 });
            const t0 = 1_700_000_000_000;

            expect(limiter.Check('203.0.113.10', PAGE_A, t0).Allowed).toBe(true);
            expect(limiter.RecordFailure('203.0.113.10', PAGE_A, t0 + 1000).Remaining).toBe(2);
            expect(limiter.RecordFailure('203.0.113.10', PAGE_A, t0 + 2000).Remaining).toBe(1);
            const locked = limiter.RecordFailure('203.0.113.10', PAGE_A, t0 + 3000);
            expect(locked.Allowed).toBe(false);
            expect(locked.RetryAfterSeconds).toBeGreaterThan(0);

            expect(limiter.Check('203.0.113.10', PAGE_A, t0 + 4000).Allowed).toBe(false);
            expect(limiter.Check('203.0.113.10', PAGE_B, t0 + 4000).Allowed).toBe(true);
            expect(limiter.Check('203.0.113.99', PAGE_A, t0 + 4000).Allowed).toBe(true);
            expect(limiter.Check('203.0.113.10', PAGE_A, t0 + 62_000).Allowed).toBe(true);

            limiter.RecordFailure('198.51.100.5', PAGE_A, t0);
            limiter.RecordFailure('198.51.100.5', PAGE_A, t0 + 100);
            limiter.RecordFailure('198.51.100.5', PAGE_A, t0 + 200);
            expect(limiter.Check('198.51.100.5', PAGE_A, t0 + 300).Allowed).toBe(false);
            limiter.Reset('198.51.100.5', PAGE_A);
            expect(limiter.Check('198.51.100.5', PAGE_A, t0 + 400).Allowed).toBe(true);
        });

        it('atomically caps attempts via TryConsume and refunds only one slot via Refund without wiping prior failures', () => {
            const limiter = new PagePasswordRateLimiter({ MaxAttempts: 3, WindowMs: 60_000 });
            const t0 = 1_700_000_000_000;

            // Simulate 2 failed attempts from another client behind the same proxy IP
            expect(limiter.TryConsume('203.0.113.50', PAGE_A, t0).Allowed).toBe(true);
            expect(limiter.TryConsume('203.0.113.50', PAGE_A, t0 + 100).Allowed).toBe(true);
            // A legitimate visitor consumes the 3rd slot and succeeds -> Refund only returns their 1 slot
            const third = limiter.TryConsume('203.0.113.50', PAGE_A, t0 + 200);
            expect(third.Allowed).toBe(true);
            expect(third.Remaining).toBe(0);
            limiter.Refund('203.0.113.50', PAGE_A, t0 + 200);

            // Exactly 1 slot remains (the 2 prior failures were NOT wiped)
            expect(limiter.TryConsume('203.0.113.50', PAGE_A, t0 + 300).Allowed).toBe(true);
            expect(limiter.TryConsume('203.0.113.50', PAGE_A, t0 + 400).Allowed).toBe(false);
        });
    });
});
