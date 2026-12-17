import { describe, expect, it } from 'vitest';
import { IsIntegrationFixtureQuery } from '../checks/runquery-catalog.checks';

describe('IsIntegrationFixtureQuery', () => {
    it('excludes zzz-it* fixture categories and names left by query-sync/extraction tests', () => {
        expect(IsIntegrationFixtureQuery({ CategoryPath: 'zzz-it140 mxlvl1cw4g1', Name: 'zzz-it140 MSQ3 auto' })).toBe(true);
        expect(IsIntegrationFixtureQuery({ CategoryPath: 'Parent/zzz-it139 stamp', Name: 'Query 1' })).toBe(true);
        expect(IsIntegrationFixtureQuery({ CategoryPath: 'Root', Name: 'zzz-integrationtest-query-123' })).toBe(true);
    });

    it('excludes mj-integration-test fixtures even when filed under ordinary categories like Admin', () => {
        expect(
            IsIntegrationFixtureQuery({
                CategoryPath: 'Admin',
                Name: 'CW1 L1 Query C ee38a417 (mj-integration-test — safe to delete)',
            }),
        ).toBe(true);
        expect(
            IsIntegrationFixtureQuery({
                CategoryPath: 'mj-integration-test/temp',
                Name: 'Sample Query',
            }),
        ).toBe(true);
    });

    it('excludes Integration Test categories and CacheTest fixture names', () => {
        expect(IsIntegrationFixtureQuery({ CategoryPath: 'Integration Tests/Cache', Name: 'Sample' })).toBe(true);
        expect(IsIntegrationFixtureQuery({ CategoryPath: 'MJ/AI/Agents', Name: 'CacheTest Query' })).toBe(true);
    });

    it('excludes IT Render, safe-to-delete, and numbered IT/QF fixture queries left by prior runs', () => {
        expect(IsIntegrationFixtureQuery({ CategoryPath: 'IT Render 1797283686689', Name: 'RR Comment Then CTE' })).toBe(true);
        expect(IsIntegrationFixtureQuery({ CategoryPath: 'Parent/IT Render 123', Name: 'RR Dep Base' })).toBe(true);
        expect(IsIntegrationFixtureQuery({ CategoryPath: 'it177-123 (safe to delete)', Name: 'it177-123-query' })).toBe(true);
        expect(IsIntegrationFixtureQuery({ CategoryPath: 'Admin', Name: 'IT120 UI Owned Draft' })).toBe(true);
        expect(IsIntegrationFixtureQuery({ CategoryPath: 'Admin', Name: 'QF12 Child 123' })).toBe(true);
        expect(IsIntegrationFixtureQuery({ CategoryPath: 'Admin', Name: 'RunQuery Features Page 123' })).toBe(true);
    });

    it('retains real shipped catalog queries', () => {
        expect(IsIntegrationFixtureQuery({ CategoryPath: 'MJ/AI/Agents', Name: 'CalculateRunCost' })).toBe(false);
        expect(IsIntegrationFixtureQuery({ CategoryPath: '', Name: 'ExternalChangeDetection_DetectUpdates' })).toBe(false);
    });
});
