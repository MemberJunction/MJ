import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CompositeKey } from '@memberjunction/core';
import { ContentVectorInfrastructure } from '@memberjunction/content-autotagging';
import { KnowledgeHubMetadataEngine } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import {
    BasePipelineStage,
    ConfidenceScale,
    Outcome,
    type StageOutcome,
    WorkingRecord,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import { type IPIIDecisionModel, AnchorVerbatimSpans } from '@memberjunction/pii-protection';
import {
    EncryptedPIIVaultStorage,
    type IPIIVaultCipher,
    MJPIIProtectionEngine,
    RedactionModeResolver,
    type RedactionModeRow,
} from '@memberjunction/pii-protection-mj';
import { RecordProcessExecutor } from '@memberjunction/record-set-processor';
import {
    CONTENT_PIPELINE_DELETE_CHUNKS_PROCESS_ID,
    CONTENT_PIPELINE_DELETE_PROCESS_ID,
    CONTENT_PIPELINE_EMBED_PROCESS_ID,
    CONTENT_PIPELINE_EXTRACT_PROCESS_ID,
    CONTENT_PIPELINE_SEGMENT_PROCESS_ID,
    CONTENT_PIPELINE_TAG_PROCESS_ID,
    ContentUploadIngestor,
    IsUploadItemURL,
    UploadItemURL,
} from '../ContentUploadIngestor.js';
import { ContentPipelineDeleteMarker } from '../ContentPipelineDeleteMarker.js';
import { ContentPipelineStartup } from '../ContentPipelineStartup.js';
import { ContentSourceConfigurationResolver } from '../ContentSourceConfigurationResolver.js';
import { PipelineProcessor } from '../PipelineProcessor.js';
import { WorkingRecordCommitter } from '../WorkingRecordCommitter.js';
import { WorkingRecordHydrator } from '../WorkingRecordHydrator.js';
import '../stages/index.js';

interface SavedContentItem {
    ID: string;
    ContentSourceID: string;
    ContentTypeID: string;
    ContentSourceTypeID: string;
    ContentFileTypeID: string;
    FileID: string | null;
    URL: string;
    Name: string;
    Description: string | null;
    FieldConfidence?: string | null;
    EntityRecordDocumentID: string | null;
    ParentID?: string | null;
    RootParentID?: string | null;
    ExtractionStatus: string;
    TaggingStatus: string;
    SegmentationStatus: string;
    EmbeddingStatus: string;
    DeleteStatus: string | null;
    Text?: string | null;
    Checksum?: string | null;
}

interface SavedERD {
    ID: string;
    EntityID: string;
    RecordID: string;
    EntityDocumentID: string;
    VectorIndexID: string;
    EntityRecordUpdatedAt: Date | null;
}

interface SavedChunk {
    ID: string;
    ContentItemID: string;
    EmbeddingStatus?: string | null;
    DeleteStatus: string | null;
}

interface CapturedRunViewParams {
    EntityName: string;
    ExtraFilter?: string;
    IgnoreMaxRows?: boolean;
}

function createFakeEnvironment() {
    const items: SavedContentItem[] = [];
    const erds: SavedERD[] = [];
    const chunks: SavedChunk[] = [];
    const runViewCalls: CapturedRunViewParams[] = [];
    let itemSeq = 0;
    let erdSeq = 0;

    vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentSourceByID').mockImplementation((id: string) => {
        if (id === 'SRC-UPLOAD-1') {
            return {
                ID: 'SRC-UPLOAD-1',
                ContentTypeID: 'CT-DOC',
                ContentSourceTypeID: 'CST-UPLOAD',
                ContentFileTypeID: 'CFT-PDF',
                EntityDocumentID: 'ED-SPACE-ITEM',
                VectorIndexID: 'VIDX-SOURCE',
            } as never;
        }
        if (id === 'SRC-RSS-1') {
            return {
                ID: 'SRC-RSS-1',
                ContentTypeID: 'CT-DOC',
                ContentSourceTypeID: 'CST-RSS',
                ContentFileTypeID: 'CFT-HTML',
                EntityDocumentID: null,
                VectorIndexID: null,
            } as never;
        }
        if (id === 'SRC-OTHER-ENTITY') {
            return {
                ID: 'SRC-OTHER-ENTITY',
                ContentTypeID: 'CT-DOC',
                ContentSourceTypeID: 'CST-UPLOAD',
                ContentFileTypeID: 'CFT-PDF',
                EntityDocumentID: 'ED-OTHER',
                VectorIndexID: 'VIDX-SOURCE',
            } as never;
        }
        return undefined;
    });
    vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentSourceTypeByID').mockImplementation((id: string) => {
        if (id === 'CST-UPLOAD') {
            return { ID: 'CST-UPLOAD', Name: 'Upload', DriverClass: 'AutotagUpload' } as never;
        }
        if (id === 'CST-RSS') {
            return { ID: 'CST-RSS', Name: 'RSS Feed', DriverClass: 'AutotagRSSFeed' } as never;
        }
        return undefined;
    });
    vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentTypeByID').mockImplementation((id: string) => {
        if (id === 'CT-DOC') {
            return { ID: 'CT-DOC', Name: 'Document', RedactionModeID: null } as never;
        }
        return undefined;
    });
    vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetEntityDocumentByID').mockImplementation((id: string) => {
        if (id === 'ED-SPACE-ITEM') {
            return { ID: 'ED-SPACE-ITEM', EntityID: 'ENT-SPACE-ITEMS' } as never;
        }
        if (id === 'ED-OTHER') {
            return { ID: 'ED-OTHER', EntityID: 'ENT-OTHER' } as never;
        }
        return undefined;
    });
    vi.spyOn(ContentVectorInfrastructure.prototype, 'ResolveVectorIndexID').mockResolvedValue('VIDX-RESOLVED');

    const parseFilter = (extraFilter: string | undefined): Record<string, string | null> => {
        const out: Record<string, string | null> = {};
        if (!extraFilter) {
            return out;
        }
        for (const match of extraFilter.matchAll(/\[?(\w+)\]?\s*=\s*'([^']*)'/g)) {
            out[match[1]] = match[2];
        }
        for (const match of extraFilter.matchAll(/\[?(\w+)\]?\s+IS\s+NULL/gi)) {
            out[match[1]] = null;
        }
        return out;
    };

    const extractQuotedValuesForColumn = (extraFilter: string | undefined, column: string): string[] => {
        if (!extraFilter) {
            return [];
        }
        const values: string[] = [];
        const inMatch = extraFilter.match(new RegExp(`(?<![A-Za-z0-9_])\\[?${column}\\]?\\s+IN\\s*\\(([^)]*)\\)`, 'i'));
        if (inMatch) {
            for (const m of inMatch[1].matchAll(/'([^']*)'/g)) {
                values.push(m[1]);
            }
        }
        for (const eqMatch of extraFilter.matchAll(new RegExp(`(?<![A-Za-z0-9_])\\[?${column}\\]?\\s*=\\s*'([^']*)'`, 'gi'))) {
            values.push(eqMatch[1]);
        }
        return values;
    };

    const runView = vi.fn(async (params: CapturedRunViewParams) => {
        runViewCalls.push(params);
        const filter = parseFilter(params.ExtraFilter);
        const extra = params.ExtraFilter ?? '';

        if (params.EntityName === 'MJ: Content Items') {
            const rootOrParentValues = [
                ...extractQuotedValuesForColumn(extra, 'RootParentID'),
                ...extractQuotedValuesForColumn(extra, 'ParentID'),
            ];
            const idValues = extractQuotedValuesForColumn(extra, 'ID');
            const isTreeQuery = extra.includes('RootParentID') || extra.includes('ParentID');

            const matched = items.filter((item) => {
                if (isTreeQuery) {
                    const matchesId = idValues.includes(item.ID);
                    const matchesRoot = Boolean(item.RootParentID && rootOrParentValues.includes(item.RootParentID));
                    const matchesParent = Boolean(item.ParentID && rootOrParentValues.includes(item.ParentID));
                    if (!matchesId && !matchesRoot && !matchesParent) {
                        return false;
                    }
                } else if (idValues.length > 0 && !idValues.includes(item.ID)) {
                    return false;
                }
                if (filter.ContentSourceID !== undefined && item.ContentSourceID !== filter.ContentSourceID) {
                    return false;
                }
                if (filter.URL !== undefined && item.URL !== filter.URL) {
                    return false;
                }
                if (filter.FileID !== undefined && item.FileID !== filter.FileID) {
                    return false;
                }
                if (extra.includes("DeleteStatus <> 'Deleted'")) {
                    if (item.DeleteStatus === 'Deleted') {
                        return false;
                    }
                } else if (filter.DeleteStatus === 'Pending') {
                    if (item.DeleteStatus !== 'Pending') {
                        return false;
                    }
                } else if (filter.DeleteStatus === null) {
                    if (item.DeleteStatus !== null) {
                        return false;
                    }
                }
                return true;
            });
            return { Success: true, Results: matched };
        }
        if (params.EntityName === 'MJ: Entity Record Documents') {
            const recordIDCandidates = extractQuotedValuesForColumn(extra, 'RecordID');
            const matched = erds.filter(
                (e) =>
                    e.EntityID === filter.EntityID &&
                    e.EntityDocumentID === filter.EntityDocumentID &&
                    recordIDCandidates.includes(e.RecordID),
            );
            return { Success: true, Results: matched };
        }
        if (params.EntityName === 'MJ: Content Item Chunks') {
            const itemIDCandidates = extractQuotedValuesForColumn(extra, 'ContentItemID');
            const wantsNotDeleted = extra.includes("DeleteStatus <> 'Deleted'");
            const wantsPending = !wantsNotDeleted && filter.DeleteStatus === 'Pending';
            const wantsNull = !wantsNotDeleted && filter.DeleteStatus === null;
            const matched = chunks.filter((c) => {
                if (itemIDCandidates.length > 0 && !itemIDCandidates.includes(c.ContentItemID)) {
                    return false;
                }
                if (wantsNotDeleted && c.DeleteStatus === 'Deleted') {
                    return false;
                }
                if (wantsPending && c.DeleteStatus !== 'Pending') {
                    return false;
                }
                if (wantsNull && c.DeleteStatus !== null) {
                    return false;
                }
                return true;
            });
            return { Success: true, Results: matched };
        }
        return { Success: true, Results: [] };
    });

    const provider = {
        EntityByName: (name: string) => {
            if (name === 'MJ: Collaboration Space Items') {
                return {
                    ID: 'ENT-SPACE-ITEMS',
                    Name: name,
                    PrimaryKeys: [{ Name: 'ID', NeedsQuotes: true }],
                    FirstPrimaryKey: { Name: 'ID', NeedsQuotes: true },
                };
            }
            return undefined;
        },
        RunView: runView,
        RunViews: vi.fn(async (views: CapturedRunViewParams[]) => {
            return Promise.all(views.map((v) => runView(v)));
        }),
        GetEntityObject: vi.fn(async (entityName: string) => {
            if (entityName === 'MJ: Content Items') {
                let record: SavedContentItem = {
                    ID: '',
                    ContentSourceID: '',
                    ContentTypeID: '',
                    ContentSourceTypeID: '',
                    ContentFileTypeID: '',
                    FileID: null,
                    URL: '',
                    Name: '',
                    Description: null,
                    FieldConfidence: null,
                    EntityRecordDocumentID: null,
                    ExtractionStatus: '',
                    TaggingStatus: '',
                    SegmentationStatus: '',
                    EmbeddingStatus: '',
                    DeleteStatus: null,
                };
                const fields = [
                    'ID',
                    'ContentSourceID',
                    'ContentTypeID',
                    'ContentSourceTypeID',
                    'ContentFileTypeID',
                    'FileID',
                    'URL',
                    'Name',
                    'Description',
                    'FieldConfidence',
                    'EntityRecordDocumentID',
                    'ExtractionStatus',
                    'TaggingStatus',
                    'SegmentationStatus',
                    'EmbeddingStatus',
                    'DeleteStatus',
                ].map((name) => ({ Name: name }));
                return {
                    Fields: fields,
                    get ID() {
                        return record.ID;
                    },
                    get ContentSourceID() {
                        return record.ContentSourceID;
                    },
                    set ContentSourceID(v: string) {
                        record.ContentSourceID = v;
                    },
                    get ContentTypeID() {
                        return record.ContentTypeID;
                    },
                    set ContentTypeID(v: string) {
                        record.ContentTypeID = v;
                    },
                    get ContentSourceTypeID() {
                        return record.ContentSourceTypeID;
                    },
                    set ContentSourceTypeID(v: string) {
                        record.ContentSourceTypeID = v;
                    },
                    get ContentFileTypeID() {
                        return record.ContentFileTypeID;
                    },
                    set ContentFileTypeID(v: string) {
                        record.ContentFileTypeID = v;
                    },
                    get FileID() {
                        return record.FileID;
                    },
                    set FileID(v: string | null) {
                        record.FileID = v;
                    },
                    get URL() {
                        return record.URL;
                    },
                    set URL(v: string) {
                        record.URL = v;
                    },
                    get Name() {
                        return record.Name;
                    },
                    set Name(v: string) {
                        record.Name = v;
                    },
                    get Description() {
                        return record.Description;
                    },
                    set Description(v: string | null) {
                        record.Description = v;
                    },
                    get FieldConfidence() {
                        return record.FieldConfidence ?? null;
                    },
                    set FieldConfidence(v: string | null) {
                        record.FieldConfidence = v;
                    },
                    get EntityRecordDocumentID() {
                        return record.EntityRecordDocumentID;
                    },
                    set EntityRecordDocumentID(v: string | null) {
                        record.EntityRecordDocumentID = v;
                    },
                    get ExtractionStatus() {
                        return record.ExtractionStatus;
                    },
                    set ExtractionStatus(v: string) {
                        record.ExtractionStatus = v;
                    },
                    get TaggingStatus() {
                        return record.TaggingStatus;
                    },
                    set TaggingStatus(v: string) {
                        record.TaggingStatus = v;
                    },
                    get SegmentationStatus() {
                        return record.SegmentationStatus;
                    },
                    set SegmentationStatus(v: string) {
                        record.SegmentationStatus = v;
                    },
                    get EmbeddingStatus() {
                        return record.EmbeddingStatus;
                    },
                    set EmbeddingStatus(v: string) {
                        record.EmbeddingStatus = v;
                    },
                    get DeleteStatus() {
                        return record.DeleteStatus;
                    },
                    set DeleteStatus(v: string | null) {
                        record.DeleteStatus = v;
                    },
                    get Text() {
                        return record.Text ?? null;
                    },
                    set Text(v: string | null) {
                        record.Text = v;
                    },
                    get Checksum() {
                        return record.Checksum ?? null;
                    },
                    set Checksum(v: string | null) {
                        record.Checksum = v;
                    },
                    NewRecord: () => {
                        itemSeq += 1;
                        record.ID = `ITEM-UPLOAD-${itemSeq}`;
                    },
                    InnerLoad: async (ck: { KeyValuePairs: { Value: string }[] }) => {
                        const found = items.find((i) => i.ID === ck.KeyValuePairs[0].Value);
                        if (!found) {
                            return false;
                        }
                        record = found;
                        return true;
                    },
                    Set: (field: keyof SavedContentItem, value: never) => {
                        record[field] = value;
                    },
                    Save: async () => {
                        if (!items.some((i) => i.ID === record.ID)) {
                            items.push(record);
                        }
                        return true;
                    },
                };
            }
            if (entityName === 'MJ: Entity Record Documents') {
                const erd: SavedERD = {
                    ID: '',
                    EntityID: '',
                    RecordID: '',
                    EntityDocumentID: '',
                    VectorIndexID: '',
                    EntityRecordUpdatedAt: null,
                };
                return {
                    get ID() {
                        return erd.ID;
                    },
                    set EntityID(v: string) {
                        erd.EntityID = v;
                    },
                    set RecordID(v: string) {
                        erd.RecordID = v;
                    },
                    set EntityDocumentID(v: string) {
                        erd.EntityDocumentID = v;
                    },
                    set VectorIndexID(v: string) {
                        erd.VectorIndexID = v;
                    },
                    set EntityRecordUpdatedAt(v: Date | null) {
                        erd.EntityRecordUpdatedAt = v;
                    },
                    NewRecord: () => {
                        erdSeq += 1;
                        erd.ID = `ERD-UPLOAD-${erdSeq}`;
                    },
                    Save: async () => {
                        erds.push(erd);
                        return true;
                    },
                };
            }
            if (entityName === 'MJ: Content Item Chunks') {
                let targetChunk: SavedChunk | undefined;
                return {
                    InnerLoad: async (ck: { KeyValuePairs: { Value: string }[] }) => {
                        targetChunk = chunks.find((c) => c.ID === ck.KeyValuePairs[0].Value);
                        return Boolean(targetChunk);
                    },
                    get EmbeddingStatus() {
                        return targetChunk?.EmbeddingStatus ?? null;
                    },
                    set EmbeddingStatus(v: string | null) {
                        if (targetChunk) {
                            targetChunk.EmbeddingStatus = v;
                        }
                    },
                    get DeleteStatus() {
                        return targetChunk?.DeleteStatus ?? null;
                    },
                    set DeleteStatus(v: string | null) {
                        if (targetChunk) {
                            targetChunk.DeleteStatus = v;
                        }
                    },
                    Save: async () => true,
                };
            }
            throw new Error(`Unexpected entity requested in test: ${entityName}`);
        }),
    };

    return { items, erds, chunks, runViewCalls, runView, provider: provider as never, contextUser: { ID: 'USER-1' } as never };
}

beforeEach(async () => {
    vi.restoreAllMocks();
    await ContentPipelineStartup.Instance.HandleStartup();
});

describe('ContentUploadIngestor', () => {
    it('creates a Pending Content Item with FileID, UploadItemURL, CallerTitle FieldConfidence, and no EntityRecordDocument when Origin is omitted', async () => {
        const { items, erds, provider, contextUser } = createFakeEnvironment();

        const result = await ContentUploadIngestor.Ingest({
            ContentSourceID: 'SRC-UPLOAD-1',
            FileID: 'FILE-100',
            Name: 'quarterly-report.pdf',
            Description: 'Q3 financial summary',
            ContextUser: contextUser,
            Provider: provider,
        });

        expect(result).toEqual({
            ContentItemID: 'ITEM-UPLOAD-1',
            Created: true,
            EntityRecordDocumentID: null,
        });
        expect(erds).toHaveLength(0);
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({
            ID: 'ITEM-UPLOAD-1',
            ContentSourceID: 'SRC-UPLOAD-1',
            ContentTypeID: 'CT-DOC',
            ContentSourceTypeID: 'CST-UPLOAD',
            ContentFileTypeID: 'CFT-PDF',
            FileID: 'FILE-100',
            URL: UploadItemURL('FILE-100'),
            Name: 'quarterly-report.pdf',
            Description: 'Q3 financial summary',
            FieldConfidence: JSON.stringify({
                Title: { Score: ConfidenceScale.CallerTitle, SetBy: 'Upload' },
            }),
            EntityRecordDocumentID: null,
            ExtractionStatus: 'Pending',
            TaggingStatus: 'Pending',
            SegmentationStatus: 'Pending',
            EmbeddingStatus: 'Pending',
        });
        expect(IsUploadItemURL(items[0].URL)).toBe(true);
    });

    it('preserves the caller-provided Name when Extract proposes an embedded title (M2)', async () => {
        const { items, provider, contextUser } = createFakeEnvironment();

        const created = await ContentUploadIngestor.Ingest({
            ContentSourceID: 'SRC-UPLOAD-1',
            FileID: 'FILE-150',
            Name: 'caller-chosen-name.pdf',
            ContextUser: contextUser,
            Provider: provider,
        });

        const hydrator = new WorkingRecordHydrator(provider, contextUser);
        const working = await hydrator.Hydrate('Content Item', created.ContentItemID);
        expect(working.Get('Title')).toBe('caller-chosen-name.pdf');
        expect(working.GetConfidence('Title')).toBe(ConfidenceScale.CallerTitle);

        // Neither an extractor's embedded title (6) nor a discovery title override (8) can replace CallerTitle (10).
        expect(working.Propose('Title', 'Embedded PDF Metadata Title', ConfidenceScale.ExtractorTitle, 'Extract.pdf')).toBe(false);
        expect(working.Propose('Title', 'Discovered Title Override', 8, 'Discover.Web')).toBe(false);
        expect(working.Get('Title')).toBe('caller-chosen-name.pdf');

        const committer = new WorkingRecordCommitter(provider, contextUser);
        await committer.Commit(working, 'ExtractionStatus', 'Complete');
        expect(items[0].Name).toBe('caller-chosen-name.pdf');
    });

    it('writes Entity Record Documents RecordID using CompositeKey.ToCompactURLSegment(), finds existing rows in either compact or KeyValuePair form, and refuses a mismatched EntityDocument entity', async () => {
        const { items, erds, provider, contextUser } = createFakeEnvironment();

        const first = await ContentUploadIngestor.Ingest({
            ContentSourceID: 'SRC-UPLOAD-1',
            FileID: 'FILE-201',
            Name: 'agenda.pdf',
            Origin: {
                EntityName: 'MJ: Collaboration Space Items',
                RecordID: 'SPACE-ITEM-42',
            },
            ContextUser: contextUser,
            Provider: provider,
        });

        expect(first).toEqual({
            ContentItemID: 'ITEM-UPLOAD-1',
            Created: true,
            EntityRecordDocumentID: 'ERD-UPLOAD-1',
        });
        expect(erds).toHaveLength(1);
        // CompositeKey.ToCompactURLSegment() writes the bare value for a single-PK entity, matching AutotagEntity.
        expect(erds[0]).toMatchObject({
            ID: 'ERD-UPLOAD-1',
            EntityID: 'ENT-SPACE-ITEMS',
            RecordID: 'SPACE-ITEM-42',
            EntityDocumentID: 'ED-SPACE-ITEM',
            VectorIndexID: 'VIDX-RESOLVED',
        });
        expect(items[0].EntityRecordDocumentID).toBe('ERD-UPLOAD-1');

        // A second upload linked to the same origin record (even if passed as 'ID|SPACE-ITEM-42') reuses the same ERD.
        const second = await ContentUploadIngestor.Ingest({
            ContentSourceID: 'SRC-UPLOAD-1',
            FileID: 'FILE-202',
            Name: 'minutes.pdf',
            Origin: {
                EntityName: 'MJ: Collaboration Space Items',
                RecordID: 'ID|SPACE-ITEM-42',
            },
            ContextUser: contextUser,
            Provider: provider,
        });
        expect(second.EntityRecordDocumentID).toBe('ERD-UPLOAD-1');
        expect(erds).toHaveLength(1);

        // Pre-existing ERD saved in legacy 'ID|<id>' form is also found without creating a duplicate.
        erds.push({
            ID: 'ERD-LEGACY-77',
            EntityID: 'ENT-SPACE-ITEMS',
            RecordID: 'ID|SPACE-ITEM-77',
            EntityDocumentID: 'ED-SPACE-ITEM',
            VectorIndexID: 'VIDX-RESOLVED',
            EntityRecordUpdatedAt: new Date(),
        });
        const third = await ContentUploadIngestor.Ingest({
            ContentSourceID: 'SRC-UPLOAD-1',
            FileID: 'FILE-203',
            Name: 'notes.pdf',
            Origin: {
                EntityName: 'MJ: Collaboration Space Items',
                RecordID: 'SPACE-ITEM-77',
            },
            ContextUser: contextUser,
            Provider: provider,
        });
        expect(third.EntityRecordDocumentID).toBe('ERD-LEGACY-77');
        expect(erds).toHaveLength(2);

        // Refuses a ContentSource whose EntityDocumentID belongs to a different entity than Origin.
        await expect(
            ContentUploadIngestor.Ingest({
                ContentSourceID: 'SRC-OTHER-ENTITY',
                FileID: 'FILE-204',
                Name: 'wrong-source.pdf',
                Origin: {
                    EntityName: 'MJ: Collaboration Space Items',
                    RecordID: 'SPACE-ITEM-42',
                },
                ContextUser: contextUser,
                Provider: provider,
            }),
        ).rejects.toThrow(/EntityDocumentID 'ED-OTHER'.*does not match Origin entity 'MJ: Collaboration Space Items'/);
    });

    it('throws a clear configuration error when ResolveVectorIndexID returns null while creating an EntityRecordDocument (M3)', async () => {
        const { provider, contextUser } = createFakeEnvironment();
        vi.spyOn(ContentVectorInfrastructure.prototype, 'ResolveVectorIndexID').mockResolvedValue(null);

        await expect(
            ContentUploadIngestor.Ingest({
                ContentSourceID: 'SRC-UPLOAD-1',
                FileID: 'FILE-220',
                Name: 'needs-vector-index.pdf',
                Origin: {
                    EntityName: 'MJ: Collaboration Space Items',
                    RecordID: 'SPACE-ITEM-220',
                },
                ContextUser: contextUser,
                Provider: provider,
            }),
        ).rejects.toThrow(
            /Configure VectorIndexID on the Content Source or its Content Type, or set ContentPipeline\.DefaultVectorIndexID/,
        );
    });

    it('refuses to link an Origin when the source Entity Document cannot be loaded (fails closed)', async () => {
        const { provider, contextUser } = createFakeEnvironment();
        vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetEntityDocumentByID').mockReturnValue(undefined);
        const fake = provider as unknown as { GetEntityObject: (name: string) => Promise<unknown> };
        const original = fake.GetEntityObject;
        fake.GetEntityObject = async (name: string) =>
            name === 'MJ: Entity Documents' ? { InnerLoad: async () => false } : original(name);

        await expect(
            ContentUploadIngestor.Ingest({
                ContentSourceID: 'SRC-UPLOAD-1',
                FileID: 'FILE-221',
                Name: 'unknown-entity-document.pdf',
                Origin: { EntityName: 'MJ: Collaboration Space Items', RecordID: 'SPACE-ITEM-221' },
                ContextUser: contextUser,
                Provider: provider,
            }),
        ).rejects.toThrow(/EntityDocumentID 'ED-SPACE-ITEM', which could not be loaded/);
    });

    it('throws instead of guessing stage statuses when the RunNow tree lookup fails, and runs no stage', async () => {
        const { runView, provider, contextUser } = createFakeEnvironment();
        const realRunView = runView.getMockImplementation()!;
        runView.mockImplementation(async (params: CapturedRunViewParams) =>
            String(params.ExtraFilter ?? '').includes('RootParentID')
                ? ({ Success: false, Results: [], ErrorMessage: 'db down' } as never)
                : realRunView(params),
        );
        const runByID = vi.spyOn(RecordProcessExecutor.prototype, 'RunByID');

        await expect(
            ContentUploadIngestor.Ingest({
                ContentSourceID: 'SRC-UPLOAD-1',
                FileID: 'FILE-222',
                Name: 'tree-lookup-fails.pdf',
                RunNow: true,
                ContextUser: contextUser,
                Provider: provider,
            }),
        ).rejects.toThrow(/Could not read the Content Item tree .*db down/);
        expect(runByID).not.toHaveBeenCalled();
    });

    it('throws instead of skipping Embed when the RunNow chunk lookup fails on a retry, and runs no stage', async () => {
        const { runView, provider, contextUser } = createFakeEnvironment();
        await ContentUploadIngestor.Ingest({
            ContentSourceID: 'SRC-UPLOAD-1',
            FileID: 'FILE-223',
            Name: 'chunk-lookup-fails.pdf',
            ContextUser: contextUser,
            Provider: provider,
        });
        const realRunView = runView.getMockImplementation()!;
        runView.mockImplementation(async (params: CapturedRunViewParams) =>
            params.EntityName === 'MJ: Content Item Chunks'
                ? ({ Success: false, Results: [], ErrorMessage: 'db down' } as never)
                : realRunView(params),
        );
        const runByID = vi.spyOn(RecordProcessExecutor.prototype, 'RunByID');

        await expect(
            ContentUploadIngestor.Ingest({
                ContentSourceID: 'SRC-UPLOAD-1',
                FileID: 'FILE-223',
                Name: 'chunk-lookup-fails.pdf',
                RunNow: true,
                ContextUser: contextUser,
                Provider: provider,
            }),
        ).rejects.toThrow(/Could not read the chunks of Content Item\(s\) .*db down/);
        expect(runByID).not.toHaveBeenCalled();
    });

    it('refuses a ContentSourceID whose driver is not push-only with a clear error', async () => {
        const { provider, contextUser } = createFakeEnvironment();

        await expect(
            ContentUploadIngestor.Ingest({
                ContentSourceID: 'SRC-RSS-1',
                FileID: 'FILE-250',
                Name: 'not-an-upload-source.pdf',
                ContextUser: contextUser,
                Provider: provider,
            }),
        ).rejects.toThrow(/Content Source 'SRC-RSS-1' uses driver 'AutotagRSSFeed', which is not push-only/);
    });

    it('re-links EntityRecordDocumentID when Origin differs on an existing item, and honors RunNow for incomplete stages so a failed item can be retried', async () => {
        const { items, provider, contextUser } = createFakeEnvironment();

        const first = await ContentUploadIngestor.Ingest({
            ContentSourceID: 'SRC-UPLOAD-1',
            FileID: 'FILE-300',
            Name: 'spec.docx',
            ContextUser: contextUser,
            Provider: provider,
        });
        expect(first.Created).toBe(true);
        expect(first.EntityRecordDocumentID).toBeNull();

        // Simulate a prior run where Extract succeeded, Segment failed, and Tagging is still Pending.
        items[0].ExtractionStatus = 'Complete';
        items[0].SegmentationStatus = 'Failed';
        items[0].TaggingStatus = 'Pending';

        const processCalls: { processID: string; recordIDs: string[] }[] = [];
        vi.spyOn(RecordProcessExecutor.prototype, 'RunByID').mockImplementation(async (processID, options) => {
            const scope = options.Scope as { Kind: string; RecordIDs: string[] };
            processCalls.push({ processID, recordIDs: scope.RecordIDs });
            return {
                Status: 'Completed',
                Processed: scope.RecordIDs.length,
                Success: scope.RecordIDs.length,
                Error: 0,
                Skipped: 0,
                ProcessRunID: 'RUN-RETRY',
            } as never;
        });

        const retried = await ContentUploadIngestor.Ingest({
            ContentSourceID: 'SRC-UPLOAD-1',
            FileID: 'FILE-300',
            Name: 'spec.docx',
            Origin: { EntityName: 'MJ: Collaboration Space Items', RecordID: 'SPACE-ITEM-99' },
            RunNow: true,
            ContextUser: contextUser,
            Provider: provider,
        });

        expect(retried).toEqual({
            ContentItemID: first.ContentItemID,
            Created: false,
            EntityRecordDocumentID: 'ERD-UPLOAD-1',
        });
        expect(items).toHaveLength(1);
        expect(items[0].EntityRecordDocumentID).toBe('ERD-UPLOAD-1');
        // Extract was already Complete, so RunNow only runs Segment (reset from Failed to Pending) and Tag.
        expect(processCalls).toEqual([
            { processID: CONTENT_PIPELINE_SEGMENT_PROCESS_ID, recordIDs: ['ITEM-UPLOAD-1'] },
            { processID: CONTENT_PIPELINE_TAG_PROCESS_ID, recordIDs: ['ITEM-UPLOAD-1'] },
        ]);
    });

    it('releases FileID on Remove(RunNow: false), matches by URL locator on re-Ingest, revives the same row with FileID and Pending stages, and re-segments after Delete Chunks purged old chunks (M7, M8)', async () => {
        const { items, chunks, provider, contextUser } = createFakeEnvironment();

        const created = await ContentUploadIngestor.Ingest({
            ContentSourceID: 'SRC-UPLOAD-1',
            FileID: 'FILE-350',
            Name: 'revive-me.pdf',
            ContextUser: contextUser,
            Provider: provider,
        });
        // Simulate completed stages and custom FieldConfidence before Remove.
        items[0].ExtractionStatus = 'Complete';
        items[0].SegmentationStatus = 'Complete';
        items[0].TaggingStatus = 'Complete';
        items[0].EmbeddingStatus = 'Complete';
        items[0].FieldConfidence = JSON.stringify({
            Title: { Score: ConfidenceScale.CallerTitle, SetBy: 'Upload' },
            Text: { Score: ConfidenceScale.ExtractorText, SetBy: 'Extract.pdf' },
        });
        chunks.push({ ID: 'CHK-350-OLD', ContentItemID: created.ContentItemID, DeleteStatus: null });

        // Remove(RunNow: false) immediately sets FileID = null on the root upload item and marks it and its chunk Pending delete.
        const removed = await ContentUploadIngestor.Remove({
            FileID: 'FILE-350',
            ContentSourceID: 'SRC-UPLOAD-1',
            RunNow: false,
            ContextUser: contextUser,
            Provider: provider,
        });
        expect(removed.ContentItemIDs).toEqual([created.ContentItemID]);
        expect(items[0].FileID).toBeNull();
        expect(items[0].DeleteStatus).toBe('Pending');
        expect(chunks[0].DeleteStatus).toBe('Pending');

        // Simulate Delete Chunks having purged CHK-350-OLD before the user re-ingests the file.
        chunks.splice(0, chunks.length);

        const processCalls: { processID: string; recordIDs: string[] }[] = [];
        vi.spyOn(RecordProcessExecutor.prototype, 'RunByID').mockImplementation(async (processID, options) => {
            const scope = options.Scope as { Kind: string; RecordIDs: string[] };
            processCalls.push({ processID, recordIDs: scope.RecordIDs });
            if (processID === CONTENT_PIPELINE_EXTRACT_PROCESS_ID) {
                for (const id of scope.RecordIDs) {
                    const row = items.find((i) => i.ID === id);
                    if (row) {
                        row.ExtractionStatus = 'Complete';
                    }
                }
            }
            if (processID === CONTENT_PIPELINE_SEGMENT_PROCESS_ID) {
                chunks.push({
                    ID: 'CHK-350-NEW',
                    ContentItemID: scope.RecordIDs[0],
                    EmbeddingStatus: 'Pending',
                    DeleteStatus: null,
                });
            }
            return {
                Status: 'Completed',
                Processed: scope.RecordIDs.length,
                Success: scope.RecordIDs.length,
                Error: 0,
                Skipped: 0,
                ProcessRunID: 'RUN-REVIVE',
            } as never;
        });

        const revived = await ContentUploadIngestor.Ingest({
            ContentSourceID: 'SRC-UPLOAD-1',
            FileID: 'FILE-350',
            Name: 'revive-me-v2.pdf',
            RunNow: true,
            ContextUser: contextUser,
            Provider: provider,
        });

        expect(revived).toEqual({
            ContentItemID: created.ContentItemID,
            Created: false,
            EntityRecordDocumentID: null,
        });
        expect(items).toHaveLength(1);
        expect(items[0].DeleteStatus).toBeNull();
        expect(items[0].FileID).toBe('FILE-350');
        expect(items[0].Name).toBe('revive-me-v2.pdf');
        expect(items[0].FieldConfidence).toBe(
            JSON.stringify({
                Title: { Score: ConfidenceScale.CallerTitle, SetBy: 'Upload' },
            }),
        );
        // Because all 4 stage statuses were reset to Pending on revive, Extract, Segment, Tag, and Embed all run.
        expect(processCalls).toEqual([
            { processID: CONTENT_PIPELINE_EXTRACT_PROCESS_ID, recordIDs: [created.ContentItemID] },
            { processID: CONTENT_PIPELINE_SEGMENT_PROCESS_ID, recordIDs: [created.ContentItemID] },
            { processID: CONTENT_PIPELINE_TAG_PROCESS_ID, recordIDs: [created.ContentItemID] },
            { processID: CONTENT_PIPELINE_EMBED_PROCESS_ID, recordIDs: ['CHK-350-NEW'] },
        ]);
    });

    it('runs Extract, Segment, Tag, and Embed in order with a records scope when RunNow is true, and never throws when a stage fails', async () => {
        const { items, chunks, provider, contextUser } = createFakeEnvironment();
        const processCalls: { processID: string; recordIDs: string[] }[] = [];

        vi.spyOn(RecordProcessExecutor.prototype, 'RunByID').mockImplementation(async (processID, options) => {
            const scope = options.Scope as { Kind: string; RecordIDs: string[] };
            processCalls.push({ processID, recordIDs: scope.RecordIDs });
            if (processID === CONTENT_PIPELINE_EXTRACT_PROCESS_ID) {
                for (const id of scope.RecordIDs) {
                    const row = items.find((i) => i.ID === id);
                    if (row) {
                        row.ExtractionStatus = 'Complete';
                    }
                }
            }
            if (processID === CONTENT_PIPELINE_SEGMENT_PROCESS_ID) {
                chunks.push(
                    { ID: 'CHK-1', ContentItemID: scope.RecordIDs[0], EmbeddingStatus: 'Pending', DeleteStatus: null },
                    { ID: 'CHK-2', ContentItemID: scope.RecordIDs[0], EmbeddingStatus: 'Pending', DeleteStatus: null },
                );
            }
            return {
                Status: 'Completed',
                Processed: scope.RecordIDs.length,
                Success: scope.RecordIDs.length,
                Error: 0,
                Skipped: 0,
                ProcessRunID: 'RUN-1',
            } as never;
        });

        const result = await ContentUploadIngestor.Ingest({
            ContentSourceID: 'SRC-UPLOAD-1',
            FileID: 'FILE-400',
            Name: 'handbook.pdf',
            RunNow: true,
            ContextUser: contextUser,
            Provider: provider,
        });

        expect(result.ContentItemID).toBe('ITEM-UPLOAD-1');
        expect(processCalls).toEqual([
            { processID: CONTENT_PIPELINE_EXTRACT_PROCESS_ID, recordIDs: ['ITEM-UPLOAD-1'] },
            { processID: CONTENT_PIPELINE_SEGMENT_PROCESS_ID, recordIDs: ['ITEM-UPLOAD-1'] },
            { processID: CONTENT_PIPELINE_TAG_PROCESS_ID, recordIDs: ['ITEM-UPLOAD-1'] },
            { processID: CONTENT_PIPELINE_EMBED_PROCESS_ID, recordIDs: ['CHK-1', 'CHK-2'] },
        ]);

        // If a stage throws unexpectedly, Ingest logs, marks the item status Failed, and does not throw past the caller.
        vi.spyOn(RecordProcessExecutor.prototype, 'RunByID').mockRejectedValueOnce(new Error('extractor boom'));
        const failedResult = await ContentUploadIngestor.Ingest({
            ContentSourceID: 'SRC-UPLOAD-1',
            FileID: 'FILE-401',
            Name: 'corrupt.pdf',
            RunNow: true,
            ContextUser: contextUser,
            Provider: provider,
        });
        expect(failedResult.Created).toBe(true);
        expect(items.find((i) => i.ID === failedResult.ContentItemID)?.ExtractionStatus).toBe('Failed');
    });

    it('collects descendants at any depth via RootParentID and continues later stages for items that succeeded when a sibling fails', async () => {
        const { items, chunks, provider, contextUser } = createFakeEnvironment();
        const processCalls: { processID: string; recordIDs: string[] }[] = [];

        vi.spyOn(RecordProcessExecutor.prototype, 'RunByID').mockImplementation(async (processID, options) => {
            const scope = options.Scope as { Kind: string; RecordIDs: string[] };
            processCalls.push({ processID, recordIDs: scope.RecordIDs });

            if (processID === CONTENT_PIPELINE_EXTRACT_PROCESS_ID) {
                items[0].ExtractionStatus = 'Complete';
                // Simulate an archive root that expanded into a child and a nested grandchild (depth 2 via RootParentID),
                // plus one corrupt member that failed extraction.
                items.push(
                    {
                        ID: 'ITEM-CHILD-1',
                        ContentSourceID: 'SRC-UPLOAD-1',
                        ContentTypeID: 'CT-DOC',
                        ContentSourceTypeID: 'CST-UPLOAD',
                        ContentFileTypeID: 'CFT-PDF',
                        FileID: 'FILE-CHILD-1',
                        URL: `${UploadItemURL('FILE-450')}#inner.zip`,
                        Name: 'inner.zip',
                        Description: null,
                        EntityRecordDocumentID: null,
                        ParentID: 'ITEM-UPLOAD-1',
                        RootParentID: 'ITEM-UPLOAD-1',
                        ExtractionStatus: 'Complete',
                        TaggingStatus: 'Pending',
                        SegmentationStatus: 'Pending',
                        EmbeddingStatus: 'Pending',
                        DeleteStatus: null,
                    },
                    {
                        ID: 'ITEM-GRANDCHILD-1',
                        ContentSourceID: 'SRC-UPLOAD-1',
                        ContentTypeID: 'CT-DOC',
                        ContentSourceTypeID: 'CST-UPLOAD',
                        ContentFileTypeID: 'CFT-PDF',
                        FileID: 'FILE-GC-1',
                        URL: `${UploadItemURL('FILE-450')}#inner.zip#deep.pdf`,
                        Name: 'deep.pdf',
                        Description: null,
                        EntityRecordDocumentID: null,
                        ParentID: 'ITEM-CHILD-1',
                        RootParentID: 'ITEM-UPLOAD-1',
                        ExtractionStatus: 'Complete',
                        TaggingStatus: 'Pending',
                        SegmentationStatus: 'Pending',
                        EmbeddingStatus: 'Pending',
                        DeleteStatus: null,
                    },
                    {
                        ID: 'ITEM-CHILD-BAD',
                        ContentSourceID: 'SRC-UPLOAD-1',
                        ContentTypeID: 'CT-DOC',
                        ContentSourceTypeID: 'CST-UPLOAD',
                        ContentFileTypeID: 'CFT-PDF',
                        FileID: 'FILE-BAD',
                        URL: `${UploadItemURL('FILE-450')}#corrupt.pdf`,
                        Name: 'corrupt.pdf',
                        Description: null,
                        EntityRecordDocumentID: null,
                        ParentID: 'ITEM-UPLOAD-1',
                        RootParentID: 'ITEM-UPLOAD-1',
                        ExtractionStatus: 'Failed',
                        TaggingStatus: 'Pending',
                        SegmentationStatus: 'Pending',
                        EmbeddingStatus: 'Pending',
                        DeleteStatus: null,
                    },
                );
                return { Status: 'Completed', Processed: 1, Success: 1, Error: 0, Skipped: 0, ProcessRunID: 'R-EX' } as never;
            }

            if (processID === CONTENT_PIPELINE_SEGMENT_PROCESS_ID) {
                // Simulate ITEM-CHILD-1 failing Segment while root and grandchild succeed.
                for (const id of scope.RecordIDs) {
                    const row = items.find((i) => i.ID === id)!;
                    if (id === 'ITEM-CHILD-1') {
                        row.SegmentationStatus = 'Failed';
                    } else {
                        row.SegmentationStatus = 'Complete';
                        chunks.push({
                            ID: `CHK-${id}`,
                            ContentItemID: id,
                            EmbeddingStatus: 'Pending',
                            DeleteStatus: null,
                        });
                    }
                }
                return { Status: 'Completed', Processed: 3, Success: 2, Error: 1, Skipped: 0, ProcessRunID: 'R-SEG' } as never;
            }

            return {
                Status: 'Completed',
                Processed: scope.RecordIDs.length,
                Success: scope.RecordIDs.length,
                Error: 0,
                Skipped: 0,
                ProcessRunID: 'R-OTHER',
            } as never;
        });

        await ContentUploadIngestor.Ingest({
            ContentSourceID: 'SRC-UPLOAD-1',
            FileID: 'FILE-450',
            Name: 'bundle.zip',
            RunNow: true,
            ContextUser: contextUser,
            Provider: provider,
        });

        expect(processCalls).toEqual([
            { processID: CONTENT_PIPELINE_EXTRACT_PROCESS_ID, recordIDs: ['ITEM-UPLOAD-1'] },
            // ITEM-CHILD-BAD failed Extract, so only the 3 extracted items advance to Segment and Tag (including depth-2 grandchild).
            {
                processID: CONTENT_PIPELINE_SEGMENT_PROCESS_ID,
                recordIDs: ['ITEM-UPLOAD-1', 'ITEM-CHILD-1', 'ITEM-GRANDCHILD-1'],
            },
            {
                processID: CONTENT_PIPELINE_TAG_PROCESS_ID,
                recordIDs: ['ITEM-UPLOAD-1', 'ITEM-CHILD-1', 'ITEM-GRANDCHILD-1'],
            },
            // ITEM-CHILD-1 failed Segment, so Embed runs for the chunks of the 2 items whose segmentation is complete.
            {
                processID: CONTENT_PIPELINE_EMBED_PROCESS_ID,
                recordIDs: ['CHK-ITEM-UPLOAD-1', 'CHK-ITEM-GRANDCHILD-1'],
            },
        ]);
    });

    it('excludes deferred archive members whose ExtractionStatus stays Pending from Segment and Tag (#6236)', async () => {
        const { items, chunks, provider, contextUser } = createFakeEnvironment();
        const processCalls: { processID: string; recordIDs: string[] }[] = [];

        vi.spyOn(RecordProcessExecutor.prototype, 'RunByID').mockImplementation(async (processID, options) => {
            const scope = options.Scope as { Kind: string; RecordIDs: string[] };
            processCalls.push({ processID, recordIDs: scope.RecordIDs });

            if (processID === CONTENT_PIPELINE_EXTRACT_PROCESS_ID) {
                items[0].ExtractionStatus = 'Complete';
                items.push(
                    {
                        ID: 'ITEM-CHILD-READY',
                        ContentSourceID: 'SRC-UPLOAD-1',
                        ContentTypeID: 'CT-DOC',
                        ContentSourceTypeID: 'CST-UPLOAD',
                        ContentFileTypeID: 'CFT-PDF',
                        FileID: 'FILE-READY',
                        URL: `${UploadItemURL('FILE-460')}#readme.md`,
                        Name: 'readme.md',
                        Description: null,
                        EntityRecordDocumentID: null,
                        ParentID: 'ITEM-UPLOAD-1',
                        RootParentID: 'ITEM-UPLOAD-1',
                        ExtractionStatus: 'Complete',
                        TaggingStatus: 'Pending',
                        SegmentationStatus: 'Pending',
                        EmbeddingStatus: 'Pending',
                        DeleteStatus: null,
                    },
                    {
                        ID: 'ITEM-CHILD-DEFERRED-AUDIO',
                        ContentSourceID: 'SRC-UPLOAD-1',
                        ContentTypeID: 'CT-DOC',
                        ContentSourceTypeID: 'CST-UPLOAD',
                        ContentFileTypeID: 'CFT-PDF',
                        FileID: 'FILE-AUDIO',
                        URL: `${UploadItemURL('FILE-460')}#call.mp3`,
                        Name: 'call.mp3',
                        Description: null,
                        EntityRecordDocumentID: null,
                        ParentID: 'ITEM-UPLOAD-1',
                        RootParentID: 'ITEM-UPLOAD-1',
                        ExtractionStatus: 'Pending',
                        TaggingStatus: 'Pending',
                        SegmentationStatus: 'Pending',
                        EmbeddingStatus: 'Pending',
                        DeleteStatus: null,
                    },
                    {
                        ID: 'ITEM-CHILD-PROCESSING',
                        ContentSourceID: 'SRC-UPLOAD-1',
                        ContentTypeID: 'CT-DOC',
                        ContentSourceTypeID: 'CST-UPLOAD',
                        ContentFileTypeID: 'CFT-PDF',
                        FileID: 'FILE-PROC',
                        URL: `${UploadItemURL('FILE-460')}#video.mp4`,
                        Name: 'video.mp4',
                        Description: null,
                        EntityRecordDocumentID: null,
                        ParentID: 'ITEM-UPLOAD-1',
                        RootParentID: 'ITEM-UPLOAD-1',
                        ExtractionStatus: 'Processing',
                        TaggingStatus: 'Pending',
                        SegmentationStatus: 'Pending',
                        EmbeddingStatus: 'Pending',
                        DeleteStatus: null,
                    },
                );
                return { Status: 'Completed', Processed: 1, Success: 1, Error: 0, Skipped: 0, ProcessRunID: 'R-EX-460' } as never;
            }

            if (processID === CONTENT_PIPELINE_SEGMENT_PROCESS_ID) {
                for (const id of scope.RecordIDs) {
                    const row = items.find((i) => i.ID === id)!;
                    if (row.ExtractionStatus !== 'Complete') {
                        // Mirrors SegmentStage marking unextracted items Skipped if they ever leak through.
                        row.SegmentationStatus = 'Skipped';
                    } else {
                        row.SegmentationStatus = 'Complete';
                        chunks.push({
                            ID: `CHK-${id}`,
                            ContentItemID: id,
                            EmbeddingStatus: 'Pending',
                            DeleteStatus: null,
                        });
                    }
                }
            }

            return {
                Status: 'Completed',
                Processed: scope.RecordIDs.length,
                Success: scope.RecordIDs.length,
                Error: 0,
                Skipped: 0,
                ProcessRunID: 'R-OTHER-460',
            } as never;
        });

        await ContentUploadIngestor.Ingest({
            ContentSourceID: 'SRC-UPLOAD-1',
            FileID: 'FILE-460',
            Name: 'archive-with-media.zip',
            RunNow: true,
            ContextUser: contextUser,
            Provider: provider,
        });

        expect(processCalls).toEqual([
            { processID: CONTENT_PIPELINE_EXTRACT_PROCESS_ID, recordIDs: ['ITEM-UPLOAD-1'] },
            { processID: CONTENT_PIPELINE_SEGMENT_PROCESS_ID, recordIDs: ['ITEM-UPLOAD-1', 'ITEM-CHILD-READY'] },
            { processID: CONTENT_PIPELINE_TAG_PROCESS_ID, recordIDs: ['ITEM-UPLOAD-1', 'ITEM-CHILD-READY'] },
            { processID: CONTENT_PIPELINE_EMBED_PROCESS_ID, recordIDs: ['CHK-ITEM-UPLOAD-1', 'CHK-ITEM-CHILD-READY'] },
        ]);
        const deferredAudio = items.find((i) => i.ID === 'ITEM-CHILD-DEFERRED-AUDIO')!;
        expect(deferredAudio.ExtractionStatus).toBe('Pending');
        expect(deferredAudio.SegmentationStatus).toBe('Pending');
        expect(deferredAudio.TaggingStatus).toBe('Pending');

        const processingVideo = items.find((i) => i.ID === 'ITEM-CHILD-PROCESSING')!;
        expect(processingVideo.ExtractionStatus).toBe('Processing');
        expect(processingVideo.SegmentationStatus).toBe('Pending');
        expect(processingVideo.TaggingStatus).toBe('Pending');
    });

    it('logs and continues marking remaining items Failed when Save returns false or throws inside markItemsFailed (#6236)', async () => {
        const { items, provider, contextUser } = createFakeEnvironment();
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const baseGetEntityObject = provider.GetEntityObject;

        provider.GetEntityObject = vi.fn(async (entityName: string) => {
            const entity = await baseGetEntityObject(entityName);
            if (entityName !== 'MJ: Content Items') {
                return entity;
            }
            const baseSave = entity.Save.bind(entity);
            const baseInnerLoad = entity.InnerLoad.bind(entity);
            const latestResult = { CompleteMessage: 'optimistic lock conflict' };
            return Object.assign(entity, {
                LatestResult: latestResult,
                InnerLoad: async (ck: CompositeKey) => {
                    const id = String(ck.KeyValuePairs[0]?.Value ?? '');
                    if (id === 'ITEM-CHILD-LOAD-FALSE') {
                        latestResult.CompleteMessage = 'record not found in storage';
                        return false;
                    }
                    if (id === 'ITEM-CHILD-LOAD-THROW') {
                        throw new Error('database timeout on load');
                    }
                    return baseInnerLoad(ck);
                },
                Save: async () => {
                    if (entity.ID === 'ITEM-CHILD-SAVE-FALSE' && entity.SegmentationStatus === 'Failed') {
                        return false;
                    }
                    if (entity.ID === 'ITEM-CHILD-SAVE-THROW' && entity.SegmentationStatus === 'Failed') {
                        throw new Error('db connection reset');
                    }
                    return baseSave();
                },
            });
        });

        vi.spyOn(RecordProcessExecutor.prototype, 'RunByID').mockImplementation(async (processID) => {
            if (processID === CONTENT_PIPELINE_EXTRACT_PROCESS_ID) {
                items[0].ExtractionStatus = 'Complete';
                items.push(
                    {
                        ID: 'ITEM-CHILD-LOAD-FALSE',
                        ContentSourceID: 'SRC-UPLOAD-1',
                        ContentTypeID: 'CT-DOC',
                        ContentSourceTypeID: 'CST-UPLOAD',
                        ContentFileTypeID: 'CFT-PDF',
                        FileID: 'FILE-LF',
                        URL: `${UploadItemURL('FILE-470')}#lf.txt`,
                        Name: 'lf.txt',
                        Description: null,
                        EntityRecordDocumentID: null,
                        ParentID: 'ITEM-UPLOAD-1',
                        RootParentID: 'ITEM-UPLOAD-1',
                        ExtractionStatus: 'Complete',
                        TaggingStatus: 'Pending',
                        SegmentationStatus: 'Pending',
                        EmbeddingStatus: 'Pending',
                        DeleteStatus: null,
                    },
                    {
                        ID: 'ITEM-CHILD-LOAD-THROW',
                        ContentSourceID: 'SRC-UPLOAD-1',
                        ContentTypeID: 'CT-DOC',
                        ContentSourceTypeID: 'CST-UPLOAD',
                        ContentFileTypeID: 'CFT-PDF',
                        FileID: 'FILE-LT',
                        URL: `${UploadItemURL('FILE-470')}#lt.txt`,
                        Name: 'lt.txt',
                        Description: null,
                        EntityRecordDocumentID: null,
                        ParentID: 'ITEM-UPLOAD-1',
                        RootParentID: 'ITEM-UPLOAD-1',
                        ExtractionStatus: 'Complete',
                        TaggingStatus: 'Pending',
                        SegmentationStatus: 'Pending',
                        EmbeddingStatus: 'Pending',
                        DeleteStatus: null,
                    },
                    {
                        ID: 'ITEM-CHILD-SAVE-FALSE',
                        ContentSourceID: 'SRC-UPLOAD-1',
                        ContentTypeID: 'CT-DOC',
                        ContentSourceTypeID: 'CST-UPLOAD',
                        ContentFileTypeID: 'CFT-PDF',
                        FileID: 'FILE-SF',
                        URL: `${UploadItemURL('FILE-470')}#a.txt`,
                        Name: 'a.txt',
                        Description: null,
                        EntityRecordDocumentID: null,
                        ParentID: 'ITEM-UPLOAD-1',
                        RootParentID: 'ITEM-UPLOAD-1',
                        ExtractionStatus: 'Complete',
                        TaggingStatus: 'Pending',
                        SegmentationStatus: 'Pending',
                        EmbeddingStatus: 'Pending',
                        DeleteStatus: null,
                    },
                    {
                        ID: 'ITEM-CHILD-SAVE-THROW',
                        ContentSourceID: 'SRC-UPLOAD-1',
                        ContentTypeID: 'CT-DOC',
                        ContentSourceTypeID: 'CST-UPLOAD',
                        ContentFileTypeID: 'CFT-PDF',
                        FileID: 'FILE-ST',
                        URL: `${UploadItemURL('FILE-470')}#b.txt`,
                        Name: 'b.txt',
                        Description: null,
                        EntityRecordDocumentID: null,
                        ParentID: 'ITEM-UPLOAD-1',
                        RootParentID: 'ITEM-UPLOAD-1',
                        ExtractionStatus: 'Complete',
                        TaggingStatus: 'Pending',
                        SegmentationStatus: 'Pending',
                        EmbeddingStatus: 'Pending',
                        DeleteStatus: null,
                    },
                    {
                        ID: 'ITEM-CHILD-SAVE-OK',
                        ContentSourceID: 'SRC-UPLOAD-1',
                        ContentTypeID: 'CT-DOC',
                        ContentSourceTypeID: 'CST-UPLOAD',
                        ContentFileTypeID: 'CFT-PDF',
                        FileID: 'FILE-SOK',
                        URL: `${UploadItemURL('FILE-470')}#c.txt`,
                        Name: 'c.txt',
                        Description: null,
                        EntityRecordDocumentID: null,
                        ParentID: 'ITEM-UPLOAD-1',
                        RootParentID: 'ITEM-UPLOAD-1',
                        ExtractionStatus: 'Complete',
                        TaggingStatus: 'Pending',
                        SegmentationStatus: 'Pending',
                        EmbeddingStatus: 'Pending',
                        DeleteStatus: null,
                    },
                );
                return { Status: 'Completed', Processed: 1, Success: 1, Error: 0, Skipped: 0, ProcessRunID: 'R-EX-470' } as never;
            }
            if (processID === CONTENT_PIPELINE_SEGMENT_PROCESS_ID) {
                throw new Error('segmenter crashed');
            }
            return { Status: 'Completed', Processed: 6, Success: 6, Error: 0, Skipped: 0, ProcessRunID: 'R-TAG-470' } as never;
        });

        const result = await ContentUploadIngestor.Ingest({
            ContentSourceID: 'SRC-UPLOAD-1',
            FileID: 'FILE-470',
            Name: 'archive-fail.zip',
            RunNow: true,
            ContextUser: contextUser,
            Provider: provider,
        });

        expect(result.ContentItemID).toBe('ITEM-UPLOAD-1');
        expect(items.find((i) => i.ID === 'ITEM-UPLOAD-1')?.SegmentationStatus).toBe('Failed');
        expect(items.find((i) => i.ID === 'ITEM-CHILD-SAVE-OK')?.SegmentationStatus).toBe('Failed');

        const loggedMessages = errorSpy.mock.calls.map((args) => String(args[0]));
        expect(loggedMessages.some((m) => m.includes('Segment threw') && m.includes('segmenter crashed'))).toBe(true);
        expect(
            loggedMessages.some(
                (m) => m.includes("failed to mark Content Item 'ITEM-CHILD-LOAD-FALSE'") && m.includes('record not found in storage'),
            ),
        ).toBe(true);
        expect(
            loggedMessages.some(
                (m) => m.includes("failed to mark Content Item 'ITEM-CHILD-LOAD-THROW'") && m.includes('database timeout on load'),
            ),
        ).toBe(true);
        expect(
            loggedMessages.some(
                (m) => m.includes("failed to mark Content Item 'ITEM-CHILD-SAVE-FALSE'") && m.includes('optimistic lock conflict'),
            ),
        ).toBe(true);
        expect(
            loggedMessages.some(
                (m) => m.includes("failed to mark Content Item 'ITEM-CHILD-SAVE-THROW'") && m.includes('db connection reset'),
            ),
        ).toBe(true);
    });

    it('Remove marks the root and every descendant at any depth and all their chunks as Pending delete with IgnoreMaxRows: true, checks receipts, and reports unremoved IDs when RunNow fails (M1, M5)', async () => {
        const { items, chunks, runViewCalls, runView, provider, contextUser } = createFakeEnvironment();

        await ContentUploadIngestor.Ingest({
            ContentSourceID: 'SRC-UPLOAD-1',
            FileID: 'FILE-500',
            Name: 'retire-me.zip',
            ContextUser: contextUser,
            Provider: provider,
        });
        items.push(
            {
                ID: 'ITEM-DESC-1',
                ContentSourceID: 'SRC-UPLOAD-1',
                ContentTypeID: 'CT-DOC',
                ContentSourceTypeID: 'CST-UPLOAD',
                ContentFileTypeID: 'CFT-PDF',
                FileID: 'FILE-DESC-1',
                URL: `${UploadItemURL('FILE-500')}#nested.zip`,
                Name: 'nested.zip',
                Description: null,
                EntityRecordDocumentID: null,
                ParentID: 'ITEM-UPLOAD-1',
                RootParentID: 'ITEM-UPLOAD-1',
                ExtractionStatus: 'Complete',
                TaggingStatus: 'Complete',
                SegmentationStatus: 'Complete',
                EmbeddingStatus: 'Complete',
                DeleteStatus: null,
            },
            {
                ID: 'ITEM-DESC-2',
                ContentSourceID: 'SRC-UPLOAD-1',
                ContentTypeID: 'CT-DOC',
                ContentSourceTypeID: 'CST-UPLOAD',
                ContentFileTypeID: 'CFT-PDF',
                FileID: 'FILE-DESC-2',
                URL: `${UploadItemURL('FILE-500')}#nested.zip#leaf.pdf`,
                Name: 'leaf.pdf',
                Description: null,
                EntityRecordDocumentID: null,
                ParentID: 'ITEM-DESC-1',
                RootParentID: 'ITEM-UPLOAD-1',
                ExtractionStatus: 'Complete',
                TaggingStatus: 'Complete',
                SegmentationStatus: 'Complete',
                EmbeddingStatus: 'Complete',
                DeleteStatus: null,
            },
        );
        chunks.push(
            { ID: 'CHK-ROOT', ContentItemID: 'ITEM-UPLOAD-1', DeleteStatus: null },
            { ID: 'CHK-DESC-2', ContentItemID: 'ITEM-DESC-2', DeleteStatus: null },
        );

        const deleteCalls: { processID: string; recordIDs: string[] }[] = [];
        vi.spyOn(RecordProcessExecutor.prototype, 'RunByID').mockImplementation(async (processID, options) => {
            const scope = options.Scope as { Kind: string; RecordIDs: string[] };
            deleteCalls.push({ processID, recordIDs: scope.RecordIDs });
            if (processID === CONTENT_PIPELINE_DELETE_PROCESS_ID) {
                for (const item of items) {
                    item.DeleteStatus = 'Deleted';
                }
                return {
                    Status: 'Completed',
                    Processed: scope.RecordIDs.length,
                    Success: scope.RecordIDs.length,
                    Error: 0,
                    Skipped: 0,
                    ProcessRunID: 'RUN-DEL-ITEMS',
                } as never;
            }
            // Simulate CHK-ROOT being deleted while CHK-DESC-2 fails vector removal and stays Pending.
            chunks[0].DeleteStatus = 'Deleted';
            return {
                Status: 'Completed',
                Processed: 2,
                Success: 1,
                Error: 1,
                Skipped: 0,
                ProcessRunID: 'RUN-DEL-CHUNKS',
            } as never;
        });

        runViewCalls.length = 0;
        const removed = await ContentUploadIngestor.Remove({
            FileID: 'FILE-500',
            ContentSourceID: 'SRC-UPLOAD-1',
            RunNow: true,
            ContextUser: contextUser,
            Provider: provider,
        });

        expect(removed).toEqual({
            ContentItemIDs: ['ITEM-UPLOAD-1', 'ITEM-DESC-1', 'ITEM-DESC-2'],
            DependentsMarked: 4, // 2 descendants + 2 chunks
            FailedChunkIDs: ['CHK-DESC-2'],
        });
        // Every unbounded RunView during Remove (targets, descendants, chunks) passes IgnoreMaxRows: true (M1).
        const chunkRunViewCalls = runViewCalls.filter((c) => c.EntityName === 'MJ: Content Item Chunks');
        expect(chunkRunViewCalls.length).toBeGreaterThan(0);
        for (const call of chunkRunViewCalls) {
            expect(call.IgnoreMaxRows).toBe(true);
        }
        for (const call of runViewCalls) {
            expect(call.IgnoreMaxRows).toBe(true);
        }
        // Root upload item had its caller-owned FileID released, while archive members kept their durable-copy FileIDs for DeleteStage.
        expect(items[0].FileID).toBeNull();
        expect(items[1].FileID).toBe('FILE-DESC-1');
        expect(deleteCalls).toEqual([
            {
                processID: CONTENT_PIPELINE_DELETE_PROCESS_ID,
                recordIDs: ['ITEM-UPLOAD-1', 'ITEM-DESC-1', 'ITEM-DESC-2'],
            },
            {
                processID: CONTENT_PIPELINE_DELETE_CHUNKS_PROCESS_ID,
                recordIDs: ['CHK-ROOT', 'CHK-DESC-2'],
            },
        ]);

        // M5: when RunByID reports a failure but the follow-up query succeeds and finds 0 remaining unremoved rows,
        // FailedItemIDs / FailedChunkIDs are empty rather than falling back to all attempted IDs; when the follow-up
        // query itself fails, all attempted IDs are reported.
        items[0].DeleteStatus = null;
        chunks[0].DeleteStatus = 'Pending';
        vi.spyOn(RecordProcessExecutor.prototype, 'RunByID').mockImplementation(async (processID) => {
            if (processID === CONTENT_PIPELINE_DELETE_PROCESS_ID) {
                for (const item of items) {
                    item.DeleteStatus = 'Deleted';
                }
            } else {
                for (const chunk of chunks) {
                    chunk.DeleteStatus = 'Deleted';
                }
            }
            return { Status: 'Failed', Processed: 1, Success: 0, Error: 1, Skipped: 0, ProcessRunID: 'RUN-ERR' } as never;
        });

        const allClearedDespiteRunError = await ContentUploadIngestor.Remove({
            ContentItemID: 'ITEM-UPLOAD-1',
            RunNow: true,
            ContextUser: contextUser,
            Provider: provider,
        });
        expect(allClearedDespiteRunError.FailedItemIDs).toBeUndefined();
        expect(allClearedDespiteRunError.FailedChunkIDs).toBeUndefined();

        items[0].DeleteStatus = null;
        chunks[0].DeleteStatus = 'Pending';
        vi.spyOn(RecordProcessExecutor.prototype, 'RunByID').mockImplementation(async (processID) => {
            if (processID === CONTENT_PIPELINE_DELETE_CHUNKS_PROCESS_ID) {
                // Simulate the follow-up verification query failing after Delete Chunks fails.
                runView.mockResolvedValue({ Success: false, Results: [] } as never);
            }
            return { Status: 'Failed', Processed: 1, Success: 0, Error: 1, Skipped: 0, ProcessRunID: 'RUN-ERR-2' } as never;
        });
        const fallbackOnQueryFailure = await ContentUploadIngestor.Remove({
            ContentItemID: 'ITEM-UPLOAD-1',
            RunNow: true,
            ContextUser: contextUser,
            Provider: provider,
        });
        expect(fallbackOnQueryFailure.FailedItemIDs).toEqual(['ITEM-UPLOAD-1']);
        expect(fallbackOnQueryFailure.FailedChunkIDs).toEqual(['CHK-ROOT']);
    });

    it('Remove(ContentItemID) refuses non-upload items, already-Deleted items, and mismatched ContentSourceID, and throws when root MarkForDeletion fails (M9)', async () => {
        const { items, provider, contextUser } = createFakeEnvironment();

        await ContentUploadIngestor.Ingest({
            ContentSourceID: 'SRC-UPLOAD-1',
            FileID: 'FILE-600',
            Name: 'valid-upload.pdf',
            ContextUser: contextUser,
            Provider: provider,
        });
        items.push(
            {
                ID: 'ITEM-WEB-1',
                ContentSourceID: 'SRC-RSS-1',
                ContentTypeID: 'CT-DOC',
                ContentSourceTypeID: 'CST-RSS',
                ContentFileTypeID: 'CFT-HTML',
                FileID: null,
                URL: 'https://example.com/article',
                Name: 'Crawled article',
                Description: null,
                EntityRecordDocumentID: null,
                ExtractionStatus: 'Complete',
                TaggingStatus: 'Complete',
                SegmentationStatus: 'Complete',
                EmbeddingStatus: 'Complete',
                DeleteStatus: null,
            },
            {
                ID: 'ITEM-ALREADY-DELETED',
                ContentSourceID: 'SRC-UPLOAD-1',
                ContentTypeID: 'CT-DOC',
                ContentSourceTypeID: 'CST-UPLOAD',
                ContentFileTypeID: 'CFT-PDF',
                FileID: null,
                URL: UploadItemURL('FILE-601'),
                Name: 'already-gone.pdf',
                Description: null,
                EntityRecordDocumentID: null,
                ExtractionStatus: 'Complete',
                TaggingStatus: 'Complete',
                SegmentationStatus: 'Complete',
                EmbeddingStatus: 'Complete',
                DeleteStatus: 'Deleted',
            },
        );

        await expect(
            ContentUploadIngestor.Remove({
                ContentItemID: 'ITEM-WEB-1',
                ContextUser: contextUser,
                Provider: provider,
            }),
        ).rejects.toThrow(/is not an upload locator/);

        await expect(
            ContentUploadIngestor.Remove({
                ContentItemID: 'ITEM-ALREADY-DELETED',
                ContextUser: contextUser,
                Provider: provider,
            }),
        ).rejects.toThrow(/is already Deleted/);

        await expect(
            ContentUploadIngestor.Remove({
                ContentItemID: 'ITEM-UPLOAD-1',
                ContentSourceID: 'SRC-OTHER-ENTITY',
                ContextUser: contextUser,
                Provider: provider,
            }),
        ).rejects.toThrow(/belongs to Content Source 'SRC-UPLOAD-1', not 'SRC-OTHER-ENTITY'/);

        // M9: a root that cannot be marked throws, and keeps its file (the mark runs before the detach).
        vi.spyOn(ContentPipelineDeleteMarker.prototype, 'MarkForDeletion').mockResolvedValue(false);
        await expect(
            ContentUploadIngestor.Remove({
                ContentItemID: 'ITEM-UPLOAD-1',
                ContextUser: contextUser,
                Provider: provider,
            }),
        ).rejects.toThrow(/Failed to mark Content Item 'ITEM-UPLOAD-1' for deletion/);
        const root = items.find((i) => i.ID === 'ITEM-UPLOAD-1');
        expect(root?.FileID).toBe('FILE-600');
        expect(root?.DeleteStatus).toBeNull();
    });

    describe('IngestText / RemoveText (record text, one Content Item per record)', () => {
        const origin = { EntityName: 'MJ: Collaboration Space Items', RecordID: 'SPACE-ITEM-7' };

        it('creates an already-extracted item at a record:// URL linked to the record, and is a no-op for identical text', async () => {
            const env = createFakeEnvironment();
            const first = await ContentUploadIngestor.IngestText({
                ContentSourceID: 'SRC-UPLOAD-1', Origin: origin, Name: 'Pricing policy', Text: '# Pricing\nAll prices are net.',
                ContextUser: env.contextUser, Provider: env.provider,
            });
            expect(first.Unchanged).toBe(false);
            expect(first.ReplacedContentItemID).toBeNull();
            expect(env.items).toHaveLength(1);
            const item = env.items[0];
            expect(item.URL).toBe('record://MJ%3A%20Collaboration%20Space%20Items/SPACE-ITEM-7');
            expect(item.Text).toBe('# Pricing\nAll prices are net.');
            expect(item.Checksum).toMatch(/^[0-9a-f]{64}$/);
            expect(item.ExtractionStatus).toBe('Complete');
            expect(item.SegmentationStatus).toBe('Pending');
            expect(item.FileID).toBeNull();
            expect(item.EntityRecordDocumentID).toBe(first.EntityRecordDocumentID);
            expect(env.erds).toHaveLength(1);
            expect(env.erds[0].RecordID).toBe('SPACE-ITEM-7');

            const again = await ContentUploadIngestor.IngestText({
                ContentSourceID: 'SRC-UPLOAD-1', Origin: origin, Name: 'Pricing policy', Text: '# Pricing\nAll prices are net.',
                ContextUser: env.contextUser, Provider: env.provider,
            });
            expect(again).toMatchObject({ Unchanged: true, ContentItemID: first.ContentItemID, ReplacedContentItemID: null });
            expect(env.items).toHaveLength(1);
            expect(env.erds).toHaveLength(1);
        });

        it('keeps the item for identical text but updates its name and description when the record was renamed', async () => {
            const env = createFakeEnvironment();
            const removeSpy = vi.spyOn(ContentUploadIngestor.prototype, 'Remove');
            const first = await ContentUploadIngestor.IngestText({
                ContentSourceID: 'SRC-UPLOAD-1', Origin: origin, Name: 'Old title', Description: 'old', Text: 'same text',
                ContextUser: env.contextUser, Provider: env.provider,
            });
            const renamed = await ContentUploadIngestor.IngestText({
                ContentSourceID: 'SRC-UPLOAD-1', Origin: origin, Name: 'New title', Text: 'same text',
                ContextUser: env.contextUser, Provider: env.provider,
            });
            expect(renamed).toMatchObject({ Unchanged: true, ContentItemID: first.ContentItemID });
            expect(env.items).toHaveLength(1);
            expect(env.items[0]).toMatchObject({ Name: 'New title', Description: null });
            expect(removeSpy).not.toHaveBeenCalled();
        });

        it('replaces the earlier item when the text changes, removing it with its chunks', async () => {
            const env = createFakeEnvironment();
            const removeSpy = vi.spyOn(ContentUploadIngestor.prototype, 'Remove').mockResolvedValue({ ContentItemIDs: [], DependentsMarked: 0 });
            const first = await ContentUploadIngestor.IngestText({
                ContentSourceID: 'SRC-UPLOAD-1', Origin: origin, Name: 'Doc', Text: 'version one', ContextUser: env.contextUser, Provider: env.provider,
            });
            const second = await ContentUploadIngestor.IngestText({
                ContentSourceID: 'SRC-UPLOAD-1', Origin: origin, Name: 'Doc', Text: 'version two', ContextUser: env.contextUser, Provider: env.provider,
            });
            expect(second.Unchanged).toBe(false);
            expect(second.ReplacedContentItemID).toBe(first.ContentItemID);
            expect(second.ContentItemID).not.toBe(first.ContentItemID);
            expect(removeSpy).toHaveBeenCalledWith(expect.objectContaining({ ContentItemID: first.ContentItemID, RunNow: true }));
            expect(second.EntityRecordDocumentID).toBe(first.EntityRecordDocumentID);
        });

        it('refuses a source whose driver is not push-only, and a missing ContextUser', async () => {
            const env = createFakeEnvironment();
            await expect(
                ContentUploadIngestor.IngestText({ ContentSourceID: 'SRC-RSS-1', Origin: origin, Name: 'x', Text: 'x', ContextUser: env.contextUser, Provider: env.provider }),
            ).rejects.toThrow(/not push-only/);
            await expect(
                new ContentUploadIngestor(env.provider, undefined).IngestText({ ContentSourceID: 'SRC-UPLOAD-1', Origin: origin, Name: 'x', Text: 'x', ContextUser: undefined as never }),
            ).rejects.toThrow(/ContextUser/);
            expect(env.items).toHaveLength(0);
        });

        it('Remove accepts a record:// item (not only upload://) and marks it for deletion', async () => {
            const env = createFakeEnvironment();
            const pushed = await ContentUploadIngestor.IngestText({
                ContentSourceID: 'SRC-UPLOAD-1', Origin: origin, Name: 'Doc', Text: 'text', ContextUser: env.contextUser, Provider: env.provider,
            });
            const removed = await ContentUploadIngestor.RemoveText({ ContentSourceID: 'SRC-UPLOAD-1', Origin: origin, ContextUser: env.contextUser, Provider: env.provider });
            expect(removed?.ContentItemIDs).toEqual([pushed.ContentItemID]);
            expect(env.items.find((i) => i.ID === pushed.ContentItemID)?.DeleteStatus).toBe('Pending');
        });

        it('RemoveText removes the record\'s item, and returns null when the record has nothing indexed', async () => {
            const env = createFakeEnvironment();
            const removeSpy = vi.spyOn(ContentUploadIngestor.prototype, 'Remove').mockResolvedValue({ ContentItemIDs: ['x'], DependentsMarked: 2 });
            expect(await ContentUploadIngestor.RemoveText({ ContentSourceID: 'SRC-UPLOAD-1', Origin: origin, ContextUser: env.contextUser, Provider: env.provider })).toBeNull();
            expect(removeSpy).not.toHaveBeenCalled();

            const pushed = await ContentUploadIngestor.IngestText({
                ContentSourceID: 'SRC-UPLOAD-1', Origin: origin, Name: 'Doc', Text: 'text', ContextUser: env.contextUser, Provider: env.provider,
            });
            const removed = await ContentUploadIngestor.RemoveText({ ContentSourceID: 'SRC-UPLOAD-1', Origin: origin, RunNow: true, ContextUser: env.contextUser, Provider: env.provider });
            expect(removed).toEqual({ ContentItemIDs: ['x'], DependentsMarked: 2 });
            expect(removeSpy).toHaveBeenCalledWith(expect.objectContaining({ ContentItemID: pushed.ContentItemID, RunNow: true }));
        });

        it('applies ContentSource ?? ContentType RedactionModeID cascade in IngestText before persisting or segmenting and fails closed when unresolvable (Cycle 3 F-3)', async () => {
            const redactModeID = 'FA7F2EAE-0713-40DD-9EA8-AEC33A80A6B5';
            const maskModeID = 'E26B780D-D5E6-4525-BB5D-1FFFE421B781';
            const modeRows: RedactionModeRow[] = [
                {
                    ID: redactModeID,
                    Name: 'Redact',
                    DriverClass: 'RedactPIIRedactionMode',
                    IsReversible: false,
                    DefaultConfig: '{"Template":"[REDACTED_{TYPE}]"}',
                    Status: 'Active',
                },
                {
                    ID: maskModeID,
                    Name: 'Mask',
                    DriverClass: 'MaskPIIRedactionMode',
                    IsReversible: false,
                    DefaultConfig: '{"MaskChar":"*","MaskVisibleTailChars":4}',
                    Status: 'Active',
                },
            ];
            MJPIIProtectionEngine.Instance.Configure({
                ModeResolver: new RedactionModeResolver({ Loader: async () => modeRows }),
            });

            const env = createFakeEnvironment();
            const savedAttributes = new Map<string, Map<string, string>>();
            const baseGetEntity = (env.provider as { GetEntityObject: (name: string) => Promise<unknown> }).GetEntityObject;
            (env.provider as { GetEntityObject: (name: string) => Promise<unknown> }).GetEntityObject = vi.fn(
                async (entityName: string) => {
                    if (entityName === 'MJ: Content Item Attributes') {
                        const row: Record<string, unknown> = {};
                        return new Proxy(
                            {
                                NewRecord: () => undefined,
                                Save: async () => {
                                    const cid = String(row['ContentItemID'] ?? '');
                                    let m = savedAttributes.get(cid);
                                    if (!m) {
                                        m = new Map();
                                        savedAttributes.set(cid, m);
                                    }
                                    m.set(String(row['Name']), String(row['Value']));
                                    return true;
                                },
                                Delete: async () => true,
                            },
                            {
                                get: (t, prop: string) => (prop in t ? (t as Record<string, unknown>)[prop] : row[prop]),
                                set: (_t, prop: string, val: unknown) => {
                                    row[prop] = val;
                                    return true;
                                },
                            },
                        );
                    }
                    return baseGetEntity(entityName);
                },
            );

            // 1. Source with RedactionModeID = Redact + RunNow: true -> NEVER persists or segments raw PII
            vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentSourceByID').mockImplementation((id: string) => {
                if (id === 'SRC-UPLOAD-1') {
                    return {
                        ID: 'SRC-UPLOAD-1',
                        ContentTypeID: 'CT-DOC',
                        ContentSourceTypeID: 'CST-UPLOAD',
                        ContentFileTypeID: 'CFT-PDF',
                        EntityDocumentID: 'ED-SPACE-ITEM',
                        VectorIndexID: 'VIDX-SOURCE',
                        RedactionModeID: redactModeID,
                    } as never;
                }
                return undefined;
            });

            let textObservedAtSegment: string | null = null;
            const runByIDSpy = vi.spyOn(RecordProcessExecutor.prototype, 'RunByID').mockImplementation(async (processID, opts) => {
                if (processID === CONTENT_PIPELINE_SEGMENT_PROCESS_ID) {
                    const ids = (opts.Scope as { RecordIDs: string[] }).RecordIDs;
                    const item = env.items.find((i) => i.ID === ids[0]);
                    textObservedAtSegment = item?.Text ?? null;
                }
                return { Status: 'Completed', Processed: 1, Success: 1, Error: 0, Skipped: 0, ProcessRunID: 'RUN-1' } as never;
            });

            const pushed = await ContentUploadIngestor.IngestText({
                ContentSourceID: 'SRC-UPLOAD-1',
                Origin: origin,
                Name: 'Profile for alice@example.org',
                Text: 'Employee SSN is 123-45-6789 and email alice@example.org',
                RunNow: true,
                ContextUser: env.contextUser,
                Provider: env.provider,
            });

            expect(pushed.Unchanged).toBe(false);
            expect(env.items).toHaveLength(1);
            expect(env.items[0].Text).toBe('Employee SSN is [REDACTED_US_SSN] and email [REDACTED_EMAIL_ADDRESS]');
            expect(env.items[0].Name).toBe('Profile for [REDACTED_EMAIL_ADDRESS]');
            expect(textObservedAtSegment).toBe('Employee SSN is [REDACTED_US_SSN] and email [REDACTED_EMAIL_ADDRESS]');
            expect(textObservedAtSegment).not.toContain('123-45-6789');
            expect(textObservedAtSegment).not.toContain('alice@example.org');
            expect(savedAttributes.get(pushed.ContentItemID)?.get('ScrubPII:Action')).toBe('Redact');
            expect(savedAttributes.get(pushed.ContentItemID)?.get('ScrubPII:RedactionModeID')).toBe(redactModeID);
            expect(runByIDSpy).toHaveBeenCalled();

            // 2. Cascade fallback to ContentType.RedactionModeID = Mask when ContentSource.RedactionModeID is null
            vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentSourceByID').mockImplementation((id: string) => {
                if (id === 'SRC-UPLOAD-1') {
                    return {
                        ID: 'SRC-UPLOAD-1',
                        ContentTypeID: 'CT-DOC',
                        ContentSourceTypeID: 'CST-UPLOAD',
                        ContentFileTypeID: 'CFT-PDF',
                        EntityDocumentID: 'ED-SPACE-ITEM',
                        VectorIndexID: 'VIDX-SOURCE',
                        RedactionModeID: null,
                    } as never;
                }
                return undefined;
            });
            vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentTypeByID').mockImplementation((id: string) =>
                id === 'CT-DOC' ? ({ ID: 'CT-DOC', Name: 'Document', RedactionModeID: maskModeID } as never) : undefined,
            );
            vi.spyOn(ContentUploadIngestor.prototype, 'Remove').mockResolvedValue({ ContentItemIDs: [pushed.ContentItemID], DependentsMarked: 1 });

            const maskedPush = await ContentUploadIngestor.IngestText({
                ContentSourceID: 'SRC-UPLOAD-1',
                Origin: origin,
                Name: 'Doc',
                Text: 'Employee SSN is 123-45-6789',
                ContextUser: env.contextUser,
                Provider: env.provider,
            });
            const maskedItem = env.items.find((i) => i.ID === maskedPush.ContentItemID)!;
            expect(maskedItem.Text).toBe('Employee SSN is ***-**-6789');

            // 3. Fails closed when ContentType cannot be resolved (no raw item saved)
            const countBeforeFail = env.items.length;
            vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentTypeByID').mockReturnValue(undefined);
            await expect(
                ContentUploadIngestor.IngestText({
                    ContentSourceID: 'SRC-UPLOAD-1',
                    Origin: origin,
                    Name: 'Doc',
                    Text: 'Raw SSN 123-45-6789',
                    ContextUser: env.contextUser,
                    Provider: env.provider,
                }),
            ).rejects.toThrow(/could not resolve Content Type 'CT-DOC'/);
            expect(env.items).toHaveLength(countBeforeFail);

            // 4. Fails closed when RedactionModeID does not exist among active MJ: Redaction Modes
            vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentTypeByID').mockReturnValue({
                ID: 'CT-DOC',
                Name: 'Document',
                RedactionModeID: '00000000-0000-4000-8000-999999999999',
            } as never);
            await expect(
                ContentUploadIngestor.IngestText({
                    ContentSourceID: 'SRC-UPLOAD-1',
                    Origin: origin,
                    Name: 'Doc',
                    Text: 'Raw SSN 123-45-6789',
                    ContextUser: env.contextUser,
                    Provider: env.provider,
                }),
            ).rejects.toThrow(/RedactionModeID/);
            expect(env.items).toHaveLength(countBeforeFail);
        });

        it('scrubs inline-text Discover children in PipelineProcessor before CommitChild saves them and fails closed on cascade errors (Cycle 3 F-3)', async () => {
            const redactModeID = 'FA7F2EAE-0713-40DD-9EA8-AEC33A80A6B5';
            MJPIIProtectionEngine.Instance.Configure({
                ModeResolver: new RedactionModeResolver({
                    Loader: async () => [
                        {
                            ID: redactModeID,
                            Name: 'Redact',
                            DriverClass: 'RedactPIIRedactionMode',
                            IsReversible: false,
                            DefaultConfig: '{"Template":"[REDACTED_{TYPE}]"}',
                            Status: 'Active',
                        },
                    ],
                }),
            });

            @RegisterClass(BasePipelineStage, 'InlineDiscoverTestF3')
            class InlineDiscoverTestF3 extends BasePipelineStage {
                public readonly Name = 'InlineDiscoverTestF3';
                public readonly Entity = 'Content Source' as const;
                public readonly StatusField: string | null = null;

                public async Run(record: WorkingRecord): Promise<StageOutcome> {
                    const child = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'entity:Records/42'));
                    child.Propose('Title', 'Record for alice@example.org', 7, 'Discover.Entity');
                    child.Propose('Text', 'Inline employee SSN 123-45-6789', 7, 'Discover.Entity');
                    child.MarkComplete();
                    record.AddChild(child);
                    return Outcome.Complete();
                }
            }
            void InlineDiscoverTestF3;

            const committedChildren: Array<{ Title: unknown; Text: unknown; Status: string }> = [];
            let failSourceLookup = false;
            const provider = {
                EntityByName: () => undefined,
                GetEntityObject: async () => ({ NewRecord: () => undefined, Save: async () => true, Delete: async () => true }),
                RunView: async (params: { EntityName: string }) => {
                    if (params.EntityName === 'MJ: Content Sources') {
                        if (failSourceLookup) {
                            return { Success: false, Results: [], ErrorMessage: 'Simulated DB timeout' };
                        }
                        return { Success: true, Results: [{ ID: 'SRC-INLINE-1', ContentTypeID: 'CT-1', RedactionModeID: redactModeID }] };
                    }
                    return { Success: true, Results: [] };
                },
            };

            const processor = new PipelineProcessor(
                { Stages: ['InlineDiscoverTestF3'], IsTest: false, Configuration: {} },
                {
                    Hydrator: () =>
                        ({
                            Hydrate: async () => new WorkingRecord(new WorkingRecordIdentity('Content Source', '', 'SRC-INLINE-1')),
                        }) as unknown as WorkingRecordHydrator,
                    Committer: () =>
                        ({
                            Commit: async () => ({ RecordID: 'SRC-INLINE-1', ColumnsWritten: [], Created: false }),
                            CommitChild: async (child: WorkingRecord, _d: unknown, _sf: string, status: string) => {
                                committedChildren.push({ Title: child.Get('Title'), Text: child.Get('Text'), Status: status });
                                return { RecordID: 'child-inline-1', ColumnsWritten: ['Text', 'Name'], Created: true };
                            },
                        }) as unknown as WorkingRecordCommitter,
                },
            );

            const ok = await processor.ProcessRecord(
                { EntityID: 'E-SOURCE', RecordID: 'SRC-INLINE-1' } as never,
                { ContextUser: { ID: 'USER-1' } as never, Provider: provider as never },
            );
            expect(ok.Status).toBe('Succeeded');
            expect(committedChildren).toHaveLength(1);
            expect(committedChildren[0].Text).toBe('Inline employee SSN [REDACTED_US_SSN]');
            expect(committedChildren[0].Title).toBe('Record for [REDACTED_EMAIL_ADDRESS]');
            expect(committedChildren[0].Status).toBe('Complete');

            // Cascade failure MUST fail closed without calling CommitChild with raw PII
            committedChildren.length = 0;
            failSourceLookup = true;
            const failed = await processor.ProcessRecord(
                { EntityID: 'E-SOURCE', RecordID: 'SRC-INLINE-1' } as never,
                { ContextUser: { ID: 'USER-1' } as never, Provider: provider as never },
            );
            expect(failed.Status).toBe('Failed');
            expect(committedChildren).toHaveLength(0);
        });

        it('scrubs Description on both create and unchanged-text refresh paths in IngestText, sharing the same vault and nulling Description on Quarantine (F-5)', async () => {
            const redactModeID = 'FA7F2EAE-0713-40DD-9EA8-AEC33A80A6B5';
            const pseudoModeID = '71C8431B-8AC9-4AC3-A106-308B135D29A3';
            const modeRows: RedactionModeRow[] = [
                {
                    ID: redactModeID,
                    Name: 'Redact',
                    DriverClass: 'RedactPIIRedactionMode',
                    IsReversible: false,
                    DefaultConfig: '{"Template":"[REDACTED_{TYPE}]"}',
                    Status: 'Active',
                },
                {
                    ID: pseudoModeID,
                    Name: 'Pseudonymize',
                    DriverClass: 'PseudonymizePIIRedactionMode',
                    IsReversible: true,
                    DefaultConfig: '{}',
                    Status: 'Active',
                },
            ];

            const key = randomBytes(32);
            const testCipher: IPIIVaultCipher = {
                async Encrypt(plaintext: string): Promise<string> {
                    const iv = randomBytes(12);
                    const cipher = createCipheriv('aes-256-gcm', key, iv);
                    const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
                    return `$ENC$test$AES-256-GCM$${iv.toString('base64')}$${enc.toString('base64')}$${cipher.getAuthTag().toString('base64')}`;
                },
                async Decrypt(ciphertext: string): Promise<string> {
                    const parts = ciphertext.split('$');
                    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parts[4], 'base64'));
                    decipher.setAuthTag(Buffer.from(parts[6], 'base64'));
                    return Buffer.concat([decipher.update(Buffer.from(parts[5], 'base64')), decipher.final()]).toString('utf8');
                },
            };
            const vaultMap = new Map<string, { VaultID: string; OwnerUserID?: string; CreatedAt: number; ExpiresAt?: number; Ciphertext: string }>();
            MJPIIProtectionEngine.Instance.Configure({
                ModeResolver: new RedactionModeResolver({ Loader: async () => modeRows }),
                VaultStorage: new EncryptedPIIVaultStorage({
                    EncryptionKeyID: 'test-key-f5',
                    Cipher: testCipher,
                    BackingStore: {
                        IsDurable: true,
                        Put: async (env) => {
                            vaultMap.set(env.VaultID, { ...env });
                        },
                        Get: async (id) => vaultMap.get(id),
                        Delete: async (id) => vaultMap.delete(id),
                        SweepExpired: async () => 0,
                        Clear: async () => vaultMap.clear(),
                    },
                }),
            });

            try {
                const env = createFakeEnvironment();
                const savedAttributes = new Map<string, Map<string, string>>();
                const baseGetEntity = (env.provider as { GetEntityObject: (name: string) => Promise<unknown> }).GetEntityObject;
                (env.provider as { GetEntityObject: (name: string) => Promise<unknown> }).GetEntityObject = vi.fn(
                    async (entityName: string) => {
                        if (entityName === 'MJ: Content Item Attributes') {
                            const row: Record<string, unknown> = {};
                            return new Proxy(
                                {
                                    NewRecord: () => undefined,
                                    Save: async () => {
                                        const cid = String(row['ContentItemID'] ?? '');
                                        let m = savedAttributes.get(cid);
                                        if (!m) {
                                            m = new Map();
                                            savedAttributes.set(cid, m);
                                        }
                                        m.set(String(row['Name']), String(row['Value']));
                                        return true;
                                    },
                                    Delete: async () => true,
                                },
                                {
                                    get: (t, prop: string) => (prop in t ? (t as Record<string, unknown>)[prop] : row[prop]),
                                    set: (_t, prop: string, val: unknown) => {
                                        row[prop] = val;
                                        return true;
                                    },
                                },
                            );
                        }
                        return baseGetEntity(entityName);
                    },
                );

                // 1. Create + refresh path under Redact -> Description scrubbed on BOTH create and refresh!
                let activeSourceModeID: string | null = redactModeID;
                vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentSourceByID').mockImplementation((id: string) => {
                    if (id === 'SRC-UPLOAD-1') {
                        return {
                            ID: 'SRC-UPLOAD-1',
                            ContentTypeID: 'CT-DOC',
                            ContentSourceTypeID: 'CST-UPLOAD',
                            ContentFileTypeID: 'CFT-PDF',
                            EntityDocumentID: 'ED-SPACE-ITEM',
                            VectorIndexID: 'VIDX-SOURCE',
                            RedactionModeID: activeSourceModeID,
                        } as never;
                    }
                    return undefined;
                });

                const created = await ContentUploadIngestor.IngestText({
                    ContentSourceID: 'SRC-UPLOAD-1',
                    Origin: origin,
                    Name: 'Note for alice@example.org',
                    Description: 'Summary covering SSN 123-45-6789 for alice@example.org',
                    Text: 'Clean document body with no PII.',
                    ContextUser: env.contextUser,
                    Provider: env.provider,
                });
                expect(created.Unchanged).toBe(false);
                const createdItem = env.items.find((i) => i.ID === created.ContentItemID)!;
                expect(createdItem.Description).toBe(
                    'Summary covering SSN [REDACTED_US_SSN] for [REDACTED_EMAIL_ADDRESS]',
                );
                expect(createdItem.Description).not.toContain('123-45-6789');
                expect(createdItem.Description).not.toContain('alice@example.org');

                // Unchanged text + updated Description containing new PII -> refreshTextItemTitle MUST scrub Description!
                const refreshed = await ContentUploadIngestor.IngestText({
                    ContentSourceID: 'SRC-UPLOAD-1',
                    Origin: origin,
                    Name: 'Renamed note for bob@example.org',
                    Description: 'Updated summary emailing carol@example.org',
                    Text: 'Clean document body with no PII.',
                    ContextUser: env.contextUser,
                    Provider: env.provider,
                });
                expect(refreshed.Unchanged).toBe(true);
                expect(createdItem.Name).toBe('Renamed note for [REDACTED_EMAIL_ADDRESS]');
                expect(createdItem.Description).toBe('Updated summary emailing [REDACTED_EMAIL_ADDRESS]');
                expect(createdItem.Description).not.toContain('carol@example.org');

                // 2. Pseudonymize mode -> Text, Name, and Description share ONE vault (coreference preserved on create & refresh)
                activeSourceModeID = pseudoModeID;
                const pseudoOrigin = { EntityName: 'MJ: Collaboration Space Items', RecordID: 'REC-PSEUDO-F5' };
                const pseudoCreated = await ContentUploadIngestor.IngestText({
                    ContentSourceID: 'SRC-UPLOAD-1',
                    Origin: pseudoOrigin,
                    Name: 'Profile for alice@example.org',
                    Description: 'Summary for alice@example.org and bob@example.org',
                    Text: 'Primary contact is alice@example.org.',
                    ContextUser: env.contextUser,
                    Provider: env.provider,
                });
                const pseudoItem = env.items.find((i) => i.ID === pseudoCreated.ContentItemID)!;
                const pseudoVaultID = savedAttributes.get(pseudoItem.ID)?.get('ScrubPII:VaultID');
                expect(pseudoVaultID).toBeTruthy();
                expect(pseudoItem.Text).toBe('Primary contact is [[PII:EMAIL_ADDRESS_1]].');
                expect(pseudoItem.Description).toBe(
                    'Summary for [[PII:EMAIL_ADDRESS_1]] and [[PII:EMAIL_ADDRESS_2]]',
                );
                const restoredDesc = await MJPIIProtectionEngine.Instance.RehydrateWithVaultID(
                    pseudoItem.Description!,
                    pseudoVaultID!,
                    env.contextUser,
                );
                expect(restoredDesc?.Text).toBe('Summary for alice@example.org and bob@example.org');

                // Refresh with unchanged Text and new email in Description -> persists updated vault & rehydrates cleanly
                const pseudoRefreshed = await ContentUploadIngestor.IngestText({
                    ContentSourceID: 'SRC-UPLOAD-1',
                    Origin: pseudoOrigin,
                    Name: 'Profile for alice@example.org',
                    Description: 'Summary for alice@example.org and dave@example.org',
                    Text: 'Primary contact is alice@example.org.',
                    ContextUser: env.contextUser,
                    Provider: env.provider,
                });
                expect(pseudoRefreshed.Unchanged).toBe(true);
                const refreshedVaultID = savedAttributes.get(pseudoItem.ID)?.get('ScrubPII:VaultID');
                expect(refreshedVaultID).toBeTruthy();
                expect(pseudoItem.Description).toBe(
                    'Summary for [[PII:EMAIL_ADDRESS_1]] and [[PII:EMAIL_ADDRESS_2]]',
                );
                const restoredRefreshedDesc = await MJPIIProtectionEngine.Instance.RehydrateWithVaultID(
                    pseudoItem.Description!,
                    refreshedVaultID!,
                    env.contextUser,
                );
                expect(restoredRefreshedDesc?.Text).toBe('Summary for alice@example.org and dave@example.org');

                // 3. Quarantine mode (via Extract process config) -> blanks Text, Name, AND sets Description to null!
                activeSourceModeID = null;
                const baseRunView = (env.provider as { RunView: (p: CapturedRunViewParams) => Promise<unknown> }).RunView;
                (env.provider as { RunView: (p: CapturedRunViewParams) => Promise<unknown> }).RunView = vi.fn(
                    async (params: CapturedRunViewParams) => {
                        if (params.EntityName === 'MJ: Record Processes') {
                            return {
                                Success: true,
                                Results: [
                                    {
                                        ID: CONTENT_PIPELINE_EXTRACT_PROCESS_ID,
                                        Status: 'Active',
                                        Configuration: JSON.stringify({
                                            Stages: ['Extract', 'ScrubPII'],
                                            Options: { PIIAction: 'Quarantine' },
                                        }),
                                        RedactionModeID: null,
                                    },
                                ],
                            };
                        }
                        return baseRunView(params);
                    },
                );

                const quarOrigin = { EntityName: 'MJ: Collaboration Space Items', RecordID: 'REC-QUAR-F5' };
                const quarRes = await ContentUploadIngestor.IngestText({
                    ContentSourceID: 'SRC-UPLOAD-1',
                    Origin: quarOrigin,
                    Name: 'Clean Title',
                    Description: 'Leaked SSN 123-45-6789 in description only',
                    Text: 'Completely clean body text.',
                    ContextUser: env.contextUser,
                    Provider: env.provider,
                });
                const quarItem = env.items.find((i) => i.ID === quarRes.ContentItemID)!;
                expect(quarItem.Text).toBeNull();
                expect(quarItem.Name).toBe('');
                expect(quarItem.Description).toBeNull();
                expect(quarItem.ExtractionStatus).toBe('Skipped');
                expect(quarItem.SegmentationStatus).toBe('Skipped');
            } finally {
                MJPIIProtectionEngine.Instance.ResetVaultStorageToDefault();
            }
        });

        it('applies explicit PIIAction, PIIProfile, and PIIEntityTypes configured on Content Pipeline — Extract to BOTH IngestText and inline-text Discover children (F-6)', async () => {
            const hipaaStage2Model: IPIIDecisionModel = {
                Name: 'TestHipaaModelF6',
                SupportsCandidateVerification: true,
                SupportsSpanExtraction: true,
                TrustTier: 'Local',
                VerifyCandidates: async (cands) =>
                    cands.map((c) => ({ CandidateIndex: c.CandidateIndex, IsPII: true, Confidence: 0.95 })),
                ExtractSpans: async (req) =>
                    req.Texts.map((t) =>
                        AnchorVerbatimSpans(t, [
                            { EntityType: 'PERSON', Value: 'Jane Doe', Score: 0.95 },
                            { EntityType: 'LOCATION', Value: 'Boston', Score: 0.92 },
                        ]),
                    ),
            };
            MJPIIProtectionEngine.Instance.Configure({ Stage2Model: hipaaStage2Model });

            try {
                // --- Path A: ContentUploadIngestor.IngestText with Source/Type RedactionModeID = null ---
                const env = createFakeEnvironment();
                const baseGetEntity = (env.provider as { GetEntityObject: (name: string) => Promise<unknown> }).GetEntityObject;
                (env.provider as { GetEntityObject: (name: string) => Promise<unknown> }).GetEntityObject = vi.fn(
                    async (entityName: string) => {
                        if (entityName === 'MJ: Content Item Attributes') {
                            return { NewRecord: () => undefined, Save: async () => true, Delete: async () => true };
                        }
                        return baseGetEntity(entityName);
                    },
                );
                let extractOptions: Record<string, unknown> = {
                    PIIAction: 'Quarantine',
                    PIIProfile: 'HIPAA_SafeHarbor',
                };
                let failExtractProcessLookup = false;
                const baseRunView = (env.provider as { RunView: (p: CapturedRunViewParams) => Promise<unknown> }).RunView;
                (env.provider as { RunView: (p: CapturedRunViewParams) => Promise<unknown> }).RunView = vi.fn(
                    async (params: CapturedRunViewParams) => {
                        if (params.EntityName === 'MJ: Record Processes') {
                            if (failExtractProcessLookup) {
                                return { Success: false, Results: [], ErrorMessage: 'Simulated Record Processes timeout' };
                            }
                            return {
                                Success: true,
                                Results: [
                                    {
                                        ID: CONTENT_PIPELINE_EXTRACT_PROCESS_ID,
                                        Status: 'Active',
                                        Configuration: JSON.stringify({
                                            Stages: ['Extract', 'ScrubPII'],
                                            Options: extractOptions,
                                        }),
                                        RedactionModeID: null,
                                    },
                                ],
                            };
                        }
                        return baseRunView(params);
                    },
                );

                // 1. Extract process has PIIAction='Quarantine', PIIProfile='HIPAA_SafeHarbor' -> IngestText quarantines PHI even with null Source/Type RedactionModeID!
                const quarPush = await ContentUploadIngestor.IngestText({
                    ContentSourceID: 'SRC-UPLOAD-1',
                    Origin: { EntityName: 'MJ: Collaboration Space Items', RecordID: 'REC-F6-QUAR' },
                    Name: 'Intake',
                    Description: 'Visit in Boston',
                    Text: 'Patient Jane Doe arrived for consultation.',
                    ContextUser: env.contextUser,
                    Provider: env.provider,
                });
                const quarItem = env.items.find((i) => i.ID === quarPush.ContentItemID)!;
                expect(quarItem.Text).toBeNull();
                expect(quarItem.Name).toBe('');
                expect(quarItem.Description).toBeNull();
                expect(quarItem.ExtractionStatus).toBe('Skipped');

                // 2. Extract process has PIIAction='Redact', PIIProfile='HIPAA_SafeHarbor', PIIEntityTypes=['PERSON'] -> honors PIIEntityTypes too!
                extractOptions = {
                    PIIAction: 'Redact',
                    PIIProfile: 'HIPAA_SafeHarbor',
                    PIIEntityTypes: ['PERSON'],
                };
                const redactPush = await ContentUploadIngestor.IngestText({
                    ContentSourceID: 'SRC-UPLOAD-1',
                    Origin: { EntityName: 'MJ: Collaboration Space Items', RecordID: 'REC-F6-REDACT' },
                    Name: 'Chart for Jane Doe',
                    Text: 'Patient Jane Doe lives in Boston.',
                    ContextUser: env.contextUser,
                    Provider: env.provider,
                });
                const redactItem = env.items.find((i) => i.ID === redactPush.ContentItemID)!;
                expect(redactItem.Text).toBe('Patient [REDACTED_PERSON] lives in Boston.');
                expect(redactItem.Name).toBe('Chart for [REDACTED_PERSON]');

                // 3. DB failure reading Extract process configuration MUST fail closed without saving raw PII!
                const itemsBeforeError = env.items.length;
                failExtractProcessLookup = true;
                await expect(
                    ContentUploadIngestor.IngestText({
                        ContentSourceID: 'SRC-UPLOAD-1',
                        Origin: { EntityName: 'MJ: Collaboration Space Items', RecordID: 'REC-F6-ERR' },
                        Name: 'Err',
                        Text: 'Patient Jane Doe',
                        ContextUser: env.contextUser,
                        Provider: env.provider,
                    }),
                ).rejects.toThrow(/Content Pipeline — Extract/);
                expect(env.items).toHaveLength(itemsBeforeError);

                // --- Path B: PipelineProcessor.scrubUnscrubbedInlineTextChildren during Discover (empty Discover Options) ---
                @RegisterClass(BasePipelineStage, 'InlineDiscoverTestF6')
                class InlineDiscoverTestF6 extends BasePipelineStage {
                    public readonly Name = 'InlineDiscoverTestF6';
                    public readonly Entity = 'Content Source' as const;
                    public readonly StatusField: string | null = null;

                    public async Run(record: WorkingRecord): Promise<StageOutcome> {
                        const child = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'entity:Patients/99'));
                        child.Propose('Title', 'Chart for Jane Doe', 7, 'Discover.Entity');
                        child.Propose('Text', 'Patient Jane Doe lives in Boston.', 7, 'Discover.Entity');
                        child.SetExtension('Pipeline', 'description', 'Summary for Jane Doe');
                        child.MarkComplete();
                        record.AddChild(child);
                        return Outcome.Complete();
                    }
                }
                void InlineDiscoverTestF6;

                let discoverExtractOptions: Record<string, unknown> = {
                    PIIAction: 'Quarantine',
                    PIIProfile: 'HIPAA_SafeHarbor',
                };
                let failDiscoverProcessLookup = false;
                const committedChildren: Array<{
                    Title: unknown;
                    Text: unknown;
                    Description: unknown;
                    Status: string;
                    ClearColumns: string[] | undefined;
                }> = [];

                const discoverProvider = {
                    EntityByName: () => undefined,
                    GetEntityObject: async () => ({ NewRecord: () => undefined, Save: async () => true, Delete: async () => true }),
                    RunView: async (params: { EntityName: string }) => {
                        if (params.EntityName === 'MJ: Record Processes') {
                            if (failDiscoverProcessLookup) {
                                return { Success: false, Results: [], ErrorMessage: 'Simulated Extract process DB error' };
                            }
                            return {
                                Success: true,
                                Results: [
                                    {
                                        ID: CONTENT_PIPELINE_EXTRACT_PROCESS_ID,
                                        Status: 'Active',
                                        Configuration: JSON.stringify({
                                            Stages: ['Extract', 'ScrubPII'],
                                            Options: discoverExtractOptions,
                                        }),
                                        RedactionModeID: null,
                                    },
                                ],
                            };
                        }
                        if (params.EntityName === 'MJ: Content Sources') {
                            return { Success: true, Results: [{ ID: 'SRC-DISC-F6', ContentTypeID: 'CT-1', RedactionModeID: null }] };
                        }
                        if (params.EntityName === 'MJ: Content Types') {
                            return { Success: true, Results: [{ ID: 'CT-1', RedactionModeID: null }] };
                        }
                        return { Success: true, Results: [] };
                    },
                };

                const runDiscover = async (discoverConfig: Record<string, unknown> = {}) => {
                    committedChildren.length = 0;
                    const processor = new PipelineProcessor(
                        { Stages: ['InlineDiscoverTestF6'], IsTest: false, Configuration: discoverConfig },
                        {
                            Hydrator: () =>
                                ({
                                    Hydrate: async () =>
                                        new WorkingRecord(new WorkingRecordIdentity('Content Source', '', 'SRC-DISC-F6')),
                                }) as unknown as WorkingRecordHydrator,
                            Committer: () =>
                                ({
                                    Commit: async () => ({ RecordID: 'SRC-DISC-F6', ColumnsWritten: [], Created: false }),
                                    CommitChild: async (child: WorkingRecord, _d: unknown, _sf: string, status: string) => {
                                        committedChildren.push({
                                            Title: child.Get('Title'),
                                            Text: child.Get('Text'),
                                            Description: child.GetExtension('Pipeline', 'description'),
                                            Status: status,
                                            ClearColumns: child.GetExtension<string[]>('Pipeline', 'clearColumns'),
                                        });
                                        return { RecordID: 'child-f6-1', ColumnsWritten: ['Text', 'Name'], Created: true };
                                    },
                                }) as unknown as WorkingRecordCommitter,
                        },
                    );
                    return processor.ProcessRecord(
                        { EntityID: 'E-SOURCE', RecordID: 'SRC-DISC-F6' } as never,
                        { ContextUser: { ID: 'USER-1' } as never, Provider: discoverProvider as never },
                    );
                };

                // B1. Discover with empty options inherits Extract's PIIAction='Quarantine' + PIIProfile='HIPAA_SafeHarbor'
                const discQuar = await runDiscover({});
                expect(discQuar.Status).toBe('Succeeded');
                expect(committedChildren).toHaveLength(1);
                expect(committedChildren[0].Status).toBe('Skipped');
                expect(committedChildren[0].Description).toBeNull();
                expect(committedChildren[0].ClearColumns).toEqual(
                    expect.arrayContaining(['Text', 'Name', 'Description', 'Checksum']),
                );

                // B2. Discover with empty options inherits Extract's PIIAction='Redact' + PIIProfile='HIPAA_SafeHarbor'
                discoverExtractOptions = {
                    PIIAction: 'Redact',
                    PIIProfile: 'HIPAA_SafeHarbor',
                };
                const discRedact = await runDiscover({});
                expect(discRedact.Status).toBe('Succeeded');
                expect(committedChildren).toHaveLength(1);
                expect(committedChildren[0].Status).toBe('Complete');
                expect(committedChildren[0].Text).toBe('Patient [REDACTED_PERSON] lives in [REDACTED_LOCATION].');
                expect(committedChildren[0].Title).toBe('Chart for [REDACTED_PERSON]');
                expect(committedChildren[0].Description).toBe('Summary for [REDACTED_PERSON]');

                // B3. Failure querying Extract process config fails closed without calling CommitChild with raw PII
                failDiscoverProcessLookup = true;
                const discFail = await runDiscover({});
                expect(discFail.Status).toBe('Failed');
                expect(committedChildren).toHaveLength(0);
            } finally {
                MJPIIProtectionEngine.Instance.ClearStage2Model();
            }
        });

        it('replaces the Content Item when reversible PIIEntityTypes are tightened between identical IngestText pushes (Cycle 2 F-2)', async () => {
            const key = randomBytes(32);
            const testCipher: IPIIVaultCipher = {
                async Encrypt(plaintext: string): Promise<string> {
                    const iv = randomBytes(12);
                    const cipher = createCipheriv('aes-256-gcm', key, iv);
                    const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
                    return `$ENC$test$AES-256-GCM$${iv.toString('base64')}$${enc.toString('base64')}$${cipher.getAuthTag().toString('base64')}`;
                },
                async Decrypt(ciphertext: string): Promise<string> {
                    const parts = ciphertext.split('$');
                    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parts[4], 'base64'));
                    decipher.setAuthTag(Buffer.from(parts[6], 'base64'));
                    return Buffer.concat([decipher.update(Buffer.from(parts[5], 'base64')), decipher.final()]).toString('utf8');
                },
            };
            const vaultMap = new Map<string, { VaultID: string; OwnerUserID?: string; CreatedAt: number; ExpiresAt?: number; Ciphertext: string }>();
            MJPIIProtectionEngine.Instance.Configure({
                VaultStorage: new EncryptedPIIVaultStorage({
                    EncryptionKeyID: 'test-key-cycle2-f2',
                    Cipher: testCipher,
                    BackingStore: {
                        IsDurable: true,
                        Put: async (env) => {
                            vaultMap.set(env.VaultID, { ...env });
                        },
                        Get: async (id) => vaultMap.get(id),
                        Delete: async (id) => vaultMap.delete(id),
                        SweepExpired: async () => 0,
                        Clear: async () => vaultMap.clear(),
                    },
                }),
            });

            try {
                const env = createFakeEnvironment();
                const savedAttributes = new Map<string, Map<string, string>>();
                const baseGetEntity = (env.provider as { GetEntityObject: (name: string) => Promise<unknown> }).GetEntityObject;
                (env.provider as { GetEntityObject: (name: string) => Promise<unknown> }).GetEntityObject = vi.fn(
                    async (entityName: string) => {
                        if (entityName === 'MJ: Content Item Attributes') {
                            const row: Record<string, unknown> = {};
                            return new Proxy(
                                {
                                    NewRecord: () => undefined,
                                    Save: async () => {
                                        const cid = String(row['ContentItemID'] ?? '');
                                        let m = savedAttributes.get(cid);
                                        if (!m) {
                                            m = new Map();
                                            savedAttributes.set(cid, m);
                                        }
                                        m.set(String(row['Name']), String(row['Value']));
                                        return true;
                                    },
                                    Delete: async () => true,
                                },
                                {
                                    get: (t, prop: string) => (prop in t ? (t as Record<string, unknown>)[prop] : row[prop]),
                                    set: (_t, prop: string, val: unknown) => {
                                        row[prop] = val;
                                        return true;
                                    },
                                },
                            );
                        }
                        return baseGetEntity(entityName);
                    },
                );

                let activeEntityTypes: string[] = ['PHONE_NUMBER'];
                const baseRunView = (env.provider as { RunView: (p: CapturedRunViewParams) => Promise<unknown> }).RunView;
                (env.provider as { RunView: (p: CapturedRunViewParams) => Promise<unknown> }).RunView = vi.fn(
                    async (params: CapturedRunViewParams) => {
                        if (params.EntityName === 'MJ: Record Processes') {
                            return {
                                Success: true,
                                Results: [
                                    {
                                        ID: CONTENT_PIPELINE_EXTRACT_PROCESS_ID,
                                        Status: 'Active',
                                        Configuration: JSON.stringify({
                                            Stages: ['Extract', 'ScrubPII'],
                                            Options: {
                                                PIIAction: 'Pseudonymize',
                                                PIIEntityTypes: activeEntityTypes,
                                            },
                                        }),
                                        RedactionModeID: null,
                                    },
                                ],
                            };
                        }
                        return baseRunView(params);
                    },
                );

                const tightenOrigin = { EntityName: 'MJ: Collaboration Space Items', RecordID: 'REC-TIGHTEN-F2' };
                const rawText = 'Call 415-555-2671 or mail alice@example.org';

                // 1. Initial reversible push with [PHONE_NUMBER] only
                const first = await ContentUploadIngestor.IngestText({
                    ContentSourceID: 'SRC-UPLOAD-1',
                    Origin: tightenOrigin,
                    Name: 'Contact Note',
                    Text: rawText,
                    ContextUser: env.contextUser,
                    Provider: env.provider,
                });
                expect(first.Unchanged).toBe(false);
                const firstItem = env.items.find((i) => i.ID === first.ContentItemID)!;
                expect(firstItem.Text).toBe('Call [[PII:PHONE_NUMBER_1]] or mail alice@example.org');
                expect(savedAttributes.get(first.ContentItemID)?.get('ScrubPII:FindingsCount')).toBe('1');

                // 2. Tighten policy to [PHONE_NUMBER, EMAIL_ADDRESS] and re-push identical raw text
                activeEntityTypes = ['PHONE_NUMBER', 'EMAIL_ADDRESS'];
                const second = await ContentUploadIngestor.IngestText({
                    ContentSourceID: 'SRC-UPLOAD-1',
                    Origin: tightenOrigin,
                    Name: 'Contact Note',
                    Text: rawText,
                    ContextUser: env.contextUser,
                    Provider: env.provider,
                });
                expect(second.Unchanged).toBe(false);
                expect(second.ReplacedContentItemID).toBe(first.ContentItemID);
                expect(second.ContentItemID).not.toBe(first.ContentItemID);

                const secondItem = env.items.find((i) => i.ID === second.ContentItemID)!;
                expect(secondItem.Text).toBe('Call [[PII:PHONE_NUMBER_1]] or mail [[PII:EMAIL_ADDRESS_1]]');
                expect(secondItem.Text).not.toContain('alice@example.org');
                expect(secondItem.Text).not.toContain('415-555-2671');

                const secondAttrs = savedAttributes.get(second.ContentItemID)!;
                expect(secondAttrs.get('ScrubPII:FindingsCount')).toBe('2');
                expect(JSON.parse(secondAttrs.get('ScrubPII:EntityTypes') ?? '[]')).toEqual(
                    expect.arrayContaining(['PHONE_NUMBER', 'EMAIL_ADDRESS']),
                );
                const secondVaultID = secondAttrs.get('ScrubPII:VaultID');
                expect(secondVaultID).toBeTruthy();
                const restored = await MJPIIProtectionEngine.Instance.RehydrateWithVaultID(
                    secondItem.Text!,
                    secondVaultID!,
                    env.contextUser,
                );
                expect(restored?.Text).toBe(rawText);

                // 3. Re-push identical raw text under the SAME tightened policy -> remains idempotent (Unchanged=true)
                const third = await ContentUploadIngestor.IngestText({
                    ContentSourceID: 'SRC-UPLOAD-1',
                    Origin: tightenOrigin,
                    Name: 'Contact Note',
                    Text: rawText,
                    ContextUser: env.contextUser,
                    Provider: env.provider,
                });
                expect(third.Unchanged).toBe(true);
                expect(third.ContentItemID).toBe(second.ContentItemID);
            } finally {
                MJPIIProtectionEngine.Instance.ResetVaultStorageToDefault();
            }
        });
    });

    it('Sync and Discover over an Upload source return Skipped, mark zero existing uploaded items for deletion, and stamp LastDiscoveredAt / LastSyncedAt', async () => {
        vi.spyOn(ContentSourceConfigurationResolver.prototype, 'Resolve').mockResolvedValue({
            ContentSourceID: 'SRC-UPLOAD-1',
            URL: '',
            Settings: {},
            DriverClass: 'AutotagUpload',
            Parameters: {},
            Configuration: {},
            TypeConfiguration: {},
            Problems: [],
            IsValid: true,
        } as never);

        const markedForDelete: string[] = [];
        let hydratedSyncRecord: WorkingRecord | undefined;
        let hydratedDiscoverRecord: WorkingRecord | undefined;
        const commit = vi.fn(async () => ({ RecordID: 'SRC-UPLOAD-1', ColumnsWritten: [], Created: false }));

        const syncProcessor = new PipelineProcessor(
            { Stages: ['Discover'], IsTest: false, Configuration: { Mode: 'Sync' } },
            {
                Hydrator: () =>
                    ({
                        Hydrate: async () => {
                            hydratedSyncRecord = new WorkingRecord(
                                new WorkingRecordIdentity('Content Source', '', 'SRC-UPLOAD-1'),
                            );
                            return hydratedSyncRecord;
                        },
                    }) as unknown as WorkingRecordHydrator,
                Committer: () => ({ Commit: commit }) as unknown as WorkingRecordCommitter,
            },
        );

        const syncResult = await syncProcessor.ProcessRecord(
            { EntityID: 'E-SOURCE', RecordID: 'SRC-UPLOAD-1' } as never,
            {
                ContextUser: {} as never,
                Provider: {
                    EntityByName: () => ({ ID: 'E-ITEM' }),
                    RunView: async () => ({
                        Success: true,
                        Results: [
                            { ID: 'ITEM-UPLOAD-1', URL: UploadItemURL('FILE-1'), __mj_CreatedAt: new Date('2026-10-01T00:00:00Z') },
                        ],
                    }),
                    GetEntityObject: async () => ({
                        InnerLoad: async (ck: { KeyValuePairs: { Value: string }[] }) => {
                            markedForDelete.push(ck.KeyValuePairs[0].Value);
                            return true;
                        },
                        Set: () => {},
                        Save: async () => true,
                    }),
                } as never,
            } as never,
        );

        expect(syncResult.Status).toBe('Skipped');
        expect(markedForDelete).toEqual([]);
        const syncColumns = hydratedSyncRecord?.GetExtension<Record<string, unknown>>('Pipeline', 'columns');
        expect(syncColumns?.LastDiscoveredAt).toBeInstanceOf(Date);
        expect(syncColumns?.LastSyncedAt).toBeInstanceOf(Date);

        const discoverProcessor = new PipelineProcessor(
            { Stages: ['Discover'], IsTest: false, Configuration: {} },
            {
                Hydrator: () =>
                    ({
                        Hydrate: async () => {
                            hydratedDiscoverRecord = new WorkingRecord(
                                new WorkingRecordIdentity('Content Source', '', 'SRC-UPLOAD-1'),
                            );
                            return hydratedDiscoverRecord;
                        },
                    }) as unknown as WorkingRecordHydrator,
                Committer: () => ({ Commit: commit }) as unknown as WorkingRecordCommitter,
            },
        );

        const discoverResult = await discoverProcessor.ProcessRecord(
            { EntityID: 'E-SOURCE', RecordID: 'SRC-UPLOAD-1' } as never,
            { ContextUser: {} as never, Provider: {} as never } as never,
        );

        expect(discoverResult.Status).toBe('Skipped');
        const discoverColumns = hydratedDiscoverRecord?.GetExtension<Record<string, unknown>>('Pipeline', 'columns');
        expect(discoverColumns?.ForceDiscovery).toBe(false);
        expect(discoverColumns?.LastDiscoveredAt).toBeInstanceOf(Date);
    });
});
