import { describe, it, expect, beforeEach, vi } from 'vitest';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { LocalCacheManager } from '../generic/localCacheManager';
import { ProviderBase } from '../generic/providerBase';
import type { BufferedEntityChange } from '../generic/entityEventBatch';
import { RunViewParams } from '../views/runView';
import { MockCacheStorageProvider } from './mocks/MockCacheStorageProvider';

const ENTITY = 'Widgets';
const PARAMS = { EntityName: ENTITY } as RunViewParams;

interface TestableLocalCacheManager {
    extractStructuredFiltersOnly(fingerprint: string): unknown;
    applyEntityChanges(entityName: string, changes: BufferedEntityChange[]): Promise<void>;
    applyEntityChangesToSlot(
        fingerprint: string,
        changes: BufferedEntityChange[],
        nowISO: string,
        savesComplete?: boolean,
    ): Promise<void>;
}

describe('LocalCacheManager structured-filter hardening', () => {
    let manager: LocalCacheManager;
    let storage: MockCacheStorageProvider;

    beforeEach(async () => {
        delete GetGlobalObjectStore()['___SINGLETON__LocalCacheManager'];
        manager = LocalCacheManager.Instance;
        storage = new MockCacheStorageProvider();
        await manager.Initialize(storage);
    });

    it('returns null from extractStructuredFiltersOnly when a cf: segment holds an unrecognized node or plain-object value', () => {
        const testable = manager as unknown as TestableLocalCacheManager;

        const validFp = `${ENTITY}|_|_|-1|0|_|_|cf:${JSON.stringify({
            logic: 'and',
            filters: [{ field: 'Status', operator: 'eq', value: 'Active' }],
        })}`;
        expect(testable.extractStructuredFiltersOnly(validFp)).not.toBeNull();

        const unknownNodeFp = `${ENTITY}|_|_|-1|0|_|_|cf:${JSON.stringify({
            logic: 'and',
            filters: [
                {
                    related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
                    quantifier: 'any',
                    where: { logic: 'and', filters: [] },
                },
            ],
        })}`;
        expect(testable.extractStructuredFiltersOnly(unknownNodeFp)).toBeNull();

        const objectValueFp = `${ENTITY}|_|_|-1|0|_|_|cf:${JSON.stringify({
            logic: 'and',
            filters: [{ field: 'CreatedAt', operator: 'gte', value: { relative: 'last', amount: 30, unit: 'days' } }],
        })}`;
        expect(testable.extractStructuredFiltersOnly(objectValueFp)).toBeNull();
    });

    it('invalidates the cache slot when applyEntityChangesToSlot throws during batched maintenance', async () => {
        const fp = `${ENTITY}|_|_|-1|0|_|_`;
        await manager.SetRunViewResult(fp, PARAMS, [{ ID: '1', Name: 'one' }], '');
        expect(await manager.GetRunViewResult(fp)).not.toBeNull();

        const testable = manager as unknown as TestableLocalCacheManager;
        vi.spyOn(testable, 'applyEntityChangesToSlot').mockRejectedValueOnce(new Error('synthetic maintenance throw'));

        await testable.applyEntityChanges(ENTITY, [
            { Type: 'save', Key: { KeyValuePairs: [{ FieldName: 'ID', Value: '1' }] } as BufferedEntityChange['Key'], Record: { ID: '1', Name: 'updated' } },
        ]);

        // Slot must be invalidated instead of left stale until TTL.
        expect(await manager.GetRunViewResult(fp)).toBeNull();
    });

    it('detects unicode-escaped runtime FilterState keys in ProviderBase cache eligibility (P14)', () => {
        const fn = (ProviderBase as unknown as { requiresRuntimeFilterCompilationForParams: (p: RunViewParams) => boolean })
            .requiresRuntimeFilterCompilationForParams;

        // Literal JSON unicode escape `\u0072elated` parses to `"related"` — backslash must force JSON.parse
        const escapedRelatedJson = '{"logic":"and","filters":[{"\\u0072elated":{"kind":"reverse","relatedEntity":"MJ: User Roles","joinField":"UserID"},"quantifier":"any","where":{"logic":"and","filters":[]}}]}';
        expect(
            fn({
                EntityName: 'MJ: Users',
                ViewEntity: { CustomWhereClause: false, SmartFilterEnabled: false, FilterState: escapedRelatedJson } as never,
            }),
        ).toBe(true);

        // Plain legacy FilterState with no backslash or runtime token skips parsing cleanly
        const plainLegacyJson = '{"logic":"and","filters":[{"field":"Name","operator":"eq","value":"Alice"}]}';
        expect(
            fn({
                EntityName: 'MJ: Users',
                ViewEntity: { CustomWhereClause: false, SmartFilterEnabled: false, FilterState: plainLegacyJson } as never,
            }),
        ).toBe(false);
    });

    it('keeps runtime-compiled filters out of local caching in ProviderBase.runViewCacheEligible', () => {
        const providerProto = ProviderBase.prototype as unknown as {
            runViewCacheEligible: (param: RunViewParams) => boolean;
        };
        const fakeProvider = Object.create(providerProto);
        Object.defineProperty(fakeProvider, 'TrustLocalCacheCompletely', { get: () => true, configurable: true });
        fakeProvider.isAlternateBaseViewCacheBypassed = () => false;
        fakeProvider.IsServerCacheAllowedForEntity = () => true;

        // Baseline: plain static filter is cache-eligible
        expect(
            fakeProvider.runViewCacheEligible({
                EntityName: 'MJ: Users',
                Filter: { logic: 'and', filters: [{ field: 'Name', operator: 'eq', value: 'Alice' }] },
            }),
        ).toBe(true);

        // Related-entity filter must bypass local cache
        expect(
            fakeProvider.runViewCacheEligible({
                EntityName: 'MJ: Users',
                Filter: {
                    logic: 'and',
                    filters: [
                        {
                            related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
                            quantifier: 'any',
                            where: { logic: 'and', filters: [] },
                        },
                    ],
                },
            }),
        ).toBe(false);

        // Rolling relative date filter must bypass local cache
        expect(
            fakeProvider.runViewCacheEligible({
                EntityName: 'MJ: Users',
                Filter: {
                    logic: 'and',
                    filters: [{ field: '__mj_CreatedAt', operator: 'gte', value: { relative: 'last', amount: 7, unit: 'days' } }],
                },
            }),
        ).toBe(false);

        // List membership filter must bypass local cache
        expect(
            fakeProvider.runViewCacheEligible({
                EntityName: 'MJ: Users',
                Filter: {
                    logic: 'and',
                    filters: [{ list: { listId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' }, quantifier: 'any' }],
                },
            }),
        ).toBe(false);

        // Saved view with runtime FilterState must bypass local cache
        expect(
            fakeProvider.runViewCacheEligible({
                EntityName: 'MJ: Users',
                ViewEntity: {
                    CustomWhereClause: false,
                    SmartFilterEnabled: false,
                    FilterState: JSON.stringify({
                        logic: 'and',
                        filters: [{ field: '__mj_CreatedAt', operator: 'gte', value: { relative: 'last', amount: 30, unit: 'days' } }],
                    }),
                } as never,
            }),
        ).toBe(false);
    });
});
