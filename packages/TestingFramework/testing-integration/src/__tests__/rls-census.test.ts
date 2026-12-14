import { describe, expect, it, vi } from 'vitest';
import type { GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import {
    ArmRLSStampingCensus,
    IsRLSStampingCensusEnabled,
    RLS_STAMPING_CENSUS_ENV,
} from '../rls-census';

describe('RLS Stamping Census Gate (Carry-over Item 1)', () => {
    it('reads MJ_RLS_STAMPING_CENSUS env flag cleanly', () => {
        const prev = process.env[RLS_STAMPING_CENSUS_ENV];
        try {
            delete process.env[RLS_STAMPING_CENSUS_ENV];
            expect(IsRLSStampingCensusEnabled()).toBe(false);

            process.env[RLS_STAMPING_CENSUS_ENV] = '1';
            expect(IsRLSStampingCensusEnabled()).toBe(true);

            process.env[RLS_STAMPING_CENSUS_ENV] = 'true';
            expect(IsRLSStampingCensusEnabled()).toBe(true);

            process.env[RLS_STAMPING_CENSUS_ENV] = '0';
            expect(IsRLSStampingCensusEnabled()).toBe(false);
        } finally {
            if (prev === undefined) {
                delete process.env[RLS_STAMPING_CENSUS_ENV];
            } else {
                process.env[RLS_STAMPING_CENSUS_ENV] = prev;
            }
        }
    });

    it('arms EnableRLSSessionStamping, records deduplicated unstamped labels, forwards prior hook, and restores cleanly', () => {
        const priorCallback = vi.fn();
        const fakeProvider = {
            EnableRLSSessionStamping: false,
            OnUnstampedRLSStatement: priorCallback as ((label: string) => void) | undefined,
        } as unknown as GenericDatabaseProvider;

        const scope = ArmRLSStampingCensus(fakeProvider);
        expect(fakeProvider.EnableRLSSessionStamping).toBe(true);

        fakeProvider.OnUnstampedRLSStatement?.('RawHelperQuery');
        fakeProvider.OnUnstampedRLSStatement?.('AnotherQuery');
        fakeProvider.OnUnstampedRLSStatement?.('RawHelperQuery');

        expect(priorCallback).toHaveBeenCalledTimes(3);
        expect(scope.DrainUniqueLabels()).toEqual(['AnotherQuery', 'RawHelperQuery']);
        expect(scope.ObservedLabels).toEqual([]);

        scope.Restore();
        expect(fakeProvider.EnableRLSSessionStamping).toBe(false);
        expect(fakeProvider.OnUnstampedRLSStatement).toBe(priorCallback);
    });
});
