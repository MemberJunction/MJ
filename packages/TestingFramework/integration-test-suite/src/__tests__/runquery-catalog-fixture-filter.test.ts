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

    it('retains real shipped catalog queries', () => {
        expect(IsIntegrationFixtureQuery({ CategoryPath: 'MJ/AI/Agents', Name: 'CalculateRunCost' })).toBe(false);
        expect(IsIntegrationFixtureQuery({ CategoryPath: '', Name: 'ExternalChangeDetection_DetectUpdates' })).toBe(false);
    });
});
