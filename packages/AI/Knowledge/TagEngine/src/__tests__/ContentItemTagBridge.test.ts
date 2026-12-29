import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContentItemTagBridge } from '../ContentItemTagBridge';
import { TagEngine } from '../TagEngine';

/** Helper creating an isolated mock IMetadataProvider that tracks MJ: Tagged Items rows. */
function makeMockProvider(options: {
    contentItems?: Array<{ ID: string; EntityRecordDocumentID: string | null }>;
    entityRecordDocuments?: Array<{ EntityID: string; RecordID: string }>;
    existingTaggedItems?: Array<{ ID: string; TagID: string; EntityID: string; RecordID: string; Weight: number }>;
} = {}) {
    const runViewCalls: Array<Record<string, unknown>> = [];
    const createdTaggedItems: Array<Record<string, unknown>> = [];
    const updatedTaggedItems: Array<Record<string, unknown>> = [];
    const deletedTaggedItemIDs: string[] = [];

    const existingRows = (options.existingTaggedItems ?? []).map((row) => {
        const state = { ...row };
        return {
            get ID() {
                return state.ID;
            },
            get TagID() {
                return state.TagID;
            },
            get EntityID() {
                return state.EntityID;
            },
            get RecordID() {
                return state.RecordID;
            },
            get Weight() {
                return state.Weight;
            },
            set Weight(v: number) {
                state.Weight = v;
            },
            Save: async () => {
                updatedTaggedItems.push({ ...state });
                return true;
            },
            Delete: async () => {
                deletedTaggedItemIDs.push(state.ID);
                return true;
            },
            LatestResult: null,
        };
    });

    const provider = {
        EntityByName: (name: string) => (name === 'MJ: Content Items' ? { ID: 'entity-content-items' } : undefined),
        RunView: async (params: Record<string, unknown>) => {
            runViewCalls.push(params);
            if (params.EntityName === 'MJ: Content Items') {
                return { Success: true, Results: options.contentItems ?? [] };
            }
            if (params.EntityName === 'MJ: Entity Record Documents') {
                return { Success: true, Results: options.entityRecordDocuments ?? [] };
            }
            if (params.EntityName === 'MJ: Tagged Items') {
                return { Success: true, Results: existingRows };
            }
            return { Success: true, Results: [] };
        },
        GetEntityObject: async () => {
            const row: Record<string, unknown> = {};
            const entity = {
                NewRecord: () => true,
                Save: async () => {
                    createdTaggedItems.push({ ...row });
                    return true;
                },
                LatestResult: null,
            };
            for (const field of ['TagID', 'EntityID', 'RecordID', 'Weight']) {
                Object.defineProperty(entity, field, {
                    get: () => row[field],
                    set: (v: unknown) => {
                        row[field] = v;
                    },
                    enumerable: true,
                });
            }
            return entity;
        },
    };

    return { provider, runViewCalls, createdTaggedItems, updatedTaggedItems, deletedTaggedItemIDs };
}

/** The tagged-item half of the bridge, shared by the autotagger and the content pipeline's Tag stage. */
describe('ContentItemTagBridge — Entity Record Documents lookup & provider isolation', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    // On the server a cached RunView widens Fields to every column (DocumentText, VectorJSON) so its
    // slot can serve any field set. A lookup by ERD ID is single-use, so it bypasses the cache.
    it('reads EntityID and RecordID by ERD ID, bypassing the RunView cache, and creates TaggedItem on its own provider', async () => {
        const { provider, runViewCalls, createdTaggedItems } = makeMockProvider({
            contentItems: [{ ID: 'ci-1', EntityRecordDocumentID: 'erd-1' }],
            entityRecordDocuments: [{ EntityID: 'ent-1', RecordID: 'rec-1' }],
        });
        const globalCreateSpy = vi.spyOn(TagEngine.prototype, 'CreateTaggedItem');
        const contentItemTag = { ItemID: 'ci-1', Tag: 'Technology', TagID: 'tag-1', Weight: 0.9 };
        const user = { ID: 'user-1' };

        const bridge = new ContentItemTagBridge(provider as never);
        await bridge.Bridge(contentItemTag as never, null, user as never);

        const erdCall = runViewCalls.find((c) => c.EntityName === 'MJ: Entity Record Documents');
        expect(erdCall).toMatchObject({
            ExtraFilter: "ID='erd-1'",
            Fields: ['EntityID', 'RecordID'],
            MaxRows: 1,
            BypassCache: true,
        });
        expect(globalCreateSpy).not.toHaveBeenCalled();
        expect(createdTaggedItems).toEqual([{ TagID: 'tag-1', EntityID: 'ent-1', RecordID: 'rec-1', Weight: 0.9 }]);
    });

    it('links directly when contentItemTag.TagID is already resolved without calling TagEngine.Config or ResolveTag', async () => {
        const { provider, createdTaggedItems } = makeMockProvider({
            contentItems: [{ ID: 'ci-2', EntityRecordDocumentID: null }],
        });
        const configSpy = vi.spyOn(TagEngine.Instance, 'Config').mockResolvedValue(undefined);
        const resolveSpy = vi.spyOn(TagEngine.Instance, 'ResolveTag').mockResolvedValue(null);
        const saveSpy = vi.fn().mockResolvedValue(true);
        const contentItemTag = { ItemID: 'ci-2', Tag: 'Cloud Databases', TagID: 'governed-tag-id', Weight: 0.89, Save: saveSpy };
        const user = { ID: 'user-1' };

        const bridge = new ContentItemTagBridge(provider as never);
        await bridge.Bridge(contentItemTag as never, 'Media Root', user as never);

        expect(configSpy).not.toHaveBeenCalled();
        expect(resolveSpy).not.toHaveBeenCalled();
        expect(saveSpy).not.toHaveBeenCalled();
        expect(createdTaggedItems).toEqual([
            { TagID: 'governed-tag-id', EntityID: 'entity-content-items', RecordID: 'ci-2', Weight: 0.89 },
        ]);
    });

    it('normalizes null or non-finite Weight to 1 and updates existing MJ: Tagged Items rows in place', async () => {
        const { provider, createdTaggedItems, updatedTaggedItems } = makeMockProvider({
            contentItems: [{ ID: 'ci-2', EntityRecordDocumentID: null }],
            existingTaggedItems: [
                { ID: 'ti-1', TagID: 'governed-tag-id', EntityID: 'entity-content-items', RecordID: 'ci-2', Weight: 0.5 },
            ],
        });
        const bridge = new ContentItemTagBridge(provider as never);
        await bridge.Bridge(
            { ItemID: 'ci-2', Tag: 'Cloud Databases', TagID: 'governed-tag-id', Weight: null } as never,
            null,
            { ID: 'user-1' } as never,
        );

        expect(createdTaggedItems).toHaveLength(0);
        expect(updatedTaggedItems).toEqual([
            { ID: 'ti-1', TagID: 'governed-tag-id', EntityID: 'entity-content-items', RecordID: 'ci-2', Weight: 1 },
        ]);
    });

    it('unlinks orphaned MJ: Tagged Items rows case-insensitively by UUID', async () => {
        const { provider, deletedTaggedItemIDs } = makeMockProvider({
            contentItems: [{ ID: 'ci-2', EntityRecordDocumentID: null }],
            existingTaggedItems: [
                { ID: 'ti-keep', TagID: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA', EntityID: 'entity-content-items', RecordID: 'ci-2', Weight: 0.9 },
                { ID: 'ti-drop', TagID: 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB', EntityID: 'entity-content-items', RecordID: 'ci-2', Weight: 0.8 },
            ],
        });

        const bridge = new ContentItemTagBridge(provider as never);
        await bridge.Unlink('ci-2', ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'], { ID: 'user-1' } as never);

        expect(deletedTaggedItemIDs).toEqual(['ti-drop']);
    });

    it('resolves free-text tags through TagEngine.ResolveTag when contentItemTag.TagID is not set', async () => {
        const { provider, createdTaggedItems } = makeMockProvider({
            contentItems: [{ ID: 'ci-3', EntityRecordDocumentID: null }],
        });
        vi.spyOn(TagEngine.Instance, 'Config').mockResolvedValue(undefined);
        const resolveSpy = vi
            .spyOn(TagEngine.Instance, 'ResolveTag')
            .mockResolvedValue({ ID: 'resolved-tag-id' } as never);
        const saveSpy = vi.fn().mockResolvedValue(true);
        const contentItemTag: Record<string, unknown> = {
            ItemID: 'ci-3',
            Tag: 'Free Text Tag',
            TagID: null,
            Weight: 0.75,
            Save: saveSpy,
        };
        const user = { ID: 'user-1' };

        const bridge = new ContentItemTagBridge(provider as never);
        await bridge.Bridge(contentItemTag as never, null, user as never);

        expect(resolveSpy).toHaveBeenCalledTimes(1);
        expect(contentItemTag.TagID).toBe('resolved-tag-id');
        expect(saveSpy).toHaveBeenCalledTimes(1);
        expect(createdTaggedItems).toEqual([
            { TagID: 'resolved-tag-id', EntityID: 'entity-content-items', RecordID: 'ci-3', Weight: 0.75 },
        ]);
    });
});
