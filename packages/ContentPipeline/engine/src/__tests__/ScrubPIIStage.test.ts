import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EntityInfo, type IMetadataProvider, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { KnowledgeHubMetadataEngine, type MJContentSourceEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import {
    BasePipelineStage,
    FatalStageError,
    Outcome,
    type StageContext,
    type StageOutcome,
    TransientStageError,
    WorkingRecord,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import type { RecordProcessorContext, RecordRef } from '@memberjunction/record-set-processor-base';
import {
    type IPIIDecisionModel,
    type IPIIRedactionOperator,
    type PIIOperatorApplyContext,
    PIIProtectionEngine,
    PIIStage2FailedClosedError,
} from '@memberjunction/pii-protection';
import {
    BasePIIRedactionMode,
    CreateEphemeralAes256GcmCipher,
    EncryptedPIIVaultStorage,
    type EncryptedVaultEnvelope,
    type IEncryptedVaultBackingStore,
    MJPIIProtectionEngine,
    PIIVaultStorageNotConfiguredError,
    RedactionModeResolver,
    type RedactionModeRow,
    UserSettingsEncryptedVaultStore,
} from '@memberjunction/pii-protection-mj';
import { PipelineProcessor, type StorageFactories } from '../PipelineProcessor.js';
import { WorkingRecordCommitter } from '../WorkingRecordCommitter.js';
import {
    SCRUB_PII_ACTION_ATTRIBUTE,
    SCRUB_PII_ENTITY_TYPES_ATTRIBUTE,
    SCRUB_PII_FINDINGS_COUNT_ATTRIBUTE,
    SCRUB_PII_PRIOR_VAULT_UNRECOVERABLE_ATTRIBUTE,
    SCRUB_PII_QUARANTINED_ATTRIBUTE,
    SCRUB_PII_STAGE,
    SCRUB_PII_VAULT_ID_ATTRIBUTE,
    ScrubPIIStage,
} from '../stages/ScrubPIIStage.js';

@RegisterClass(BasePIIRedactionMode, 'CPCustomMaskRedactionMode')
class CPCustomMaskRedactionMode extends BasePIIRedactionMode {
    public readonly OperatorName = 'cp_custom_mask';
    public readonly IsReversible = false;

    public ToOperator(): IPIIRedactionOperator {
        return {
            Name: this.OperatorName,
            IsReversible: false,
            Apply: (ctx: PIIOperatorApplyContext) => `<CP:${ctx.EntityType}>`,
        };
    }
}

/** In-memory durable test backing store (`IsDurable = true`) for verifying encrypted vault persistence. */
class DurableTestVaultBackingStore implements IEncryptedVaultBackingStore {
    public readonly IsDurable = true;
    public readonly Map = new Map<string, EncryptedVaultEnvelope>();

    public async Put(envelope: EncryptedVaultEnvelope): Promise<void> {
        this.Map.set(envelope.VaultID, { ...envelope });
    }
    public async Get(vaultID: string): Promise<EncryptedVaultEnvelope | undefined> {
        const found = this.Map.get(vaultID);
        return found ? { ...found } : undefined;
    }
    public async Delete(vaultID: string): Promise<boolean> {
        return this.Map.delete(vaultID);
    }
    public async SweepExpired(nowMs: number): Promise<number> {
        let count = 0;
        for (const [id, env] of this.Map.entries()) {
            if (env.ExpiresAt !== undefined && nowMs >= env.ExpiresAt) {
                this.Map.delete(id);
                count++;
            }
        }
        return count;
    }
    public async Clear(): Promise<void> {
        this.Map.clear();
    }
}

/** Stub downstream Segment stage for PipelineProcessor chain tests. */
let segmentRunCount = 0;
let segmentObservedText: string | null = null;

@RegisterClass(BasePipelineStage, 'ScrubTestSegment')
class ScrubTestSegmentStage extends BasePipelineStage {
    public readonly Name = 'ScrubTestSegment';
    public readonly Entity = 'Content Item' as const;
    public readonly StatusField = 'SegmentationStatus';

    public async Run(record: WorkingRecord): Promise<StageOutcome> {
        segmentRunCount++;
        segmentObservedText = record.Get('Text') as string | null;
        const chunk = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', `${record.Identity.Key}#1`, 'chunk-1'));
        chunk.Propose('Text', segmentObservedText ?? '', 6, 'ScrubTestSegment');
        record.AddChild(chunk);
        return Outcome.Complete();
    }
}

/** Stub upstream Extract stage for ['Extract', 'ScrubPII'] chain tests. */
@RegisterClass(BasePipelineStage, 'ScrubTestExtract')
class ScrubTestExtractStage extends BasePipelineStage {
    public readonly Name = 'ScrubTestExtract';
    public readonly Entity = 'Content Item' as const;
    public readonly StatusField = 'ExtractionStatus';

    public async Run(record: WorkingRecord): Promise<StageOutcome> {
        record.Propose('Title', 'Extracted alice@example.org', 6, 'ScrubTestExtract');
        record.Propose('Text', 'Extracted body SSN 123-45-6789', 6, 'ScrubTestExtract');
        record.SetExtension('Pipeline', 'checksum', 'a'.repeat(64));
        return Outcome.Complete();
    }
}

/** Stub container splitter stage producing a direct child AND a nested inner container with a grandchild (F-1, F-3). */
@RegisterClass(BasePipelineStage, 'ScrubTestNestedSplitter')
class ScrubTestNestedSplitterStage extends BasePipelineStage {
    public readonly Name = 'ScrubTestNestedSplitter';
    public readonly Entity = 'Content Item' as const;
    public readonly StatusField = 'ExtractionStatus';

    public async Run(record: WorkingRecord): Promise<StageOutcome> {
        record.MarkComplete();

        // Direct child (intentionally does NOT set Pipeline.contentSourceID — PipelineProcessor must propagate it)
        const directChild = new WorkingRecord(
            new WorkingRecordIdentity('Content Item', `${record.Identity.EphemeralID}#member-1.txt`)
        );
        directChild.Propose('Title', 'Member 1 alice@example.org', 6, 'ScrubTestNestedSplitter');
        directChild.Propose('Text', 'Direct child SSN 123-45-6789', 6, 'ScrubTestNestedSplitter');
        record.AddChild(directChild);

        // Nested archive container containing a grandchild leaf document
        const nestedContainer = new WorkingRecord(
            new WorkingRecordIdentity('Content Item', `${record.Identity.EphemeralID}#inner.zip`)
        );
        nestedContainer.MarkComplete();

        const grandChild = new WorkingRecord(
            new WorkingRecordIdentity('Content Item', `${record.Identity.EphemeralID}#inner.zip#deep.txt`)
        );
        grandChild.Propose('Title', 'Deep doc bob@example.org', 6, 'ScrubTestNestedSplitter');
        grandChild.Propose('Text', 'Grandchild SSN 234-56-7890', 6, 'ScrubTestNestedSplitter');
        nestedContainer.AddChild(grandChild);

        record.AddChild(nestedContainer);
        return Outcome.Complete('Expanded container with nested archive');
    }
}

/** Flaky downstream Segment stage that fails once with TransientStageError, then succeeds (F-3). */
let flakySegmentAttempts = 0;

@RegisterClass(BasePipelineStage, 'ScrubTestFlakySegment')
class ScrubTestFlakySegmentStage extends BasePipelineStage {
    public readonly Name = 'ScrubTestFlakySegment';
    public readonly Entity = 'Content Item' as const;
    public readonly StatusField = 'SegmentationStatus';

    public async Run(record: WorkingRecord): Promise<StageOutcome> {
        flakySegmentAttempts++;
        if (flakySegmentAttempts === 1) {
            throw new TransientStageError('Simulated transient segment failure');
        }
        const chunk = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', `${record.Identity.Key}#1`, 'chunk-1'));
        chunk.Propose('Text', String(record.Get('Text') ?? ''), 6, 'ScrubTestFlakySegment');
        record.AddChild(chunk);
        return Outcome.Complete();
    }
}

const MODE_ROWS: RedactionModeRow[] = [
    {
        ID: 'FA7F2EAE-0713-40DD-9EA8-AEC33A80A6B5',
        Name: 'Redact',
        DriverClass: 'RedactPIIRedactionMode',
        IsReversible: false,
        DefaultConfig: '{"Template":"[REDACTED_{TYPE}]"}',
        Status: 'Active',
    },
    {
        ID: 'E26B780D-D5E6-4525-BB5D-1FFFE421B781',
        Name: 'Mask',
        DriverClass: 'MaskPIIRedactionMode',
        IsReversible: false,
        DefaultConfig: '{"MaskChar":"*","MaskVisibleTailChars":4}',
        Status: 'Active',
    },
    {
        ID: 'F82594DD-C7BE-42DC-B62A-F6434DC5DC23',
        Name: 'Pseudonymize',
        DriverClass: 'PseudonymizePIIRedactionMode',
        IsReversible: true,
        DefaultConfig: '{"UnknownTokenBehavior":"KeepLiteral"}',
        Status: 'Active',
    },
    {
        ID: 'DEADBEEF-0000-4000-8000-000000000001',
        Name: 'CustomCP',
        DriverClass: 'CPCustomMaskRedactionMode',
        IsReversible: false,
        Status: 'Active',
    },
];

const ITEM_FIELDS = [
    'ID',
    'URL',
    'Name',
    'Text',
    'Checksum',
    'FieldConfidence',
    'ExtractionStatus',
    'TaggingStatus',
    'SegmentationStatus',
    'EmbeddingStatus',
    'DeleteStatus',
    'RetryCount',
    'RetryAfter',
];

function makeRecord(id: string, title: string, text: string, sourceID = 'src-1'): WorkingRecord {
    const rec = new WorkingRecord(new WorkingRecordIdentity('Content Item', `https://x.test/${id}`, id));
    rec.Restore('Title', title, 5, 'Extract');
    rec.Restore('Text', text, 5, 'Extract');
    rec.SetExtension('Pipeline', 'contentSourceID', sourceID);
    return rec;
}

const TEST_USER = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Admin' } as unknown as UserInfo;

function makeContext(config: Record<string, unknown> = {}, isTest = false, provider: unknown = {}): StageContext {
    return {
        ContextUser: TEST_USER,
        Provider: provider as IMetadataProvider,
        Configuration: config,
        IsTest: isTest,
        Signal: new AbortController().signal,
        ReportProgress: () => undefined,
        Log: { Info: () => undefined, Warning: () => undefined, Error: () => undefined },
        ResolveAccess: async () => null,
    };
}

/** Builds a realistic in-memory MJ provider supporting Content Items, Content Item Attributes, Chunks, and Sources/Types. */
function makeInMemoryPipelineProvider(options: {
    storedItem: Record<string, unknown>;
    liveChunks?: Array<Record<string, unknown>>;
    sourceRow?: { ID: string; ContentTypeID: string; RedactionModeID: string | null } | 'FAIL';
    typeRow?: { ID: string; RedactionModeID: string | null } | 'FAIL';
}) {
    const attributes = new Map<string, Record<string, unknown>>();
    const savedChunks: Array<Record<string, unknown>> = [];
    const deletedChunkMarks: string[] = [];

    const wrapEntity = (backing: Record<string, unknown>, fieldNames: string[], onDelete?: () => void) => {
        const target: Record<string, unknown> = {
            Fields: fieldNames.map((Name) => ({ Name })),
            InnerLoad: async () => true,
            Load: async () => true,
            Save: async () => {
                if (backing['__entity'] === 'MJ: Content Item Attributes') {
                    attributes.set(String(backing['Name']), { ...backing });
                } else if (backing['__entity'] === 'MJ: Content Item Chunks') {
                    if (backing['DeleteStatus'] === 'Pending') {
                        deletedChunkMarks.push(String(backing['ID']));
                    } else {
                        savedChunks.push({ ...backing });
                    }
                }
                return true;
            },
            Delete: async () => {
                onDelete?.();
                return true;
            },
            NewRecord: () => undefined,
        };
        return new Proxy(target, {
            get: (t, prop: string) => (prop in t ? t[prop] : backing[prop]),
            set: (t, prop: string, value: unknown) => {
                if (prop in t) {
                    t[prop] = value;
                } else {
                    backing[prop] = value;
                }
                return true;
            },
        });
    };

    const provider = {
        EntityByName: () => undefined,
        GetEntityObject: async (entityName: string) => {
            if (entityName === 'MJ: Content Items') {
                return wrapEntity(options.storedItem, ITEM_FIELDS);
            }
            if (entityName === 'MJ: Content Item Attributes') {
                const row: Record<string, unknown> = { __entity: 'MJ: Content Item Attributes' };
                return wrapEntity(row, ['ID', 'ContentItemID', 'Name', 'Value'], () => {
                    attributes.delete(String(row['Name']));
                });
            }
            if (entityName === 'MJ: Content Item Chunks') {
                const existingLive = (options.liveChunks ?? [])[0];
                const row: Record<string, unknown> = existingLive
                    ? { ...existingLive, __entity: 'MJ: Content Item Chunks' }
                    : { __entity: 'MJ: Content Item Chunks', ID: 'chunk-new' };
                return wrapEntity(row, ['ID', 'ContentItemID', 'Text', 'TaggingStatus', 'EmbeddingStatus', 'DeleteStatus', 'FieldConfidence']);
            }
            return wrapEntity({ __entity: entityName }, ['ID']);
        },
        RunView: async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: Content Sources') {
                if (options.sourceRow === 'FAIL') {
                    return { Success: false, Results: [], ErrorMessage: 'Simulated DB error reading ContentSource' };
                }
                return {
                    Success: true,
                    Results: options.sourceRow ? [options.sourceRow] : [],
                };
            }
            if (params.EntityName === 'MJ: Content Types') {
                if (options.typeRow === 'FAIL') {
                    return { Success: false, Results: [], ErrorMessage: 'Simulated DB error reading ContentType' };
                }
                return {
                    Success: true,
                    Results: options.typeRow ? [options.typeRow] : [],
                };
            }
            if (params.EntityName === 'MJ: Content Item Attributes') {
                const rows = Array.from(attributes.values()).map((attr) =>
                    wrapEntity(attr, ['ID', 'ContentItemID', 'Name', 'Value'], () => {
                        attributes.delete(String(attr['Name']));
                    })
                );
                return { Success: true, Results: rows };
            }
            if (params.EntityName === 'MJ: Content Item Chunks') {
                return { Success: true, Results: options.liveChunks ?? [] };
            }
            return { Success: true, Results: [{ ID: options.storedItem['ID'] }] };
        },
    };

    return {
        provider: provider as unknown as IMetadataProvider,
        attributes,
        savedChunks,
        deletedChunkMarks,
    };
}

describe('ScrubPIIStage', () => {
    void CPCustomMaskRedactionMode;
    void ScrubTestSegmentStage;
    void ScrubTestExtractStage;
    void ScrubTestNestedSplitterStage;
    void ScrubTestFlakySegmentStage;

    let durableBacking: DurableTestVaultBackingStore;
    let encryptedStorage: EncryptedPIIVaultStorage;

    beforeEach(() => {
        segmentRunCount = 0;
        segmentObservedText = null;
        flakySegmentAttempts = 0;
        durableBacking = new DurableTestVaultBackingStore();
        encryptedStorage = new EncryptedPIIVaultStorage({
            EncryptionKeyID: '85B814C8-A01B-4AE3-A252-DC9D54C914C7',
            Cipher: CreateEphemeralAes256GcmCipher(),
            BackingStore: durableBacking,
        });
        MJPIIProtectionEngine.Instance.Configure({
            VaultStorage: encryptedStorage,
            ModeResolver: new RedactionModeResolver({ Loader: async () => MODE_ROWS }),
        });
    });

    afterEach(() => {
        MJPIIProtectionEngine.Instance.ResetVaultStorageToDefault();
    });

    it('registers under BasePipelineStage "ScrubPII" with IsolatesRetryState=false and proper Declaration (F-2)', () => {
        const resolved = BasePipelineStage.Resolve(SCRUB_PII_STAGE);
        expect(resolved).toBeInstanceOf(ScrubPIIStage);
        expect(resolved!.IsolatesRetryState).toBe(false);
        expect(resolved!.Declaration.Reads).toEqual(['Text', 'Title']);
        expect(resolved!.Declaration.Writes).toEqual(['Text', 'Title']);
        expect(resolved!.Declaration.WritesExtensions).toContain('ScrubPII.vaultId');
    });

    it('mode Off passes through with Outcome.Complete without modifying text (F-1)', async () => {
        const stage = new ScrubPIIStage();
        const rec = makeRecord('r-off', 'Alice alice@example.org', 'SSN 123-45-6789');
        const outcome = await stage.Run(rec, makeContext({ PIIAction: 'Off' }));

        expect(outcome.Status).toBe('Complete');
        expect(rec.Get('Text')).toBe('SSN 123-45-6789');
        expect(rec.GetExtension('ScrubPII', 'action')).toBe('Off');
    });

    it('PipelineProcessor ["ScrubPII", "Segment"] with Off runs Segment and marks ZERO live chunks for deletion (F-1)', async () => {
        const storedItem: Record<string, unknown> = {
            ID: 'item-1',
            URL: 'https://x.test/item-1',
            Name: 'Public Guide',
            Text: 'No PII policy configured on this source.',
            ExtractionStatus: 'Complete',
            TaggingStatus: 'Complete',
            SegmentationStatus: 'Pending',
            EmbeddingStatus: 'Pending',
        };
        const liveChunks = [{ ID: 'chunk-1', ContentItemID: 'item-1', DeleteStatus: null }];
        const env = makeInMemoryPipelineProvider({
            storedItem,
            liveChunks,
            sourceRow: { ID: 'src-1', ContentTypeID: 'type-1', RedactionModeID: null },
            typeRow: { ID: 'type-1', RedactionModeID: null },
        });

        const factories: StorageFactories = {
            Hydrator: () => ({ Hydrate: async () => makeRecord('item-1', 'Public Guide', 'No PII policy configured on this source.', 'src-1') } as never),
            Committer: (prov, user) => new WorkingRecordCommitter(prov, user),
        };

        const processor = new PipelineProcessor(
            { Stages: [SCRUB_PII_STAGE, 'ScrubTestSegment'], IsTest: false, Configuration: {} },
            factories
        );
        const ref: RecordRef = { RecordID: 'item-1', EntityID: 'content-item-entity' };
        const ctx: RecordProcessorContext = { Provider: env.provider, ContextUser: TEST_USER };

        const result = await processor.ProcessRecord(ref, ctx);

        expect(result.Status).toBe('Succeeded');
        expect(segmentRunCount).toBe(1);
        expect(storedItem['SegmentationStatus']).toBe('Complete');
        expect(env.deletedChunkMarks).toEqual([]);
    });

    it('loadSourceCascade throws TransientStageError on ContentSource or ContentType failure and does NOT cache failures (F-1)', async () => {
        const storedItem: Record<string, unknown> = {
            ID: 'item-fail',
            URL: 'https://x.test/item-fail',
            Name: 'Sensitive Doc',
            Text: 'SSN 123-45-6789',
            SegmentationStatus: 'Pending',
            RetryCount: 0,
            RetryAfter: null,
        };

        // 1. ContentSource lookup fails -> Retry, Segment does NOT run
        const failSourceEnv = makeInMemoryPipelineProvider({
            storedItem,
            sourceRow: 'FAIL',
        });
        const factories: StorageFactories = {
            Hydrator: () => ({ Hydrate: async () => makeRecord('item-fail', 'Sensitive Doc', 'SSN 123-45-6789', 'src-fail') } as never),
            Committer: (prov, user) => new WorkingRecordCommitter(prov, user),
        };
        const procFailSource = new PipelineProcessor(
            { Stages: [SCRUB_PII_STAGE, 'ScrubTestSegment'], IsTest: false, Configuration: {} },
            factories
        );
        const resSourceFail = await procFailSource.ProcessRecord(
            { RecordID: 'item-fail', EntityID: 'content-item-entity' },
            { Provider: failSourceEnv.provider, ContextUser: TEST_USER }
        );
        expect(resSourceFail.Status).toBe('Failed');
        expect(resSourceFail.FailureKind).toBe('Transient');
        expect(segmentRunCount).toBe(0);

        // 2. ContentType lookup fails -> throws TransientStageError and does NOT cache null
        const stage = new ScrubPIIStage();
        let typeCalls = 0;
        const providerFlakyType = {
            RunView: async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Content Sources') {
                    return { Success: true, Results: [{ ID: 'src-2', ContentTypeID: 'type-flaky', RedactionModeID: null }] };
                }
                typeCalls++;
                if (typeCalls === 1) {
                    return { Success: false, Results: [], ErrorMessage: 'Transient ContentType timeout' };
                }
                return { Success: true, Results: [{ ID: 'type-flaky', RedactionModeID: MODE_ROWS[0].ID }] };
            },
        };
        const rec = makeRecord('r-flaky', 'Title', 'SSN 123-45-6789', 'src-2');
        await expect(stage.Run(rec, makeContext({}, false, providerFlakyType))).rejects.toBeInstanceOf(
            TransientStageError
        );

        // Second attempt after recovery MUST re-query and apply Redact (was NOT cached as null!)
        const secondOutcome = await stage.Run(rec, makeContext({}, false, providerFlakyType));
        expect(secondOutcome.Status).toBe('Complete');
        expect(rec.Get('Text')).toBe('SSN [REDACTED_US_SSN]');
    });

    it('commits scrubbed Text/Title and durably persists VaultID & findings metadata when ScrubPII is terminal (["ScrubPII"] & ["Extract", "ScrubPII"]) (F-2)', async () => {
        // 1. Terminal ["ScrubPII"] with Pseudonymize
        const storedStandalone: Record<string, unknown> = {
            ID: 'item-term',
            URL: 'https://x.test/item-term',
            Name: 'User alice@example.org',
            Text: 'Email alice@example.org SSN 123-45-6789',
            ExtractionStatus: 'Complete',
            TaggingStatus: 'Pending',
            SegmentationStatus: 'Pending',
            EmbeddingStatus: 'Pending',
        };
        const envStandalone = makeInMemoryPipelineProvider({ storedItem: storedStandalone });
        const procStandalone = new PipelineProcessor(
            { Stages: [SCRUB_PII_STAGE], IsTest: false, Configuration: { PIIAction: 'Pseudonymize' } },
            {
                Hydrator: () =>
                    ({
                        Hydrate: async () =>
                            makeRecord('item-term', 'User alice@example.org', 'Email alice@example.org SSN 123-45-6789'),
                    }) as never,
                Committer: (prov, user) => new WorkingRecordCommitter(prov, user),
            }
        );

        const resStandalone = await procStandalone.ProcessRecord(
            { RecordID: 'item-term', EntityID: 'content-item-entity' },
            { Provider: envStandalone.provider, ContextUser: TEST_USER }
        );

        expect(resStandalone.Status).toBe('Succeeded');
        expect(storedStandalone['Name']).toBe('User [[PII:EMAIL_ADDRESS_1]]');
        expect(storedStandalone['Text']).toBe('Email [[PII:EMAIL_ADDRESS_1]] SSN [[PII:US_SSN_1]]');
        const persistedVaultId = envStandalone.attributes.get(SCRUB_PII_VAULT_ID_ATTRIBUTE)?.['Value'] as string;
        expect(persistedVaultId).toBeTruthy();
        expect(durableBacking.Map.has(persistedVaultId)).toBe(true);
        // Vault MUST have a finite ExpiresAt TTL (F-8)
        expect(durableBacking.Map.get(persistedVaultId)?.ExpiresAt).toBeGreaterThan(Date.now());
        expect(envStandalone.attributes.get(SCRUB_PII_ACTION_ATTRIBUTE)?.['Value']).toBe('Pseudonymize');
        expect(envStandalone.attributes.get(SCRUB_PII_FINDINGS_COUNT_ATTRIBUTE)?.['Value']).toBe('3');
        expect(envStandalone.attributes.get(SCRUB_PII_QUARANTINED_ATTRIBUTE)?.['Value']).toBe('false');

        // 2. Terminal ["Extract", "ScrubPII"] commits BOTH ExtractionStatus='Complete' AND scrubbed Text/Title
        const storedExtractScrub: Record<string, unknown> = {
            ID: 'item-ext',
            URL: 'https://x.test/item-ext',
            Name: '',
            Text: '',
            Checksum: null,
            ExtractionStatus: 'Pending',
            TaggingStatus: 'Pending',
            SegmentationStatus: 'Pending',
            EmbeddingStatus: 'Pending',
        };
        const envExtractScrub = makeInMemoryPipelineProvider({ storedItem: storedExtractScrub });
        const procExtractScrub = new PipelineProcessor(
            { Stages: ['ScrubTestExtract', SCRUB_PII_STAGE], IsTest: false, Configuration: { PIIAction: 'Redact' } },
            {
                Hydrator: () =>
                    ({
                        Hydrate: async () => new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/item-ext', 'item-ext')),
                    }) as never,
                Committer: (prov, user) => new WorkingRecordCommitter(prov, user),
            }
        );

        const resExt = await procExtractScrub.ProcessRecord(
            { RecordID: 'item-ext', EntityID: 'content-item-entity' },
            { Provider: envExtractScrub.provider, ContextUser: TEST_USER }
        );
        expect(resExt.Status).toBe('Succeeded');
        expect(storedExtractScrub['ExtractionStatus']).toBe('Complete');
        expect(storedExtractScrub['Name']).toBe('Extracted [REDACTED_EMAIL_ADDRESS]');
        expect(storedExtractScrub['Text']).toBe('Extracted body SSN [REDACTED_US_SSN]');
        expect(envExtractScrub.attributes.get(SCRUB_PII_ACTION_ATTRIBUTE)?.['Value']).toBe('Redact');
    });

    it('Quarantine commits Skipped downstream statuses, prevents raw Extract text persistence, and saves Quarantined attribute (F-2)', async () => {
        const storedQuarantine: Record<string, unknown> = {
            ID: 'item-quar',
            URL: 'https://x.test/item-quar',
            Name: 'Original Safe Name',
            Text: '',
            ExtractionStatus: 'Pending',
            TaggingStatus: 'Pending',
            SegmentationStatus: 'Pending',
            EmbeddingStatus: 'Pending',
        };
        const envQuar = makeInMemoryPipelineProvider({ storedItem: storedQuarantine });
        const procQuar = new PipelineProcessor(
            { Stages: ['ScrubTestExtract', SCRUB_PII_STAGE], IsTest: false, Configuration: { PIIAction: 'Quarantine' } },
            {
                Hydrator: () =>
                    ({
                        Hydrate: async () => new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/item-quar', 'item-quar')),
                    }) as never,
                Committer: (prov, user) => new WorkingRecordCommitter(prov, user),
            }
        );

        const res = await procQuar.ProcessRecord(
            { RecordID: 'item-quar', EntityID: 'content-item-entity' },
            { Provider: envQuar.provider, ContextUser: TEST_USER }
        );

        expect(res.Status).toBe('Skipped');
        // Downstream statuses MUST all be marked Skipped so Tag, Segment, and Embed skip the item
        expect(storedQuarantine['ExtractionStatus']).toBe('Skipped');
        expect(storedQuarantine['TaggingStatus']).toBe('Skipped');
        expect(storedQuarantine['SegmentationStatus']).toBe('Skipped');
        expect(storedQuarantine['EmbeddingStatus']).toBe('Skipped');
        // Raw extracted PII must NOT have been written to ContentItem.Text (wiped to null)
        expect(storedQuarantine['Text']).toBeNull();
        // Durable quarantine metadata persisted
        expect(envQuar.attributes.get(SCRUB_PII_QUARANTINED_ATTRIBUTE)?.['Value']).toBe('true');
        expect(envQuar.attributes.get(SCRUB_PII_ENTITY_TYPES_ATTRIBUTE)?.['Value']).toContain('US_SSN');
    });

    it('fails closed with VAULT_STORAGE_NOT_CONFIGURED when reversible mode runs without durable encrypted storage (F-8)', async () => {
        MJPIIProtectionEngine.Instance.ResetVaultStorageToDefault();

        const stage = new ScrubPIIStage();
        const rec = makeRecord('r-nodurable', 'User alice@example.org', 'SSN 123-45-6789');

        await expect(
            stage.Run(rec, makeContext({ PIIAction: 'Pseudonymize' }, false))
        ).rejects.toBeInstanceOf(PIIVaultStorageNotConfiguredError);
        // Raw record fields must NOT have been mutated into unrecoverable placeholders
        expect(rec.Get('Text')).toBe('SSN 123-45-6789');
        expect(rec.ChangedFields).toEqual([]);
    });

    it('fails closed when HIPAA_SafeHarbor profile is configured with no Stage-2 model (F-6)', async () => {
        const stage = new ScrubPIIStage();
        const rec = makeRecord('r-hipaa', 'Chart', 'Patient Jane Doe diagnosed with diabetes, MRN 994422');

        await expect(
            stage.Run(rec, makeContext({ PIIAction: 'Redact', PIIProfile: 'HIPAA_SafeHarbor' }, false))
        ).rejects.toBeInstanceOf(PIIStage2FailedClosedError);
    });

    it('mode TagOnly records findings metadata without modifying Text or Title', async () => {
        const stage = new ScrubPIIStage();
        const rec = makeRecord('r-tag', 'Report for alice@example.org', 'SSN 123-45-6789');
        const outcome = await stage.Run(rec, makeContext({ PIIAction: 'TagOnly' }));

        expect(outcome.Status).toBe('Complete');
        expect(rec.Get('Text')).toBe('SSN 123-45-6789');
        expect(rec.GetExtension('ScrubPII', 'findingsCount')).toBe(2);
        expect(rec.GetExtension<string[]>('ScrubPII', 'entityTypes')).toEqual(
            expect.arrayContaining(['EMAIL_ADDRESS', 'US_SSN'])
        );
        expect(rec.GetExtension('ScrubPII', 'quarantined')).toBe(false);
    });

    it('mode Redact irreversibly redacts Text and Title', async () => {
        const stage = new ScrubPIIStage();
        const rec = makeRecord('r-redact', 'User alice@example.org', 'SSN 123-45-6789');
        const outcome = await stage.Run(rec, makeContext({ PIIAction: 'Redact' }));

        expect(outcome.Status).toBe('Complete');
        expect(rec.Get('Title')).toBe('User [REDACTED_EMAIL_ADDRESS]');
        expect(rec.Get('Text')).toBe('SSN [REDACTED_US_SSN]');
        expect(rec.GetExtension('ScrubPII', 'vaultId')).toBeNull();
    });

    it('cascades ContentSource.RedactionModeID ?? ContentType.RedactionModeID and supports custom BasePIIRedactionMode plugins', async () => {
        const stage = new ScrubPIIStage();
        stage.ModeResolver = new RedactionModeResolver({ Loader: async () => MODE_ROWS });

        // 1. Source overrides Type (Mask on Source, Redact on Type)
        stage.SourceCascadeLoader = async () => ({
            ContentSourceRedactionModeID: MODE_ROWS[1].ID,
            ContentTypeRedactionModeID: MODE_ROWS[0].ID,
        });
        const recSourceWins = makeRecord('r-src', 'Title', 'SSN 123-45-6789', 'src-mask');
        await stage.Run(recSourceWins, makeContext());
        expect(recSourceWins.Get('Text')).toBe('SSN ***-**-6789');
        expect(recSourceWins.GetExtension('ScrubPII', 'redactionModeId')).toBe(MODE_ROWS[1].ID);

        // 2. Source is null -> falls back to ContentType custom plugin mode
        stage.SourceCascadeLoader = async () => ({
            ContentSourceRedactionModeID: null,
            ContentTypeRedactionModeID: MODE_ROWS[3].ID,
        });
        const recTypeCustom = makeRecord('r-type', 'Title', 'Email alice@example.org', 'src-custom');
        await stage.Run(recTypeCustom, makeContext());
        expect(recTypeCustom.Get('Text')).toBe('Email <CP:EMAIL_ADDRESS>');
        expect(recTypeCustom.GetExtension('ScrubPII', 'redactionModeId')).toBe(MODE_ROWS[3].ID);
    });

    it('Prepare() executes a SINGLE DetectBatch() call across the entire page and Run() reuses stashed findings', async () => {
        const stage = new ScrubPIIStage();
        const customEngine = new PIIProtectionEngine();
        const detectBatchSpy = vi.spyOn(customEngine, 'DetectBatch');
        stage.EngineOverride = customEngine;

        const r1 = makeRecord('p-1', 'Title alice@example.org', 'Body 123-45-6789');
        const r2 = makeRecord('p-2', 'Clean Title', 'Body bob@example.org');
        const ctx = makeContext({ PIIAction: 'Redact' });

        await stage.Prepare([r1, r2], ctx);
        expect(detectBatchSpy).toHaveBeenCalledTimes(1);
        expect(detectBatchSpy.mock.calls[0][0]).toHaveLength(4); // 2 titles + 2 texts in ONE batch

        await stage.Run(r1, ctx);
        await stage.Run(r2, ctx);

        // Still ONLY 1 DetectBatch call total — Run() reused Prepare()'s stashed findings!
        expect(detectBatchSpy).toHaveBeenCalledTimes(1);
        expect(r1.Get('Text')).toBe('Body [REDACTED_US_SSN]');
        expect(r2.Get('Text')).toBe('Body [REDACTED_EMAIL_ADDRESS]');
    });

    it('throws FatalStageError when no explicit action/mode is set and Pipeline.contentSourceID is missing (F-1)', async () => {
        const stage = new ScrubPIIStage();
        const orphanRec = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/orphan', 'orphan-1'));
        orphanRec.Restore('Text', 'SSN 123-45-6789', 5, 'Extract');

        await expect(stage.Run(orphanRec, makeContext())).rejects.toBeInstanceOf(FatalStageError);
    });

    it('propagates contentSourceID to children and nested grandchildren in PipelineProcessor before ScrubPII runs so expanded containers are scrubbed (F-1)', async () => {
        const committedChildren: Array<{ RecordID: string; URL: string; Title: unknown; Text: unknown }> = [];
        let nextChildNum = 1;

        const storedContainer: Record<string, unknown> = {
            ID: 'container-1',
            URL: 'https://x.test/archive.zip',
            Name: 'archive.zip',
            Text: '',
            ExtractionStatus: 'Pending',
        };
        const env = makeInMemoryPipelineProvider({
            storedItem: storedContainer,
            sourceRow: { ID: 'src-redact', ContentTypeID: 'type-1', RedactionModeID: MODE_ROWS[0].ID },
            typeRow: { ID: 'type-1', RedactionModeID: null },
        });

        const factories: StorageFactories = {
            Hydrator: () =>
                ({
                    Hydrate: async () => {
                        const container = new WorkingRecord(
                            new WorkingRecordIdentity('Content Item', 'https://x.test/archive.zip', 'container-1')
                        );
                        container.SetExtension('Pipeline', 'contentSourceID', 'src-redact');
                        return container;
                    },
                }) as never,
            Committer: () =>
                ({
                    Commit: async () => ({ RecordID: 'container-1', ColumnsWritten: ['ExtractionStatus'], Created: false }),
                    CommitChild: async (child: WorkingRecord) => {
                        const assignedID = `child-${nextChildNum++}`;
                        child.Identity.RecordID = assignedID;
                        committedChildren.push({
                            RecordID: assignedID,
                            URL: child.Identity.EphemeralID,
                            Title: child.Get('Title'),
                            Text: child.Get('Text'),
                        });
                        return { RecordID: assignedID, ColumnsWritten: ['Text', 'Name'], Created: true };
                    },
                }) as never,
        };

        const processor = new PipelineProcessor(
            { Stages: ['ScrubTestNestedSplitter', SCRUB_PII_STAGE], IsTest: false, Configuration: {} },
            factories
        );

        const res = await processor.ProcessRecord(
            { RecordID: 'container-1', EntityID: 'content-item-entity' },
            { Provider: env.provider, ContextUser: TEST_USER }
        );

        expect(res.Status).toBe('Succeeded');
        const directChild = committedChildren.find((c) => c.URL.endsWith('#member-1.txt'));
        const grandChild = committedChildren.find((c) => c.URL.endsWith('#deep.txt'));
        expect(directChild).toBeDefined();
        expect(grandChild).toBeDefined();
        // Raw PII must NEVER reach CommitChild on either direct child or nested grandchild!
        expect(directChild!.Text).toBe('Direct child SSN [REDACTED_US_SSN]');
        expect(directChild!.Title).toBe('Member 1 [REDACTED_EMAIL_ADDRESS]');
        expect(grandChild!.Text).toBe('Grandchild SSN [REDACTED_US_SSN]');
        expect(grandChild!.Title).toBe('Deep doc [REDACTED_EMAIL_ADDRESS]');
    });

    it('preserves ScrubPII:VaultID on rerun over pseudonymized text and merges new PII into the same vault (F-3)', async () => {
        const storedItem: Record<string, unknown> = {
            ID: 'item-rerun',
            URL: 'https://x.test/item-rerun',
            Name: 'Contact Record',
            Text: 'Email alice@example.org',
            ExtractionStatus: 'Complete',
            SegmentationStatus: 'Pending',
            RetryCount: 0,
            RetryAfter: null,
        };
        const env = makeInMemoryPipelineProvider({
            storedItem,
            sourceRow: { ID: 'src-pseudo', ContentTypeID: 'type-1', RedactionModeID: MODE_ROWS[2].ID },
        });

        // 1. First run of ['ScrubPII', 'ScrubTestFlakySegment']: ScrubPII pseudonymizes, Segment fails (Retry)
        const processor = new PipelineProcessor(
            { Stages: [SCRUB_PII_STAGE, 'ScrubTestFlakySegment'], IsTest: false, Configuration: {} },
            {
                Hydrator: () =>
                    ({
                        Hydrate: async () =>
                            makeRecord('item-rerun', String(storedItem['Name']), String(storedItem['Text']), 'src-pseudo'),
                    }) as never,
                Committer: (prov, user) => new WorkingRecordCommitter(prov, user),
            }
        );

        const firstRun = await processor.ProcessRecord(
            { RecordID: 'item-rerun', EntityID: 'content-item-entity' },
            { Provider: env.provider, ContextUser: TEST_USER }
        );
        expect(firstRun.Status).toBe('Failed');
        expect(storedItem['Text']).toBe('Email [[PII:EMAIL_ADDRESS_1]]');
        const originalVaultID = env.attributes.get(SCRUB_PII_VAULT_ID_ATTRIBUTE)?.['Value'] as string;
        expect(originalVaultID).toBeTruthy();

        // 2. Retry run over already-pseudonymized text (0 new spans): MUST keep originalVaultID & earlier metadata!
        const secondRun = await processor.ProcessRecord(
            { RecordID: 'item-rerun', EntityID: 'content-item-entity' },
            { Provider: env.provider, ContextUser: TEST_USER }
        );
        expect(secondRun.Status).toBe('Succeeded');
        expect(env.attributes.get(SCRUB_PII_VAULT_ID_ATTRIBUTE)?.['Value']).toBe(originalVaultID);
        expect(env.attributes.get(SCRUB_PII_FINDINGS_COUNT_ATTRIBUTE)?.['Value']).toBe('1');
        expect(env.attributes.get(SCRUB_PII_ENTITY_TYPES_ATTRIBUTE)?.['Value']).toContain('EMAIL_ADDRESS');

        // 3. Third run where new PII is appended to text containing old placeholders: MUST reuse the SAME vault!
        storedItem['Text'] = `${String(storedItem['Text'])} and SSN 123-45-6789`;
        const rerunStage = new ScrubPIIStage();
        const thirdRec = makeRecord('item-rerun', String(storedItem['Name']), String(storedItem['Text']), 'src-pseudo');
        const thirdOutcome = await rerunStage.Run(thirdRec, makeContext({}, false, env.provider));

        expect(thirdOutcome.Status).toBe('Complete');
        expect(thirdRec.Get('Text')).toBe('Email [[PII:EMAIL_ADDRESS_1]] and SSN [[PII:US_SSN_1]]');
        expect(env.attributes.get(SCRUB_PII_VAULT_ID_ATTRIBUTE)?.['Value']).toBe(originalVaultID);
        expect(env.attributes.get(SCRUB_PII_FINDINGS_COUNT_ATTRIBUTE)?.['Value']).toBe('2');
        expect(env.attributes.get(SCRUB_PII_ENTITY_TYPES_ATTRIBUTE)?.['Value']).toContain('EMAIL_ADDRESS');
        expect(env.attributes.get(SCRUB_PII_ENTITY_TYPES_ATTRIBUTE)?.['Value']).toContain('US_SSN');

        // Rehydrating with originalVaultID restores BOTH the original email AND the newly added SSN!
        const restored = await MJPIIProtectionEngine.Instance.RehydrateWithVaultID(
            String(thirdRec.Get('Text')),
            originalVaultID,
            TEST_USER
        );
        expect(restored?.Text).toBe('Email alice@example.org and SSN 123-45-6789');
    });

    it('persists ScrubPII:VaultID for pseudonymized child and grandchild items after CommitChild assigns their IDs (F-3)', async () => {
        const attributesByItem = new Map<string, Map<string, string>>();
        const committedChildren: Array<{ RecordID: string; URL: string; Text: string }> = [];
        let nextID = 1;

        const provider = {
            EntityByName: () => undefined,
            GetEntityObject: async (entityName: string) => {
                if (entityName === 'MJ: Content Item Attributes') {
                    const row: Record<string, unknown> = {};
                    return new Proxy(
                        {
                            NewRecord: () => undefined,
                            Save: async () => {
                                const itemID = String(row['ContentItemID']);
                                let map = attributesByItem.get(itemID);
                                if (!map) {
                                    map = new Map<string, string>();
                                    attributesByItem.set(itemID, map);
                                }
                                map.set(String(row['Name']), String(row['Value']));
                                return true;
                            },
                            Delete: async () => true,
                        },
                        {
                            get: (t, prop: string) => (prop in t ? (t as Record<string, unknown>)[prop] : row[prop]),
                            set: (t, prop: string, val: unknown) => {
                                row[prop] = val;
                                return true;
                            },
                        }
                    );
                }
                return {};
            },
            RunView: async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Content Sources') {
                    return {
                        Success: true,
                        Results: [{ ID: 'src-pseudo-child', ContentTypeID: 'type-1', RedactionModeID: MODE_ROWS[2].ID }],
                    };
                }
                if (params.EntityName === 'MJ: Content Item Attributes') {
                    return { Success: true, Results: [] };
                }
                return { Success: true, Results: [] };
            },
        } as unknown as IMetadataProvider;

        const factories: StorageFactories = {
            Hydrator: () =>
                ({
                    Hydrate: async () => {
                        const container = new WorkingRecord(
                            new WorkingRecordIdentity('Content Item', 'https://x.test/pseudo.zip', 'pseudo-container')
                        );
                        container.SetExtension('Pipeline', 'contentSourceID', 'src-pseudo-child');
                        return container;
                    },
                }) as never,
            Committer: () =>
                ({
                    Commit: async () => ({ RecordID: 'pseudo-container', ColumnsWritten: ['ExtractionStatus'], Created: false }),
                    CommitChild: async (child: WorkingRecord) => {
                        const id = `child-pseudo-${nextID++}`;
                        child.Identity.RecordID = id;
                        committedChildren.push({
                            RecordID: id,
                            URL: child.Identity.EphemeralID,
                            Text: String(child.Get('Text') ?? ''),
                        });
                        return { RecordID: id, ColumnsWritten: ['Text', 'Name'], Created: true };
                    },
                }) as never,
        };

        const processor = new PipelineProcessor(
            { Stages: ['ScrubTestNestedSplitter', SCRUB_PII_STAGE], IsTest: false, Configuration: {} },
            factories
        );

        const res = await processor.ProcessRecord(
            { RecordID: 'pseudo-container', EntityID: 'content-item-entity' },
            { Provider: provider, ContextUser: TEST_USER }
        );

        expect(res.Status).toBe('Succeeded');
        const directChild = committedChildren.find((c) => c.URL.endsWith('#member-1.txt'))!;
        const grandChild = committedChildren.find((c) => c.URL.endsWith('#deep.txt'))!;
        expect(directChild.Text).toBe('Direct child SSN [[PII:US_SSN_1]]');
        expect(grandChild.Text).toBe('Grandchild SSN [[PII:US_SSN_1]]');

        const childVaultID = attributesByItem.get(directChild.RecordID)?.get(SCRUB_PII_VAULT_ID_ATTRIBUTE);
        const grandChildVaultID = attributesByItem.get(grandChild.RecordID)?.get(SCRUB_PII_VAULT_ID_ATTRIBUTE);
        expect(childVaultID).toBeTruthy();
        expect(grandChildVaultID).toBeTruthy();

        const restoredChild = await MJPIIProtectionEngine.Instance.RehydrateWithVaultID(
            directChild.Text,
            childVaultID!,
            TEST_USER
        );
        const restoredGrandChild = await MJPIIProtectionEngine.Instance.RehydrateWithVaultID(
            grandChild.Text,
            grandChildVaultID!,
            TEST_USER
        );
        expect(restoredChild?.Text).toBe('Direct child SSN 123-45-6789');
        expect(restoredGrandChild?.Text).toBe('Grandchild SSN 234-56-7890');
    });

    it('rejects unrecognized PIIEntityTypes with FatalStageError and normalizes lowercase valid entity types (F-5)', async () => {
        const stage = new ScrubPIIStage();

        const badRec = makeRecord('r-bad-types', 'Title', 'SSN 123-45-6789 and alice@example.org');
        await expect(
            stage.Run(badRec, makeContext({ PIIAction: 'Redact', PIIEntityTypes: ['SSN', 'EMAIL'] }))
        ).rejects.toBeInstanceOf(FatalStageError);
        expect(badRec.Get('Text')).toBe('SSN 123-45-6789 and alice@example.org');

        const lowerRec = makeRecord('r-lower-types', 'Title', 'SSN 123-45-6789 and alice@example.org');
        const outcome = await stage.Run(
            lowerRec,
            makeContext({ PIIAction: 'Redact', PIIEntityTypes: ['us_ssn', 'email_address'] })
        );
        expect(outcome.Status).toBe('Complete');
        expect(lowerRec.Get('Text')).toBe('SSN [REDACTED_US_SSN] and [REDACTED_EMAIL_ADDRESS]');
    });

    it('quarantines only the tainted archive sibling, commits clean siblings normally, and keeps container Complete (Cycle 4 F-2)', async () => {
        @RegisterClass(BasePipelineStage, 'ScrubTestArchiveMixedSplitter')
        class ScrubTestArchiveMixedSplitter extends BasePipelineStage {
            public readonly Name = 'ScrubTestArchiveMixedSplitter';
            public readonly Entity = 'Content Item' as const;
            public readonly StatusField = 'ExtractionStatus';
            public async Run(record: WorkingRecord): Promise<StageOutcome> {
                const c1 = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/arc.zip#clean1.txt'));
                c1.Propose('Title', 'Clean One', 5, this.Name);
                c1.Propose('Text', 'Completely clean report alpha.', 5, this.Name);

                const c2 = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/arc.zip#tainted.txt'));
                c2.Propose('Title', 'Payroll SSN 123-45-6789', 5, this.Name);
                c2.Propose('Text', 'Confidential employee SSN 123-45-6789', 5, this.Name);

                const c3 = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/arc.zip#clean2.txt'));
                c3.Propose('Title', 'Clean Two', 5, this.Name);
                c3.Propose('Text', 'Completely clean report beta.', 5, this.Name);

                record.AddChild(c1);
                record.AddChild(c2);
                record.AddChild(c3);
                return Outcome.Complete();
            }
        }
        void ScrubTestArchiveMixedSplitter;

        const savedChildren: Array<{ RecordID: string; URL: string; Fields: Record<string, unknown> }> = [];
        const attributesByItem = new Map<string, Map<string, string>>();
        let parentStatus: string | null = null;
        let childSeq = 1;

        const makeBackingEntity = (backing: Record<string, unknown>, onSave: () => void) =>
            new Proxy(
                {
                    Fields: [
                        'ID',
                        'URL',
                        'Name',
                        'Text',
                        'ParentID',
                        'ContentSourceID',
                        'ContentTypeID',
                        'ContentFileTypeID',
                        'ContentSourceTypeID',
                        'ExtractionStatus',
                        'TaggingStatus',
                        'SegmentationStatus',
                        'EmbeddingStatus',
                        'FieldConfidence',
                        'ContentItemID',
                        'Value',
                    ].map((Name) => ({ Name })),
                    NewRecord: () => undefined,
                    InnerLoad: async () => true,
                    Load: async () => true,
                    Save: async () => {
                        onSave();
                        return true;
                    },
                    Delete: async () => true,
                },
                {
                    get: (t, prop: string) => (prop in t ? (t as Record<string, unknown>)[prop] : backing[prop]),
                    set: (t, prop: string, val: unknown) => {
                        backing[prop] = val;
                        return true;
                    },
                }
            );

        const provider = {
            EntityByName: () => undefined,
            GetEntityObject: async (entityName: string) => {
                if (entityName === 'MJ: Content Item Attributes') {
                    const row: Record<string, unknown> = {};
                    return makeBackingEntity(row, () => {
                        const cid = String(row['ContentItemID'] ?? '');
                        let m = attributesByItem.get(cid);
                        if (!m) {
                            m = new Map<string, string>();
                            attributesByItem.set(cid, m);
                        }
                        m.set(String(row['Name']), String(row['Value']));
                    });
                }
                const row: Record<string, unknown> = { ID: `arc-child-${childSeq++}` };
                return makeBackingEntity(row, () => {
                    savedChildren.push({
                        RecordID: String(row['ID']),
                        URL: String(row['URL'] ?? ''),
                        Fields: { ...row },
                    });
                });
            },
            RunView: async () => ({ Success: true, Results: [] }),
        } as unknown as IMetadataProvider;

        const processor = new PipelineProcessor(
            {
                Stages: ['ScrubTestArchiveMixedSplitter', SCRUB_PII_STAGE],
                IsTest: false,
                Configuration: { PIIAction: 'Quarantine' },
            },
            {
                Hydrator: () =>
                    ({
                        Hydrate: async () => {
                            const container = new WorkingRecord(
                                new WorkingRecordIdentity('Content Item', 'https://x.test/arc.zip', 'arc-parent-1')
                            );
                            container.SetExtension('Pipeline', 'contentSourceID', 'src-arc');
                            return container;
                        },
                    }) as never,
                Committer: (prov, user) => {
                    const inner = new WorkingRecordCommitter(prov, user);
                    return {
                        Commit: async (_rec: WorkingRecord, _sf: string | null, status: string | null) => {
                            parentStatus = status;
                            return { RecordID: 'arc-parent-1', ColumnsWritten: ['ExtractionStatus'], Created: false };
                        },
                        CommitChild: inner.CommitChild.bind(inner),
                    } as never;
                },
            }
        );

        const khConfigSpy = vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
        const khSourceSpy = vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentSourceByID').mockReturnValue({
            ID: 'src-arc',
            ContentTypeID: 'ct-1',
            ContentFileTypeID: 'cft-1',
            ContentSourceTypeID: 'cst-1',
        } as unknown as MJContentSourceEntity);

        try {
            const res = await processor.ProcessRecord(
                { RecordID: 'arc-parent-1', EntityID: 'content-item-entity' },
                { Provider: provider, ContextUser: TEST_USER }
            );

            expect(res.Status).toBe('Succeeded');
            expect(parentStatus).toBe('Complete');
            expect(savedChildren).toHaveLength(3);

            const clean1 = savedChildren.find((c) => c.URL.endsWith('#clean1.txt'))!;
            const tainted = savedChildren.find((c) => c.URL.endsWith('#tainted.txt'))!;
            const clean2 = savedChildren.find((c) => c.URL.endsWith('#clean2.txt'))!;

            expect(clean1.Fields['Text']).toBe('Completely clean report alpha.');
            expect(clean1.Fields['ExtractionStatus']).toBe('Complete');
            expect(clean2.Fields['Text']).toBe('Completely clean report beta.');
            expect(clean2.Fields['ExtractionStatus']).toBe('Complete');

            // Quarantined child committed WITHOUT raw PII (both Text and Name/Title DB columns wiped),
            // with Skipped statuses and durable ScrubPII:Quarantined attribute.
            expect(tainted.Fields['Text']).toBeNull();
            expect(tainted.Fields['Name']).toBeNull();
            expect(tainted.Fields['ExtractionStatus']).toBe('Skipped');
            expect(tainted.Fields['TaggingStatus']).toBe('Skipped');
            expect(tainted.Fields['SegmentationStatus']).toBe('Skipped');
            expect(tainted.Fields['EmbeddingStatus']).toBe('Skipped');
            expect(attributesByItem.get(tainted.RecordID)?.get(SCRUB_PII_QUARANTINED_ATTRIBUTE)).toBe('true');
            expect(attributesByItem.get(tainted.RecordID)?.get(SCRUB_PII_ACTION_ATTRIBUTE)).toBe('Quarantine');
        } finally {
            khConfigSpy.mockRestore();
            khSourceSpy.mockRestore();
        }
    });

    it('fails closed with TransientStageError when Stage-2 returns 503 under EnterpriseNER Redact or semantic Quarantine (Cycle 4 F-3)', async () => {
        const failingStage2: IPIIDecisionModel = {
            ModelID: 'mock-503-cp',
            TrustTier: 'Local',
            VerifyCandidates: async () => {
                throw new Error('HTTP 503 Service Unavailable');
            },
            ExtractSpans: async () => {
                throw new Error('HTTP 503 Service Unavailable');
            },
        };
        MJPIIProtectionEngine.Instance.Configure({ Stage2Model: failingStage2 });

        const stage = new ScrubPIIStage();
        const redactRec = makeRecord('r-503-redact', 'Note', 'Patient Jane Doe lives in Boston');
        await expect(
            stage.Run(redactRec, makeContext({ PIIAction: 'Redact', PIIProfile: 'EnterpriseNER' }))
        ).rejects.toBeInstanceOf(TransientStageError);

        const quarantineRec = makeRecord('r-503-quarantine', 'Note', 'Patient Jane Doe lives in Boston');
        await expect(
            stage.Run(quarantineRec, makeContext({ PIIAction: 'Quarantine', PIIEntityTypes: ['PERSON'] }))
        ).rejects.toBeInstanceOf(TransientStageError);
    });

    it('recovers gracefully when a prior vault is expired, swept, or inaccessible with placeholders in Title only (Cycle 4 F-4)', async () => {
        const attrs = new Map<string, Partial<{ Action: 'Pseudonymize'; FindingsCount: number; EntityTypes: string[]; RedactionModeID: string | null; Quarantined: boolean; VaultID: string | null; PriorVaultUnrecoverable?: boolean }>>();
        const stage = new ScrubPIIStage();
        stage.AttributeLoader = async (id) => (attrs.get(id) as never) ?? null;
        stage.AttributePersister = async (id, meta) => {
            attrs.set(id, {
                Action: 'Pseudonymize',
                FindingsCount: meta.FindingsCount,
                EntityTypes: [...meta.EntityTypes],
                RedactionModeID: meta.RedactionModeID,
                Quarantined: meta.Quarantined,
                VaultID: meta.VaultID,
                PriorVaultUnrecoverable: meta.PriorVaultUnrecoverable,
            });
        };

        // 1. First pass scrubs Title 'Re: jane@example.org' into [[PII:EMAIL_ADDRESS_1]] with short TTL
        const rec1 = makeRecord('item-title-ph', 'Re: jane@example.org', 'Clean body text');
        const out1 = await stage.Run(rec1, makeContext({ PIIAction: 'Pseudonymize', PIIVaultTTLMinutes: 1 }, false));
        expect(out1.Status).toBe('Complete');
        expect(rec1.Get('Title')).toBe('Re: [[PII:EMAIL_ADDRESS_1]]');
        const firstVaultID = attrs.get('item-title-ph')?.VaultID!;
        expect(firstVaultID).toBeTruthy();

        // 2. Expired vault rerun: force expiration on stored envelope, rerun with new email in Text & placeholder in Title only
        const env = durableBacking.Map.get(firstVaultID)!;
        env.ExpiresAt = Date.now() - 10_000;
        const rec2 = makeRecord('item-title-ph', 'Re: [[PII:EMAIL_ADDRESS_1]]', 'Updated contact bob@example.org');
        const out2 = await stage.Run(rec2, makeContext({ PIIAction: 'Pseudonymize' }, false));
        expect(out2.Status).toBe('Complete');
        expect(rec2.Get('Title')).toBe('Re: [[PII:EMAIL_ADDRESS_1]]');
        expect(rec2.Get('Text')).toBe('Updated contact [[PII:EMAIL_ADDRESS_2]]');
        expect(rec2.GetExtension(SCRUB_PII_STAGE, 'priorVaultUnrecoverable')).toBe(true);
        expect(attrs.get('item-title-ph')?.PriorVaultUnrecoverable).toBe(true);
        const secondVaultID = attrs.get('item-title-ph')?.VaultID!;
        expect(secondVaultID).not.toBe(firstVaultID);

        // 3. Swept/missing vault rerun: delete secondVaultID from store, rerun with new email in Text
        await durableBacking.Delete(secondVaultID);
        const rec3 = makeRecord('item-title-ph', 'Re: [[PII:EMAIL_ADDRESS_1]]', 'Another contact carol@example.org');
        const out3 = await stage.Run(rec3, makeContext({ PIIAction: 'Pseudonymize' }, false));
        expect(out3.Status).toBe('Complete');
        expect(rec3.Get('Text')).toBe('Another contact [[PII:EMAIL_ADDRESS_2]]');
        expect(rec3.GetExtension(SCRUB_PII_STAGE, 'priorVaultUnrecoverable')).toBe(true);

        // 4. Different non-admin user rerun (without PipelineVaultOwner): recovers gracefully instead of throwing AccessDenied
        const otherNonAdmin = { ID: 'user-nonadmin-2', Name: 'Other User', Email: 'other@test.local', UserRoles: [] } as unknown as UserInfo;
        const rec4 = makeRecord('item-title-ph', 'Re: [[PII:EMAIL_ADDRESS_1]]', 'Third contact dave@example.org');
        const ctxOther: StageContext = { ...makeContext({ PIIAction: 'Pseudonymize' }, false), ContextUser: otherNonAdmin };
        const out4 = await stage.Run(rec4, ctxOther);
        expect(out4.Status).toBe('Complete');
        expect(rec4.Get('Text')).toBe('Third contact [[PII:EMAIL_ADDRESS_2]]');
        expect(rec4.GetExtension(SCRUB_PII_STAGE, 'priorVaultUnrecoverable')).toBe(true);

        // 5. With a stable PipelineVaultOwner configured, different triggering users share the SAME vault with zero loss
        const stablePrincipal = { ID: 'sys-pipeline-owner', Name: 'System', Email: 'system@test.local', UserRoles: [] } as unknown as UserInfo;
        const stableStage = new ScrubPIIStage();
        stableStage.PipelineVaultOwner = stablePrincipal;
        stableStage.AttributeLoader = stage.AttributeLoader;
        stableStage.AttributePersister = stage.AttributePersister;

        const recA = makeRecord('item-stable', 'Re: jane@example.org', 'Clean');
        await stableStage.Run(recA, makeContext({ PIIAction: 'Pseudonymize' }, false));
        const stableVaultID = attrs.get('item-stable')?.VaultID!;

        const recB = makeRecord('item-stable', 'Re: [[PII:EMAIL_ADDRESS_1]]', 'Added bob@example.org');
        const outB = await stableStage.Run(recB, ctxOther);
        expect(outB.Status).toBe('Complete');
        expect(recB.Get('Text')).toBe('Added [[PII:EMAIL_ADDRESS_2]]');
        expect(attrs.get('item-stable')?.VaultID).toBe(stableVaultID);
        expect(recB.GetExtension(SCRUB_PII_STAGE, 'priorVaultUnrecoverable')).toBe(false);
        expect(SCRUB_PII_PRIOR_VAULT_UNRECOVERABLE_ATTRIBUTE).toBe('ScrubPII:PriorVaultUnrecoverable');
    });

    it('matches PIIAction and PIIEnableStage2 case-insensitively and throws FatalStageError on unrecognized values (Cycle 4 F-5)', async () => {
        const stage = new ScrubPIIStage();

        // Lowercase 'quarantine' MUST quarantine, NOT silently turn scrubbing Off
        const lowerQ = makeRecord('r-lower-q', 'Title', 'SSN 123-45-6789');
        const qOut = await stage.Run(lowerQ, makeContext({ PIIAction: 'quarantine' }));
        expect(qOut.Status).toBe('Skipped');
        expect(lowerQ.GetExtension(SCRUB_PII_STAGE, 'quarantined')).toBe(true);

        // Unrecognized PIIAction MUST fail closed with FatalStageError
        const badActionRec = makeRecord('r-bad-action', 'Title', 'SSN 123-45-6789');
        await expect(
            stage.Run(badActionRec, makeContext({ PIIAction: 'QuarantinedTypo' }))
        ).rejects.toBeInstanceOf(FatalStageError);

        // Unrecognized PIIEnableStage2 MUST fail closed with FatalStageError
        const badS2Rec = makeRecord('r-bad-s2', 'Title', 'SSN 123-45-6789');
        await expect(
            stage.Run(badS2Rec, makeContext({ PIIAction: 'Redact', PIIEnableStage2: 'Sometimes' }))
        ).rejects.toBeInstanceOf(FatalStageError);

        // Case-insensitive valid PIIEnableStage2 ('off') works for StructuredPII
        const okS2Rec = makeRecord('r-ok-s2', 'Title', 'SSN 123-45-6789');
        const okOut = await stage.Run(okS2Rec, makeContext({ PIIAction: 'redact', PIIEnableStage2: 'off' }));
        expect(okOut.Status).toBe('Complete');
        expect(okS2Rec.Get('Text')).toBe('SSN [REDACTED_US_SSN]');
    });

    it('batches 4 records sharing a cascaded RedactionModeID into ONE DetectBatch call without EngineOverride (Cycle 4 F-7)', async () => {
        const detectSpy = vi.spyOn(MJPIIProtectionEngine.Instance.CoreEngine, 'DetectBatch');
        try {
            const stage = new ScrubPIIStage();
            stage.SourceCascadeLoader = async () => ({
                ContentSourceRedactionModeID: MODE_ROWS[0].ID, // Redact
                ContentTypeRedactionModeID: null,
            });
            const records = [
                makeRecord('cb-1', 'T1', 'SSN 123-45-6789', 'src-cascade-batch'),
                makeRecord('cb-2', 'T2', 'Email a@example.org', 'src-cascade-batch'),
                makeRecord('cb-3', 'T3', 'SSN 234-56-7890', 'src-cascade-batch'),
                makeRecord('cb-4', 'T4', 'Email b@example.org', 'src-cascade-batch'),
            ];
            const ctx = makeContext({});

            await stage.Prepare(records, ctx);
            expect(detectSpy).toHaveBeenCalledTimes(1);

            for (const rec of records) {
                const outcome = await stage.Run(rec, ctx);
                expect(outcome.Status).toBe('Complete');
                expect(rec.Get('Text')).not.toMatch(/123-45-6789|234-56-7890|a@example\.org|b@example\.org/);
            }
            // Run() consumed stashed Prepare() findings without extra DetectBatch calls
            expect(detectSpy).toHaveBeenCalledTimes(1);
        } finally {
            detectSpy.mockRestore();
        }
    });

    it('resolves System principal with UserRoles via WellKnownUserSource so reversible ScrubPII succeeds through permission-enforcing UserSettingsEncryptedVaultStore (F-1)', async () => {
        const adminRoleID = '11111111-1111-4111-8111-111111111111';
        const systemUserID = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E';

        // Real EntityInfo with permission enforcement on MJ: User Settings: only Administrator role can Read/Create/Update
        const userSettingsEntityInfo = new EntityInfo({
            ID: '22222222-2222-4222-8222-222222222222',
            Name: 'MJ: User Settings',
            BaseTable: 'UserSetting',
            BaseView: 'vwUserSettings',
            SchemaName: '__mj',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            EntityPermissions: [
                {
                    EntityID: '22222222-2222-4222-8222-222222222222',
                    RoleID: adminRoleID,
                    Role: 'Administrator',
                    CanRead: true,
                    CanCreate: true,
                    CanUpdate: true,
                    CanDelete: true,
                },
            ],
        });

        // Sanity check: confirm the exact F-1 failure mode where a roleless System UserInfo is denied read/create
        const rolelessSystemUser = new UserInfo(undefined, {
            ID: systemUserID,
            Name: 'System',
            Email: 'system@memberjunction.org',
            Type: 'Owner',
        });
        expect(userSettingsEntityInfo.GetUserPermisions(rolelessSystemUser).CanRead).toBe(false);
        expect(userSettingsEntityInfo.GetUserPermisions(rolelessSystemUser).CanCreate).toBe(false);

        // Real System UserInfo with UserRoles populated (as DatabaseWellKnownUserSource returns)
        const systemUserWithRoles = new UserInfo(undefined, {
            ID: systemUserID,
            Name: 'System',
            Email: 'system@memberjunction.org',
            Type: 'Owner',
            UserRoles: [{ UserID: systemUserID, RoleID: adminRoleID, Role: 'Administrator' }],
        });
        expect(userSettingsEntityInfo.GetUserPermisions(systemUserWithRoles).CanRead).toBe(true);
        expect(userSettingsEntityInfo.GetUserPermisions(systemUserWithRoles).CanCreate).toBe(true);

        const storedUserSettings = new Map<string, { UserID: string; Setting: string; Value: string }>();
        const persistedAttributes = new Map<string, Partial<{ Action: 'Pseudonymize'; FindingsCount: number; EntityTypes: string[]; RedactionModeID: string | null; Quarantined: boolean; VaultID: string | null }>>();

        const makeSettingEntity = (backing: { UserID: string; Setting: string; Value: string }, ctxUser: UserInfo) => ({
            NewRecord: () => undefined,
            get UserID() { return backing.UserID; },
            set UserID(v: string) { backing.UserID = v; },
            get Setting() { return backing.Setting; },
            set Setting(v: string) { backing.Setting = v; },
            get Value() { return backing.Value; },
            set Value(v: string) { backing.Value = v; },
            LatestResult: { CompleteMessage: '' },
            Save: async () => {
                const perms = userSettingsEntityInfo.GetUserPermisions(ctxUser);
                const isUpdate = storedUserSettings.has(`${backing.UserID}::${backing.Setting}`);
                if (isUpdate ? !perms.CanUpdate : !perms.CanCreate) {
                    return false;
                }
                storedUserSettings.set(`${backing.UserID}::${backing.Setting}`, { ...backing });
                return true;
            },
            Delete: async () => {
                const perms = userSettingsEntityInfo.GetUserPermisions(ctxUser);
                if (!perms.CanDelete) return false;
                return storedUserSettings.delete(`${backing.UserID}::${backing.Setting}`);
            },
        });

        const permissionEnforcingProvider = {
            EntityByName: (name: string) => (name === 'MJ: User Settings' ? userSettingsEntityInfo : undefined),
            RunView: async (params: { EntityName: string; ExtraFilter?: string; ResultType?: string }, ctxUser?: UserInfo) => {
                if (params.EntityName === 'MJ: User Settings') {
                    const perms = ctxUser ? userSettingsEntityInfo.GetUserPermisions(ctxUser) : { CanRead: false };
                    if (!perms.CanRead) {
                        return {
                            Success: false,
                            ErrorMessage: `User '${ctxUser?.Name ?? 'unknown'}' does not have read permissions on MJ: User Settings`,
                            Results: [],
                        };
                    }
                    const settingMatch = params.ExtraFilter?.match(/Setting\s*=\s*'([^']+)'/);
                    const userMatch = params.ExtraFilter?.match(/UserID\s*=\s*'([^']+)'/);
                    const matching = Array.from(storedUserSettings.values()).filter(
                        (r) =>
                            (!settingMatch || r.Setting === settingMatch[1]) &&
                            (!userMatch || r.UserID.toLowerCase() === userMatch[1].toLowerCase())
                    );
                    if (params.ResultType === 'entity_object') {
                        return {
                            Success: true,
                            Results: matching.map((row) => makeSettingEntity({ ...row }, ctxUser!)),
                        };
                    }
                    return { Success: true, Results: matching.map((r) => ({ Value: r.Value })) };
                }
                return { Success: true, Results: [] };
            },
            GetEntityObject: async (entityName: string, ctxUser?: UserInfo) => {
                if (entityName === 'MJ: User Settings') {
                    return makeSettingEntity({ UserID: '', Setting: '', Value: '' }, ctxUser!);
                }
                throw new Error(`Unexpected entity '${entityName}'`);
            },
        } as unknown as IMetadataProvider;

        const userSettingsStore = new UserSettingsEncryptedVaultStore();
        MJPIIProtectionEngine.Instance.Configure({
            VaultStorage: new EncryptedPIIVaultStorage({
                EncryptionKeyID: '85B814C8-A01B-4AE3-A252-DC9D54C914C7',
                Cipher: CreateEphemeralAes256GcmCipher(),
                BackingStore: userSettingsStore,
            }),
        });

        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUserWithRoles);
        try {
            const stage = new ScrubPIIStage();
            stage.AttributeLoader = async (id) => (persistedAttributes.get(id) as never) ?? null;
            stage.AttributePersister = async (id, meta) => {
                persistedAttributes.set(id, {
                    Action: 'Pseudonymize',
                    FindingsCount: meta.FindingsCount,
                    EntityTypes: [...meta.EntityTypes],
                    RedactionModeID: meta.RedactionModeID,
                    Quarantined: meta.Quarantined,
                    VaultID: meta.VaultID,
                });
            };

            const userA = new UserInfo(undefined, { ID: 'user-a-1111', Name: 'TriggerUserA', Email: 'a@test.local', UserRoles: [] });
            const userB = new UserInfo(undefined, { ID: 'user-b-2222', Name: 'TriggerUserB', Email: 'b@test.local', UserRoles: [] });
            const ctxA: StageContext = {
                ...makeContext({ PIIAction: 'Pseudonymize' }, false),
                ContextUser: userA,
                Provider: permissionEnforcingProvider,
            };
            const ctxB: StageContext = {
                ...makeContext({ PIIAction: 'Pseudonymize' }, false),
                ContextUser: userB,
                Provider: permissionEnforcingProvider,
            };

            // 1. First run as TriggerUserA resolves System principal with roles and persists encrypted vault to MJ: User Settings
            const rec1 = makeRecord('item-f1', 'Header', 'Employee SSN 123-45-6789');
            const out1 = await stage.Run(rec1, ctxA);
            expect(out1.Status).toBe('Complete');
            expect(sysSpy).toHaveBeenCalledWith(permissionEnforcingProvider);
            expect(rec1.Get('Text')).toBe('Employee SSN [[PII:US_SSN_1]]');
            const vaultID = persistedAttributes.get('item-f1')?.VaultID!;
            expect(vaultID).toBeTruthy();

            // Verify stored MJ: User Settings row is owned by System and contains ZERO plaintext SSN
            expect(storedUserSettings.size).toBe(1);
            const storedRow = Array.from(storedUserSettings.values())[0];
            expect(storedRow.UserID).toBe(systemUserID);
            expect(storedRow.Value).not.toContain('123-45-6789');

            // 2. Rerun triggered by a different user reuses the SAME durable vault via System principal
            const rec2 = makeRecord('item-f1', 'Header', 'Employee SSN [[PII:US_SSN_1]] and email alice@example.org');
            const out2 = await stage.Run(rec2, ctxB);
            expect(out2.Status).toBe('Complete');
            expect(rec2.Get('Text')).toBe('Employee SSN [[PII:US_SSN_1]] and email [[PII:EMAIL_ADDRESS_1]]');
            expect(persistedAttributes.get('item-f1')?.VaultID).toBe(vaultID);

            // 3. Rehydration as System principal restores BOTH original tokens from the durable User Settings row
            const restored = await MJPIIProtectionEngine.Instance.RehydrateWithVaultID(
                String(rec2.Get('Text')),
                vaultID,
                systemUserWithRoles,
                { Provider: permissionEnforcingProvider }
            );
            expect(restored?.Text).toBe('Employee SSN 123-45-6789 and email alice@example.org');
        } finally {
            sysSpy.mockRestore();
        }
    });
});
