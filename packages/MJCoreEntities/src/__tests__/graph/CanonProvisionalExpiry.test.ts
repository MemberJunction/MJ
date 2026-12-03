import { describe, expect, it, vi, beforeEach } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    MAX_PROVISIONAL_REVIEW_WINDOW_DAYS,
    PROVISIONAL_REVIEW_WINDOW_DAYS_SETTING_KEY,
    ReadProvisionalReviewWindowDays,
    ValidateProvisionalReviewByDate,
} from '../../graph/CanonProvisionalExpiry';

const TEST_USER = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Steward', UserRoles: [] } as unknown as UserInfo;

describe('CanonProvisionalExpiry (Finding 609)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('ValidateProvisionalReviewByDate accepts future dates within 1..365 days and refuses malformed, past, or >365-day dates', () => {
        const now = new Date('2026-12-03T00:00:00Z');
        const ok = ValidateProvisionalReviewByDate('2027-01-02T00:00:00Z', now);
        expect(ok.toISOString()).toBe('2027-01-02T00:00:00.000Z');

        expect(() => ValidateProvisionalReviewByDate('not-a-date', now)).toThrow(/Invalid reviewByDate/i);
        expect(() => ValidateProvisionalReviewByDate('2026-12-02T23:59:59Z', now)).toThrow(/strictly in the future/i);
        expect(() => ValidateProvisionalReviewByDate('2026-12-03T00:00:00Z', now)).toThrow(/strictly in the future/i);
        expect(() => ValidateProvisionalReviewByDate('2028-01-15T00:00:00Z', now)).toThrow(
            new RegExp(`${MAX_PROVISIONAL_REVIEW_WINDOW_DAYS} days`),
        );
    });

    it('ReadProvisionalReviewWindowDays reads canon.provisional.reviewWindowDays scoped to Knowledge Hub and defaults on out-of-range', async () => {
        const mockRunView = vi
            .fn()
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: 'app-kh' }] })
            .mockResolvedValueOnce({
                Success: true,
                Results: [{ Name: PROVISIONAL_REVIEW_WINDOW_DAYS_SETTING_KEY, Value: '45' }],
            });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: mockRunView } as unknown as RunView);
        const provider = {
            EntityByName: (name: string) =>
                name === 'MJ: Application Settings' || name === 'MJ: Applications' ? { ID: `ent:${name}` } : undefined,
        } as unknown as IMetadataProvider;

        expect(await ReadProvisionalReviewWindowDays(TEST_USER, provider)).toBe(45);

        const outOfRangeRunView = vi
            .fn()
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: 'app-kh' }] })
            .mockResolvedValueOnce({
                Success: true,
                Results: [{ Name: PROVISIONAL_REVIEW_WINDOW_DAYS_SETTING_KEY, Value: '999' }],
            });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: outOfRangeRunView } as unknown as RunView);
        expect(await ReadProvisionalReviewWindowDays(TEST_USER, provider)).toBe(30);
    });
});
