import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CompositeKey, EntityInfo, type IMetadataProvider, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { KnowledgeHubMetadataEngine, type MJContentSourceEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import {
    BasePipelineStage,
    ConfidenceScale,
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
    AnchorVerbatimSpans,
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
    type EncryptedVaultPutOptions,
    type IEncryptedVaultBackingStore,
    type IPromptExecutionAdapter,
    MJPIIProtectionEngine,
    MJPromptPIIDecisionModel,
    PIIProtectionStartup,
    PIIVaultConflictError,
    PIIVaultStorageNotConfiguredError,
    RedactionModeResolver,
    type RedactionModeRow,
    UserSettingsEncryptedVaultStore,
} from '@memberjunction/pii-protection-mj';
import { PipelineProcessor, type StorageFactories } from '../PipelineProcessor.js';
import { BuildPipelineProcessor, PIPELINE_STAGE_WORK_TYPE } from '../PipelineStageRegistration.js';
import { CONTENT_PIPELINE_EXTRACT_PROCESS_ID, ResolveExtractProcessPIIOptions } from '../ExtractPIIOptionsResolver.js';
import { WorkingRecordCommitter } from '../WorkingRecordCommitter.js';
import { WorkingRecordHydrator } from '../WorkingRecordHydrator.js';
import {
    SCRUB_PII_ACTION_ATTRIBUTE,
    SCRUB_PII_ENTITY_TYPES_ATTRIBUTE,
    SCRUB_PII_FINDINGS_COUNT_ATTRIBUTE,
    SCRUB_PII_MEDIA_NOT_SCANNED_ATTRIBUTE,
    SCRUB_PII_PRIOR_VAULT_UNRECOVERABLE_ATTRIBUTE,
    SCRUB_PII_QUARANTINED_ATTRIBUTE,
    SCRUB_PII_STAGE,
    SCRUB_PII_STAGE2_DEGRADED_ATTRIBUTE,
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

/** In-memory durable test backing store (`IsDurable = true`) for verifying encrypted vault persistence & optimistic version checks. */
class DurableTestVaultBackingStore implements IEncryptedVaultBackingStore {
    public readonly IsDurable = true;
    public readonly Map = new Map<string, EncryptedVaultEnvelope>();

    public async Put(
        envelope: EncryptedVaultEnvelope,
        _contextUser?: UserInfo,
        _provider?: IMetadataProvider,
        options?: EncryptedVaultPutOptions
    ): Promise<void> {
        const existing = this.Map.get(envelope.VaultID);
        const currentVersion = existing?.Version ?? 0;
        if (options?.ExpectedVersion !== undefined && existing && currentVersion !== options.ExpectedVersion) {
            throw new PIIVaultConflictError(envelope.VaultID, options.ExpectedVersion, currentVersion);
        }
        const nextVersion = existing ? currentVersion + 1 : 1;
        this.Map.set(envelope.VaultID, { ...envelope, Version: nextVersion });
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

/** Programmable stub Extract stage for testing early-stop/budget-expiry & quarantine recovery paths. */
let customExtractBehaviour: (record: WorkingRecord, context: StageContext) => Promise<StageOutcome> = async () =>
    Outcome.Complete();

@RegisterClass(BasePipelineStage, 'ScrubTestConfigurableExtract')
class ScrubTestConfigurableExtractStage extends BasePipelineStage {
    public readonly Name = 'ScrubTestConfigurableExtract';
    public readonly Entity = 'Content Item' as const;
    public readonly StatusField = 'ExtractionStatus';

    public async Run(record: WorkingRecord, context: StageContext): Promise<StageOutcome> {
        return customExtractBehaviour(record, context);
    }
}

/** Builds a realistic in-memory MJ provider supporting Content Items, Content Item Attributes, Chunks, and Sources/Types. */
function makeInMemoryPipelineProvider(options: {
    storedItem: Record<string, unknown>;
    extraItemFields?: string[];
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
                return wrapEntity(options.storedItem, [...ITEM_FIELDS, ...(options.extraItemFields ?? [])]);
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
    void ScrubTestConfigurableExtractStage;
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

    describe('HIPAA scalar columns', () => {
        const model: IPIIDecisionModel = {
            Name: 'Clinical identifiers',
            SupportsCandidateVerification: false,
            SupportsSpanExtraction: true,
            TrustTier: 'Local',
            ExtractSpans: async ({ Texts }) => Texts.map(text => AnchorVerbatimSpans(text, [
                { EntityType: 'DATE_TIME', Value: '1958-03-14T00:00:00.000Z', Score: 0.99 },
                { EntityType: 'MRN', Value: '482913', Score: 0.99 },
            ])),
        };
        const columns = { BirthDate: new Date('1958-03-14'), MRN: 482913, PageCount: 5 };
        const newRecord = () => {
            const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/chart', 'chart-1'));
            record.SetExtension('Pipeline', 'customColumns', { ...columns });
            return record;
        };
        const context = (action: string, birthType = 'datetime', nullable = true, mrnType = 'int') =>
            makeContext({ PIIAction: action, PIIProfile: 'HIPAA_SafeHarbor' }, true, {
                EntityByName: () => new EntityInfo({
                    Name: 'MJ: Content Items',
                    Fields: [
                        { Name: 'BirthDate', Type: birthType, AllowsNull: nullable },
                        { Name: 'MRN', Type: mrnType, AllowsNull: true },
                    ],
                }),
            });
        let stage: ScrubPIIStage;
        beforeEach(() => {
            stage = new ScrubPIIStage();
            stage.EngineOverride = new PIIProtectionEngine({ Stage2Model: model });
        });

        describe.each(['Run', 'ScrubDiscoveredMetadataChild', 'ScrubRootMetadata'] as const)('%s', method => {
            it('nulls nullable date and number columns and preserves unrelated metrics', async () => {
                const record = newRecord();
                const ctx = context('Redact');
                if (method === 'Run') {
                    await stage.Prepare([record], ctx);
                }
                await stage[method](record, ctx);
                expect(record.GetExtension('Pipeline', 'customColumns')).toEqual({ BirthDate: null, MRN: null, PageCount: 5 });
            });

            it('writes replacements into text targets only', async () => {
                const record = newRecord();
                await stage[method](record, context('Redact', 'nvarchar', false, 'varchar'));
                expect(record.GetExtension('Pipeline', 'customColumns')).toEqual({
                    BirthDate: '[REDACTED_DATE_TIME]', MRN: '[REDACTED_MRN]', PageCount: 5,
                });
            });

            it('fails closed and strips raw metadata for a non-nullable date', async () => {
                const record = newRecord();
                await expect(stage[method](record, context('Redact', 'date', false))).rejects.toBeInstanceOf(FatalStageError);
                expect(record.GetExtension('Pipeline', 'customColumns')).toEqual({ PageCount: 5 });
            });

            it('counts both findings and skips the quarantined item without committing raw scalars', async () => {
                const record = newRecord();
                const outcome = await stage[method](record, context('Quarantine'));
                if (method === 'Run') {
                    expect(outcome).toMatchObject({ Status: 'Skipped' });
                } else if (method === 'ScrubDiscoveredMetadataChild') {
                    expect(record.GetExtension('Pipeline', 'childSkipped')).toBe(true);
                }
                expect(record.IsComplete).toBe(true);
                expect(record.GetExtension(SCRUB_PII_STAGE, 'quarantined')).toBe(true);
                expect(record.GetExtension(SCRUB_PII_STAGE, 'findingsCount')).toBe(2);
                expect(record.GetExtension('Pipeline', 'customColumns')).toEqual({ PageCount: 5 });
                expect(record.GetExtension('Pipeline', 'clearColumns')).toEqual(expect.arrayContaining(['BirthDate', 'MRN']));
                expect(record.GetExtension('Pipeline', 'columns')).toMatchObject({ TaggingStatus: 'Skipped' });
            });
        });

        it('routes a metadata-only child with just a short MRN through quarantine before CommitChild', async () => {
            const { provider } = makeInMemoryPipelineProvider({ storedItem: { ID: 'chart-1' } });
            const child = newRecord();
            child.SetExtension('Pipeline', 'customColumns', { MRN: 482913 });
            const previousExtract = customExtractBehaviour;
            const hydrator = new WorkingRecordHydrator(provider, TEST_USER);
            const committer = new WorkingRecordCommitter(provider, TEST_USER);
            vi.spyOn(hydrator, 'Hydrate').mockResolvedValue(makeRecord('container', '', ''));
            vi.spyOn(committer, 'Commit').mockResolvedValue({ RecordID: 'container', ColumnsWritten: [], Created: false });
            const commitChild = vi.spyOn(committer, 'CommitChild')
                .mockResolvedValue({ RecordID: 'chart-1', ColumnsWritten: ['MRN'], Created: false });
            customExtractBehaviour = async parent => {
                parent.AddChild(child);
                return Outcome.Complete();
            };
            MJPIIProtectionEngine.Instance.Configure({ Stage2Model: model });
            try {
                const processor = new PipelineProcessor({
                    Stages: ['ScrubTestConfigurableExtract'],
                    IsTest: false,
                    Configuration: { PIIAction: 'Quarantine', PIIProfile: 'HIPAA_SafeHarbor' },
                }, { Hydrator: () => hydrator, Committer: () => committer });
                const result = await processor.ProcessRecord(
                    { RecordID: 'container', EntityID: 'content-item' }, { Provider: provider, ContextUser: TEST_USER }
                );
                expect(result.Status).toBe('Succeeded');
                expect(commitChild).toHaveBeenCalledWith(child, expect.objectContaining({ ContentSourceID: 'src-1' }),
                    'ExtractionStatus', 'Skipped');
                expect(child.GetExtension('Pipeline', 'customColumns')).toEqual({});
                expect(child.GetExtension('Pipeline', 'clearColumns')).toContain('MRN');
                expect(child.GetExtension(SCRUB_PII_STAGE, 'findingsCount')).toBe(1);
            } finally {
                MJPIIProtectionEngine.Instance.ClearStage2Model();
                customExtractBehaviour = previousExtract;
            }
        });

        it('keeps the persisted quarantine on discovery, clean-body re-extraction with PII metadata, and rediscovery', async () => {
            const storedItem = { ID: 'chart-1', ...columns, ExtractionStatus: 'Pending' };
            const { provider, attributes } = makeInMemoryPipelineProvider({ storedItem, extraItemFields: Object.keys(columns) });
            const ctx = makeContext({ PIIAction: 'Quarantine', PIIProfile: 'HIPAA_SafeHarbor' }, false, provider);
            const committer = new WorkingRecordCommitter(provider, TEST_USER);
            for (const step of ['discover', 'extract', 'rediscover']) {
                const record = newRecord();
                if (step === 'extract') {
                    record.Restore('Text', 'Clean report', 6, 'Extract');
                    expect((await stage.Run(record, ctx)).Status).toBe('Skipped');
                } else {
                    await stage.ScrubDiscoveredMetadataChild(record, ctx);
                    expect(record.GetExtension('Pipeline', 'childSkipped')).toBe(true);
                }
                if (step === 'extract') {
                    await committer.Commit(record, 'ExtractionStatus', 'Skipped', false);
                } else {
                    await committer.CommitChild(record, {}, 'ExtractionStatus', 'Skipped');
                }
                expect(storedItem).toMatchObject({ BirthDate: null, MRN: null, PageCount: 5, ExtractionStatus: 'Skipped' });
                expect(attributes.get(SCRUB_PII_QUARANTINED_ATTRIBUTE)?.Value).toBe('true');
                expect(attributes.get(SCRUB_PII_FINDINGS_COUNT_ATTRIBUTE)?.Value).toBe('2');
            }
        });
    });

    it('registers under BasePipelineStage "ScrubPII" with IsolatesRetryState=false and proper Declaration (F-2)', () => {
        const resolved = BasePipelineStage.Resolve(SCRUB_PII_STAGE);
        expect(resolved).toBeInstanceOf(ScrubPIIStage);
        expect(resolved!.IsolatesRetryState).toBe(false);
        expect(resolved!.Declaration.Reads).toEqual(['Text', 'Title', 'Decorator', 'Modality']);
        expect(resolved!.Declaration.Writes).toEqual(['Text', 'Title', 'Decorator']);
        expect(resolved!.Declaration.WritesExtensions).toContain('ScrubPII.vaultId');
        expect(resolved!.Declaration.WritesExtensions).toContain('ScrubPII.mediaNotScanned');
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

    it('preserves producer provenance on scrubbed Text/Title so subsequent Extract updates replace prior redacted text on top-level items and archive children (Cycle 3 F-1)', async () => {
        const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

        // Dynamic stub Extract stage whose output changes between Run 1, Run 2, and Run 3
        let nextBody = '';
        let nextTitle = '';
        let lastExtractAccepted = false;

        @RegisterClass(BasePipelineStage, 'ScrubTestDynamicExtractF1')
        class ScrubTestDynamicExtractF1 extends BasePipelineStage {
            public readonly Name = 'ScrubTestDynamicExtractF1';
            public readonly Entity = 'Content Item' as const;
            public readonly StatusField = 'ExtractionStatus';

            public async Run(record: WorkingRecord): Promise<StageOutcome> {
                lastExtractAccepted = record.Propose('Text', nextBody, ConfidenceScale.ExtractorText, 'Extract');
                record.Propose('Title', nextTitle, ConfidenceScale.ExtractorTitle, 'Extract');
                record.SetExtension('Pipeline', 'checksum', sha256(nextBody));
                return Outcome.Complete();
            }
        }
        void ScrubTestDynamicExtractF1;

        const itemsById = new Map<string, Record<string, unknown>>([
            [
                'item-f1-top',
                {
                    ID: 'item-f1-top',
                    ContentSourceID: 'src-f1',
                    URL: 'https://x.test/policy',
                    Name: '',
                    Text: '',
                    Checksum: null,
                    FieldConfidence: null,
                    ExtractionStatus: 'Pending',
                    TaggingStatus: 'Pending',
                    SegmentationStatus: 'Pending',
                    EmbeddingStatus: 'Pending',
                    DeleteStatus: null,
                },
            ],
        ]);
        const attributesByItem = new Map<string, Map<string, Record<string, unknown>>>();

        const wrapRow = (
            backing: Record<string, unknown>,
            fieldNames: string[],
            onSave?: () => void,
            onDelete?: () => void
        ) => {
            let current = backing;
            const target: Record<string, unknown> = {
                Fields: fieldNames.map((Name) => ({ Name })),
                NewRecord: () => undefined,
                InnerLoad: async (ck: CompositeKey) => {
                    const id = String(ck.KeyValuePairs[0]?.Value ?? '');
                    const found = itemsById.get(id);
                    if (!found) {
                        return false;
                    }
                    current = found;
                    return true;
                },
                Load: async () => true,
                Save: async () => {
                    onSave?.();
                    return true;
                },
                Delete: async () => {
                    onDelete?.();
                    return true;
                },
            };
            return new Proxy(target, {
                get: (t, prop: string) => (prop in t ? t[prop] : current[prop]),
                set: (t, prop: string, val: unknown) => {
                    if (prop in t) {
                        t[prop] = val;
                    } else {
                        current[prop] = val;
                    }
                    return true;
                },
            });
        };

        const provider = {
            EntityByName: () => undefined,
            GetEntityObject: async (entityName: string) => {
                if (entityName === 'MJ: Content Items') {
                    const blank: Record<string, unknown> = {
                        ID: `child-f1-${itemsById.size + 1}`,
                        DeleteStatus: null,
                    };
                    return wrapRow(blank, [...ITEM_FIELDS, 'ContentSourceID', 'ParentID', 'ContentTypeID', 'ContentSourceTypeID', 'ContentFileTypeID'], () => {
                        if (typeof blank['ID'] === 'string' && !itemsById.has(blank['ID'])) {
                            itemsById.set(blank['ID'], blank);
                        }
                    });
                }
                if (entityName === 'MJ: Content Item Attributes') {
                    const attr: Record<string, unknown> = {};
                    return wrapRow(attr, ['ID', 'ContentItemID', 'Name', 'Value'], () => {
                        const cid = String(attr['ContentItemID'] ?? '');
                        let m = attributesByItem.get(cid);
                        if (!m) {
                            m = new Map();
                            attributesByItem.set(cid, m);
                        }
                        m.set(String(attr['Name']), attr);
                    });
                }
                return wrapRow({}, ['ID']);
            },
            RunView: async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Content Items') {
                    const urlMatch = params.ExtraFilter?.match(/URL\s*=\s*'([^']+)'/);
                    const parentMatch = params.ExtraFilter?.match(/ParentID\s*=\s*'([^']+)'/);
                    const rows = Array.from(itemsById.values()).filter((r) => {
                        if (urlMatch && r['URL'] !== urlMatch[1]) return false;
                        if (parentMatch && r['ParentID'] !== parentMatch[1]) return false;
                        if (params.ExtraFilter?.includes('DeleteStatus IS NULL') && r['DeleteStatus'] != null) return false;
                        return true;
                    });
                    return { Success: true, Results: rows };
                }
                if (params.EntityName === 'MJ: Content Item Attributes') {
                    const cidMatch = params.ExtraFilter?.match(/ContentItemID\s*=\s*'([^']+)'/);
                    const m = cidMatch ? attributesByItem.get(cidMatch[1]) : undefined;
                    const rows = m
                        ? Array.from(m.values()).map((attr) =>
                              wrapRow(attr, ['ID', 'ContentItemID', 'Name', 'Value'], () => undefined, () => {
                                  m.delete(String(attr['Name']));
                              })
                          )
                        : [];
                    return { Success: true, Results: rows };
                }
                return { Success: true, Results: [] };
            },
        } as unknown as IMetadataProvider;

        const khConfigSpy = vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
        const khSourceSpy = vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentSourceByID').mockReturnValue({
            ID: 'src-f1',
            ContentTypeID: 'ct-1',
            ContentSourceTypeID: 'cst-1',
            ContentFileTypeID: 'cft-1',
        } as unknown as MJContentSourceEntity);

        try {
            // 1. Top-level item through REAL WorkingRecordHydrator + WorkingRecordCommitter
            const topProcessor = new PipelineProcessor(
                { Stages: ['ScrubTestDynamicExtractF1', SCRUB_PII_STAGE], IsTest: false, Configuration: { PIIAction: 'Redact' } },
                {
                    Hydrator: (p, u) => new WorkingRecordHydrator(p, u),
                    Committer: (p, u) => new WorkingRecordCommitter(p, u),
                }
            );

            // Run 1: v1 with PII
            nextTitle = 'Policy by alice@example.org';
            nextBody = 'v1: contact alice@example.org';
            const r1 = await topProcessor.ProcessRecord(
                { RecordID: 'item-f1-top', EntityID: 'content-item-entity' },
                { Provider: provider, ContextUser: TEST_USER }
            );
            expect(r1.Status).toBe('Succeeded');
            expect(lastExtractAccepted).toBe(true);
            const storedTop = itemsById.get('item-f1-top')!;
            expect(storedTop['Text']).toBe('v1: contact [REDACTED_EMAIL_ADDRESS]');
            expect(storedTop['Name']).toBe('Policy by [REDACTED_EMAIL_ADDRESS]');

            // Run 2: v2 without PII — Extract MUST replace v1 instead of being rejected by FieldConfidence!
            storedTop['ExtractionStatus'] = 'Pending';
            storedTop['SegmentationStatus'] = 'Complete';
            storedTop['TaggingStatus'] = 'Complete';
            storedTop['EmbeddingStatus'] = 'Complete';
            nextTitle = 'Updated Policy Title';
            nextBody = 'v2: policy has CHANGED';
            const r2 = await topProcessor.ProcessRecord(
                { RecordID: 'item-f1-top', EntityID: 'content-item-entity' },
                { Provider: provider, ContextUser: TEST_USER }
            );
            expect(r2.Status).toBe('Succeeded');
            expect(lastExtractAccepted).toBe(true);
            expect(storedTop['Text']).toBe('v2: policy has CHANGED');
            expect(storedTop['Name']).toBe('Updated Policy Title');
            expect(storedTop['Checksum']).toBe(sha256('v2: policy has CHANGED'));
            expect(storedTop['SegmentationStatus']).toBe('Pending');
            expect(storedTop['TaggingStatus']).toBe('Pending');
            expect(storedTop['EmbeddingStatus']).toBe('Pending');

            // 2. Existing archive child through REAL WorkingRecordHydrator + WorkingRecordCommitter (CommitChild)
            let nextChildBody = '';

            @RegisterClass(BasePipelineStage, 'ScrubTestDynamicArchiveF1')
            class ScrubTestDynamicArchiveF1 extends BasePipelineStage {
                public readonly Name = 'ScrubTestDynamicArchiveF1';
                public readonly Entity = 'Content Item' as const;
                public readonly StatusField = 'ExtractionStatus';

                public async Run(record: WorkingRecord): Promise<StageOutcome> {
                    record.MarkComplete();
                    const child = new WorkingRecord(
                        new WorkingRecordIdentity('Content Item', 'https://x.test/arc.zip#member.txt')
                    );
                    child.Propose('Title', 'member.txt', ConfidenceScale.ExtractorTitle, 'Extract');
                    child.Propose('Text', nextChildBody, ConfidenceScale.ExtractorText, 'Extract');
                    child.SetExtension('Pipeline', 'checksum', sha256(nextChildBody));
                    record.AddChild(child);
                    return Outcome.Complete();
                }
            }
            void ScrubTestDynamicArchiveF1;

            itemsById.set('arc-f1', {
                ID: 'arc-f1',
                ContentSourceID: 'src-f1',
                URL: 'https://x.test/arc.zip',
                Name: 'arc.zip',
                Text: '',
                Checksum: null,
                FieldConfidence: null,
                ExtractionStatus: 'Pending',
                TaggingStatus: 'Pending',
                SegmentationStatus: 'Pending',
                EmbeddingStatus: 'Pending',
                DeleteStatus: null,
            });

            const archiveProcessor = new PipelineProcessor(
                { Stages: ['ScrubTestDynamicArchiveF1', SCRUB_PII_STAGE], IsTest: false, Configuration: { PIIAction: 'Redact' } },
                {
                    Hydrator: (p, u) => new WorkingRecordHydrator(p, u),
                    Committer: (p, u) => new WorkingRecordCommitter(p, u),
                }
            );

            // Archive Run 1: member has PII -> scrubbed and saved
            nextChildBody = 'v1 child: contact alice@example.org';
            const a1 = await archiveProcessor.ProcessRecord(
                { RecordID: 'arc-f1', EntityID: 'content-item-entity' },
                { Provider: provider, ContextUser: TEST_USER }
            );
            expect(a1.Status).toBe('Succeeded');
            const childRow = Array.from(itemsById.values()).find((r) => r['URL'] === 'https://x.test/arc.zip#member.txt')!;
            expect(childRow).toBeDefined();
            expect(childRow['Text']).toBe('v1 child: contact [REDACTED_EMAIL_ADDRESS]');

            // Archive Run 2: member updated to clean text with NO PII -> CommitChild MUST overwrite with v2!
            nextChildBody = 'v2 child: policy has CHANGED';
            const a2 = await archiveProcessor.ProcessRecord(
                { RecordID: 'arc-f1', EntityID: 'content-item-entity' },
                { Provider: provider, ContextUser: TEST_USER }
            );
            expect(a2.Status).toBe('Succeeded');
            expect(childRow['Text']).toBe('v2 child: policy has CHANGED');
            expect(childRow['Checksum']).toBe(sha256('v2 child: policy has CHANGED'));
        } finally {
            khConfigSpy.mockRestore();
            khSourceSpy.mockRestore();
        }
    });

    it('forces downstream reset on Redact and marks all live chunks for deletion on Quarantine for already-indexed top-level items and archive children (Cycle 3 F-2)', async () => {
        const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
        const rawBody = 'Employee SSN 123-45-6789 on file';
        const redactedBody = 'Employee SSN [REDACTED_US_SSN] on file';

        @RegisterClass(BasePipelineStage, 'ScrubTestIndexedExtractF2')
        class ScrubTestIndexedExtractF2 extends BasePipelineStage {
            public readonly Name = 'ScrubTestIndexedExtractF2';
            public readonly Entity = 'Content Item' as const;
            public readonly StatusField = 'ExtractionStatus';

            public async Run(record: WorkingRecord): Promise<StageOutcome> {
                record.Propose('Text', rawBody, ConfidenceScale.ExtractorText, 'Extract');
                record.SetExtension('Pipeline', 'checksum', sha256(rawBody));
                return Outcome.Complete();
            }
        }
        void ScrubTestIndexedExtractF2;

        @RegisterClass(BasePipelineStage, 'ScrubTestIndexedArchiveF2')
        class ScrubTestIndexedArchiveF2 extends BasePipelineStage {
            public readonly Name = 'ScrubTestIndexedArchiveF2';
            public readonly Entity = 'Content Item' as const;
            public readonly StatusField = 'ExtractionStatus';

            public async Run(record: WorkingRecord): Promise<StageOutcome> {
                record.MarkComplete();
                const member = new WorkingRecord(
                    new WorkingRecordIdentity('Content Item', 'https://x.test/indexed-arc.zip#hr.txt')
                );
                member.Propose('Title', 'HR Record', ConfidenceScale.ExtractorTitle, 'Extract');
                member.Propose('Text', rawBody, ConfidenceScale.ExtractorText, 'Extract');
                member.SetExtension('Pipeline', 'checksum', sha256(rawBody));
                record.AddChild(member);
                return Outcome.Complete();
            }
        }
        void ScrubTestIndexedArchiveF2;

        const itemsById = new Map<string, Record<string, unknown>>([
            [
                'item-f2-redact',
                {
                    ID: 'item-f2-redact',
                    ContentSourceID: 'src-f2',
                    URL: 'https://x.test/indexed-redact',
                    Name: 'HR Doc',
                    Text: rawBody,
                    Checksum: sha256(rawBody),
                    FieldConfidence: JSON.stringify({ Text: { Score: ConfidenceScale.ExtractorText, SetBy: 'Extract' } }),
                    ExtractionStatus: 'Complete',
                    TaggingStatus: 'Complete',
                    SegmentationStatus: 'Complete',
                    EmbeddingStatus: 'Complete',
                    DeleteStatus: null,
                },
            ],
            [
                'item-f2-quarantine',
                {
                    ID: 'item-f2-quarantine',
                    ContentSourceID: 'src-f2',
                    URL: 'https://x.test/indexed-quarantine',
                    Name: 'HR Quarantine Doc',
                    Text: rawBody,
                    Checksum: sha256(rawBody),
                    FieldConfidence: JSON.stringify({ Text: { Score: ConfidenceScale.ExtractorText, SetBy: 'Extract' } }),
                    ExtractionStatus: 'Complete',
                    TaggingStatus: 'Complete',
                    SegmentationStatus: 'Complete',
                    EmbeddingStatus: 'Complete',
                    DeleteStatus: null,
                },
            ],
            [
                'arc-f2-parent',
                {
                    ID: 'arc-f2-parent',
                    ContentSourceID: 'src-f2',
                    URL: 'https://x.test/indexed-arc.zip',
                    Name: 'indexed-arc.zip',
                    Text: '',
                    Checksum: null,
                    FieldConfidence: null,
                    ExtractionStatus: 'Pending',
                    TaggingStatus: 'Skipped',
                    SegmentationStatus: 'Skipped',
                    EmbeddingStatus: 'Skipped',
                    DeleteStatus: null,
                },
            ],
            [
                'arc-f2-child',
                {
                    ID: 'arc-f2-child',
                    ContentSourceID: 'src-f2',
                    ParentID: 'arc-f2-parent',
                    URL: 'https://x.test/indexed-arc.zip#hr.txt',
                    Name: 'HR Record',
                    Text: rawBody,
                    Checksum: sha256(rawBody),
                    FieldConfidence: JSON.stringify({ Text: { Score: ConfidenceScale.ExtractorText, SetBy: 'Extract' } }),
                    ExtractionStatus: 'Complete',
                    TaggingStatus: 'Complete',
                    SegmentationStatus: 'Complete',
                    EmbeddingStatus: 'Complete',
                    DeleteStatus: null,
                },
            ],
        ]);
        const chunksById = new Map<string, Record<string, unknown>>([
            ['chk-redact-1', { ID: 'chk-redact-1', ContentItemID: 'item-f2-redact', Text: rawBody, DeleteStatus: null }],
            ['chk-quar-1', { ID: 'chk-quar-1', ContentItemID: 'item-f2-quarantine', Text: rawBody, DeleteStatus: null }],
            ['chk-quar-2', { ID: 'chk-quar-2', ContentItemID: 'item-f2-quarantine', Text: 'Second chunk', DeleteStatus: null }],
            ['chk-child-q-1', { ID: 'chk-child-q-1', ContentItemID: 'arc-f2-child', Text: rawBody, DeleteStatus: null }],
        ]);
        const attributesByItem = new Map<string, Map<string, Record<string, unknown>>>();

        const wrapMapEntity = (map: Map<string, Record<string, unknown>>, fieldNames: string[], initial?: Record<string, unknown>) => {
            let current: Record<string, unknown> = initial ?? {};
            const target: Record<string, unknown> = {
                Fields: fieldNames.map((Name) => ({ Name })),
                NewRecord: () => undefined,
                InnerLoad: async (ck: CompositeKey) => {
                    const id = String(ck.KeyValuePairs[0]?.Value ?? '');
                    const found = map.get(id);
                    if (!found) return false;
                    current = found;
                    return true;
                },
                Load: async () => true,
                Save: async () => {
                    if (typeof current['ID'] === 'string') {
                        map.set(current['ID'], current);
                    }
                    return true;
                },
                Delete: async () => true,
            };
            return new Proxy(target, {
                get: (t, prop: string) => (prop in t ? t[prop] : current[prop]),
                set: (t, prop: string, val: unknown) => {
                    if (prop in t) t[prop] = val;
                    else current[prop] = val;
                    return true;
                },
            });
        };

        const provider = {
            EntityByName: () => undefined,
            GetEntityObject: async (entityName: string) => {
                if (entityName === 'MJ: Content Items') {
                    return wrapMapEntity(itemsById, [...ITEM_FIELDS, 'ContentSourceID', 'ParentID']);
                }
                if (entityName === 'MJ: Content Item Chunks') {
                    return wrapMapEntity(chunksById, ['ID', 'ContentItemID', 'Text', 'DeleteStatus', 'EmbeddingStatus']);
                }
                if (entityName === 'MJ: Content Item Attributes') {
                    const attr: Record<string, unknown> = {};
                    return new Proxy(
                        {
                            NewRecord: () => undefined,
                            Save: async () => {
                                const cid = String(attr['ContentItemID'] ?? '');
                                let m = attributesByItem.get(cid);
                                if (!m) {
                                    m = new Map();
                                    attributesByItem.set(cid, m);
                                }
                                m.set(String(attr['Name']), attr);
                                return true;
                            },
                            Delete: async () => true,
                        },
                        {
                            get: (t, prop: string) => (prop in t ? (t as Record<string, unknown>)[prop] : attr[prop]),
                            set: (_t, prop: string, val: unknown) => {
                                attr[prop] = val;
                                return true;
                            },
                        }
                    );
                }
                return wrapMapEntity(new Map(), ['ID']);
            },
            RunView: async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Content Items') {
                    const urlMatch = params.ExtraFilter?.match(/URL\s*=\s*'([^']+)'/);
                    const parentMatch = params.ExtraFilter?.match(/ParentID\s*=\s*'([^']+)'/);
                    const rows = Array.from(itemsById.values()).filter((r) => {
                        if (urlMatch && r['URL'] !== urlMatch[1]) return false;
                        if (parentMatch && r['ParentID'] !== parentMatch[1]) return false;
                        if (params.ExtraFilter?.includes('DeleteStatus IS NULL') && r['DeleteStatus'] != null) return false;
                        return true;
                    });
                    return { Success: true, Results: rows };
                }
                if (params.EntityName === 'MJ: Content Item Chunks') {
                    const itemMatch = params.ExtraFilter?.match(/ContentItemID\s*=\s*'([^']+)'/);
                    const rows = Array.from(chunksById.values()).filter((c) => {
                        if (itemMatch && c['ContentItemID'] !== itemMatch[1]) return false;
                        if (params.ExtraFilter?.includes('DeleteStatus IS NULL') && c['DeleteStatus'] != null) return false;
                        return true;
                    });
                    return { Success: true, Results: rows };
                }
                if (params.EntityName === 'MJ: Content Item Attributes') {
                    return { Success: true, Results: [] };
                }
                return { Success: true, Results: [] };
            },
        } as unknown as IMetadataProvider;

        const khConfigSpy = vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
        const khSourceSpy = vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentSourceByID').mockReturnValue({
            ID: 'src-f2',
            ContentTypeID: 'ct-1',
            ContentSourceTypeID: 'cst-1',
            ContentFileTypeID: 'cft-1',
        } as unknown as MJContentSourceEntity);

        try {
            // (a) Redact newly enabled on already-indexed item MUST reset Segmentation/Tagging/Embedding to Pending
            const redactProcessor = new PipelineProcessor(
                { Stages: ['ScrubTestIndexedExtractF2', SCRUB_PII_STAGE], IsTest: false, Configuration: { PIIAction: 'Redact' } },
                {
                    Hydrator: (p, u) => new WorkingRecordHydrator(p, u),
                    Committer: (p, u) => new WorkingRecordCommitter(p, u),
                }
            );
            const redactRes = await redactProcessor.ProcessRecord(
                { RecordID: 'item-f2-redact', EntityID: 'content-item-entity' },
                { Provider: provider, ContextUser: TEST_USER }
            );
            expect(redactRes.Status).toBe('Succeeded');
            const redactItem = itemsById.get('item-f2-redact')!;
            expect(redactItem['Text']).toBe(redactedBody);
            expect(redactItem['Checksum']).toBe(sha256(redactedBody));
            expect(redactItem['SegmentationStatus']).toBe('Pending');
            expect(redactItem['TaggingStatus']).toBe('Pending');
            expect(redactItem['EmbeddingStatus']).toBe('Pending');

            // Re-running once downstream completes with the SAME Redact policy & unchanged raw text MUST be idempotent
            redactItem['SegmentationStatus'] = 'Complete';
            redactItem['TaggingStatus'] = 'Complete';
            redactItem['EmbeddingStatus'] = 'Complete';
            const redactRepeat = await redactProcessor.ProcessRecord(
                { RecordID: 'item-f2-redact', EntityID: 'content-item-entity' },
                { Provider: provider, ContextUser: TEST_USER }
            );
            expect(redactRepeat.Status).toBe('Succeeded');
            expect(redactItem['SegmentationStatus']).toBe('Complete');
            expect(redactItem['TaggingStatus']).toBe('Complete');
            expect(redactItem['EmbeddingStatus']).toBe('Complete');

            // (b1) Quarantine on already-indexed top-level item MUST mark ALL live chunks DeleteStatus='Pending'
            const quarantineProcessor = new PipelineProcessor(
                { Stages: ['ScrubTestIndexedExtractF2', SCRUB_PII_STAGE], IsTest: false, Configuration: { PIIAction: 'Quarantine' } },
                {
                    Hydrator: (p, u) => new WorkingRecordHydrator(p, u),
                    Committer: (p, u) => new WorkingRecordCommitter(p, u),
                }
            );
            const quarRes = await quarantineProcessor.ProcessRecord(
                { RecordID: 'item-f2-quarantine', EntityID: 'content-item-entity' },
                { Provider: provider, ContextUser: TEST_USER }
            );
            expect(quarRes.Status).toBe('Skipped');
            const quarItem = itemsById.get('item-f2-quarantine')!;
            expect(quarItem['Text']).toBeNull();
            expect(quarItem['Name']).toBeNull();
            expect(quarItem['Checksum']).toBeNull();
            expect(quarItem['ExtractionStatus']).toBe('Skipped');
            expect(quarItem['SegmentationStatus']).toBe('Skipped');
            expect(quarItem['TaggingStatus']).toBe('Skipped');
            expect(quarItem['EmbeddingStatus']).toBe('Skipped');
            expect(chunksById.get('chk-quar-1')?.['DeleteStatus']).toBe('Pending');
            expect(chunksById.get('chk-quar-2')?.['DeleteStatus']).toBe('Pending');

            // (b2) Quarantine on already-indexed archive child MUST clear child fields & mark its live chunk Pending delete
            const archiveQuarantineProcessor = new PipelineProcessor(
                { Stages: ['ScrubTestIndexedArchiveF2', SCRUB_PII_STAGE], IsTest: false, Configuration: { PIIAction: 'Quarantine' } },
                {
                    Hydrator: (p, u) => new WorkingRecordHydrator(p, u),
                    Committer: (p, u) => new WorkingRecordCommitter(p, u),
                }
            );
            const arcQuarRes = await archiveQuarantineProcessor.ProcessRecord(
                { RecordID: 'arc-f2-parent', EntityID: 'content-item-entity' },
                { Provider: provider, ContextUser: TEST_USER }
            );
            expect(arcQuarRes.Status).toBe('Succeeded');
            const quarChild = itemsById.get('arc-f2-child')!;
            expect(quarChild['Text']).toBeNull();
            expect(quarChild['Name']).toBeNull();
            expect(quarChild['Checksum']).toBeNull();
            expect(quarChild['ExtractionStatus']).toBe('Skipped');
            expect(quarChild['SegmentationStatus']).toBe('Skipped');
            expect(quarChild['TaggingStatus']).toBe('Skipped');
            expect(quarChild['EmbeddingStatus']).toBe('Skipped');
            expect(chunksById.get('chk-child-q-1')?.['DeleteStatus']).toBe('Pending');
        } finally {
            khConfigSpy.mockRestore();
            khSourceSpy.mockRestore();
        }
    });

    it('continues with Stage-1 results and records Stage2Degraded for StructuredPII ambiguous values under PIIProtectionStartup default routes while keeping semantic/FailClosed/explicit Stage-2 fail-closed (Cycle 3 F-4)', async () => {
        // Reproduce shipped defaults: ConfigureStage2Model allows Local/VPC_Private/BAA_Cloud (0 attested BAAs),
        // while the shipped PII prompts bind to Google (Gemini 3.1 Flash-Lite) and Anthropic (Claude Haiku 4.5).
        const shippedRoutesAdapter: IPromptExecutionAdapter = {
            FindPromptByName: async (name: string) => ({ ID: `prompt-${name}`, Name: name }) as never,
            ResolvePromptRoutes: async () => [
                {
                    ModelID: 'm-gemini',
                    ModelName: 'Gemini 3.1 Flash-Lite',
                    VendorName: 'Google',
                    DriverClass: 'GeminiLLM',
                    Priority: 1,
                },
                {
                    ModelID: 'm-claude',
                    ModelName: 'Claude Haiku 4.5',
                    VendorName: 'Anthropic',
                    DriverClass: 'AnthropicLLM',
                    Priority: 2,
                },
            ],
            ExecutePrompt: async () => {
                throw new Error('Must never call ExecutePrompt for un-attested Public_Cloud routes');
            },
        };

        PIIProtectionStartup.Instance.ConfigureStage2Model(TEST_USER, undefined, {
            PromptAdapter: shippedRoutesAdapter,
        });

        try {
            const persisted = new Map<string, { Stage2Degraded?: boolean }>();
            const stage = new ScrubPIIStage();
            stage.AttributeLoader = async () => null;
            stage.AttributePersister = async (id, meta) => {
                persisted.set(id, { Stage2Degraded: meta.Stage2Degraded });
            };

            // 1. Ambiguous 9-digit member ID under default StructuredPII -> MUST succeed & record Stage2Degraded
            const recMember = makeRecord('r-f4-member', 'Renewal', 'Member ID 482910384 renewed.');
            const outMember = await stage.Run(recMember, makeContext({ PIIAction: 'Redact' }));
            expect(outMember.Status).toBe('Complete');
            expect(recMember.Get('Text')).toBe('Member ID 482910384 renewed.');
            expect(recMember.GetExtension(SCRUB_PII_STAGE, 'stage2Degraded')).toBe(true);
            expect(persisted.get('r-f4-member')?.Stage2Degraded).toBe(true);

            // 2. Ambiguous EIN-like SKU under default StructuredPII -> MUST succeed & record Stage2Degraded
            const recSku = makeRecord('r-f4-sku', 'Inventory', 'SKU 12-3456789 is out of stock');
            const outSku = await stage.Run(recSku, makeContext({ PIIAction: 'Redact' }));
            expect(outSku.Status).toBe('Complete');
            expect(recSku.Get('Text')).toBe('SKU 12-3456789 is out of stock');
            expect(recSku.GetExtension(SCRUB_PII_STAGE, 'stage2Degraded')).toBe(true);
            expect(persisted.get('r-f4-sku')?.Stage2Degraded).toBe(true);

            // 3. Real email alongside ambiguous Member ID -> email still redacted, succeeds with Stage2Degraded=true
            const recMixed = makeRecord('r-f4-mixed', 'HR', 'Contact alice@example.org regarding Member ID 482910384');
            const outMixed = await stage.Run(recMixed, makeContext({ PIIAction: 'Redact' }));
            expect(outMixed.Status).toBe('Complete');
            expect(recMixed.Get('Text')).toBe('Contact [REDACTED_EMAIL_ADDRESS] regarding Member ID 482910384');
            expect(recMixed.GetExtension(SCRUB_PII_STAGE, 'stage2Degraded')).toBe(true);

            // 4. Semantic profiles, FailClosed profiles, semantic EntityTypes, and explicit Stage-2 MUST still fail closed!
            await expect(
                stage.Run(
                    makeRecord('r-f4-ner', 'Note', 'Patient Jane Doe lives in Boston'),
                    makeContext({ PIIAction: 'Redact', PIIProfile: 'EnterpriseNER' })
                )
            ).rejects.toBeInstanceOf(TransientStageError);

            await expect(
                stage.Run(
                    makeRecord('r-f4-hipaa', 'Note', 'Patient Jane Doe lives in Boston'),
                    makeContext({ PIIAction: 'Redact', PIIProfile: 'HIPAA_SafeHarbor' })
                )
            ).rejects.toBeInstanceOf(PIIStage2FailedClosedError);

            await expect(
                stage.Run(
                    makeRecord('r-f4-pci', 'Payment', 'Member ID 482910384 account 9876543210'),
                    makeContext({ PIIAction: 'Redact', PIIProfile: 'PCIDSS' })
                )
            ).rejects.toBeInstanceOf(PIIStage2FailedClosedError);

            await expect(
                stage.Run(
                    makeRecord('r-f4-explicit-s2', 'Renewal', 'Member ID 482910384 renewed.'),
                    makeContext({ PIIAction: 'Redact', PIIEnableStage2: true })
                )
            ).rejects.toBeInstanceOf(TransientStageError);

            expect(SCRUB_PII_STAGE2_DEGRADED_ATTRIBUTE).toBe('ScrubPII:Stage2Degraded');
        } finally {
            MJPIIProtectionEngine.Instance.ClearStage2Model();
        }
    });

    it('sweeps former child items for deletion when a container re-extracts to zero children under ["Extract", "ScrubPII"] (Cycle 3 F-5)', async () => {
        let emitStatus: 'Complete' | 'Skipped' = 'Complete';

        @RegisterClass(BasePipelineStage, 'ScrubTestEmptyContainerExtractF5')
        class ScrubTestEmptyContainerExtractF5 extends BasePipelineStage {
            public readonly Name = 'ScrubTestEmptyContainerExtractF5';
            public readonly Entity = 'Content Item' as const;
            public readonly StatusField = 'ExtractionStatus';

            public async Run(record: WorkingRecord): Promise<StageOutcome> {
                record.MarkComplete();
                return emitStatus === 'Skipped'
                    ? Outcome.Skipped('Archive is now empty')
                    : Outcome.Complete('Container now has 0 members');
            }
        }
        void ScrubTestEmptyContainerExtractF5;

        const runScenario = async (mode: 'Complete' | 'Skipped') => {
            emitStatus = mode;
            const childItems = new Map<string, Record<string, unknown>>([
                ['former-child-1', { ID: 'former-child-1', ParentID: 'container-f5', URL: 'https://x.test/arc.zip#old1.txt', DeleteStatus: null }],
                ['former-child-2', { ID: 'former-child-2', ParentID: 'container-f5', URL: 'https://x.test/arc.zip#old2.txt', DeleteStatus: null }],
            ]);
            const containerRow: Record<string, unknown> = {
                ID: 'container-f5',
                ContentSourceID: 'src-f5',
                URL: 'https://x.test/arc.zip',
                Name: 'arc.zip',
                Text: '',
                ExtractionStatus: 'Pending',
                TaggingStatus: 'Pending',
                SegmentationStatus: 'Pending',
                EmbeddingStatus: 'Pending',
                DeleteStatus: null,
            };

            let orphanQueryIssued = false;
            const provider = {
                EntityByName: () => undefined,
                GetEntityObject: async (entityName: string) => {
                    if (entityName === 'MJ: Content Items') {
                        let current: Record<string, unknown> = containerRow;
                        return new Proxy(
                            {
                                Fields: [...ITEM_FIELDS, 'ContentSourceID', 'ParentID'].map((Name) => ({ Name })),
                                InnerLoad: async (ck: CompositeKey) => {
                                    const id = String(ck.KeyValuePairs[0]?.Value ?? '');
                                    if (id === 'container-f5') {
                                        current = containerRow;
                                        return true;
                                    }
                                    const found = childItems.get(id);
                                    if (!found) return false;
                                    current = found;
                                    return true;
                                },
                                Save: async () => true,
                                NewRecord: () => undefined,
                            },
                            {
                                get: (t, prop: string) => (prop in t ? (t as Record<string, unknown>)[prop] : current[prop]),
                                set: (_t, prop: string, val: unknown) => {
                                    current[prop] = val;
                                    return true;
                                },
                            }
                        );
                    }
                    return {};
                },
                RunView: async (params: { EntityName: string; ExtraFilter?: string }) => {
                    if (params.EntityName === 'MJ: Content Items' && params.ExtraFilter?.includes('ParentID')) {
                        orphanQueryIssued = true;
                        return { Success: true, Results: Array.from(childItems.values()) };
                    }
                    if (params.EntityName === 'MJ: Content Sources') {
                        return { Success: true, Results: [{ ID: 'src-f5', ContentTypeID: 'ct-f5', RedactionModeID: null }] };
                    }
                    if (params.EntityName === 'MJ: Content Types') {
                        return { Success: true, Results: [{ ID: 'ct-f5', RedactionModeID: null }] };
                    }
                    return { Success: true, Results: [] };
                },
            } as unknown as IMetadataProvider;

            const processor = new PipelineProcessor(
                { Stages: ['ScrubTestEmptyContainerExtractF5', SCRUB_PII_STAGE], IsTest: false, Configuration: {} },
                {
                    Hydrator: (p, u) => new WorkingRecordHydrator(p, u),
                    Committer: (p, u) => new WorkingRecordCommitter(p, u),
                }
            );

            await processor.ProcessRecord(
                { RecordID: 'container-f5', EntityID: 'content-item-entity' },
                { Provider: provider, ContextUser: TEST_USER }
            );

            expect(orphanQueryIssued).toBe(true);
            expect(childItems.get('former-child-1')?.['DeleteStatus']).toBe('Pending');
            expect(childItems.get('former-child-2')?.['DeleteStatus']).toBe('Pending');
        };

        await runScenario('Complete');
        await runScenario('Skipped');
    });

    it('scrubs Pipeline.description alongside Text and Title and clears Description on Quarantine (F-5)', async () => {
        const stage = new ScrubPIIStage();
        stage.AttributeLoader = async () => null;
        stage.AttributePersister = async () => undefined;

        // 1. Redact path: Description scrubbed into Pipeline.description and Pipeline.columns.Description
        const recRedact = makeRecord('r-desc-redact', 'Clean Title', 'Clean body');
        recRedact.SetExtension('Pipeline', 'description', 'Summary for alice@example.org (SSN 123-45-6789)');
        const outRedact = await stage.Run(recRedact, makeContext({ PIIAction: 'Redact' }));
        expect(outRedact.Status).toBe('Complete');
        expect(recRedact.GetExtension('Pipeline', 'description')).toBe(
            'Summary for [REDACTED_EMAIL_ADDRESS] (SSN [REDACTED_US_SSN])'
        );
        expect(recRedact.GetExtension<Record<string, unknown>>('Pipeline', 'columns')?.['Description']).toBe(
            'Summary for [REDACTED_EMAIL_ADDRESS] (SSN [REDACTED_US_SSN])'
        );
        expect(recRedact.GetExtension(SCRUB_PII_STAGE, 'findingsCount')).toBe(2);

        // 2. Quarantine path triggered by PII in Description only -> clears Description and adds it to clearColumns
        const recQuar = makeRecord('r-desc-quar', 'Clean Title', 'Clean body');
        recQuar.SetExtension('Pipeline', 'description', 'Contains SSN 123-45-6789');
        const outQuar = await stage.Run(recQuar, makeContext({ PIIAction: 'Quarantine' }));
        expect(outQuar.Status).toBe('Skipped');
        expect(recQuar.GetExtension('Pipeline', 'description')).toBeNull();
        expect(recQuar.GetExtension<string[]>('Pipeline', 'clearColumns')).toEqual(
            expect.arrayContaining(['Text', 'Name', 'Decorator', 'Description', 'Checksum'])
        );
    });

    it('scans, scrubs, pseudonymizes, tags, quarantines, and refreshes chunks/vectors when PII appears only in Decorator (Cycle 3 F-1)', async () => {
        const rawDecorator = 'Directory entry | jane.doe@acme-corp.com | SSN 536-22-8145';
        const expectedRedactedDecorator = 'Directory entry | [REDACTED_EMAIL_ADDRESS] | SSN [REDACTED_US_SSN]';
        const stage = new ScrubPIIStage();
        stage.AttributeLoader = async () => null;
        stage.AttributePersister = async () => undefined;

        expect(stage.Declaration.Reads).toContain('Decorator');
        expect(stage.Declaration.Writes).toContain('Decorator');
        expect(stage.Declaration.ReadsExtensions).toContain('Pipeline.customColumns');

        // 1. Redact via Prepare() + Run() preserves confidence & SetBy and refreshes chunks/vectors through WorkingRecordCommitter
        const cleanBody = 'Clean employee directory biography with zero sensitive fields.';
        const cleanHash = createHash('sha256').update(cleanBody, 'utf8').digest('hex');
        const storedRedact: Record<string, unknown> = {
            ID: 'item-dec-redact',
            ContentSourceID: 'src-dec',
            URL: 'https://x.test/dir/1',
            Name: 'Directory',
            Text: cleanBody,
            Decorator: rawDecorator,
            Checksum: cleanHash,
            ExtractionStatus: 'Pending',
            TaggingStatus: 'Complete',
            SegmentationStatus: 'Complete',
            EmbeddingStatus: 'Complete',
            FieldConfidence: JSON.stringify({ Decorator: { Score: 4, SetBy: 'Extract.Manifest' } }),
        };
        const recRedact = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/dir/1', 'item-dec-redact'));
        recRedact.SetExtension('Pipeline', 'contentSourceID', 'src-dec');
        recRedact.Restore('Text', cleanBody, 6, 'Extract.Manifest');
        recRedact.Restore('Title', 'Directory', 5, 'Extract.Manifest');
        recRedact.Propose('Decorator', rawDecorator, 4, 'Extract.Manifest');
        recRedact.SetExtension('Pipeline', 'checksum', cleanHash);

        const redactCtx = makeContext({ PIIAction: 'Redact' });
        await stage.Prepare([recRedact], redactCtx);
        const outRedact = await stage.Run(recRedact, redactCtx);
        expect(outRedact.Status).toBe('Complete');
        expect(recRedact.Get('Decorator')).toBe(expectedRedactedDecorator);
        expect(recRedact.GetField('Decorator')?.Confidence).toBe(4);
        expect(recRedact.GetField('Decorator')?.SetBy).toBe('Extract.Manifest');
        expect(recRedact.GetExtension(SCRUB_PII_STAGE, 'findingsCount')).toBe(2);
        expect(recRedact.GetExtension<string[]>(SCRUB_PII_STAGE, 'entityTypes')).toEqual(
            expect.arrayContaining(['EMAIL_ADDRESS', 'US_SSN'])
        );

        const committerFields = [...ITEM_FIELDS, 'Decorator', 'ContentSourceID'];
        const makeRowProxy = (backing: Record<string, unknown>) =>
            new Proxy(
                {
                    Fields: committerFields.map((Name) => ({ Name })),
                    InnerLoad: async () => true,
                    Save: async () => true,
                    NewRecord: () => undefined,
                },
                {
                    get: (t, prop: string) => (prop in t ? (t as Record<string, unknown>)[prop] : backing[prop]),
                    set: (_t, prop: string, val: unknown) => {
                        backing[prop] = val;
                        return true;
                    },
                }
            );
        const redactProvider = {
            EntityByName: () => undefined,
            GetEntityObject: async () => makeRowProxy(storedRedact),
            RunView: async () => ({ Success: true, Results: [] }),
        } as unknown as IMetadataProvider;
        await new WorkingRecordCommitter(redactProvider, TEST_USER).Commit(
            recRedact,
            'ExtractionStatus',
            'Complete',
            true
        );
        expect(storedRedact['Decorator']).toBe(expectedRedactedDecorator);
        expect(storedRedact['SegmentationStatus']).toBe('Pending');
        expect(storedRedact['EmbeddingStatus']).toBe('Pending');
        expect(storedRedact['TaggingStatus']).toBe('Complete');

        // 2. Pseudonymize preserves confidence/SetBy and reserves existing [[PII:...]] tokens without collision
        const recPseudo = makeRecord('r-dec-pseudo', 'Clean Title', 'Clean body');
        recPseudo.Propose(
            'Decorator',
            'Prior [[PII:EMAIL_ADDRESS_1]] | jane.doe@acme-corp.com | SSN 536-22-8145',
            4,
            'Extract.Xml'
        );
        const outPseudo = await stage.Run(recPseudo, makeContext({ PIIAction: 'Pseudonymize' }, true));
        expect(outPseudo.Status).toBe('Complete');
        expect(recPseudo.Get('Decorator')).toBe(
            'Prior [[PII:EMAIL_ADDRESS_1]] | [[PII:EMAIL_ADDRESS_2]] | SSN [[PII:US_SSN_1]]'
        );
        expect(recPseudo.GetField('Decorator')?.Confidence).toBe(4);
        expect(recPseudo.GetField('Decorator')?.SetBy).toBe('Extract.Xml');
        expect(recPseudo.GetExtension(SCRUB_PII_STAGE, 'vaultId')).toBeTruthy();

        // 3. TagOnly counts findings in Decorator without mutating it
        const recTag = makeRecord('r-dec-tag', 'Clean Title', 'Clean body');
        recTag.Propose('Decorator', rawDecorator, 4, 'Extract.Manifest');
        const outTag = await stage.Run(recTag, makeContext({ PIIAction: 'TagOnly' }));
        expect(outTag.Status).toBe('Complete');
        expect(recTag.Get('Decorator')).toBe(rawDecorator);
        expect(recTag.GetExtension(SCRUB_PII_STAGE, 'findingsCount')).toBe(2);

        // 4. Quarantine with PII ONLY in Decorator skips item, clears stored Decorator to null, and marks live chunks Pending delete
        const storedQuar: Record<string, unknown> = {
            ID: 'item-dec-quar',
            ContentSourceID: 'src-dec',
            URL: 'https://x.test/dir/2',
            Name: 'Directory',
            Text: cleanBody,
            Decorator: rawDecorator,
            Description: 'Prior description',
            Checksum: cleanHash,
            ExtractionStatus: 'Pending',
            TaggingStatus: 'Complete',
            SegmentationStatus: 'Complete',
            EmbeddingStatus: 'Complete',
        };
        const liveChunk: Record<string, unknown> = {
            ID: 'chk-dec-1',
            ContentItemID: 'item-dec-quar',
            DeleteStatus: null,
        };
        const quarProvider = {
            EntityByName: () => undefined,
            GetEntityObject: async (entityName: string) => {
                if (entityName === 'MJ: Content Item Chunks') {
                    return new Proxy(
                        {
                            Fields: ['ID', 'ContentItemID', 'DeleteStatus'].map((Name) => ({ Name })),
                            InnerLoad: async () => true,
                            Save: async () => true,
                            NewRecord: () => undefined,
                        },
                        {
                            get: (t, prop: string) => (prop in t ? (t as Record<string, unknown>)[prop] : liveChunk[prop]),
                            set: (_t, prop: string, val: unknown) => {
                                liveChunk[prop] = val;
                                return true;
                            },
                        }
                    );
                }
                return makeRowProxy(storedQuar);
            },
            RunView: async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Content Item Chunks') {
                    return { Success: true, Results: [{ ID: 'chk-dec-1' }] };
                }
                return { Success: true, Results: [] };
            },
        } as unknown as IMetadataProvider;
        const recQuar = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/dir/2', 'item-dec-quar'));
        recQuar.SetExtension('Pipeline', 'contentSourceID', 'src-dec');
        recQuar.Restore('Text', cleanBody, 6, 'Extract.Manifest');
        recQuar.Restore('Title', 'Directory', 5, 'Extract.Manifest');
        recQuar.Propose('Decorator', rawDecorator, 4, 'Extract.Manifest');
        const outQuar = await stage.Run(recQuar, {
            ...makeContext({ PIIAction: 'Quarantine' }),
            Provider: quarProvider,
        });
        expect(outQuar.Status).toBe('Skipped');
        expect(recQuar.GetExtension<string[]>('Pipeline', 'clearColumns')).toContain('Decorator');
        expect(liveChunk['DeleteStatus']).toBe('Pending');
        await new WorkingRecordCommitter(quarProvider, TEST_USER).Commit(
            recQuar,
            'ExtractionStatus',
            'Skipped',
            false
        );
        expect(storedQuar['Decorator']).toBeNull();
        expect(storedQuar['Text']).toBeNull();
        expect(storedQuar['Name']).toBeNull();
        expect(storedQuar['SegmentationStatus']).toBe('Skipped');
        expect(storedQuar['EmbeddingStatus']).toBe('Skipped');

        // 5. Inline-text child path via PipelineProcessor + WorkingRecordCommitter.CommitChild (new, existing refresh, and quarantine)
        @RegisterClass(BasePipelineStage, 'ScrubTestDiscoverDecoratorChildF1')
        class ScrubTestDiscoverDecoratorChildF1 extends BasePipelineStage {
            public readonly Name = 'ScrubTestDiscoverDecoratorChildF1';
            public readonly Entity = 'Content Source' as const;
            public readonly StatusField = null;

            public async Run(sourceRecord: WorkingRecord): Promise<StageOutcome> {
                const newChild = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/inline-new'));
                newChild.SetExtension('Pipeline', 'contentSourceID', sourceRecord.Identity.RecordID);
                newChild.Propose('Text', cleanBody, 4, 'Discover.Inline');
                newChild.Propose('Title', 'New Inline', 4, 'Discover.Inline');
                newChild.Propose('Decorator', rawDecorator, 4, 'Discover.Inline');
                newChild.SetExtension('Pipeline', 'checksum', cleanHash);
                sourceRecord.AddChild(newChild);

                const existingChild = new WorkingRecord(
                    new WorkingRecordIdentity('Content Item', 'https://x.test/inline-existing')
                );
                existingChild.SetExtension('Pipeline', 'contentSourceID', sourceRecord.Identity.RecordID);
                existingChild.Propose('Text', cleanBody, 4, 'Discover.Inline');
                existingChild.Propose('Title', 'Existing Inline', 4, 'Discover.Inline');
                existingChild.Propose('Decorator', rawDecorator, 4, 'Discover.Inline');
                existingChild.SetExtension('Pipeline', 'checksum', cleanHash);
                sourceRecord.AddChild(existingChild);

                return Outcome.Complete();
            }
        }
        void ScrubTestDiscoverDecoratorChildF1;

        const savedChildren = new Map<string, Record<string, unknown>>([
            [
                'existing-inline-id',
                {
                    ID: 'existing-inline-id',
                    ContentSourceID: 'src-dec-inline',
                    URL: 'https://x.test/inline-existing',
                    Name: 'Existing Inline',
                    Text: cleanBody,
                    Decorator: rawDecorator,
                    Checksum: cleanHash,
                    ExtractionStatus: 'Complete',
                    TaggingStatus: 'Complete',
                    SegmentationStatus: 'Complete',
                    EmbeddingStatus: 'Complete',
                    DeleteStatus: null,
                    FieldConfidence: JSON.stringify({
                        Text: { Score: 4, SetBy: 'Discover.Inline' },
                        Title: { Score: 4, SetBy: 'Discover.Inline' },
                        Decorator: { Score: 4, SetBy: 'Discover.Inline' },
                    }),
                },
            ],
        ]);
        const inlineSourceRow: Record<string, unknown> = {
            ID: 'src-dec-inline',
            Name: 'Inline Source',
            URL: 'https://x.test/source',
            ContentTypeID: 'ct-dec',
            RedactionModeID: 'FA7F2EAE-0713-40DD-9EA8-AEC33A80A6B5',
        };
        let nextCreatedId = 1;
        const inlineProvider = {
            EntityByName: () => undefined,
            GetEntityObject: async (entityName: string) => {
                if (entityName === 'MJ: Content Sources') {
                    return new Proxy(
                        {
                            Fields: ['ID', 'Name', 'URL', 'ContentTypeID', 'RedactionModeID'].map((Name) => ({ Name })),
                            InnerLoad: async () => true,
                            Save: async () => true,
                            NewRecord: () => undefined,
                        },
                        {
                            get: (t, prop: string) =>
                                prop in t ? (t as Record<string, unknown>)[prop] : inlineSourceRow[prop],
                            set: (_t, prop: string, val: unknown) => {
                                inlineSourceRow[prop] = val;
                                return true;
                            },
                        }
                    );
                }
                if (entityName === 'MJ: Content Items') {
                    let current: Record<string, unknown> = {};
                    return new Proxy(
                        {
                            Fields: [...ITEM_FIELDS, 'Decorator', 'ContentSourceID', 'ContentTypeID', 'ContentSourceTypeID', 'ContentFileTypeID'].map((Name) => ({ Name })),
                            InnerLoad: async (ck: CompositeKey) => {
                                const id = String(ck.KeyValuePairs[0]?.Value ?? '');
                                const found = savedChildren.get(id);
                                if (!found) return false;
                                current = found;
                                return true;
                            },
                            NewRecord: () => {
                                current = { ID: `created-inline-${nextCreatedId++}` };
                            },
                            Save: async () => {
                                savedChildren.set(String(current['ID']), current);
                                return true;
                            },
                        },
                        {
                            get: (t, prop: string) => (prop in t ? (t as Record<string, unknown>)[prop] : current[prop]),
                            set: (_t, prop: string, val: unknown) => {
                                current[prop] = val;
                                return true;
                            },
                        }
                    );
                }
                if (entityName === 'MJ: Content Item Attributes') {
                    const attr: Record<string, unknown> = {};
                    return new Proxy(
                        {
                            Fields: ['ID', 'ContentItemID', 'Name', 'Value'].map((Name) => ({ Name })),
                            NewRecord: () => undefined,
                            Save: async () => true,
                            Delete: async () => true,
                        },
                        {
                            get: (t, prop: string) => (prop in t ? (t as Record<string, unknown>)[prop] : attr[prop]),
                            set: (_t, prop: string, val: unknown) => {
                                attr[prop] = val;
                                return true;
                            },
                        }
                    );
                }
                return {};
            },
            RunView: async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Content Items') {
                    const urlMatch = params.ExtraFilter?.match(/URL\s*=\s*'([^']+)'/);
                    const rows = Array.from(savedChildren.values()).filter((r) => {
                        if (urlMatch && r['URL'] !== urlMatch[1]) return false;
                        if (params.ExtraFilter?.includes('DeleteStatus IS NULL') && r['DeleteStatus'] != null) return false;
                        return true;
                    });
                    return { Success: true, Results: rows };
                }
                if (params.EntityName === 'MJ: Content Sources') {
                    return { Success: true, Results: [inlineSourceRow] };
                }
                if (params.EntityName === 'MJ: Content Types') {
                    return { Success: true, Results: [{ ID: 'ct-dec', RedactionModeID: null }] };
                }
                if (params.EntityName === 'MJ: Record Processes') {
                    return { Success: true, Results: [] };
                }
                return { Success: true, Results: [] };
            },
        } as unknown as IMetadataProvider;

        const khConfigSpy = vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
        const khSourceSpy = vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentSourceByID').mockReturnValue({
            ID: 'src-dec-inline',
            ContentTypeID: 'ct-dec',
            ContentSourceTypeID: 'cst-1',
            ContentFileTypeID: 'cft-1',
        } as unknown as MJContentSourceEntity);

        try {
            const inlineProcessor = new PipelineProcessor(
                { Stages: ['ScrubTestDiscoverDecoratorChildF1'], IsTest: false, Configuration: {} },
                {
                    Hydrator: (p, u) => new WorkingRecordHydrator(p, u),
                    Committer: (p, u) => new WorkingRecordCommitter(p, u),
                }
            );
            const procRes = await inlineProcessor.ProcessRecord(
                { RecordID: 'src-dec-inline', EntityID: 'content-source-entity' },
                { Provider: inlineProvider, ContextUser: TEST_USER }
            );
            expect(procRes.Status).toBe('Succeeded');

            const createdRow = savedChildren.get('created-inline-1')!;
            expect(createdRow['Decorator']).toBe(expectedRedactedDecorator);
            expect(createdRow['EmbeddingStatus']).not.toBe('MetadataOnly');

            const existingRow = savedChildren.get('existing-inline-id')!;
            expect(existingRow['Decorator']).toBe(expectedRedactedDecorator);
            expect(existingRow['SegmentationStatus']).toBe('Pending');
            expect(existingRow['EmbeddingStatus']).toBe('Pending');
        } finally {
            khConfigSpy.mockRestore();
            khSourceSpy.mockRestore();
        }
    });

    it('scans Pipeline.customColumns with Description precedence and strips unscrubbed text on Quarantine and Stage-2 FailClosed commits (Cycle 3 F-2)', async () => {
        const stage = new ScrubPIIStage();
        stage.AttributeLoader = async () => null;
        stage.AttributePersister = async () => undefined;

        const extFields = [...ITEM_FIELDS, 'Description', 'Decorator', 'AuthorNotes', 'PageCount', 'CategoryID', 'ExtractorKey'];
        const makeRowProxy = (backing: Record<string, unknown>) =>
            new Proxy(
                {
                    Fields: extFields.map((Name) => ({ Name })),
                    InnerLoad: async () => true,
                    Save: async () => true,
                    NewRecord: () => undefined,
                },
                {
                    get: (t, prop: string) => (prop in t ? (t as Record<string, unknown>)[prop] : backing[prop]),
                    set: (_t, prop: string, val: unknown) => {
                        backing[prop] = val;
                        return true;
                    },
                }
            );

        // 1. Redact path via Prepare() + Run() + WorkingRecordCommitter.Commit()
        const categoryId = '550e8400-e29b-41d4-a716-446655440000';
        const storedRedact: Record<string, unknown> = {
            ID: 'item-cc-redact',
            URL: 'https://x.test/cc/1',
            Name: 'Clean Title',
            Text: 'Clean body text',
            Description: 'Prior description',
            AuthorNotes: 'Prior notes',
            ExtractionStatus: 'Pending',
            TaggingStatus: 'Complete',
            SegmentationStatus: 'Complete',
            EmbeddingStatus: 'Complete',
            Checksum: createHash('sha256').update('Clean body text', 'utf8').digest('hex'),
        };
        const recRedact = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/cc/1', 'item-cc-redact'));
        recRedact.SetExtension('Pipeline', 'contentSourceID', 'src-cc');
        recRedact.Restore('Text', 'Clean body text', 6, 'Extract');
        recRedact.Restore('Title', 'Clean Title', 5, 'Extract');
        recRedact.SetExtension('Pipeline', 'checksum', storedRedact['Checksum']);
        recRedact.SetExtension('Pipeline', 'customColumns', {
            Description: 'Reach Jane at jane.doe@acme-corp.com, SSN 536-22-8145',
            AuthorNotes: 'Direct phone 555-867-5309',
            PageCount: 12,
            CategoryID: categoryId,
        });

        const redactCtx = makeContext({ PIIAction: 'Redact' });
        await stage.Prepare([recRedact], redactCtx);
        const outRedact = await stage.Run(recRedact, redactCtx);
        expect(outRedact.Status).toBe('Complete');
        expect(recRedact.GetExtension(SCRUB_PII_STAGE, 'findingsCount')).toBe(3);

        const redactProv = {
            EntityByName: () => undefined,
            GetEntityObject: async () => makeRowProxy(storedRedact),
            RunView: async () => ({ Success: true, Results: [] }),
        } as unknown as IMetadataProvider;
        await new WorkingRecordCommitter(redactProv, TEST_USER).Commit(recRedact, 'ExtractionStatus', 'Complete', true);
        expect(storedRedact['Description']).toBe('Reach Jane at [REDACTED_EMAIL_ADDRESS], SSN [REDACTED_US_SSN]');
        expect(storedRedact['AuthorNotes']).toBe('Direct phone [REDACTED_PHONE_NUMBER]');
        expect(storedRedact['PageCount']).toBe(12);
        expect(storedRedact['CategoryID']).toBe(categoryId);
        expect(storedRedact['EmbeddingStatus']).toBe('MetadataOnly');

        // 2. Re-extraction precedence: customColumns.Description MUST override old hydrated Pipeline.description
        const storedPrec: Record<string, unknown> = {
            ID: 'item-cc-prec',
            URL: 'https://x.test/cc/2',
            Name: 'Clean Title',
            Text: 'Clean body text',
            Description: 'Old raw SSN 123-45-6789',
            ExtractionStatus: 'Pending',
            TaggingStatus: 'Complete',
            SegmentationStatus: 'Complete',
            EmbeddingStatus: 'Complete',
            Checksum: storedRedact['Checksum'],
        };
        const recPrec = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/cc/2', 'item-cc-prec'));
        recPrec.SetExtension('Pipeline', 'contentSourceID', 'src-cc');
        recPrec.Restore('Text', 'Clean body text', 6, 'Extract');
        recPrec.Restore('Title', 'Clean Title', 5, 'Extract');
        recPrec.SetExtension('Pipeline', 'description', 'Old raw SSN 123-45-6789');
        recPrec.SetExtension('Pipeline', 'customColumns', { Description: 'Fresh clean summary' });
        recPrec.SetExtension('Pipeline', 'checksum', storedRedact['Checksum']);

        const outPrec = await stage.Run(recPrec, makeContext({ PIIAction: 'Redact' }));
        expect(outPrec.Status).toBe('Complete');
        expect(recPrec.GetExtension(SCRUB_PII_STAGE, 'findingsCount')).toBe(0);
        expect(recPrec.GetExtension<Record<string, unknown>>('Pipeline', 'columns')?.['Description']).toBeUndefined();

        const precProv = {
            EntityByName: () => undefined,
            GetEntityObject: async () => makeRowProxy(storedPrec),
            RunView: async () => ({ Success: true, Results: [] }),
        } as unknown as IMetadataProvider;
        await new WorkingRecordCommitter(precProv, TEST_USER).Commit(recPrec, 'ExtractionStatus', 'Complete', true);
        expect(storedPrec['Description']).toBe('Fresh clean summary');

        // 3. Quarantine with PII ONLY in customColumns removes unscrubbed values and clears prior DB columns to null
        const storedQuar: Record<string, unknown> = {
            ID: 'item-cc-quar',
            URL: 'https://x.test/cc/3',
            Name: 'Existing Title',
            Text: 'Existing Body',
            Decorator: 'Existing Decorator',
            Description: 'Old stored Description',
            AuthorNotes: 'Old stored AuthorNotes',
            Checksum: storedRedact['Checksum'],
            ExtractionStatus: 'Pending',
            TaggingStatus: 'Complete',
            SegmentationStatus: 'Complete',
            EmbeddingStatus: 'Complete',
        };
        const recQuar = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/cc/3', 'item-cc-quar'));
        recQuar.SetExtension('Pipeline', 'contentSourceID', 'src-cc');
        recQuar.Restore('Text', 'Clean body', 6, 'Extract');
        recQuar.Restore('Title', 'Clean title', 5, 'Extract');
        recQuar.SetExtension('Pipeline', 'customColumns', {
            Description: 'Reach Jane at jane.doe@acme-corp.com, SSN 536-22-8145',
            AuthorNotes: 'Extra notes',
            PageCount: 5,
        });
        const outQuar = await stage.Run(recQuar, makeContext({ PIIAction: 'Quarantine' }));
        expect(outQuar.Status).toBe('Skipped');

        const quarProv = {
            EntityByName: () => undefined,
            GetEntityObject: async () => makeRowProxy(storedQuar),
            RunView: async () => ({ Success: true, Results: [] }),
        } as unknown as IMetadataProvider;
        await new WorkingRecordCommitter(quarProv, TEST_USER).Commit(recQuar, 'ExtractionStatus', 'Skipped', false);
        expect(storedQuar['Description']).toBeNull();
        expect(storedQuar['AuthorNotes']).toBeNull();
        expect(storedQuar['Text']).toBeNull();
        expect(storedQuar['Name']).toBeNull();
        expect(storedQuar['Decorator']).toBeNull();
        expect(storedQuar['PageCount']).toBe(5);
        expect(storedQuar['TaggingStatus']).toBe('Skipped');
        expect(storedQuar['SegmentationStatus']).toBe('Skipped');
        expect(storedQuar['EmbeddingStatus']).toBe('Skipped');

        // 4. Stage-2 Fail-Closed (HIPAA_SafeHarbor) through PipelineProcessor + WorkingRecordCommitter MUST NOT commit raw customColumns or columns
        @RegisterClass(BasePipelineStage, 'ScrubTestExtractCustomColsF2')
        class ScrubTestExtractCustomColsF2 extends BasePipelineStage {
            public readonly Name = 'ScrubTestExtractCustomColsF2';
            public readonly Entity = 'Content Item' as const;
            public readonly StatusField = 'ExtractionStatus';

            public async Run(record: WorkingRecord): Promise<StageOutcome> {
                record.Propose('Text', 'Patient Jane Doe SSN 536-22-8145', 6, 'Extract.Manifest');
                record.Propose('Title', 'Patient Jane Doe Chart', 5, 'Extract.Manifest');
                record.Propose('Decorator', 'Chart | jane.doe@acme-corp.com', 4, 'Extract.Manifest');
                record.SetExtension('Pipeline', 'customColumns', {
                    Description: 'Patient Jane Doe SSN 536-22-8145',
                    AuthorNotes: 'Call 555-867-5309',
                    PageCount: 9,
                });
                record.SetExtension('Pipeline', 'columns', {
                    ExtractorKey: 'Manifest',
                    Description: 'Fallback raw Jane Doe',
                });
                return Outcome.Complete();
            }
        }
        void ScrubTestExtractCustomColsF2;

        const storedFailClosed: Record<string, unknown> = {
            ID: 'item-cc-hipaa-fail',
            ContentSourceID: 'src-cc',
            URL: 'https://x.test/cc/4',
            Name: 'Prior Safe Title',
            Text: null,
            Decorator: null,
            Description: null,
            AuthorNotes: null,
            ExtractionStatus: 'Pending',
            TaggingStatus: 'Pending',
            SegmentationStatus: 'Pending',
            EmbeddingStatus: 'Pending',
        };
        const failClosedProv = {
            EntityByName: () => undefined,
            GetEntityObject: async () => makeRowProxy(storedFailClosed),
            RunView: async () => ({ Success: true, Results: [] }),
        } as unknown as IMetadataProvider;

        MJPIIProtectionEngine.Instance.ClearStage2Model();
        const failClosedProcessor = new PipelineProcessor(
            {
                Stages: ['ScrubTestExtractCustomColsF2', SCRUB_PII_STAGE],
                IsTest: false,
                Configuration: { PIIAction: 'Redact', PIIProfile: 'HIPAA_SafeHarbor' },
            },
            {
                Hydrator: (p, u) => new WorkingRecordHydrator(p, u),
                Committer: (p, u) => new WorkingRecordCommitter(p, u),
            }
        );

        const failRes = await failClosedProcessor.ProcessRecord(
            { RecordID: 'item-cc-hipaa-fail', EntityID: 'content-item-entity' },
            { Provider: failClosedProv, ContextUser: TEST_USER }
        );
        expect(failRes.Status).toBe('Failed');
        expect(storedFailClosed['ExtractionStatus']).toBe('Failed');
        expect(storedFailClosed['Text']).toBeNull();
        expect(storedFailClosed['Name']).toBe('Prior Safe Title');
        expect(storedFailClosed['Decorator']).toBeNull();
        expect(storedFailClosed['Description']).toBeNull();
        expect(storedFailClosed['AuthorNotes']).toBeNull();
        expect(storedFailClosed['ExtractorKey']).toBe('Manifest');
        expect(storedFailClosed['PageCount']).toBe(9);
    });

    it('preserves existing Quarantine attributes and returns Skipped when standalone ScrubPII re-runs on a previously quarantined cleared item (F-3)', async () => {
        const persisted = new Map<
            string,
            Partial<{
                Action: 'Quarantine';
                FindingsCount: number;
                EntityTypes: string[];
                RedactionModeID: string | null;
                Quarantined: boolean;
                VaultID: string | null;
            }>
        >();
        const stage = new ScrubPIIStage();
        stage.AttributeLoader = async (id) => (persisted.get(id) as never) ?? null;
        stage.AttributePersister = async (id, meta) => {
            persisted.set(id, {
                Action: 'Quarantine',
                FindingsCount: meta.FindingsCount,
                EntityTypes: [...meta.EntityTypes],
                RedactionModeID: meta.RedactionModeID,
                Quarantined: meta.Quarantined,
                VaultID: meta.VaultID,
            });
        };

        // Run 1: item has SSN -> quarantined and cleared
        const rec1 = makeRecord('item-q-rerun', 'Payroll SSN 123-45-6789', 'Employee SSN 123-45-6789');
        const out1 = await stage.Run(rec1, makeContext({ PIIAction: 'Quarantine' }, false));
        expect(out1.Status).toBe('Skipped');
        expect(persisted.get('item-q-rerun')?.Quarantined).toBe(true);
        expect(persisted.get('item-q-rerun')?.FindingsCount).toBe(2);
        expect(persisted.get('item-q-rerun')?.EntityTypes).toContain('US_SSN');

        // Run 2: standalone ScrubPII re-runs over the cleared DB row (no Text/Title/Decorator/Description)
        const clearedRec = new WorkingRecord(
            new WorkingRecordIdentity('Content Item', 'https://x.test/item-q-rerun', 'item-q-rerun')
        );
        clearedRec.SetExtension('Pipeline', 'contentSourceID', 'src-1');
        const out2 = await stage.Run(clearedRec, makeContext({ PIIAction: 'Quarantine' }, false));
        expect(out2.Status).toBe('Skipped');
        expect(clearedRec.GetExtension(SCRUB_PII_STAGE, 'quarantined')).toBe(true);
        expect(clearedRec.GetExtension(SCRUB_PII_STAGE, 'findingsCount')).toBe(2);
        expect(persisted.get('item-q-rerun')?.Quarantined).toBe(true);
        expect(persisted.get('item-q-rerun')?.FindingsCount).toBe(2);
        expect(persisted.get('item-q-rerun')?.EntityTypes).toContain('US_SSN');
    });

    it('prevents unchanged Sync walks and date-unchanged Discover from overwriting redacted, pseudonymized, quarantined, or customColumn-scrubbed items with raw PII (Cycle 4 F-1)', async () => {
        let discoverChildrenFactory: () => WorkingRecord[] = () => [];

        @RegisterClass(BasePipelineStage, 'ScrubTestMetadataDiscover')
        class ScrubTestMetadataDiscoverStage extends BasePipelineStage {
            public readonly Name = 'ScrubTestMetadataDiscover';
            public readonly Entity = 'Content Source' as const;
            public readonly StatusField = null;
            public async Run(source: WorkingRecord): Promise<StageOutcome> {
                for (const child of discoverChildrenFactory()) {
                    source.AddChild(child);
                }
                return Outcome.Complete();
            }
        }
        void ScrubTestMetadataDiscoverStage;

        const ITEM_COLS = [
            'ID',
            'URL',
            'Name',
            'Text',
            'Decorator',
            'Description',
            'Date',
            'Checksum',
            'ParentID',
            'ContentSourceID',
            'FieldConfidence',
            'ExtractionStatus',
            'TaggingStatus',
            'SegmentationStatus',
            'EmbeddingStatus',
            'DeleteStatus',
        ];

        const makeTestEnv = (
            initialRow: Record<string, unknown>,
            sourceModeID: string | null,
            initialAttrs: Record<string, string> = {}
        ) => {
            let saveCount = 0;
            const storedRow: Record<string, unknown> = { ...initialRow };
            const attrs = new Map<string, Record<string, unknown>>();
            for (const [k, v] of Object.entries(initialAttrs)) {
                attrs.set(k, { ID: `attr-${k}`, ContentItemID: storedRow['ID'], Name: k, Value: v });
            }

            const wrap = (backing: Record<string, unknown>, fields: string[], onSave?: () => void) =>
                new Proxy(
                    {
                        Fields: fields.map((Name) => ({ Name })),
                        InnerLoad: async () => true,
                        Load: async () => true,
                        NewRecord: () => undefined,
                        Save: async () => {
                            onSave?.();
                            return true;
                        },
                        Delete: async () => true,
                    },
                    {
                        get: (t, prop: string) => (prop in t ? (t as Record<string, unknown>)[prop] : backing[prop]),
                        set: (t, prop: string, val: unknown) => {
                            if (prop in t) {
                                (t as Record<string, unknown>)[prop] = val;
                            } else {
                                backing[prop] = val;
                            }
                            return true;
                        },
                    }
                );

            const provider = {
                EntityByName: () => undefined,
                GetEntityObject: async (entityName: string) => {
                    if (entityName === 'MJ: Content Item Attributes') {
                        const row: Record<string, unknown> = {};
                        return wrap(row, ['ID', 'ContentItemID', 'Name', 'Value'], () => {
                            attrs.set(String(row['Name']), { ...row });
                        });
                    }
                    return wrap(storedRow, ITEM_COLS, () => {
                        saveCount++;
                    });
                },
                RunView: async (params: { EntityName: string }) => {
                    if (params.EntityName === 'MJ: Record Processes') {
                        return { Success: true, Results: [] };
                    }
                    if (params.EntityName === 'MJ: Content Sources') {
                        return {
                            Success: true,
                            Results: [{ ID: 'src-sync', ContentTypeID: 'ct-sync', RedactionModeID: sourceModeID }],
                        };
                    }
                    if (params.EntityName === 'MJ: Content Types') {
                        return { Success: true, Results: [{ ID: 'ct-sync', RedactionModeID: null }] };
                    }
                    if (params.EntityName === 'MJ: Content Item Attributes') {
                        return {
                            Success: true,
                            Results: Array.from(attrs.values()).map((a) => wrap(a, ['ID', 'ContentItemID', 'Name', 'Value'])),
                        };
                    }
                    if (params.EntityName === 'MJ: Content Items') {
                        return { Success: true, Results: [{ ...storedRow }] };
                    }
                    return { Success: true, Results: [] };
                },
            } as unknown as IMetadataProvider;

            return {
                provider,
                storedRow,
                attrs,
                getSaveCount: () => saveCount,
                resetSaveCount: () => {
                    saveCount = 0;
                },
            };
        };

        const runDiscoverModes = async (
            env: ReturnType<typeof makeTestEnv>,
            processorConfig: Record<string, unknown>,
            buildChild: (isSync: boolean) => WorkingRecord
        ) => {
            for (const isSync of [true, false]) {
                env.resetSaveCount();
                discoverChildrenFactory = () => {
                    const child = buildChild(isSync);
                    if (isSync) {
                        child.SetExtension('Pipeline', 'syncWalk', true);
                    }
                    return [child];
                };
                const proc = new PipelineProcessor(
                    {
                        Stages: ['ScrubTestMetadataDiscover'],
                        IsTest: false,
                        Configuration: processorConfig,
                    },
                    {
                        Hydrator: () =>
                            ({
                                Hydrate: async () =>
                                    new WorkingRecord(new WorkingRecordIdentity('Content Source', 'https://x.test/src', 'src-sync')),
                            }) as never,
                        Committer: (p, u) => new WorkingRecordCommitter(p, u),
                    }
                );
                const res = await proc.ProcessRecord(
                    { RecordID: 'src-sync', EntityID: 'content-source-entity' },
                    { Provider: env.provider, ContextUser: TEST_USER }
                );
                expect(res.Status).toBe('Succeeded');
            }
        };

        const docDate = new Date('2026-10-01T00:00:00Z');

        // (a) Redacted item + (d) customColumns.Description: unchanged Sync & date-unchanged Discover are clean no-ops
        const redactedEnv = makeTestEnv(
            {
                ID: 'item-redacted-sync',
                URL: 'https://x.test/statement.pdf',
                Name: '[REDACTED_EMAIL_ADDRESS] statement.pdf',
                Text: 'Redacted body text',
                Description: 'Billing contact [REDACTED_EMAIL_ADDRESS]',
                Date: docDate,
                ContentSourceID: 'src-sync',
                FieldConfidence: JSON.stringify({ Title: { Score: 4, SetBy: 'Discover.FileSystem' } }),
                ExtractionStatus: 'Complete',
                TaggingStatus: 'Complete',
                SegmentationStatus: 'Complete',
                EmbeddingStatus: 'Complete',
            },
            MODE_ROWS[0].ID // Redact
        );
        await runDiscoverModes(redactedEnv, {}, () => {
            const c = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/statement.pdf'));
            c.Propose('Title', 'jane.doe@acme.com statement.pdf', 4, 'Discover.FileSystem');
            c.Propose('Date', docDate, 4, 'Discover.FileSystem');
            c.SetExtension('Pipeline', 'customColumns', { Description: 'Billing contact jane.doe@acme.com' });
            return c;
        });
        expect(redactedEnv.storedRow['Name']).toBe('[REDACTED_EMAIL_ADDRESS] statement.pdf');
        expect(redactedEnv.storedRow['Description']).toBe('Billing contact [REDACTED_EMAIL_ADDRESS]');
        expect(redactedEnv.storedRow['ExtractionStatus']).toBe('Complete');
        expect(redactedEnv.storedRow['EmbeddingStatus']).toBe('Complete');
        expect(redactedEnv.getSaveCount()).toBe(0);

        // (b) Pseudonymized item with [[PII:...]] tokens in Text: reuses existing vault, preserves VaultID & Text tokens!
        const seedStage = new ScrubPIIStage();
        const seedRec = makeRecord('item-pseudo-sync', 'jane.doe@acme.com statement.pdf', 'Contact bob@acme.com about invoice');
        let seededVaultID = '';
        seedStage.AttributeLoader = async () => null;
        seedStage.AttributePersister = async (_id, meta) => {
            seededVaultID = meta.VaultID ?? '';
        };
        await seedStage.Run(seedRec, makeContext({ PIIAction: 'Pseudonymize' }, false));
        expect(seededVaultID).toBeTruthy();
        expect(seedRec.Get('Title')).toBe('[[PII:EMAIL_ADDRESS_2]] statement.pdf');
        expect(seedRec.Get('Text')).toBe('Contact [[PII:EMAIL_ADDRESS_1]] about invoice');

        const pseudoEnv = makeTestEnv(
            {
                ID: 'item-pseudo-sync',
                URL: 'https://x.test/pseudo.pdf',
                Name: String(seedRec.Get('Title')),
                Text: String(seedRec.Get('Text')),
                Date: docDate,
                ContentSourceID: 'src-sync',
                FieldConfidence: JSON.stringify({ Title: { Score: 4, SetBy: 'Discover.FileSystem' } }),
                ExtractionStatus: 'Complete',
                TaggingStatus: 'Complete',
                SegmentationStatus: 'Complete',
                EmbeddingStatus: 'Complete',
            },
            MODE_ROWS[2].ID, // Pseudonymize
            {
                [SCRUB_PII_ACTION_ATTRIBUTE]: 'Pseudonymize',
                [SCRUB_PII_VAULT_ID_ATTRIBUTE]: seededVaultID,
                [SCRUB_PII_FINDINGS_COUNT_ATTRIBUTE]: '2',
                [SCRUB_PII_ENTITY_TYPES_ATTRIBUTE]: JSON.stringify(['EMAIL_ADDRESS']),
            }
        );
        await runDiscoverModes(pseudoEnv, {}, () => {
            const c = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/pseudo.pdf'));
            c.Propose('Title', 'jane.doe@acme.com statement.pdf', 4, 'Discover.FileSystem');
            c.Propose('Date', docDate, 4, 'Discover.FileSystem');
            return c;
        });
        expect(pseudoEnv.storedRow['Name']).toBe('[[PII:EMAIL_ADDRESS_2]] statement.pdf');
        expect(pseudoEnv.storedRow['EmbeddingStatus']).toBe('Complete');
        expect(pseudoEnv.attrs.get(SCRUB_PII_VAULT_ID_ATTRIBUTE)?.['Value']).toBe(seededVaultID);
        expect(pseudoEnv.getSaveCount()).toBe(0);
        // Stored Text tokens MUST still rehydrate cleanly through the original untouched VaultID!
        const restored = await MJPIIProtectionEngine.Instance.RehydrateWithVaultID(
            String(pseudoEnv.storedRow['Text']),
            seededVaultID,
            TEST_USER
        );
        expect(restored?.Text).toBe('Contact bob@acme.com about invoice');

        // (c) Quarantined item: keeps Name/Text/Description null, ExtractionStatus='Skipped', and ScrubPII:Quarantined='true'
        const quarEnv = makeTestEnv(
            {
                ID: 'item-quar-sync',
                URL: 'https://x.test/quar.pdf',
                Name: null,
                Text: null,
                Description: null,
                Date: docDate,
                ContentSourceID: 'src-sync',
                FieldConfidence: JSON.stringify({}),
                ExtractionStatus: 'Skipped',
                TaggingStatus: 'Skipped',
                SegmentationStatus: 'Skipped',
                EmbeddingStatus: 'Skipped',
            },
            null,
            {
                [SCRUB_PII_ACTION_ATTRIBUTE]: 'Quarantine',
                [SCRUB_PII_QUARANTINED_ATTRIBUTE]: 'true',
                [SCRUB_PII_FINDINGS_COUNT_ATTRIBUTE]: '1',
                [SCRUB_PII_ENTITY_TYPES_ATTRIBUTE]: JSON.stringify(['EMAIL_ADDRESS']),
            }
        );
        await runDiscoverModes(quarEnv, { PIIAction: 'Quarantine' }, () => {
            const c = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/quar.pdf'));
            c.Propose('Title', 'jane.doe@acme.com statement.pdf', 4, 'Discover.FileSystem');
            c.Propose('Date', docDate, 4, 'Discover.FileSystem');
            c.SetExtension('Pipeline', 'customColumns', { Description: 'Secret jane.doe@acme.com' });
            return c;
        });
        expect(quarEnv.storedRow['Name']).toBeNull();
        expect(quarEnv.storedRow['Text']).toBeNull();
        expect(quarEnv.storedRow['Description']).toBeNull();
        expect(quarEnv.storedRow['ExtractionStatus']).toBe('Skipped');
        expect(quarEnv.attrs.get(SCRUB_PII_QUARANTINED_ATTRIBUTE)?.['Value']).toBe('true');
        expect(quarEnv.getSaveCount()).toBe(0);
    });

    it('honors MJRecordProcessEntity.RedactionModeID in BuildPipelineProcessor with exact parity across Extract, IngestText, and discovered children (Cycle 4 F-2)', async () => {
        const storedItem: Record<string, unknown> = {
            ID: 'item-rp-mode',
            URL: 'https://x.test/rp-mode',
            Name: 'Account',
            Text: 'Mail jane.doe@acme.com or SSN 123-45-6789',
            ContentSourceID: 'src-no-mode',
            ExtractionStatus: 'Complete',
            TaggingStatus: 'Pending',
            SegmentationStatus: 'Pending',
            EmbeddingStatus: 'Pending',
        };

        const env = makeInMemoryPipelineProvider({
            storedItem,
            sourceRow: { ID: 'src-no-mode', ContentTypeID: 'ct-no-mode', RedactionModeID: null },
            typeRow: { ID: 'ct-no-mode', RedactionModeID: null },
        });
        const baseRunView = (env.provider as unknown as { RunView: (p: { EntityName: string }) => Promise<unknown> }).RunView;
        const extractRow = {
            ID: CONTENT_PIPELINE_EXTRACT_PROCESS_ID,
            Status: 'Active',
            Configuration: JSON.stringify({ Stages: ['ScrubPII'] }),
            RedactionModeID: MODE_ROWS[0].ID, // Redact set ONLY on RecordProcess.RedactionModeID!
        };
        const parityProvider = {
            ...env.provider,
            RunView: async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Record Processes') {
                    return { Success: true, Results: [extractRow] };
                }
                return baseRunView(params);
            },
        } as unknown as IMetadataProvider;

        // 1. BuildPipelineProcessor with RecordProcess.RedactionModeID set & NO source/type mode MUST scrub committed Text
        const builtProc = BuildPipelineProcessor({
            WorkType: PIPELINE_STAGE_WORK_TYPE,
            Configuration: extractRow.Configuration,
            RecordProcessID: extractRow.ID,
            RecordProcessName: 'Content Pipeline — Extract',
            RecordProcess: extractRow,
        }) as PipelineProcessor;

        const res = await builtProc.ProcessRecord(
            { RecordID: 'item-rp-mode', EntityID: 'content-item-entity' },
            { Provider: parityProvider, ContextUser: TEST_USER }
        );
        expect(res.Status).toBe('Succeeded');
        expect(storedItem['Text']).toBe('Mail [REDACTED_EMAIL_ADDRESS] or SSN [REDACTED_US_SSN]');

        // 2. Shared ExtractPIIOptionsResolver parity: ResolveExtractProcessPIIOptions returns the SAME RedactionModeID
        const resolvedForIngestAndChildren = await ResolveExtractProcessPIIOptions(parityProvider, TEST_USER);
        expect(resolvedForIngestAndChildren['RedactionModeID']).toBe(MODE_ROWS[0].ID);

        // 3. Explicit Options.PIIAction='Off' remains authoritative over RecordProcess.RedactionModeID
        const storedOff: Record<string, unknown> = {
            ...storedItem,
            ID: 'item-rp-off',
            Text: 'Keep jane.doe@acme.com',
        };
        const offEnv = makeInMemoryPipelineProvider({
            storedItem: storedOff,
            sourceRow: { ID: 'src-no-mode', ContentTypeID: 'ct-no-mode', RedactionModeID: null },
            typeRow: { ID: 'ct-no-mode', RedactionModeID: null },
        });
        const builtOff = BuildPipelineProcessor({
            WorkType: PIPELINE_STAGE_WORK_TYPE,
            Configuration: JSON.stringify({ Stages: ['ScrubPII'], Options: { PIIAction: 'Off' } }),
            RecordProcessID: extractRow.ID,
            RecordProcess: extractRow,
        }) as PipelineProcessor;
        const offRes = await builtOff.ProcessRecord(
            { RecordID: 'item-rp-off', EntityID: 'content-item-entity' },
            { Provider: offEnv.provider, ContextUser: TEST_USER }
        );
        expect(offRes.Status).toBe('Succeeded');
        expect(storedOff['Text']).toBe('Keep jane.doe@acme.com');
    });

    it('commits only status and retry columns when Extract exceeds StageBudgetMs before ScrubPII runs under Redact, Pseudonymize, and Quarantine (Cycle 2 F-1)', async () => {
        const extraFields = ['Decorator', 'Description', 'ExtractorKey', 'CustomNotes', 'NonTextCount', 'CompletionNote'];
        const makeRow = (id: string): Record<string, unknown> => ({
            ID: id,
            URL: `https://x.test/${id}`,
            Name: 'Initial Title',
            Text: null,
            Decorator: null,
            Description: null,
            ExtractorKey: null,
            CustomNotes: null,
            NonTextCount: null,
            CompletionNote: null,
            Checksum: null,
            FieldConfidence: null,
            ContentSourceID: 'src-budget',
            ExtractionStatus: 'Pending',
            TaggingStatus: 'Pending',
            SegmentationStatus: 'Pending',
            EmbeddingStatus: 'Pending',
            RetryCount: 0,
            RetryAfter: null,
        });

        const runBudgetCase = async (
            id: string,
            piiAction: 'Redact' | 'Pseudonymize' | 'Quarantine',
            extractDelayMs: number,
            stageBudgetMs: number
        ) => {
            const storedItem = makeRow(id);
            const env = makeInMemoryPipelineProvider({
                storedItem,
                extraItemFields: extraFields,
                sourceRow: { ID: 'src-budget', ContentTypeID: 'ct-budget', RedactionModeID: null },
                typeRow: { ID: 'ct-budget', RedactionModeID: null },
            });

            customExtractBehaviour = async (record) => {
                await new Promise((resolve) => setTimeout(resolve, extractDelayMs));
                const rawText = 'Patient SSN 536-22-8726 and jane.roe@contoso.com';
                record.Propose('Text', rawText, 7, 'Extract');
                record.Propose('Title', 'Chart for jane.roe@contoso.com', 6, 'Extract');
                record.Propose('Decorator', 'SSN 536-22-8726', 6, 'Extract');
                record.SetExtension('Pipeline', 'checksum', createHash('sha256').update(rawText, 'utf8').digest('hex'));
                record.SetExtension('Pipeline', 'customColumns', {
                    CustomNotes: 'Private note 536-22-8726',
                    NonTextCount: 7,
                });
                record.SetExtension('Pipeline', 'columns', {
                    Description: 'Raw desc jane.roe@contoso.com',
                    ExtractorKey: 'StubHtml',
                });
                record.SetExtension('Pipeline', 'completionColumns', {
                    CompletionNote: 'Done 536-22-8726',
                });
                record.SetExtension('Pipeline', 'description', 'Hydrated desc 536-22-8726');
                return Outcome.Complete();
            };

            const factories: StorageFactories = {
                Hydrator: () =>
                    ({
                        Hydrate: async () => {
                            const rec = new WorkingRecord(
                                new WorkingRecordIdentity('Content Item', `https://x.test/${id}`, id)
                            );
                            rec.Restore('Title', 'Initial Title', 4, 'Discover');
                            rec.SetExtension('Pipeline', 'contentSourceID', 'src-budget');
                            return rec;
                        },
                    }) as never,
                Committer: (prov, user) => new WorkingRecordCommitter(prov, user),
            };

            const processor = new PipelineProcessor(
                {
                    Stages: ['ScrubTestConfigurableExtract', SCRUB_PII_STAGE],
                    IsTest: false,
                    Configuration: { PIIAction: piiAction },
                    StageBudgetMs: stageBudgetMs,
                },
                factories
            );

            const result = await processor.ProcessRecord(
                { RecordID: id, EntityID: 'content-item-entity' },
                { Provider: env.provider, ContextUser: TEST_USER }
            );
            return { result, storedItem };
        };

        // Over-budget Extract under Redact, Pseudonymize, and Quarantine must NEVER save raw text or custom columns,
        // while preserving safe non-text framework values (such as ExtractorKey).
        for (const action of ['Redact', 'Pseudonymize', 'Quarantine'] as const) {
            const { result, storedItem } = await runBudgetCase(`item-over-${action.toLowerCase()}`, action, 80, 30);
            expect(result.Status).toBe('Failed');
            const payload = result.ResultPayload as { Outcome: string; CommittedColumns: string[] | null };
            expect(payload.Outcome).toBe('Retry');
            expect(payload.CommittedColumns).toEqual(['ExtractorKey', 'RetryCount', 'RetryAfter']);
            expect(storedItem['Text']).toBeNull();
            expect(storedItem['Name']).toBe('Initial Title');
            expect(storedItem['Decorator']).toBeNull();
            expect(storedItem['Description']).toBeNull();
            expect(storedItem['CustomNotes']).toBeNull();
            expect(storedItem['NonTextCount']).toBeNull();
            expect(storedItem['ExtractorKey']).toBe('StubHtml');
            expect(storedItem['CompletionNote']).toBeNull();
            expect(storedItem['Checksum']).toBeNull();
            expect(storedItem['FieldConfidence']).toBeNull();
            expect(storedItem['ExtractionStatus']).toBe('Pending');
            expect(storedItem['TaggingStatus']).toBe('Pending');
            expect(storedItem['SegmentationStatus']).toBe('Pending');
            expect(storedItem['EmbeddingStatus']).toBe('Pending');
            expect(storedItem['RetryCount']).toBe(1);
            expect(storedItem['RetryAfter']).toBeInstanceOf(Date);
        }

        // In-budget control run under Redact succeeds and scrubs all fields
        const control = await runBudgetCase('item-in-budget-redact', 'Redact', 5, 5_000);
        expect(control.result.Status).toBe('Succeeded');
        expect(control.storedItem['Text']).toBe('Patient SSN [REDACTED_US_SSN] and [REDACTED_EMAIL_ADDRESS]');
        expect(control.storedItem['Name']).toBe('Chart for [REDACTED_EMAIL_ADDRESS]');
        expect(control.storedItem['Decorator']).toBe('SSN [REDACTED_US_SSN]');
        expect(control.storedItem['CustomNotes']).toBe('Private note [REDACTED_US_SSN]');
        expect(control.storedItem['Description']).toBe('Raw desc [REDACTED_EMAIL_ADDRESS]');
        expect(control.storedItem['ExtractionStatus']).toBe('Complete');

        // Over-budget ScrubPII itself (Extract finishes in-budget, ScrubPII exceeds StageBudgetMs -> Retry)
        const scrubOverItem = makeRow('item-over-scrub');
        const scrubOverEnv = makeInMemoryPipelineProvider({
            storedItem: scrubOverItem,
            extraItemFields: extraFields,
            sourceRow: { ID: 'src-budget', ContentTypeID: 'ct-budget', RedactionModeID: null },
            typeRow: { ID: 'ct-budget', RedactionModeID: null },
        });
        const origDetectBatch = MJPIIProtectionEngine.Instance.CoreEngine.DetectBatch.bind(
            MJPIIProtectionEngine.Instance.CoreEngine
        );
        const slowDetectSpy = vi
            .spyOn(MJPIIProtectionEngine.Instance.CoreEngine, 'DetectBatch')
            .mockImplementation(async (texts, opts) => {
                await new Promise((resolve) => setTimeout(resolve, 80));
                return origDetectBatch(texts, opts);
            });
        try {
            customExtractBehaviour = async (record) => {
                record.Propose('Text', 'Patient SSN 536-22-8726 and jane.roe@contoso.com', 7, 'Extract');
                record.SetExtension('Pipeline', 'customColumns', { CustomNotes: 'Private note 536-22-8726' });
                return Outcome.Complete();
            };
            const proc = new PipelineProcessor(
                {
                    Stages: ['ScrubTestConfigurableExtract', SCRUB_PII_STAGE],
                    IsTest: false,
                    Configuration: { PIIAction: 'Redact' },
                    StageBudgetMs: 30,
                },
                {
                    Hydrator: () =>
                        ({
                            Hydrate: async () => {
                                const rec = new WorkingRecord(
                                    new WorkingRecordIdentity('Content Item', 'https://x.test/item-over-scrub', 'item-over-scrub')
                                );
                                rec.Restore('Title', 'Initial Title', 4, 'Discover');
                                rec.SetExtension('Pipeline', 'contentSourceID', 'src-budget');
                                return rec;
                            },
                        }) as never,
                    Committer: (prov, user) => new WorkingRecordCommitter(prov, user),
                }
            );
            const overScrubRes = await proc.ProcessRecord(
                { RecordID: 'item-over-scrub', EntityID: 'content-item-entity' },
                { Provider: scrubOverEnv.provider, ContextUser: TEST_USER }
            );
            expect(overScrubRes.Status).toBe('Failed');
            expect((overScrubRes.ResultPayload as { Outcome: string }).Outcome).toBe('Retry');
            expect((overScrubRes.ResultPayload as { CommittedColumns: string[] }).CommittedColumns).toEqual([
                'RetryCount',
                'RetryAfter',
            ]);
            expect(scrubOverItem['Text']).toBeNull();
            expect(scrubOverItem['CustomNotes']).toBeNull();
            expect(scrubOverItem['ExtractionStatus']).toBe('Pending');
            expect(scrubOverItem['RetryCount']).toBe(1);
        } finally {
            slowDetectSpy.mockRestore();
        }
    });

    it('discards raw proposed text fields and custom columns while keeping non-text framework values (FileType, Modality, ExtractorKey, FileID) on every non-budget early-stop path before ScrubPII completes (Cycle 2 F-1, Cycle 3 F-3)', async () => {
        const extraFields = [
            'Decorator',
            'Description',
            'ExtractorKey',
            'FileID',
            'Modality',
            'ContentFileTypeID',
            'CustomNotes',
            'NonTextCount',
        ];
        const cases: Array<{
            name: string;
            run: (record: WorkingRecord) => Promise<StageOutcome>;
            expectedStatus: string;
            expectedOutcome: string;
            expectedExtractionStatus: string;
            expectedDownstreamStatus: string;
            expectedRetryCount: number;
            expectedColumns: string[];
        }> = [
            {
                name: 'explicit-retry',
                run: async () => Outcome.Retry('upstream 503'),
                expectedStatus: 'Failed',
                expectedOutcome: 'Retry',
                expectedExtractionStatus: 'Pending',
                expectedDownstreamStatus: 'Pending',
                expectedRetryCount: 1,
                expectedColumns: ['ContentFileTypeID', 'Modality', 'ExtractorKey', 'FileID', 'RetryCount', 'RetryAfter', 'FieldConfidence'],
            },
            {
                name: 'explicit-fatal',
                run: async () => Outcome.Fatal('corrupt file'),
                expectedStatus: 'Failed',
                expectedOutcome: 'Failed',
                expectedExtractionStatus: 'Failed',
                expectedDownstreamStatus: 'Pending',
                expectedRetryCount: 0,
                expectedColumns: ['ContentFileTypeID', 'Modality', 'ExtractorKey', 'FileID', 'ExtractionStatus', 'FieldConfidence'],
            },
            {
                name: 'thrown-fatal-after-mutations',
                run: async () => {
                    throw new FatalStageError('parse error after partial write');
                },
                expectedStatus: 'Failed',
                expectedOutcome: 'Failed',
                expectedExtractionStatus: 'Failed',
                expectedDownstreamStatus: 'Pending',
                expectedRetryCount: 0,
                expectedColumns: ['ContentFileTypeID', 'Modality', 'ExtractorKey', 'FileID', 'ExtractionStatus', 'FieldConfidence'],
            },
            {
                name: 'skipped-before-scrub',
                run: async (record) => {
                    record.MarkComplete();
                    return Outcome.Skipped('non-text with multimodal off');
                },
                expectedStatus: 'Skipped',
                expectedOutcome: 'Skipped',
                expectedExtractionStatus: 'Skipped',
                expectedDownstreamStatus: 'Skipped',
                expectedRetryCount: 0,
                expectedColumns: [
                    'ContentFileTypeID',
                    'Modality',
                    'ExtractorKey',
                    'FileID',
                    'ExtractionStatus',
                    'FieldConfidence',
                    'TaggingStatus',
                    'SegmentationStatus',
                    'EmbeddingStatus',
                ],
            },
        ];

        const khConfigSpy = vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
        const khFileTypesSpy = vi
            .spyOn(KnowledgeHubMetadataEngine.Instance, 'ContentFileTypes', 'get')
            .mockReturnValue([{ ID: 'CFT-PNG-ID', Name: 'png' }] as never);

        try {
            for (const testCase of cases) {
                const id = `item-early-${testCase.name}`;
                const storedItem: Record<string, unknown> = {
                    ID: id,
                    URL: `https://x.test/${id}`,
                    Name: 'Original Name',
                    Text: null,
                    Decorator: null,
                    Description: null,
                    ExtractorKey: null,
                    FileID: null,
                    Modality: null,
                    ContentFileTypeID: 'CFT-DEFAULT-ID',
                    CustomNotes: null,
                    NonTextCount: null,
                    Checksum: null,
                    FieldConfidence: null,
                    ContentSourceID: 'src-early',
                    ExtractionStatus: 'Pending',
                    TaggingStatus: 'Pending',
                    SegmentationStatus: 'Pending',
                    EmbeddingStatus: 'Pending',
                    RetryCount: 0,
                    RetryAfter: null,
                };
                const env = makeInMemoryPipelineProvider({
                    storedItem,
                    extraItemFields: extraFields,
                    sourceRow: { ID: 'src-early', ContentTypeID: 'ct-early', RedactionModeID: MODE_ROWS[0].ID },
                    typeRow: { ID: 'ct-early', RedactionModeID: null },
                });

                customExtractBehaviour = async (record) => {
                    record.Propose('FileType', 'png', 8, 'Extract.Signature');
                    record.Propose('Modality', 'image', 7, 'Extract.Signature');
                    record.Propose('Text', 'Patient SSN 536-22-8726', 7, 'Extract');
                    record.Propose('Title', 'Patient jane.roe@contoso.com', 6, 'Extract');
                    record.Propose('Decorator', 'Raw decorator 536-22-8726', 6, 'Extract');
                    record.SetExtension('Pipeline', 'customColumns', {
                        CustomNotes: 'Unscrubbed custom 536-22-8726',
                        NonTextCount: 9,
                    });
                    record.SetExtension('Pipeline', 'columns', {
                        Description: 'Unscrubbed desc 536-22-8726',
                        ExtractorKey: 'Html',
                        FileID: 'FILE-SAFE-1',
                    });
                    record.SetExtension('Pipeline', 'description', 'Unscrubbed ext desc 536-22-8726');
                    return testCase.run(record);
                };

                const factories: StorageFactories = {
                    Hydrator: () =>
                        ({
                            Hydrate: async () => {
                                const rec = new WorkingRecord(
                                    new WorkingRecordIdentity('Content Item', `https://x.test/${id}`, id)
                                );
                                rec.Restore('Title', 'Original Name', 4, 'Discover');
                                rec.SetExtension('Pipeline', 'contentSourceID', 'src-early');
                                return rec;
                            },
                        }) as never,
                    Committer: (prov, user) => new WorkingRecordCommitter(prov, user),
                };

                const processor = new PipelineProcessor(
                    {
                        Stages: ['ScrubTestConfigurableExtract', SCRUB_PII_STAGE],
                        IsTest: false,
                        Configuration: { PIIAction: 'Redact' },
                    },
                    factories
                );

                const result = await processor.ProcessRecord(
                    { RecordID: id, EntityID: 'content-item-entity' },
                    { Provider: env.provider, ContextUser: TEST_USER }
                );
                expect(result.Status).toBe(testCase.expectedStatus);
                const payload = result.ResultPayload as { Outcome: string; CommittedColumns: string[] | null };
                expect(payload.Outcome).toBe(testCase.expectedOutcome);
                expect(payload.CommittedColumns).toEqual(testCase.expectedColumns);
                expect(storedItem['Text']).toBeNull();
                expect(storedItem['Name']).toBe('Original Name');
                expect(storedItem['Decorator']).toBeNull();
                expect(storedItem['Description']).toBeNull();
                expect(storedItem['CustomNotes']).toBeNull();
                expect(storedItem['NonTextCount']).toBeNull();
                expect(storedItem['ContentFileTypeID']).toBe('CFT-PNG-ID');
                expect(storedItem['Modality']).toBe('image');
                expect(storedItem['ExtractorKey']).toBe('Html');
                expect(storedItem['FileID']).toBe('FILE-SAFE-1');
                expect(storedItem['Checksum']).toBeNull();
                expect(storedItem['ExtractionStatus']).toBe(testCase.expectedExtractionStatus);
                expect(storedItem['TaggingStatus']).toBe(testCase.expectedDownstreamStatus);
                expect(storedItem['SegmentationStatus']).toBe(testCase.expectedDownstreamStatus);
                expect(storedItem['EmbeddingStatus']).toBe(testCase.expectedDownstreamStatus);
                expect(storedItem['RetryCount']).toBe(testCase.expectedRetryCount);
            }
        } finally {
            khConfigSpy.mockRestore();
            khFileTypesSpy.mockRestore();
        }
    });

    it('recovers a quarantined top-level Content Item back to Pending downstream statuses when source is cleaned or policy turns Off, without resetting unrelated Skipped items (Cycle 2 F-2)', async () => {
        const extraFields = ['Decorator', 'Description'];
        const makeQuarantineHarness = (id: string) => {
            const storedItem: Record<string, unknown> = {
                ID: id,
                URL: `https://x.test/${id}`,
                Name: 'Initial Title',
                Text: null,
                Decorator: null,
                Description: null,
                Checksum: null,
                FieldConfidence: null,
                ContentSourceID: 'src-quar-recover',
                ExtractionStatus: 'Pending',
                TaggingStatus: 'Pending',
                SegmentationStatus: 'Pending',
                EmbeddingStatus: 'Pending',
                RetryCount: 0,
                RetryAfter: null,
            };
            const env = makeInMemoryPipelineProvider({
                storedItem,
                extraItemFields: extraFields,
                sourceRow: { ID: 'src-quar-recover', ContentTypeID: 'ct-quar-recover', RedactionModeID: null },
                typeRow: { ID: 'ct-quar-recover', RedactionModeID: null },
            });
            const factories: StorageFactories = {
                Hydrator: () =>
                    ({
                        Hydrate: async () => {
                            const rec = new WorkingRecord(
                                new WorkingRecordIdentity('Content Item', `https://x.test/${id}`, id)
                            );
                            if (typeof storedItem['Name'] === 'string') {
                                rec.Restore('Title', storedItem['Name'], 4, 'Discover');
                            }
                            if (typeof storedItem['Text'] === 'string') {
                                rec.Restore('Text', storedItem['Text'], 7, 'Extract');
                            }
                            rec.SetExtension('Pipeline', 'contentSourceID', 'src-quar-recover');
                            return rec;
                        },
                    }) as never,
                Committer: (prov, user) => new WorkingRecordCommitter(prov, user),
            };
            const runExtractScrub = async (
                extractedText: string,
                extractedTitle: string,
                piiAction: 'Quarantine' | 'Off' | 'TagOnly'
            ) => {
                customExtractBehaviour = async (record) => {
                    record.Propose('Text', extractedText, 7, 'Extract');
                    record.Propose('Title', extractedTitle, 6, 'Extract');
                    record.SetExtension(
                        'Pipeline',
                        'checksum',
                        createHash('sha256').update(extractedText, 'utf8').digest('hex')
                    );
                    return Outcome.Complete();
                };
                const proc = new PipelineProcessor(
                    {
                        Stages: ['ScrubTestConfigurableExtract', SCRUB_PII_STAGE],
                        IsTest: false,
                        Configuration: { PIIAction: piiAction },
                    },
                    factories
                );
                return proc.ProcessRecord(
                    { RecordID: id, EntityID: 'content-item-entity' },
                    { Provider: env.provider, ContextUser: TEST_USER }
                );
            };
            return { storedItem, env, runExtractScrub };
        };

        // (a) Quarantine -> Clean source under Quarantine policy
        const cleanCase = makeQuarantineHarness('item-quar-to-clean');
        const q1 = await cleanCase.runExtractScrub(
            'Patient SSN 536-22-8726 and jane.roe@contoso.com',
            'Patient Chart',
            'Quarantine'
        );
        expect(q1.Status).toBe('Skipped');
        expect(cleanCase.storedItem['Text']).toBeNull();
        expect(cleanCase.storedItem['Checksum']).toBeNull();
        expect(cleanCase.storedItem['ExtractionStatus']).toBe('Skipped');
        expect(cleanCase.storedItem['TaggingStatus']).toBe('Skipped');
        expect(cleanCase.storedItem['SegmentationStatus']).toBe('Skipped');
        expect(cleanCase.storedItem['EmbeddingStatus']).toBe('Skipped');
        expect(cleanCase.env.attributes.get(SCRUB_PII_QUARANTINED_ATTRIBUTE)?.['Value']).toBe('true');

        // Source is cleaned and re-extracted
        cleanCase.storedItem['ExtractionStatus'] = 'Pending';
        const cleanText = 'Quarterly engineering roadmap with zero personal information.';
        const r1 = await cleanCase.runExtractScrub(cleanText, 'Engineering Roadmap', 'Quarantine');
        expect(r1.Status).toBe('Succeeded');
        expect(cleanCase.storedItem['Text']).toBe(cleanText);
        expect(cleanCase.storedItem['Name']).toBe('Engineering Roadmap');
        expect(cleanCase.storedItem['Checksum']).toBe(createHash('sha256').update(cleanText, 'utf8').digest('hex'));
        expect(cleanCase.storedItem['ExtractionStatus']).toBe('Complete');
        expect(cleanCase.storedItem['TaggingStatus']).toBe('Pending');
        expect(cleanCase.storedItem['SegmentationStatus']).toBe('Pending');
        expect(cleanCase.storedItem['EmbeddingStatus']).toBe('Pending');
        expect(cleanCase.env.attributes.get(SCRUB_PII_QUARANTINED_ATTRIBUTE)?.['Value']).toBe('false');
        expect(cleanCase.env.attributes.get(SCRUB_PII_ACTION_ATTRIBUTE)?.['Value']).toBe('Quarantine');
        expect(cleanCase.env.attributes.get(SCRUB_PII_FINDINGS_COUNT_ATTRIBUTE)?.['Value']).toBe('0');

        // (b) Quarantine -> Policy turned Off (updates stale ScrubPII:Quarantined & ScrubPII:Action AND resets downstream)
        const offCase = makeQuarantineHarness('item-quar-to-off');
        const q2 = await offCase.runExtractScrub(
            'Patient SSN 536-22-8726 and jane.roe@contoso.com',
            'Patient Chart',
            'Quarantine'
        );
        expect(q2.Status).toBe('Skipped');
        expect(offCase.storedItem['TaggingStatus']).toBe('Skipped');
        expect(offCase.storedItem['SegmentationStatus']).toBe('Skipped');
        expect(offCase.storedItem['EmbeddingStatus']).toBe('Skipped');
        expect(offCase.env.attributes.get(SCRUB_PII_QUARANTINED_ATTRIBUTE)?.['Value']).toBe('true');
        expect(offCase.env.attributes.get(SCRUB_PII_ACTION_ATTRIBUTE)?.['Value']).toBe('Quarantine');

        offCase.storedItem['ExtractionStatus'] = 'Pending';
        const reopenedText = 'Patient SSN 536-22-8726 and jane.roe@contoso.com';
        const r2 = await offCase.runExtractScrub(reopenedText, 'Patient Chart', 'Off');
        expect(r2.Status).toBe('Succeeded');
        expect(offCase.storedItem['Text']).toBe(reopenedText);
        expect(offCase.storedItem['Checksum']).toBe(createHash('sha256').update(reopenedText, 'utf8').digest('hex'));
        expect(offCase.storedItem['ExtractionStatus']).toBe('Complete');
        expect(offCase.storedItem['TaggingStatus']).toBe('Pending');
        expect(offCase.storedItem['SegmentationStatus']).toBe('Pending');
        expect(offCase.storedItem['EmbeddingStatus']).toBe('Pending');
        expect(offCase.env.attributes.get(SCRUB_PII_QUARANTINED_ATTRIBUTE)?.['Value']).toBe('false');
        expect(offCase.env.attributes.get(SCRUB_PII_ACTION_ATTRIBUTE)?.['Value']).toBe('Off');
        expect(offCase.env.attributes.get(SCRUB_PII_FINDINGS_COUNT_ATTRIBUTE)?.['Value']).toBe('0');

        // (c) Quarantine -> TagOnly (also releases quarantine without text mutation)
        const tagOnlyCase = makeQuarantineHarness('item-quar-to-tagonly');
        expect(
            (await tagOnlyCase.runExtractScrub('Patient SSN 536-22-8726', 'Chart', 'Quarantine')).Status
        ).toBe('Skipped');
        tagOnlyCase.storedItem['ExtractionStatus'] = 'Pending';
        const r3 = await tagOnlyCase.runExtractScrub('Patient SSN 536-22-8726', 'Chart', 'TagOnly');
        expect(r3.Status).toBe('Succeeded');
        expect(tagOnlyCase.storedItem['ExtractionStatus']).toBe('Complete');
        expect(tagOnlyCase.storedItem['TaggingStatus']).toBe('Pending');
        expect(tagOnlyCase.storedItem['SegmentationStatus']).toBe('Pending');
        expect(tagOnlyCase.storedItem['EmbeddingStatus']).toBe('Pending');
        expect(tagOnlyCase.env.attributes.get(SCRUB_PII_QUARANTINED_ATTRIBUTE)?.['Value']).toBe('false');
        expect(tagOnlyCase.env.attributes.get(SCRUB_PII_ACTION_ATTRIBUTE)?.['Value']).toBe('TagOnly');

        // (d) Control: an item with Skipped downstream statuses that was NOT quarantined keeps Skipped untouched
        const nonQuarCase = makeQuarantineHarness('item-non-quar-skipped');
        nonQuarCase.storedItem['TaggingStatus'] = 'Skipped';
        nonQuarCase.storedItem['SegmentationStatus'] = 'Skipped';
        nonQuarCase.storedItem['EmbeddingStatus'] = 'Skipped';
        const r4 = await nonQuarCase.runExtractScrub('Clean content with no prior quarantine', 'Doc', 'Off');
        expect(r4.Status).toBe('Succeeded');
        expect(nonQuarCase.storedItem['ExtractionStatus']).toBe('Complete');
        expect(nonQuarCase.storedItem['TaggingStatus']).toBe('Skipped');
        expect(nonQuarCase.storedItem['SegmentationStatus']).toBe('Skipped');
        expect(nonQuarCase.storedItem['EmbeddingStatus']).toBe('Skipped');
    });

    it('scrubs or quarantines container roots and terminal Skipped/Failed roots under Redact, Pseudonymize, and Quarantine while keeping framework metadata (Cycle 3 F-1, F-3)', async () => {
        const extraFields = [
            'Decorator',
            'Description',
            'ExtractorKey',
            'Modality',
            'ContentFileTypeID',
            'ContainerNotes',
        ];
        const khConfigSpy = vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
        const khFileTypesSpy = vi
            .spyOn(KnowledgeHubMetadataEngine.Instance, 'ContentFileTypes', 'get')
            .mockReturnValue([
                { ID: 'CFT-ZIP-ID', Name: 'zip' },
                { ID: 'CFT-PNG-ID', Name: 'png' },
                { ID: 'CFT-PDF-ID', Name: 'pdf' },
            ] as never);

        const makeRootHarness = (
            id: string,
            initial: { Name: string; Description: string; Decorator?: string | null },
            sourceRedactionModeID: string | null = null
        ) => {
            const storedItem: Record<string, unknown> = {
                ID: id,
                URL: `upload://${id}`,
                Name: initial.Name,
                Description: initial.Description,
                Decorator: initial.Decorator ?? null,
                Text: null,
                Checksum: null,
                ExtractorKey: null,
                Modality: null,
                ContentFileTypeID: 'CFT-DEFAULT-ID',
                ContainerNotes: null,
                FieldConfidence: null,
                ContentSourceID: 'src-root-f1',
                ExtractionStatus: 'Pending',
                TaggingStatus: 'Pending',
                SegmentationStatus: 'Pending',
                EmbeddingStatus: 'Pending',
                RetryCount: 0,
                RetryAfter: null,
            };
            const env = makeInMemoryPipelineProvider({
                storedItem,
                extraItemFields: extraFields,
                sourceRow: { ID: 'src-root-f1', ContentTypeID: 'ct-root-f1', RedactionModeID: sourceRedactionModeID },
                typeRow: { ID: 'ct-root-f1', RedactionModeID: null },
            });
            const committedChildren: Array<{ URL: string; Text: unknown; Title: unknown }> = [];
            const factories: StorageFactories = {
                Hydrator: () =>
                    ({
                        Hydrate: async () => {
                            const rec = new WorkingRecord(
                                new WorkingRecordIdentity('Content Item', `upload://${id}`, id)
                            );
                            if (typeof storedItem['Name'] === 'string') {
                                rec.Restore('Title', storedItem['Name'], 4, 'Upload');
                            }
                            if (typeof storedItem['Decorator'] === 'string') {
                                rec.Restore('Decorator', storedItem['Decorator'], 4, 'Upload');
                            }
                            if (typeof storedItem['Description'] === 'string') {
                                rec.SetExtension('Pipeline', 'description', storedItem['Description']);
                            }
                            rec.SetExtension('Pipeline', 'contentSourceID', 'src-root-f1');
                            return rec;
                        },
                    }) as never,
                Committer: (prov, user) => {
                    const inner = new WorkingRecordCommitter(prov, user);
                    return {
                        Commit: inner.Commit.bind(inner),
                        CommitChild: async (child: WorkingRecord) => {
                            committedChildren.push({
                                URL: child.Identity.EphemeralID,
                                Text: child.Get('Text'),
                                Title: child.Get('Title'),
                            });
                            return { RecordID: `child-${committedChildren.length}`, ColumnsWritten: ['Text', 'Name'], Created: true };
                        },
                    } as unknown as WorkingRecordCommitter;
                },
            };
            return { storedItem, env, committedChildren, factories };
        };

        try {
            // --- 1. Container root (zip) under Redact, Pseudonymize, and Quarantine ---
            for (const piiAction of ['Redact', 'Pseudonymize', 'Quarantine'] as const) {
                const h = makeRootHarness(`container-root-${piiAction.toLowerCase()}`, {
                    Name: 'jane.doe@acme.com export.zip',
                    Description: 'SSN 536-22-8726',
                    Decorator: 'Owner 415-555-2671',
                });
                customExtractBehaviour = async (record) => {
                    record.Propose('FileType', 'zip', 8, 'Extract.Signature');
                    record.SetExtension('Pipeline', 'columns', { ExtractorKey: 'Archive' });
                    record.SetExtension('Pipeline', 'customColumns', {
                        ContainerNotes: 'Archive manifest for bob@acme.com',
                    });
                    record.SetExtension('Pipeline', 'checksum', createHash('sha256').update('zip-bytes').digest('hex'));
                    record.MarkComplete();
                    const child = new WorkingRecord(
                        new WorkingRecordIdentity('Content Item', `upload://${record.Identity.RecordID}#doc.txt`)
                    );
                    child.Propose('Text', 'Child document with alice@example.org', 7, 'Extract');
                    child.Propose('Title', 'doc.txt', 6, 'Extract');
                    record.AddChild(child);
                    return Outcome.Complete('expanded 1 member');
                };
                const proc = new PipelineProcessor(
                    {
                        Stages: ['ScrubTestConfigurableExtract', SCRUB_PII_STAGE],
                        IsTest: false,
                        Configuration: { PIIAction: piiAction },
                    },
                    h.factories
                );
                const res = await proc.ProcessRecord(
                    { RecordID: String(h.storedItem['ID']), EntityID: 'content-item-entity' },
                    { Provider: h.env.provider, ContextUser: TEST_USER }
                );
                expect(res.Status).toBe('Succeeded');
                expect(h.storedItem['ExtractionStatus']).toBe('Complete');
                expect(h.storedItem['TaggingStatus']).toBe('Skipped');
                expect(h.storedItem['ContentFileTypeID']).toBe('CFT-ZIP-ID');
                expect(h.storedItem['ExtractorKey']).toBe('Archive');

                if (piiAction === 'Redact') {
                    expect(h.storedItem['Name']).toBe('[REDACTED_EMAIL_ADDRESS] export.zip');
                    expect(h.storedItem['Description']).toBe('SSN [REDACTED_US_SSN]');
                    expect(h.storedItem['Decorator']).toBe('Owner [REDACTED_PHONE_NUMBER]');
                    expect(h.storedItem['ContainerNotes']).toBe('Archive manifest for [REDACTED_EMAIL_ADDRESS]');
                    expect(h.env.attributes.get(SCRUB_PII_ACTION_ATTRIBUTE)?.['Value']).toBe('Redact');
                    expect(h.env.attributes.get(SCRUB_PII_FINDINGS_COUNT_ATTRIBUTE)?.['Value']).toBe('4');
                    expect(h.env.attributes.get(SCRUB_PII_QUARANTINED_ATTRIBUTE)?.['Value']).toBe('false');
                    expect(h.committedChildren[0]?.Text).toBe('Child document with [REDACTED_EMAIL_ADDRESS]');
                } else if (piiAction === 'Pseudonymize') {
                    expect(String(h.storedItem['Name'])).not.toContain('jane.doe@acme.com');
                    expect(String(h.storedItem['Description'])).not.toContain('536-22-8726');
                    expect(String(h.storedItem['Decorator'])).not.toContain('415-555-2671');
                    expect(String(h.storedItem['ContainerNotes'])).not.toContain('bob@acme.com');
                    const vaultID = String(h.env.attributes.get(SCRUB_PII_VAULT_ID_ATTRIBUTE)?.['Value'] ?? '');
                    expect(vaultID).toBeTruthy();
                    const rehydrated = await MJPIIProtectionEngine.Instance.RehydrateWithVaultID(
                        `${h.storedItem['Name']} | ${h.storedItem['Description']} | ${h.storedItem['ContainerNotes']}`,
                        vaultID,
                        TEST_USER
                    );
                    expect(rehydrated?.Text).toBe(
                        'jane.doe@acme.com export.zip | SSN 536-22-8726 | Archive manifest for bob@acme.com'
                    );
                } else {
                    expect(h.storedItem['Name']).toBeNull();
                    expect(h.storedItem['Description']).toBeNull();
                    expect(h.storedItem['Decorator']).toBeNull();
                    expect(h.storedItem['ContainerNotes']).toBeNull();
                    expect(h.storedItem['Checksum']).toBeNull();
                    expect(h.storedItem['SegmentationStatus']).toBe('Skipped');
                    expect(h.storedItem['EmbeddingStatus']).toBe('Skipped');
                    expect(h.env.attributes.get(SCRUB_PII_QUARANTINED_ATTRIBUTE)?.['Value']).toBe('true');
                    expect(h.env.attributes.get(SCRUB_PII_ACTION_ATTRIBUTE)?.['Value']).toBe('Quarantine');
                }
            }

            // --- 2. Skipped root (image with multimodal off) under Redact, Pseudonymize, Quarantine, and Off ---
            for (const piiAction of ['Redact', 'Pseudonymize', 'Quarantine', 'Off'] as const) {
                const h = makeRootHarness(`skipped-root-${piiAction.toLowerCase()}`, {
                    Name: 'jane.doe@acme.com photo.png',
                    Description: 'SSN 536-22-8726',
                });
                customExtractBehaviour = async (record) => {
                    record.Propose('FileType', 'png', 8, 'Extract.Signature');
                    record.Propose('Modality', 'image', 7, 'Extract.Signature');
                    record.SetExtension('Pipeline', 'columns', { ExtractorKey: 'Image' });
                    record.MarkComplete();
                    return Outcome.Skipped("'png' is not text and multi-modal handling is disabled");
                };
                const proc = new PipelineProcessor(
                    {
                        Stages: ['ScrubTestConfigurableExtract', SCRUB_PII_STAGE],
                        IsTest: false,
                        Configuration: piiAction === 'Off' ? {} : { PIIAction: piiAction },
                    },
                    h.factories
                );
                const res = await proc.ProcessRecord(
                    { RecordID: String(h.storedItem['ID']), EntityID: 'content-item-entity' },
                    { Provider: h.env.provider, ContextUser: TEST_USER }
                );
                expect(res.Status).toBe('Skipped');
                expect(h.storedItem['ExtractionStatus']).toBe('Skipped');
                expect(h.storedItem['TaggingStatus']).toBe('Skipped');
                expect(h.storedItem['SegmentationStatus']).toBe('Skipped');
                expect(h.storedItem['EmbeddingStatus']).toBe('Skipped');
                expect(h.storedItem['ContentFileTypeID']).toBe('CFT-PNG-ID');
                expect(h.storedItem['Modality']).toBe('image');
                expect(h.storedItem['ExtractorKey']).toBe('Image');

                if (piiAction === 'Off') {
                    expect(h.storedItem['Name']).toBe('jane.doe@acme.com photo.png');
                    expect(h.storedItem['Description']).toBe('SSN 536-22-8726');
                    expect(h.env.attributes.size).toBe(0);
                } else if (piiAction === 'Redact') {
                    expect(h.storedItem['Name']).toBe('[REDACTED_EMAIL_ADDRESS] photo.png');
                    expect(h.storedItem['Description']).toBe('SSN [REDACTED_US_SSN]');
                    expect(h.env.attributes.get(SCRUB_PII_ACTION_ATTRIBUTE)?.['Value']).toBe('Redact');
                    expect(h.env.attributes.get(SCRUB_PII_FINDINGS_COUNT_ATTRIBUTE)?.['Value']).toBe('2');
                    expect(h.env.attributes.get(SCRUB_PII_QUARANTINED_ATTRIBUTE)?.['Value']).toBe('false');
                } else if (piiAction === 'Pseudonymize') {
                    expect(String(h.storedItem['Name'])).not.toContain('jane.doe@acme.com');
                    expect(String(h.storedItem['Description'])).not.toContain('536-22-8726');
                    const vaultID = String(h.env.attributes.get(SCRUB_PII_VAULT_ID_ATTRIBUTE)?.['Value'] ?? '');
                    expect(vaultID).toBeTruthy();
                    const rehydrated = await MJPIIProtectionEngine.Instance.RehydrateWithVaultID(
                        `${h.storedItem['Name']} | ${h.storedItem['Description']}`,
                        vaultID,
                        TEST_USER
                    );
                    expect(rehydrated?.Text).toBe('jane.doe@acme.com photo.png | SSN 536-22-8726');
                } else {
                    expect(h.storedItem['Name']).toBeNull();
                    expect(h.storedItem['Description']).toBeNull();
                    expect(h.env.attributes.get(SCRUB_PII_QUARANTINED_ATTRIBUTE)?.['Value']).toBe('true');
                    expect(h.env.attributes.get(SCRUB_PII_ACTION_ATTRIBUTE)?.['Value']).toBe('Quarantine');
                }
            }

            // --- 3. Failed root (fatal Extract failure + final-attempt Retry -> Failed) under Redact, Pseudonymize, Quarantine ---
            for (const piiAction of ['Redact', 'Pseudonymize', 'Quarantine'] as const) {
                const h = makeRootHarness(`failed-root-${piiAction.toLowerCase()}`, {
                    Name: 'jane.doe@acme.com corrupt.pdf',
                    Description: 'SSN 536-22-8726',
                });
                customExtractBehaviour = async (record) => {
                    record.Propose('FileType', 'pdf', 8, 'Extract.Signature');
                    record.Propose('Text', 'Unscrubbed partial SSN 111-11-1111', 7, 'Extract');
                    record.Propose('Title', 'Unscrubbed extracted title bob@evil.com', 6, 'Extract');
                    record.SetExtension('Pipeline', 'columns', {
                        ExtractorKey: 'Document',
                        Description: 'Unscrubbed extracted desc bob@evil.com',
                    });
                    record.SetExtension('Pipeline', 'customColumns', {
                        ContainerNotes: 'Unscrubbed custom 111-11-1111',
                    });
                    return Outcome.Fatal('corrupt PDF stream');
                };
                const proc = new PipelineProcessor(
                    {
                        Stages: ['ScrubTestConfigurableExtract', SCRUB_PII_STAGE],
                        IsTest: false,
                        Configuration: { PIIAction: piiAction },
                    },
                    h.factories
                );
                const res = await proc.ProcessRecord(
                    { RecordID: String(h.storedItem['ID']), EntityID: 'content-item-entity' },
                    { Provider: h.env.provider, ContextUser: TEST_USER }
                );
                expect(res.Status).toBe('Failed');
                expect(h.storedItem['ExtractionStatus']).toBe('Failed');
                expect(h.storedItem['Text']).toBeNull();
                expect(h.storedItem['ContainerNotes']).toBeNull();
                expect(h.storedItem['ContentFileTypeID']).toBe('CFT-PDF-ID');
                expect(h.storedItem['ExtractorKey']).toBe('Document');

                if (piiAction === 'Redact') {
                    expect(h.storedItem['Name']).toBe('[REDACTED_EMAIL_ADDRESS] corrupt.pdf');
                    expect(h.storedItem['Description']).toBe('SSN [REDACTED_US_SSN]');
                    expect(h.env.attributes.get(SCRUB_PII_ACTION_ATTRIBUTE)?.['Value']).toBe('Redact');
                    expect(h.env.attributes.get(SCRUB_PII_FINDINGS_COUNT_ATTRIBUTE)?.['Value']).toBe('2');
                } else if (piiAction === 'Pseudonymize') {
                    expect(String(h.storedItem['Name'])).not.toContain('jane.doe@acme.com');
                    expect(String(h.storedItem['Description'])).not.toContain('536-22-8726');
                    const vaultID = String(h.env.attributes.get(SCRUB_PII_VAULT_ID_ATTRIBUTE)?.['Value'] ?? '');
                    expect(vaultID).toBeTruthy();
                    const rehydrated = await MJPIIProtectionEngine.Instance.RehydrateWithVaultID(
                        `${h.storedItem['Name']} | ${h.storedItem['Description']}`,
                        vaultID,
                        TEST_USER
                    );
                    expect(rehydrated?.Text).toBe('jane.doe@acme.com corrupt.pdf | SSN 536-22-8726');
                } else {
                    expect(h.storedItem['Name']).toBeNull();
                    expect(h.storedItem['Description']).toBeNull();
                    expect(h.storedItem['TaggingStatus']).toBe('Skipped');
                    expect(h.storedItem['SegmentationStatus']).toBe('Skipped');
                    expect(h.storedItem['EmbeddingStatus']).toBe('Skipped');
                    expect(h.env.attributes.get(SCRUB_PII_QUARANTINED_ATTRIBUTE)?.['Value']).toBe('true');
                }
            }

            // --- 4. Final-attempt Retry (Attempt === MaxAttempts -> Failed) ALSO scrubs stored root Name & Description ---
            const finalRetryHarness = makeRootHarness('final-retry-root-redact', {
                Name: 'jane.doe@acme.com timeout.pdf',
                Description: 'SSN 536-22-8726',
            });
            customExtractBehaviour = async (record) => {
                record.Propose('FileType', 'pdf', 8, 'Extract.Signature');
                record.SetExtension('Pipeline', 'columns', { ExtractorKey: 'Document' });
                return Outcome.Retry('upstream 503 on final attempt');
            };
            const finalRetryProc = new PipelineProcessor(
                {
                    Stages: ['ScrubTestConfigurableExtract', SCRUB_PII_STAGE],
                    IsTest: false,
                    Configuration: { PIIAction: 'Redact' },
                },
                finalRetryHarness.factories
            );
            const finalRetryRes = await finalRetryProc.ProcessRecord(
                { RecordID: 'final-retry-root-redact', EntityID: 'content-item-entity' },
                { Provider: finalRetryHarness.env.provider, ContextUser: TEST_USER, Attempt: 3, MaxAttempts: 3 }
            );
            expect(finalRetryRes.Status).toBe('Failed');
            expect(finalRetryHarness.storedItem['ExtractionStatus']).toBe('Failed');
            expect(finalRetryHarness.storedItem['Name']).toBe('[REDACTED_EMAIL_ADDRESS] timeout.pdf');
            expect(finalRetryHarness.storedItem['Description']).toBe('SSN [REDACTED_US_SSN]');
            expect(finalRetryHarness.storedItem['ContentFileTypeID']).toBe('CFT-PDF-ID');
            expect(finalRetryHarness.storedItem['ExtractorKey']).toBe('Document');
        } finally {
            khConfigSpy.mockRestore();
            khFileTypesSpy.mockRestore();
        }
    });

    it('surfaces failing UserSettingsEncryptedVaultStore RunView as TransientStageError without replacing ScrubPII:VaultID (Cycle 3 F-2)', async () => {
        const storedSettings = new Map<string, { UserID: string; Setting: string; Value: string }>();
        let failUserSettingsLookup = false;

        const storedItem: Record<string, unknown> = {
            ID: 'item-vault-db-err',
            URL: 'https://x.test/item-vault-db-err',
            Name: 'Account Profile',
            Text: 'Email alice@example.org',
            Checksum: null,
            FieldConfidence: null,
            ContentSourceID: 'src-vault-err',
            ExtractionStatus: 'Pending',
            TaggingStatus: 'Pending',
            SegmentationStatus: 'Pending',
            EmbeddingStatus: 'Pending',
            RetryCount: 0,
            RetryAfter: null,
        };
        const baseEnv = makeInMemoryPipelineProvider({
            storedItem,
            sourceRow: { ID: 'src-vault-err', ContentTypeID: 'ct-vault-err', RedactionModeID: MODE_ROWS[2].ID },
            typeRow: { ID: 'ct-vault-err', RedactionModeID: null },
        });
        const baseRunView = (baseEnv.provider as unknown as { RunView: (p: { EntityName: string; ExtraFilter?: string }) => Promise<unknown> }).RunView;
        const baseGetEntity = (baseEnv.provider as unknown as { GetEntityObject: (name: string) => Promise<unknown> }).GetEntityObject;

        const provider = {
            ...baseEnv.provider,
            RunView: async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: User Settings') {
                    if (failUserSettingsLookup) {
                        return { Success: false, Results: [], ErrorMessage: 'Simulated transient SQL timeout' };
                    }
                    const settingMatch = params.ExtraFilter?.match(/Setting\s*=\s*'([^']+)'/i);
                    const key = settingMatch?.[1] ?? '';
                    const found = storedSettings.get(key);
                    if (!found) {
                        return { Success: true, Results: [] };
                    }
                    const rowObj = {
                        ...found,
                        LatestResult: { CompleteMessage: '' },
                        Save: async () => {
                            storedSettings.set(rowObj.Setting, {
                                UserID: rowObj.UserID,
                                Setting: rowObj.Setting,
                                Value: rowObj.Value,
                            });
                            return true;
                        },
                    };
                    return { Success: true, Results: [rowObj] };
                }
                return baseRunView(params);
            },
            GetEntityObject: async (entityName: string) => {
                if (entityName === 'MJ: User Settings') {
                    const draft = { UserID: '', Setting: '', Value: '' };
                    return {
                        NewRecord: () => undefined,
                        get UserID() { return draft.UserID; },
                        set UserID(v: string) { draft.UserID = v; },
                        get Setting() { return draft.Setting; },
                        set Setting(v: string) { draft.Setting = v; },
                        get Value() { return draft.Value; },
                        set Value(v: string) { draft.Value = v; },
                        LatestResult: { CompleteMessage: '' },
                        Save: async () => {
                            storedSettings.set(draft.Setting, { ...draft });
                            return true;
                        },
                    };
                }
                return baseGetEntity(entityName);
            },
        } as unknown as IMetadataProvider;

        const userSettingsStore = new UserSettingsEncryptedVaultStore();
        MJPIIProtectionEngine.Instance.Configure({
            VaultStorage: new EncryptedPIIVaultStorage({
                EncryptionKeyID: 'test-key-f2-cp',
                Cipher: CreateEphemeralAes256GcmCipher(),
                BackingStore: userSettingsStore,
            }),
        });

        const stage = new ScrubPIIStage();
        stage.PipelineVaultOwner = TEST_USER;

        // 1. Initial pseudonymization creates vault V1 and stores ScrubPII:VaultID = V1
        const rec1 = makeRecord('item-vault-db-err', 'Account Profile', 'Email alice@example.org', 'src-vault-err');
        const out1 = await stage.Run(rec1, makeContext({}, false, provider));
        expect(out1.Status).toBe('Complete');
        const originalVaultID = String(baseEnv.attributes.get(SCRUB_PII_VAULT_ID_ATTRIBUTE)?.['Value'] ?? '');
        expect(originalVaultID).toBeTruthy();
        expect(rec1.Get('Text')).toBe('Email [[PII:EMAIL_ADDRESS_1]]');

        // 2. Re-scrub with existing placeholder + new PII while MJ: User Settings RunView fails:
        //    MUST throw TransientStageError and leave ScrubPII:VaultID completely UNCHANGED!
        failUserSettingsLookup = true;
        const rec2 = makeRecord(
            'item-vault-db-err',
            'Account Profile',
            'Email [[PII:EMAIL_ADDRESS_1]] and SSN 536-22-8726',
            'src-vault-err'
        );
        await expect(stage.Run(rec2, makeContext({}, false, provider))).rejects.toBeInstanceOf(TransientStageError);
        expect(baseEnv.attributes.get(SCRUB_PII_VAULT_ID_ATTRIBUTE)?.['Value']).toBe(originalVaultID);
        expect(baseEnv.attributes.get(SCRUB_PII_PRIOR_VAULT_UNRECOVERABLE_ATTRIBUTE)).toBeUndefined();

        // 2b. Through PipelineProcessor, transient vault query error classifies as Retry (ExtractionStatus stays Pending)
        customExtractBehaviour = async (record) => {
            record.Propose('Text', 'Email [[PII:EMAIL_ADDRESS_1]] and SSN 536-22-8726', 7, 'Extract');
            return Outcome.Complete();
        };
        const proc = new PipelineProcessor(
            { Stages: ['ScrubTestConfigurableExtract', SCRUB_PII_STAGE], IsTest: false, Configuration: {} },
            {
                Hydrator: () =>
                    ({
                        Hydrate: async () =>
                            makeRecord('item-vault-db-err', 'Account Profile', 'Email [[PII:EMAIL_ADDRESS_1]]', 'src-vault-err'),
                    }) as never,
                Committer: (p, u) => new WorkingRecordCommitter(p, u),
            }
        );
        const retryRes = await proc.ProcessRecord(
            { RecordID: 'item-vault-db-err', EntityID: 'content-item-entity' },
            { Provider: provider, ContextUser: TEST_USER }
        );
        expect(retryRes.Status).toBe('Failed');
        expect((retryRes.ResultPayload as { Outcome: string }).Outcome).toBe('Retry');
        expect(storedItem['ExtractionStatus']).toBe('Pending');
        expect(baseEnv.attributes.get(SCRUB_PII_VAULT_ID_ATTRIBUTE)?.['Value']).toBe(originalVaultID);

        // 2c. Skipped root whose metadata has PII also fails closed with Retry on transient vault query error
        customExtractBehaviour = async (record) => {
            record.MarkComplete();
            return Outcome.Skipped('non-text image');
        };
        const skippedRootProc = new PipelineProcessor(
            { Stages: ['ScrubTestConfigurableExtract', SCRUB_PII_STAGE], IsTest: false, Configuration: {} },
            {
                Hydrator: () =>
                    ({
                        Hydrate: async () =>
                            makeRecord(
                                'item-vault-db-err',
                                'jane.doe@acme.com photo.png',
                                'Email [[PII:EMAIL_ADDRESS_1]]',
                                'src-vault-err'
                            ),
                    }) as never,
                Committer: (p, u) => new WorkingRecordCommitter(p, u),
            }
        );
        const skippedRetryRes = await skippedRootProc.ProcessRecord(
            { RecordID: 'item-vault-db-err', EntityID: 'content-item-entity' },
            { Provider: provider, ContextUser: TEST_USER }
        );
        expect(skippedRetryRes.Status).toBe('Failed');
        expect((skippedRetryRes.ResultPayload as { Outcome: string }).Outcome).toBe('Retry');
        expect(storedItem['ExtractionStatus']).toBe('Pending');
        expect(baseEnv.attributes.get(SCRUB_PII_VAULT_ID_ATTRIBUTE)?.['Value']).toBe(originalVaultID);

        // 3. Once DB recovers, re-scrub reuses the exact same vault V1 cleanly and keeps ScrubPII:VaultID unchanged
        failUserSettingsLookup = false;
        const rec3 = makeRecord(
            'item-vault-db-err',
            'Account Profile',
            'Email [[PII:EMAIL_ADDRESS_1]] and SSN 536-22-8726',
            'src-vault-err'
        );
        const out3 = await stage.Run(rec3, makeContext({}, false, provider));
        expect(out3.Status).toBe('Complete');
        expect(baseEnv.attributes.get(SCRUB_PII_VAULT_ID_ATTRIBUTE)?.['Value']).toBe(originalVaultID);
        expect(rec3.Get('Text')).toBe('Email [[PII:EMAIL_ADDRESS_1]] and SSN [[PII:US_SSN_1]]');
        const restored = await MJPIIProtectionEngine.Instance.RehydrateWithVaultID(
            String(rec3.Get('Text')),
            originalVaultID,
            TEST_USER,
            { Provider: provider }
        );
        expect(restored?.Text).toBe('Email alice@example.org and SSN 536-22-8726');
    });

    it('isolates per-child Stage-2 PII scrub failures in Discover/Sync for both inline-text and metadata-only children under HIPAA_SafeHarbor and EnterpriseNER so clean siblings commit and parent schedules Retry with backoff (Cycle 4 F-1)', async () => {
        const promptAdapter: IPromptExecutionAdapter = {
            FindPromptByName: async (name: string) => ({ ID: `prompt-${name}`, Name: name }) as never,
            ResolvePromptRoutes: async () => [
                { ModelID: 'm-local', ModelName: 'llama-3.2', VendorName: 'Local', DriverClass: 'LlamaCppLLM', Priority: 1 },
            ],
            ExecutePrompt: async (params) => {
                const text = String((params.data as { text?: string })?.text ?? '');
                // Simulate a temperature-0 model that keeps misquoting 'Jane Doe' as non-verbatim 'Doe, Jane',
                // causing AnchorVerbatimSpans / ExtractSpans to fail closed under HIPAA_SafeHarbor and report
                // Stage2Degraded=true under EnterpriseNER!
                if (text.includes('Jane Doe')) {
                    return {
                        success: true,
                        result: [{ e: 'PERSON', v: 'Doe, Jane', s: 0.95 }],
                    } as never;
                }
                const items: Array<{ e: string; v: string; s: number }> = [];
                for (const name of ['Alice Smith', 'Bob Jones', 'Carol White']) {
                    if (text.includes(name)) {
                        items.push({ e: 'PERSON', v: name, s: 0.95 });
                    }
                }
                return { success: true, result: items } as never;
            },
        };

        const decisionModel = new MJPromptPIIDecisionModel({
            PromptAdapter: promptAdapter,
            AllowedTrustTiers: ['Local'],
        });

        for (const profile of ['HIPAA_SafeHarbor', 'EnterpriseNER'] as const) {
            for (const childKind of ['inlineText', 'metadataOnly'] as const) {
                MJPIIProtectionEngine.Instance.Configure({
                    Stage2Model: decisionModel,
                    VaultStorage: encryptedStorage,
                });

                const storedSource: Record<string, unknown> = {
                    ID: `src-f1-${profile}-${childKind}`,
                    URL: 'https://x.test/src',
                    RetryCount: 0,
                    RetryAfter: null,
                    LastDiscoveredAt: null,
                    ForceDiscovery: true,
                };
                const sourceFields = ['ID', 'URL', 'RetryCount', 'RetryAfter', 'LastDiscoveredAt', 'ForceDiscovery'];
                const committedRows = new Map<string, Record<string, unknown>>();
                const childOutcomes: Array<{ Key: string; Status: string; ErrorMessage?: string }> = [];

                const provider = {
                    EntityByName: () => undefined,
                    RunView: async (params: { EntityName: string; ExtraFilter?: string }) => {
                        if (params.EntityName === 'MJ: Record Processes') {
                            return {
                                Success: true,
                                Results: [
                                    {
                                        ID: CONTENT_PIPELINE_EXTRACT_PROCESS_ID,
                                        Status: 'Active',
                                        Configuration: JSON.stringify({
                                            Stages: ['Extract', 'ScrubPII'],
                                            Options: { PIIAction: 'Redact', PIIProfile: profile },
                                        }),
                                        RedactionModeID: null,
                                    },
                                ],
                            };
                        }
                        if (params.EntityName === 'MJ: Content Sources') {
                            return {
                                Success: true,
                                Results: [{ ID: storedSource['ID'], ContentTypeID: 'ct-f1', RedactionModeID: null }],
                            };
                        }
                        if (params.EntityName === 'MJ: Content Types') {
                            return { Success: true, Results: [{ ID: 'ct-f1', RedactionModeID: null }] };
                        }
                        return { Success: true, Results: [] };
                    },
                    GetEntityObject: async (entityName: string) => {
                        if (entityName === 'MJ: Content Sources') {
                            return new Proxy(
                                {
                                    Fields: sourceFields.map((Name) => ({ Name })),
                                    InnerLoad: async () => true,
                                    Save: async () => true,
                                    NewRecord: () => undefined,
                                },
                                {
                                    get: (t, prop: string) =>
                                        prop in t ? (t as Record<string, unknown>)[prop] : storedSource[prop],
                                    set: (_t, prop: string, val: unknown) => {
                                        storedSource[prop] = val;
                                        return true;
                                    },
                                }
                            );
                        }
                        return {
                            Fields: [],
                            NewRecord: () => undefined,
                            InnerLoad: async () => true,
                            Save: async () => true,
                        };
                    },
                } as unknown as IMetadataProvider;

                const makeChild = (idx: number, personName: string): WorkingRecord => {
                    const url = `https://x.test/${profile}/${childKind}/doc-${idx}`;
                    const c = new WorkingRecord(new WorkingRecordIdentity('Content Item', url));
                    c.SetExtension('Pipeline', 'contentSourceID', String(storedSource['ID']));
                    if (childKind === 'inlineText') {
                        c.Propose('Title', `Doc ${idx} for ${personName}`, 5, 'Discover.Entity');
                        c.Propose('Text', `Record belonging to ${personName} (alice${idx}@example.org)`, 6, 'Discover.Entity');
                    } else {
                        c.Propose('Title', `Memo for ${personName} (alice${idx}@example.org)`, 5, 'Discover.Drive');
                    }
                    return c;
                };

                @RegisterClass(BasePipelineStage, `ScrubTestF1Discover_${profile}_${childKind}`)
                class F1DiscoverStage extends BasePipelineStage {
                    public readonly Name = `ScrubTestF1Discover_${profile}_${childKind}`;
                    public readonly Entity = 'Content Source' as const;
                    public readonly StatusField: string | null = null;
                    public async Run(record: WorkingRecord): Promise<StageOutcome> {
                        record.AddChild(makeChild(1, 'Alice Smith'));
                        record.AddChild(makeChild(2, 'Jane Doe')); // Failing child (misquoted by LLM)
                        record.AddChild(makeChild(3, 'Bob Jones'));
                        record.AddChild(makeChild(4, 'Carol White'));
                        record.SetExtension('Pipeline', 'completionColumns', {
                            ForceDiscovery: false,
                            LastDiscoveredAt: new Date(),
                        });
                        return Outcome.Complete('found 4');
                    }
                }
                void F1DiscoverStage;

                const proc = new PipelineProcessor(
                    {
                        Stages: [`ScrubTestF1Discover_${profile}_${childKind}`],
                        IsTest: false,
                        Configuration: {},
                    },
                    {
                        Hydrator: () =>
                            ({
                                Hydrate: async () =>
                                    new WorkingRecord(
                                        new WorkingRecordIdentity(
                                            'Content Source',
                                            'https://x.test/src',
                                            String(storedSource['ID'])
                                        )
                                    ),
                            }) as never,
                        Committer: (p, u) => {
                            const inner = new WorkingRecordCommitter(p, u);
                            return {
                                Commit: inner.Commit.bind(inner),
                                CommitChild: async (child: WorkingRecord) => {
                                    const url = child.Identity.EphemeralID;
                                    const id = `committed-${committedRows.size + 1}`;
                                    committedRows.set(url, {
                                        ID: id,
                                        URL: url,
                                        Title: child.Get('Title'),
                                        Text: child.Get('Text'),
                                    });
                                    return { RecordID: id, ColumnsWritten: ['Name'], Created: true };
                                },
                            } as unknown as WorkingRecordCommitter;
                        },
                    },
                    {
                        OpenRecord: async () => undefined,
                        ReportProgress: () => undefined,
                        RecordChildOutcome: async (_parent, childKey, result) => {
                            childOutcomes.push({
                                Key: childKey,
                                Status: result.Status,
                                ErrorMessage: result.ErrorMessage,
                            });
                        },
                    }
                );

                const res = await proc.ProcessRecord(
                    { RecordID: String(storedSource['ID']), EntityID: 'content-source-entity' },
                    { Provider: provider, ContextUser: TEST_USER }
                );

                // 3 clean siblings committed with scrubbed values; failing child excluded with ZERO raw PII written!
                expect(committedRows.size).toBe(3);
                expect(committedRows.has(`https://x.test/${profile}/${childKind}/doc-2`)).toBe(false);
                for (const [url, row] of committedRows.entries()) {
                    expect(url).not.toContain('doc-2');
                    expect(String(row['Title'] ?? '')).not.toMatch(/Jane Doe|Alice Smith|Bob Jones|Carol White|@example\.org/);
                    if (childKind === 'inlineText') {
                        expect(String(row['Text'] ?? '')).toContain('[REDACTED_PERSON]');
                        expect(String(row['Text'] ?? '')).toContain('[REDACTED_EMAIL_ADDRESS]');
                    } else {
                        expect(String(row['Title'] ?? '')).toContain('[REDACTED_PERSON]');
                        expect(String(row['Title'] ?? '')).toContain('[REDACTED_EMAIL_ADDRESS]');
                    }
                }
                const failedChildEvent = childOutcomes.find((o) => o.Key.endsWith('/doc-2'));
                expect(failedChildEvent?.Status).toBe('Failed');

                // Parent Content Source gets a normal Retry with RetryCount/RetryAfter backoff and keeps ForceDiscovery=true
                expect(res.Status).toBe('Failed');
                expect(res.FailureKind).toBe('Transient');
                const payload = res.ResultPayload as {
                    Outcome: string;
                    ChildrenCommitted: number;
                    ChildrenProduced: number;
                };
                expect(payload.Outcome).toBe('Retry');
                expect(payload.ChildrenProduced).toBe(4);
                expect(payload.ChildrenCommitted).toBe(3);
                expect(storedSource['RetryCount']).toBe(1);
                expect(storedSource['RetryAfter']).toBeInstanceOf(Date);
                expect((storedSource['RetryAfter'] as Date).getTime()).toBeGreaterThan(Date.now());
                expect(storedSource['ForceDiscovery']).toBe(true);
                expect(storedSource['LastDiscoveredAt']).toBeNull();
            }
        }
    });

    it('renews reused vaults once < half TTL remains AND keeps Sync -> Expiry -> Sync -> Extract idempotent twice with identical Text/Checksum and zero downstream status reset (Cycle 4 F-2)', async () => {
        const extraFields = ['Decorator', 'Description', 'AuthorNotes'];
        let putCount = 0;
        const origPut = durableBacking.Put.bind(durableBacking);
        const putSpy = vi.spyOn(durableBacking, 'Put').mockImplementation(async (env) => {
            putCount++;
            return origPut(env);
        });

        const baseNow = 1_760_000_000_000;
        let currentNow = baseNow;
        const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => currentNow);

        const storedItems = new Map<string, Record<string, unknown>>();
        const attributesByItem = new Map<string, Map<string, Record<string, unknown>>>();
        const getAttrMap = (itemID: string): Map<string, Record<string, unknown>> => {
            let map = attributesByItem.get(itemID);
            if (!map) {
                map = new Map();
                attributesByItem.set(itemID, map);
            }
            return map;
        };

        const allItemFields = [...ITEM_FIELDS, 'ContentSourceID', ...extraFields];
        const makeRowProxy = (backing: Record<string, unknown>) =>
            new Proxy(
                {
                    Fields: allItemFields.map((Name) => ({ Name })),
                    InnerLoad: async () => true,
                    Save: async () => {
                        if (!backing['ID']) {
                            backing['ID'] = 'item-f2-idempotent';
                        }
                        storedItems.set(String(backing['ID']), backing);
                        return true;
                    },
                    NewRecord: () => undefined,
                    LatestResult: { CompleteMessage: '' },
                },
                {
                    get: (t, prop: string) => (prop in t ? (t as Record<string, unknown>)[prop] : backing[prop]),
                    set: (_t, prop: string, val: unknown) => {
                        backing[prop] = val;
                        return true;
                    },
                }
            );

        const provider = {
            EntityByName: () => undefined,
            RunView: async (params: { EntityName: string; ExtraFilter?: string; ResultType?: string }) => {
                if (params.EntityName === 'MJ: Content Sources') {
                    return {
                        Success: true,
                        Results: [{ ID: 'src-f2-ttl', ContentTypeID: 'ct-f2-ttl', RedactionModeID: MODE_ROWS[2].ID }],
                    };
                }
                if (params.EntityName === 'MJ: Content Types') {
                    return { Success: true, Results: [{ ID: 'ct-f2-ttl', RedactionModeID: null }] };
                }
                if (params.EntityName === 'MJ: Record Processes') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: CONTENT_PIPELINE_EXTRACT_PROCESS_ID,
                                Status: 'Active',
                                Configuration: JSON.stringify({
                                    Stages: ['Extract', 'ScrubPII'],
                                    Options: { PIIVaultTTLMinutes: 60 },
                                }),
                                RedactionModeID: null,
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Content Items') {
                    const rows = Array.from(storedItems.values());
                    const idMatch = params.ExtraFilter?.match(/\bID\s*=\s*'([^']+)'/i);
                    const urlMatch = params.ExtraFilter?.match(/\bURL\s*=\s*'([^']+)'/i);
                    const parentMatch = params.ExtraFilter?.match(/\bParentID\s*=\s*'([^']+)'/i);
                    const matched = rows.filter((r) => {
                        if (idMatch && r['ID'] !== idMatch[1]) return false;
                        if (urlMatch && r['URL'] !== urlMatch[1]) return false;
                        if (parentMatch && r['ParentID'] !== parentMatch[1]) return false;
                        return true;
                    });
                    return { Success: true, Results: matched };
                }
                if (params.EntityName === 'MJ: Content Item Attributes') {
                    const idMatch = params.ExtraFilter?.match(/ContentItemID\s*=\s*'([^']+)'/i);
                    const itemID = idMatch?.[1] ?? 'item-f2-idempotent';
                    const attrMap = getAttrMap(itemID);
                    if (params.ResultType === 'simple') {
                        return {
                            Success: true,
                            Results: Array.from(attrMap.values()).map((a) => ({ Name: a['Name'], Value: a['Value'] })),
                        };
                    }
                    return {
                        Success: true,
                        Results: Array.from(attrMap.values()).map((a) => ({
                            ...a,
                            get Name() { return a['Name']; },
                            set Name(v: unknown) { a['Name'] = v; },
                            get Value() { return a['Value']; },
                            set Value(v: unknown) { a['Value'] = v; },
                            Save: async () => true,
                            Delete: async () => {
                                attrMap.delete(String(a['Name']));
                                return true;
                            },
                            LatestResult: { CompleteMessage: '' },
                        })),
                    };
                }
                return { Success: true, Results: [] };
            },
            GetEntityObject: async (entityName: string) => {
                if (entityName === 'MJ: Content Item Attributes') {
                    const draft: Record<string, unknown> = {};
                    return new Proxy(
                        {
                            NewRecord: () => undefined,
                            Save: async () => {
                                const cid = String(draft['ContentItemID'] ?? '');
                                getAttrMap(cid).set(String(draft['Name']), { ...draft });
                                return true;
                            },
                            LatestResult: { CompleteMessage: '' },
                        },
                        {
                            get: (t, prop: string) => (prop in t ? (t as Record<string, unknown>)[prop] : draft[prop]),
                            set: (_t, prop: string, val: unknown) => {
                                draft[prop] = val;
                                return true;
                            },
                        }
                    );
                }
                if (entityName === 'MJ: Content Items') {
                    const existing = storedItems.get('item-f2-idempotent');
                    const backing: Record<string, unknown> = existing ?? {
                        ID: 'item-f2-idempotent',
                        URL: 'https://x.test/f2-unchanged.pdf',
                        Name: null,
                        Decorator: null,
                        Description: null,
                        AuthorNotes: null,
                        Text: null,
                        Checksum: null,
                        FieldConfidence: null,
                        ContentSourceID: 'src-f2-ttl',
                        ContentTypeID: 'ct-f2-ttl',
                        ContentSourceTypeID: 'cst-f2-ttl',
                        ContentFileTypeID: 'cft-f2-ttl',
                        ExtractionStatus: 'Pending',
                        TaggingStatus: 'Pending',
                        SegmentationStatus: 'Pending',
                        EmbeddingStatus: 'Pending',
                        DeleteStatus: null,
                        RetryCount: 0,
                        RetryAfter: null,
                    };
                    return makeRowProxy(backing);
                }
                return {
                    Fields: ['ID'],
                    InnerLoad: async () => true,
                    Save: async () => true,
                    NewRecord: () => undefined,
                };
            },
        } as unknown as IMetadataProvider;

        const khConfigSpy = vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
        const khSourceSpy = vi
            .spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentSourceByID')
            .mockReturnValue({
                ID: 'src-f2-ttl',
                ContentTypeID: 'ct-f2-ttl',
                ContentSourceTypeID: 'cst-f2-ttl',
                ContentFileTypeID: 'cft-f2-ttl',
            } as unknown as MJContentSourceEntity);

        const rawTitle = 'Account report for alice@example.org';
        const rawDecorator = 'Owner alice@example.org';
        const rawDescription = 'Summary for alice@example.org';
        const rawNotes = 'Billing note alice@example.org';
        const rawBody = 'Body mentioning alice@example.org and bob@example.org';

        @RegisterClass(BasePipelineStage, 'ScrubTestF2SyncDiscover')
        class F2SyncDiscoverStage extends BasePipelineStage {
            public readonly Name = 'ScrubTestF2SyncDiscover';
            public readonly Entity = 'Content Source' as const;
            public readonly StatusField: string | null = null;
            public async Run(record: WorkingRecord): Promise<StageOutcome> {
                const child = new WorkingRecord(
                    new WorkingRecordIdentity('Content Item', 'https://x.test/f2-unchanged.pdf')
                );
                child.SetExtension('Pipeline', 'contentSourceID', 'src-f2-ttl');
                child.SetExtension('Pipeline', 'syncWalk', true);
                child.Propose('Title', rawTitle, 5, 'Discover.Drive');
                child.Propose('Decorator', rawDecorator, 5, 'Discover.Drive');
                child.SetExtension('Pipeline', 'customColumns', {
                    Description: rawDescription,
                    AuthorNotes: rawNotes,
                });
                record.AddChild(child);
                return Outcome.Complete('synced 1 item');
            }
        }
        void F2SyncDiscoverStage;

        const runSync = async () => {
            const proc = new PipelineProcessor(
                { Stages: ['ScrubTestF2SyncDiscover'], IsTest: false, Configuration: { Mode: 'Sync' } },
                {
                    Hydrator: () =>
                        ({
                            Hydrate: async () =>
                                new WorkingRecord(new WorkingRecordIdentity('Content Source', 'https://x.test/src', 'src-f2-ttl')),
                        }) as never,
                    Committer: (p, u) => new WorkingRecordCommitter(p, u),
                }
            );
            const res = await proc.ProcessRecord(
                { RecordID: 'src-f2-ttl', EntityID: 'content-source-entity' },
                { Provider: provider, ContextUser: TEST_USER }
            );
            expect(res.Status).toBe('Succeeded');
        };

        const runExtract = async () => {
            customExtractBehaviour = async (record) => {
                record.Propose('Text', rawBody, 7, 'Extract');
                record.SetExtension('Pipeline', 'checksum', createHash('sha256').update(rawBody, 'utf8').digest('hex'));
                return Outcome.Complete();
            };
            const proc = new PipelineProcessor(
                {
                    Stages: ['ScrubTestConfigurableExtract', SCRUB_PII_STAGE],
                    IsTest: false,
                    Configuration: { PIIVaultTTLMinutes: 60 },
                },
                {
                    Hydrator: () =>
                        ({
                            Hydrate: async () => {
                                const row = storedItems.get('item-f2-idempotent')!;
                                const rec = new WorkingRecord(
                                    new WorkingRecordIdentity('Content Item', String(row['URL']), String(row['ID']))
                                );
                                if (typeof row['Name'] === 'string') rec.Restore('Title', row['Name'], 5, 'Discover.Drive');
                                if (typeof row['Decorator'] === 'string') rec.Restore('Decorator', row['Decorator'], 5, 'Discover.Drive');
                                if (typeof row['Text'] === 'string') rec.Restore('Text', row['Text'], 7, 'Extract');
                                if (typeof row['Description'] === 'string') rec.SetExtension('Pipeline', 'description', row['Description']);
                                rec.SetExtension('Pipeline', 'contentSourceID', 'src-f2-ttl');
                                return rec;
                            },
                        }) as never,
                    Committer: (p, u) => new WorkingRecordCommitter(p, u),
                }
            );
            const res = await proc.ProcessRecord(
                { RecordID: 'item-f2-idempotent', EntityID: 'content-source-entity' },
                { Provider: provider, ContextUser: TEST_USER }
            );
            expect(res.Status).toBe('Succeeded');
        };

        try {
            // --- Initial Sync #1 + Extract #1 at t = 0 ---
            await runSync();
            await runExtract();

            const item = storedItems.get('item-f2-idempotent')!;
            expect(item['ExtractionStatus'], 'after Extract #1').toBe('Complete');
            // Simulate downstream stages finishing
            item['TaggingStatus'] = 'Complete';
            item['SegmentationStatus'] = 'Complete';
            item['EmbeddingStatus'] = 'Complete';

            const initialText = String(item['Text']);
            const initialChecksum = String(item['Checksum']);
            const initialName = String(item['Name']);
            const initialDecorator = String(item['Decorator']);
            const initialDescription = String(item['Description']);
            const initialNotes = String(item['AuthorNotes']);
            const v1Id = String(getAttrMap('item-f2-idempotent').get(SCRUB_PII_VAULT_ID_ATTRIBUTE)?.['Value'] ?? '');

            expect(initialName).toBe('Account report for [[PII:EMAIL_ADDRESS_1]]');
            expect(initialText).toBe('Body mentioning [[PII:EMAIL_ADDRESS_1]] and [[PII:EMAIL_ADDRESS_2]]');
            expect(v1Id).toBeTruthy();
            const v1InitialExpiresAt = durableBacking.Map.get(v1Id)!.ExpiresAt!;

            // --- Part (a): Throttled renewal on unchanged Sync ---
            // At t + 10m (50m left >= 30m half-TTL): ZERO vault writes!
            currentNow = baseNow + 10 * 60_000;
            putCount = 0;
            await runSync();
            expect(item['ExtractionStatus'], 'after Sync #2 at t+10m').toBe('Complete');
            expect(putCount).toBe(0);
            expect(durableBacking.Map.get(v1Id)!.ExpiresAt).toBe(v1InitialExpiresAt);

            // At t + 40m (20m left < 30m half-TTL): renews v1 IN PLACE!
            currentNow = baseNow + 40 * 60_000;
            putCount = 0;
            await runSync();
            expect(item['ExtractionStatus'], 'after Sync #3 at t+40m').toBe('Complete');
            expect(putCount).toBe(1);
            expect(durableBacking.Map.size).toBe(1);
            const v1RenewedExpiresAt = durableBacking.Map.get(v1Id)!.ExpiresAt!;
            expect(v1RenewedExpiresAt).toBe(currentNow + 60 * 60_000);

            // At t + 70m (past original 60m TTL, inside renewed 100m window): v1 still alive, ExtractionStatus stays Complete!
            currentNow = baseNow + 70 * 60_000;
            await runSync();
            expect(item['ExtractionStatus'], 'after Sync #4 at t+70m').toBe('Complete');
            expect(getAttrMap('item-f2-idempotent').get(SCRUB_PII_VAULT_ID_ATTRIBUTE)?.['Value']).toBe(v1Id);

            // --- Part (b): Expiry -> Sync -> Extract TWICE on unchanged content ---
            for (const cycle of [1, 2]) {
                const prevVaultId = String(
                    getAttrMap('item-f2-idempotent').get(SCRUB_PII_VAULT_ID_ATTRIBUTE)?.['Value'] ?? ''
                );
                // Advance past the current vault's TTL so it genuinely expires
                const prevEnv = durableBacking.Map.get(prevVaultId)!;
                currentNow = (prevEnv.ExpiresAt ?? currentNow) + 5_000;

                // Sync detects expiry, mints fresh unified vault from raw metadata, sets ExtractionStatus='Pending'
                await runSync();
                expect(item['ExtractionStatus']).toBe('Pending');
                expect(item['TaggingStatus']).toBe('Complete');
                expect(item['SegmentationStatus']).toBe('Complete');
                expect(item['EmbeddingStatus']).toBe('Complete');
                expect(item['Name']).toBe(initialName);
                expect(item['Decorator']).toBe(initialDecorator);
                expect(item['Description']).toBe(initialDescription);
                expect(item['AuthorNotes']).toBe(initialNotes);

                const rebuiltVaultId = String(
                    getAttrMap('item-f2-idempotent').get(SCRUB_PII_VAULT_ID_ATTRIBUTE)?.['Value'] ?? ''
                );
                expect(rebuiltVaultId).toBeTruthy();
                expect(rebuiltVaultId).not.toBe(prevVaultId);

                // Extract reuses the rebuilt vault -> identical Text & Checksum, ZERO downstream status resets!
                await runExtract();
                expect(item['ExtractionStatus']).toBe('Complete');
                expect(item['Text'], `cycle ${cycle} Text must remain identical`).toBe(initialText);
                expect(item['Checksum'], `cycle ${cycle} Checksum must remain identical`).toBe(initialChecksum);
                expect(item['Name'], `cycle ${cycle} Name must remain identical`).toBe(initialName);
                expect(item['TaggingStatus']).toBe('Complete');
                expect(item['SegmentationStatus']).toBe('Complete');
                expect(item['EmbeddingStatus']).toBe('Complete');

                // The single rebuilt vault cleanly rehydrates BOTH Title and Text!
                const rehydrated = await MJPIIProtectionEngine.Instance.RehydrateWithVaultID(
                    `${item['Name']} | ${item['Text']}`,
                    rebuiltVaultId,
                    TEST_USER
                );
                expect(rehydrated?.Text).toBe(`${rawTitle} | ${rawBody}`);
            }
        } finally {
            putSpy.mockRestore();
            nowSpy.mockRestore();
            khConfigSpy.mockRestore();
            khSourceSpy.mockRestore();
        }
    });

    it('reuses existing vault for unchanged inline-text Discover children without minting duplicate vault rows and defers brand-new vault saves until CommitChild succeeds (Cycle 4 F-3)', async () => {
        let putCount = 0;
        const origPut = durableBacking.Put.bind(durableBacking);
        const putSpy = vi.spyOn(durableBacking, 'Put').mockImplementation(async (env) => {
            putCount++;
            return origPut(env);
        });
        const baseNow = 1_765_000_000_000;
        let currentNow = baseNow;
        const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => currentNow);

        const storedItems = new Map<string, Record<string, unknown>>();
        const attributesByItem = new Map<string, Map<string, Record<string, unknown>>>();
        let attrSaveCount = 0;
        let itemSaveCount = 0;
        let failItemSave = false;

        const getAttrMap = (itemID: string): Map<string, Record<string, unknown>> => {
            let map = attributesByItem.get(itemID);
            if (!map) {
                map = new Map();
                attributesByItem.set(itemID, map);
            }
            return map;
        };

        const allItemFields = [...ITEM_FIELDS, 'ContentSourceID'];
        const makeRowProxy = (backing: Record<string, unknown>) =>
            new Proxy(
                {
                    Fields: allItemFields.map((Name) => ({ Name })),
                    InnerLoad: async () => true,
                    Save: async () => {
                        if (failItemSave) {
                            return false;
                        }
                        itemSaveCount++;
                        if (!backing['ID']) {
                            backing['ID'] = `inline-item-${storedItems.size + 1}`;
                        }
                        storedItems.set(String(backing['ID']), backing);
                        return true;
                    },
                    NewRecord: () => undefined,
                    LatestResult: { CompleteMessage: 'simulated item save failure' },
                },
                {
                    get: (t, prop: string) => (prop in t ? (t as Record<string, unknown>)[prop] : backing[prop]),
                    set: (_t, prop: string, val: unknown) => {
                        backing[prop] = val;
                        return true;
                    },
                }
            );

        const provider = {
            EntityByName: () => undefined,
            RunView: async (params: { EntityName: string; ExtraFilter?: string; ResultType?: string }) => {
                if (params.EntityName === 'MJ: Content Sources') {
                    return {
                        Success: true,
                        Results: [{ ID: 'src-f3-inline', ContentTypeID: 'ct-f3-inline', RedactionModeID: MODE_ROWS[2].ID }],
                    };
                }
                if (params.EntityName === 'MJ: Content Types') {
                    return { Success: true, Results: [{ ID: 'ct-f3-inline', RedactionModeID: null }] };
                }
                if (params.EntityName === 'MJ: Record Processes') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: CONTENT_PIPELINE_EXTRACT_PROCESS_ID,
                                Status: 'Active',
                                Configuration: JSON.stringify({
                                    Stages: ['Extract', 'ScrubPII'],
                                    Options: { PIIVaultTTLMinutes: 60 },
                                }),
                                RedactionModeID: null,
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Content Items') {
                    const urlMatch = params.ExtraFilter?.match(/URL\s*=\s*'([^']+)'/i);
                    const rows = Array.from(storedItems.values()).filter((r) => !urlMatch || r['URL'] === urlMatch[1]);
                    return { Success: true, Results: rows };
                }
                if (params.EntityName === 'MJ: Content Item Attributes') {
                    const idMatch = params.ExtraFilter?.match(/ContentItemID\s*=\s*'([^']+)'/i);
                    const itemID = idMatch?.[1] ?? '';
                    const attrMap = getAttrMap(itemID);
                    if (params.ResultType === 'simple') {
                        return {
                            Success: true,
                            Results: Array.from(attrMap.values()).map((a) => ({ Name: a['Name'], Value: a['Value'] })),
                        };
                    }
                    return {
                        Success: true,
                        Results: Array.from(attrMap.values()).map((a) => ({
                            ...a,
                            get Name() { return a['Name']; },
                            set Name(v: unknown) { a['Name'] = v; },
                            get Value() { return a['Value']; },
                            set Value(v: unknown) { a['Value'] = v; },
                            Save: async () => {
                                attrSaveCount++;
                                return true;
                            },
                            Delete: async () => {
                                attrMap.delete(String(a['Name']));
                                return true;
                            },
                            LatestResult: { CompleteMessage: '' },
                        })),
                    };
                }
                return { Success: true, Results: [] };
            },
            GetEntityObject: async (entityName: string) => {
                if (entityName === 'MJ: Content Item Attributes') {
                    const draft: Record<string, unknown> = {};
                    return new Proxy(
                        {
                            NewRecord: () => undefined,
                            Save: async () => {
                                attrSaveCount++;
                                const cid = String(draft['ContentItemID'] ?? '');
                                getAttrMap(cid).set(String(draft['Name']), { ...draft });
                                return true;
                            },
                            LatestResult: { CompleteMessage: '' },
                        },
                        {
                            get: (t, prop: string) => (prop in t ? (t as Record<string, unknown>)[prop] : draft[prop]),
                            set: (_t, prop: string, val: unknown) => {
                                draft[prop] = val;
                                return true;
                            },
                        }
                    );
                }
                if (entityName === 'MJ: Content Items') {
                    const existing = Array.from(storedItems.values())[0];
                    const backing: Record<string, unknown> = existing ?? {
                        ID: null,
                        URL: 'entity://contacts/42',
                        Name: null,
                        Text: null,
                        Checksum: null,
                        FieldConfidence: null,
                        ContentSourceID: 'src-f3-inline',
                        ContentTypeID: 'ct-f3-inline',
                        ContentSourceTypeID: 'cst-f3-inline',
                        ContentFileTypeID: 'cft-f3-inline',
                        ExtractionStatus: 'Pending',
                        TaggingStatus: 'Pending',
                        SegmentationStatus: 'Pending',
                        EmbeddingStatus: 'Pending',
                        DeleteStatus: null,
                        RetryCount: 0,
                        RetryAfter: null,
                    };
                    return makeRowProxy(backing);
                }
                return {
                    Fields: ['ID'],
                    InnerLoad: async () => true,
                    Save: async () => true,
                    NewRecord: () => undefined,
                };
            },
        } as unknown as IMetadataProvider;

        const khConfigSpy = vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
        const khSourceSpy = vi
            .spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentSourceByID')
            .mockReturnValue({
                ID: 'src-f3-inline',
                ContentTypeID: 'ct-f3-inline',
                ContentSourceTypeID: 'cst-f3-inline',
                ContentFileTypeID: 'cft-f3-inline',
            } as unknown as MJContentSourceEntity);

        let inlineURL = 'entity://contacts/42';
        @RegisterClass(BasePipelineStage, 'ScrubTestF3InlineDiscover')
        class F3InlineDiscoverStage extends BasePipelineStage {
            public readonly Name = 'ScrubTestF3InlineDiscover';
            public readonly Entity = 'Content Source' as const;
            public readonly StatusField: string | null = null;
            public async Run(record: WorkingRecord): Promise<StageOutcome> {
                const rawText = 'Contact alice@example.org, SSN 536-22-8726';
                const child = new WorkingRecord(new WorkingRecordIdentity('Content Item', inlineURL));
                child.SetExtension('Pipeline', 'contentSourceID', 'src-f3-inline');
                child.SetExtension('Pipeline', 'syncWalk', true);
                child.Propose('Title', 'Alice (alice@example.org)', 5, 'Discover.Entity');
                child.Propose('Text', rawText, 6, 'Discover.Entity');
                child.SetExtension('Pipeline', 'checksum', createHash('sha256').update(rawText, 'utf8').digest('hex'));
                record.AddChild(child);
                return Outcome.Complete('found 1 inline child');
            }
        }
        void F3InlineDiscoverStage;

        const runInlineSync = async () => {
            const proc = new PipelineProcessor(
                { Stages: ['ScrubTestF3InlineDiscover'], IsTest: false, Configuration: { Mode: 'Sync' } },
                {
                    Hydrator: () =>
                        ({
                            Hydrate: async () =>
                                new WorkingRecord(
                                    new WorkingRecordIdentity('Content Source', 'https://x.test/src', 'src-f3-inline')
                                ),
                        }) as never,
                    Committer: (p, u) => new WorkingRecordCommitter(p, u),
                }
            );
            return proc.ProcessRecord(
                { RecordID: 'src-f3-inline', EntityID: 'content-source-entity' },
                { Provider: provider, ContextUser: TEST_USER }
            );
        };

        try {
            // 0. Failed CommitChild on brand-new inline-text child MUST NOT orphan any vault row!
            failItemSave = true;
            const failedRes = await runInlineSync();
            expect(failedRes.Status).toBe('Failed');
            expect(durableBacking.Map.size).toBe(0);
            expect(putCount).toBe(0);

            // 1. First successful Discover/Sync creates 1 Content Item and 1 vault row
            failItemSave = false;
            const firstRes = await runInlineSync();
            expect(firstRes.Status).toBe('Succeeded');
            expect(durableBacking.Map.size).toBe(1);
            expect(putCount).toBe(1);
            const itemID = Array.from(storedItems.keys())[0]!;
            const originalVaultID = String(getAttrMap(itemID).get(SCRUB_PII_VAULT_ID_ATTRIBUTE)?.['Value'] ?? '');
            expect(originalVaultID).toBeTruthy();
            expect(getAttrMap(itemID).get(SCRUB_PII_FINDINGS_COUNT_ATTRIBUTE)?.['Value']).toBe('3');

            // 2. Three consecutive unchanged hourly syncs (< half TTL elapsed):
            //    ZERO new vaults, ZERO vault saves, ZERO Content Item saves, ZERO attribute saves!
            putCount = 0;
            itemSaveCount = 0;
            attrSaveCount = 0;
            for (const offsetMin of [10, 20, 25]) {
                currentNow = baseNow + offsetMin * 60_000;
                const res = await runInlineSync();
                expect(res.Status).toBe('Succeeded');
            }
            expect(durableBacking.Map.size).toBe(1);
            expect(putCount).toBe(0);
            expect(itemSaveCount).toBe(0);
            expect(attrSaveCount).toBe(0);
            expect(getAttrMap(itemID).get(SCRUB_PII_VAULT_ID_ATTRIBUTE)?.['Value']).toBe(originalVaultID);
            expect(getAttrMap(itemID).get(SCRUB_PII_FINDINGS_COUNT_ATTRIBUTE)?.['Value']).toBe('3');

            // 3. Past half TTL (+40m): renews existing vault IN PLACE (still 1 vault row, 1 in-place Put!)
            currentNow = baseNow + 40 * 60_000;
            putCount = 0;
            const renewRes = await runInlineSync();
            expect(renewRes.Status).toBe('Succeeded');
            expect(durableBacking.Map.size).toBe(1);
            expect(putCount).toBe(1);
            expect(durableBacking.Map.get(originalVaultID)?.ExpiresAt).toBe(currentNow + 60 * 60_000);

            // Rehydration still works cleanly with the single reused vault
            const item = storedItems.get(itemID)!;
            const rehydrated = await MJPIIProtectionEngine.Instance.RehydrateWithVaultID(
                `${item['Name']} | ${item['Text']}`,
                originalVaultID,
                TEST_USER
            );
            expect(rehydrated?.Text).toBe('Alice (alice@example.org) | Contact alice@example.org, SSN 536-22-8726');
        } finally {
            putSpy.mockRestore();
            nowSpy.mockRestore();
            khConfigSpy.mockRestore();
            khSourceSpy.mockRestore();
        }
    });

    it('enforces optimistic-concurrency ExpectedVersion on reused vault saves so concurrent pipeline writers throw TransientStageError instead of dropping tokens (Cycle 4 Med F-1)', async () => {
        const attrs = new Map<
            string,
            Partial<{
                Action: 'Pseudonymize';
                FindingsCount: number;
                EntityTypes: string[];
                RedactionModeID: string | null;
                Quarantined: boolean;
                VaultID: string | null;
            }>
        >();
        const makeStage = () => {
            const s = new ScrubPIIStage();
            s.AttributeLoader = async (id) => (attrs.get(id) as never) ?? null;
            s.AttributePersister = async (id, meta) => {
                attrs.set(id, {
                    Action: 'Pseudonymize',
                    FindingsCount: meta.FindingsCount,
                    EntityTypes: [...meta.EntityTypes],
                    RedactionModeID: meta.RedactionModeID,
                    Quarantined: meta.Quarantined,
                    VaultID: meta.VaultID,
                });
            };
            return s;
        };

        // 1. Seed initial vault (Version 1) with alice@example.org -> [[PII:EMAIL_ADDRESS_1]]
        const stageSeed = makeStage();
        const recSeed = makeRecord('item-occ', 'Account', 'Primary alice@example.org');
        const outSeed = await stageSeed.Run(recSeed, makeContext({ PIIAction: 'Pseudonymize' }, false));
        expect(outSeed.Status).toBe('Complete');
        const vaultID = attrs.get('item-occ')?.VaultID!;
        expect(vaultID).toBeTruthy();
        expect(durableBacking.Map.get(vaultID)?.Version).toBe(1);

        // 2. Interleave two writers: intercept writerA's first Put so writerB loads Version 1,
        //    adds bob@example.org (Version 2), and saves BEFORE writerA saves carol@example.org!
        const origPut = durableBacking.Put.bind(durableBacking);
        let interleavedOnce = false;
        const putSpy = vi.spyOn(durableBacking, 'Put').mockImplementation(async (env, cu, prov, opts) => {
            if (!interleavedOnce && env.VaultID === vaultID) {
                interleavedOnce = true;
                const stageB = makeStage();
                const recB = makeRecord('item-occ', 'Account', 'Primary [[PII:EMAIL_ADDRESS_1]] and bob@example.org');
                const outB = await stageB.Run(recB, makeContext({ PIIAction: 'Pseudonymize' }, false));
                expect(outB.Status).toBe('Complete');
                expect(recB.Get('Text')).toBe('Primary [[PII:EMAIL_ADDRESS_1]] and [[PII:EMAIL_ADDRESS_2]]');
            }
            return origPut(env, cu, prov, opts);
        });

        try {
            const stageA = makeStage();
            const recA = makeRecord('item-occ', 'Account', 'Primary [[PII:EMAIL_ADDRESS_1]] and carol@example.org');
            await expect(
                stageA.Run(recA, makeContext({ PIIAction: 'Pseudonymize' }, false))
            ).rejects.toBeInstanceOf(TransientStageError);
        } finally {
            putSpy.mockRestore();
        }

        // Writer B's token (bob@example.org -> EMAIL_ADDRESS_2) MUST remain intact in Version 2!
        expect(durableBacking.Map.get(vaultID)?.Version).toBe(2);
        const afterConflict = await MJPIIProtectionEngine.Instance.RehydrateWithVaultID(
            '[[PII:EMAIL_ADDRESS_1]] | [[PII:EMAIL_ADDRESS_2]]',
            vaultID,
            TEST_USER
        );
        expect(afterConflict?.Text).toBe('alice@example.org | bob@example.org');

        // 3. Retrying Writer A now loads Version 2, appends carol@example.org as EMAIL_ADDRESS_3 (Version 3),
        //    and ALL three tokens rehydrate cleanly!
        const stageRetry = makeStage();
        const recRetry = makeRecord('item-occ', 'Account', 'Primary [[PII:EMAIL_ADDRESS_1]] and carol@example.org');
        const outRetry = await stageRetry.Run(recRetry, makeContext({ PIIAction: 'Pseudonymize' }, false));
        expect(outRetry.Status).toBe('Complete');
        expect(recRetry.Get('Text')).toBe('Primary [[PII:EMAIL_ADDRESS_1]] and [[PII:EMAIL_ADDRESS_3]]');
        expect(durableBacking.Map.get(vaultID)?.Version).toBe(3);

        const restoredAll = await MJPIIProtectionEngine.Instance.RehydrateWithVaultID(
            '[[PII:EMAIL_ADDRESS_1]] | [[PII:EMAIL_ADDRESS_2]] | [[PII:EMAIL_ADDRESS_3]]',
            vaultID,
            TEST_USER
        );
        expect(restoredAll?.Text).toBe('alice@example.org | bob@example.org | carol@example.org');
    });

    it('keeps a title-only quarantined item Skipped across non-Sync Discover and changed-Date Sync until source title is clean (Cycle 4 Med F-2)', async () => {
        let discoverTitle = 'jane.doe@acme.com statement.pdf';
        let discoverDate: Date | null = null;
        let discoverSyncWalk = false;

        @RegisterClass(BasePipelineStage, 'ScrubTestTitleQuarantineDiscover')
        class ScrubTestTitleQuarantineDiscoverStage extends BasePipelineStage {
            public readonly Name = 'ScrubTestTitleQuarantineDiscover';
            public readonly Entity = 'Content Source' as const;
            public readonly StatusField = null;
            public async Run(source: WorkingRecord): Promise<StageOutcome> {
                const c = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/title-q.pdf'));
                c.Propose('Title', discoverTitle, 4, 'Discover.FileSystem');
                if (discoverDate) {
                    c.Propose('Date', discoverDate, 4, 'Discover.FileSystem');
                }
                if (discoverSyncWalk) {
                    c.SetExtension('Pipeline', 'syncWalk', true);
                }
                source.AddChild(c);
                return Outcome.Complete();
            }
        }
        void ScrubTestTitleQuarantineDiscoverStage;

        @RegisterClass(BasePipelineStage, 'ScrubTestCleanBodyExtract')
        class ScrubTestCleanBodyExtractStage extends BasePipelineStage {
            public readonly Name = 'ScrubTestCleanBodyExtract';
            public readonly Entity = 'Content Item' as const;
            public readonly StatusField = 'ExtractionStatus';
            public async Run(record: WorkingRecord): Promise<StageOutcome> {
                record.Propose('Text', 'Completely clean quarterly financial summary with zero PII.', 6, 'Extract');
                return Outcome.Complete();
            }
        }
        void ScrubTestCleanBodyExtractStage;

        const storedItem: Record<string, unknown> = {
            ID: 'item-title-q-1',
            URL: 'https://x.test/title-q.pdf',
            Name: null,
            Text: null,
            Description: null,
            Decorator: null,
            Date: new Date('2026-10-01T00:00:00Z'),
            Checksum: null,
            ContentSourceID: 'src-title-q',
            FieldConfidence: JSON.stringify({}),
            ExtractionStatus: 'Pending',
            TaggingStatus: 'Pending',
            SegmentationStatus: 'Pending',
            EmbeddingStatus: 'Pending',
        };
        const attrs = new Map<string, Record<string, unknown>>();
        let itemExistsInDB = false;

        const ITEM_FIELDS_Q = [
            'ID',
            'URL',
            'Name',
            'Text',
            'Decorator',
            'Description',
            'Date',
            'Checksum',
            'ParentID',
            'ContentSourceID',
            'ContentTypeID',
            'ContentFileTypeID',
            'ContentSourceTypeID',
            'FieldConfidence',
            'ExtractionStatus',
            'TaggingStatus',
            'SegmentationStatus',
            'EmbeddingStatus',
            'DeleteStatus',
        ];
        const wrapRow = (backing: Record<string, unknown>, fields: string[], onSave?: () => void) =>
            new Proxy(
                {
                    Fields: fields.map((Name) => ({ Name })),
                    InnerLoad: async () => true,
                    Load: async () => true,
                    NewRecord: () => undefined,
                    Save: async () => {
                        onSave?.();
                        return true;
                    },
                    Delete: async () => true,
                },
                {
                    get: (t, prop: string) => (prop in t ? (t as Record<string, unknown>)[prop] : backing[prop]),
                    set: (t, prop: string, val: unknown) => {
                        if (prop in t) {
                            (t as Record<string, unknown>)[prop] = val;
                        } else {
                            backing[prop] = val;
                        }
                        return true;
                    },
                }
            );

        const provider = {
            EntityByName: () => undefined,
            GetEntityObject: async (entityName: string) => {
                if (entityName === 'MJ: Content Item Attributes') {
                    const row: Record<string, unknown> = {};
                    return wrapRow(row, ['ID', 'ContentItemID', 'Name', 'Value'], () => {
                        attrs.set(String(row['Name']), { ...row });
                    });
                }
                return wrapRow(storedItem, ITEM_FIELDS_Q, () => {
                    itemExistsInDB = true;
                });
            },
            RunView: async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Record Processes') {
                    return { Success: true, Results: [] };
                }
                if (params.EntityName === 'MJ: Content Sources') {
                    return {
                        Success: true,
                        Results: [{ ID: 'src-title-q', ContentTypeID: 'ct-q', RedactionModeID: null }],
                    };
                }
                if (params.EntityName === 'MJ: Content Types') {
                    return { Success: true, Results: [{ ID: 'ct-q', RedactionModeID: null }] };
                }
                if (params.EntityName === 'MJ: Content Item Attributes') {
                    return {
                        Success: true,
                        Results: Array.from(attrs.values()).map((a) => wrapRow(a, ['ID', 'ContentItemID', 'Name', 'Value'])),
                    };
                }
                if (params.EntityName === 'MJ: Content Items') {
                    return { Success: true, Results: itemExistsInDB ? [{ ...storedItem }] : [] };
                }
                return { Success: true, Results: [] };
            },
        } as unknown as IMetadataProvider;

        const khConfigSpy = vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
        const khSourceSpy = vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentSourceByID').mockReturnValue({
            ID: 'src-title-q',
            ContentTypeID: 'ct-q',
            ContentFileTypeID: 'cft-pdf',
            ContentSourceTypeID: 'cst-fs',
        } as unknown as MJContentSourceEntity);

        const runDiscover = async () => {
            const proc = new PipelineProcessor(
                {
                    Stages: ['ScrubTestTitleQuarantineDiscover'],
                    IsTest: false,
                    Configuration: { PIIAction: 'Quarantine' },
                },
                {
                    Hydrator: () =>
                        ({
                            Hydrate: async () =>
                                new WorkingRecord(new WorkingRecordIdentity('Content Source', 'https://x.test/src-q', 'src-title-q')),
                        }) as never,
                    Committer: (p, u) => new WorkingRecordCommitter(p, u),
                }
            );
            const res = await proc.ProcessRecord(
                { RecordID: 'src-title-q', EntityID: 'content-source-entity' },
                { Provider: provider, ContextUser: TEST_USER }
            );
            expect(res.Status).toBe('Succeeded');
        };

        try {
            // 1. Initial Discover with PII title -> quarantined immediately (ExtractionStatus='Skipped', Name=null)
            discoverTitle = 'jane.doe@acme.com statement.pdf';
            discoverDate = null;
            discoverSyncWalk = false;
            await runDiscover();
            expect(storedItem['ExtractionStatus']).toBe('Skipped');
            expect(storedItem['Name']).toBeNull();
            expect(attrs.get(SCRUB_PII_QUARANTINED_ATTRIBUTE)?.['Value']).toBe('true');

            // 2. Later non-Sync Discover (no Date proposal) while title STILL has PII -> MUST stay Skipped!
            discoverDate = null;
            discoverSyncWalk = false;
            await runDiscover();
            expect(storedItem['ExtractionStatus']).toBe('Skipped');
            expect(storedItem['TaggingStatus']).toBe('Skipped');
            expect(storedItem['Name']).toBeNull();
            expect(attrs.get(SCRUB_PII_QUARANTINED_ATTRIBUTE)?.['Value']).toBe('true');

            // 3. Sync walk with changed Date while title STILL has PII -> MUST stay Skipped!
            discoverDate = new Date('2026-10-05T00:00:00Z');
            discoverSyncWalk = true;
            await runDiscover();
            expect(storedItem['ExtractionStatus']).toBe('Skipped');
            expect(storedItem['Name']).toBeNull();
            expect(attrs.get(SCRUB_PII_QUARANTINED_ATTRIBUTE)?.['Value']).toBe('true');

            // 4. Once source title is cleaned -> Discover advances ExtractionStatus to Pending, then Extract -> ScrubPII releases cleanly!
            discoverTitle = 'Q4 clean statement.pdf';
            discoverDate = new Date('2026-10-06T00:00:00Z');
            discoverSyncWalk = true;
            await runDiscover();
            expect(storedItem['ExtractionStatus']).toBe('Pending');

            const extractProc = new PipelineProcessor(
                {
                    Stages: ['ScrubTestCleanBodyExtract', SCRUB_PII_STAGE],
                    IsTest: false,
                    Configuration: { PIIAction: 'Quarantine' },
                },
                {
                    Hydrator: (p, u) => new WorkingRecordHydrator(p, u),
                    Committer: (p, u) => new WorkingRecordCommitter(p, u),
                }
            );
            const extractRes = await extractProc.ProcessRecord(
                { RecordID: 'item-title-q-1', EntityID: 'content-item-entity' },
                { Provider: provider, ContextUser: TEST_USER }
            );
            expect(extractRes.Status).toBe('Succeeded');
            expect(storedItem['ExtractionStatus']).toBe('Complete');
            expect(storedItem['TaggingStatus']).toBe('Pending');
            expect(storedItem['SegmentationStatus']).toBe('Pending');
            expect(storedItem['EmbeddingStatus']).toBe('Pending');
            expect(attrs.get(SCRUB_PII_QUARANTINED_ATTRIBUTE)?.['Value']).toBe('false');
        } finally {
            khConfigSpy.mockRestore();
            khSourceSpy.mockRestore();
        }
    });

    it('marks textless image and audio items as MediaNotScanned, logs warnings, and quarantines under Quarantine or fail-closed profiles unless PIIAllowUnscannedMedia=true (Cycle 2 F-2)', async () => {
        const makeMediaContext = (
            config: Record<string, unknown>,
            warnings: string[]
        ): StageContext => ({
            ...makeContext(config, false),
            Log: {
                Info: () => undefined,
                Warning: (msg: string) => warnings.push(msg),
                Error: () => undefined,
            },
        });

        const makeTextlessImage = (id: string, title?: string): WorkingRecord => {
            const rec = new WorkingRecord(new WorkingRecordIdentity('Content Item', `https://x.test/${id}.png`, id));
            rec.Restore('Modality', 'image', 7, 'Extract.Signature');
            rec.SetExtension('Pipeline', 'contentSourceID', 'src-media');
            rec.SetExtension('Pipeline', 'fileID', `file-${id}`);
            rec.SetExtension('Pipeline', 'mimeType', 'image/png');
            if (title) {
                rec.Restore('Title', title, 4, 'Upload');
            }
            return rec;
        };

        const makeTextlessAudio = (id: string, title?: string): WorkingRecord => {
            const rec = new WorkingRecord(new WorkingRecordIdentity('Content Item', `https://x.test/${id}.mp3`, id));
            rec.Restore('Modality', 'audio', 7, 'Extract.Signature');
            rec.SetExtension('Pipeline', 'contentSourceID', 'src-media');
            rec.SetExtension('Pipeline', 'fileID', `file-${id}`);
            rec.SetExtension('Pipeline', 'embedContent', [
                { type: 'audio_url', content: 'data:audio/mpeg;base64,SUQz', mimeType: 'audio/mpeg' },
            ]);
            if (title) {
                rec.Restore('Title', title, 4, 'Upload');
            }
            return rec;
        };

        // 1. Passport image under Quarantine -> quarantined/skipped (NEVER reported clean!)
        {
            const persisted: Array<{ ItemID: string; Meta: Record<string, unknown> }> = [];
            const warnings: string[] = [];
            const stage = new ScrubPIIStage();
            stage.AttributePersister = async (itemID, meta) => {
                persisted.push({ ItemID: itemID, Meta: meta as unknown as Record<string, unknown> });
            };
            const rec = makeTextlessImage('img-passport', 'passport.png');
            const out = await stage.Run(rec, makeMediaContext({ PIIAction: 'Quarantine' }, warnings));
            expect(out.Status).toBe('Skipped');
            expect(rec.GetExtension(SCRUB_PII_STAGE, 'quarantined')).toBe(true);
            expect(rec.GetExtension(SCRUB_PII_STAGE, 'mediaNotScanned')).toBe(true);
            expect(warnings.some((w) => w.includes('textless media'))).toBe(true);
            expect(persisted).toHaveLength(1);
            expect(persisted[0].Meta).toMatchObject({
                Action: 'Quarantine',
                FindingsCount: 0,
                Quarantined: true,
                MediaNotScanned: true,
            });
            const cols = rec.GetExtension<Record<string, unknown>>('Pipeline', 'columns');
            expect(cols?.['TaggingStatus']).toBe('Skipped');
            expect(cols?.['SegmentationStatus']).toBe('Skipped');
            expect(cols?.['EmbeddingStatus']).toBe('Skipped');
        }

        // 2. Audio voicemail under Quarantine -> quarantined/skipped & inline embedContent cleared
        {
            const persisted: Array<Record<string, unknown>> = [];
            const warnings: string[] = [];
            const stage = new ScrubPIIStage();
            stage.AttributePersister = async (_itemID, meta) => {
                persisted.push(meta as unknown as Record<string, unknown>);
            };
            const rec = makeTextlessAudio('aud-voicemail', 'voicemail.mp3');
            const out = await stage.Run(rec, makeMediaContext({ PIIAction: 'Quarantine' }, warnings));
            expect(out.Status).toBe('Skipped');
            expect(rec.GetExtension(SCRUB_PII_STAGE, 'quarantined')).toBe(true);
            expect(rec.GetExtension(SCRUB_PII_STAGE, 'mediaNotScanned')).toBe(true);
            expect(rec.GetExtension('Pipeline', 'embedContent')).toBeUndefined();
            expect(warnings.some((w) => w.includes('modality=audio'))).toBe(true);
            expect(persisted[0]).toMatchObject({
                Action: 'Quarantine',
                Quarantined: true,
                MediaNotScanned: true,
            });
        }

        // 3. Fail-closed profiles (HIPAA_SafeHarbor & PCIDSS) under Redact/Pseudonymize quarantine textless image & audio even without Stage-2 model
        MJPIIProtectionEngine.Instance.ClearStage2Model();
        for (const [profile, makeRec] of [
            ['HIPAA_SafeHarbor', () => makeTextlessImage('img-hipaa', 'xray.png')],
            ['PCIDSS', () => makeTextlessAudio('aud-pci', 'card-call.mp3')],
        ] as const) {
            const persisted: Array<Record<string, unknown>> = [];
            const warnings: string[] = [];
            const stage = new ScrubPIIStage();
            stage.AttributePersister = async (_id, meta) => {
                persisted.push(meta as unknown as Record<string, unknown>);
            };
            const rec = makeRec();
            const out = await stage.Run(
                rec,
                makeMediaContext({ PIIAction: 'Redact', PIIProfile: profile }, warnings)
            );
            expect(out.Status).toBe('Skipped');
            expect(rec.GetExtension(SCRUB_PII_STAGE, 'quarantined')).toBe(true);
            expect(rec.GetExtension(SCRUB_PII_STAGE, 'mediaNotScanned')).toBe(true);
            expect(persisted[0]).toMatchObject({
                Action: 'Redact',
                Quarantined: true,
                MediaNotScanned: true,
            });
            expect(warnings.length).toBeGreaterThan(0);
        }

        // 4. Non-fail-closed Redact / TagOnly still persists MediaNotScanned=true, logs warning, and scrubs metadata PII
        {
            const persisted: Array<Record<string, unknown>> = [];
            const warnings: string[] = [];
            const stage = new ScrubPIIStage();
            stage.AttributePersister = async (_id, meta) => {
                persisted.push(meta as unknown as Record<string, unknown>);
            };
            const rec = makeTextlessImage('img-redact', 'alice@example.org scan.png');
            const out = await stage.Run(
                rec,
                makeMediaContext({ PIIAction: 'Redact', PIIProfile: 'StructuredPII' }, warnings)
            );
            expect(out.Status).toBe('Complete');
            expect(out.Message).toContain('media not scanned');
            expect(rec.Get('Title')).toBe('[REDACTED_EMAIL_ADDRESS] scan.png');
            expect(rec.GetExtension(SCRUB_PII_STAGE, 'mediaNotScanned')).toBe(true);
            expect(persisted[0]).toMatchObject({
                Action: 'Redact',
                FindingsCount: 1,
                Quarantined: false,
                MediaNotScanned: true,
            });
            expect(warnings.some((w) => w.includes(SCRUB_PII_MEDIA_NOT_SCANNED_ATTRIBUTE))).toBe(true);
        }

        // 5. Explicit opt-in PIIAllowUnscannedMedia=true allows textless image & audio through Quarantine/PCIDSS while still persisting MediaNotScanned=true
        {
            const persisted: Array<Record<string, unknown>> = [];
            const warnings: string[] = [];
            const stage = new ScrubPIIStage();
            stage.AttributePersister = async (_id, meta) => {
                persisted.push(meta as unknown as Record<string, unknown>);
            };
            const rec = makeTextlessAudio('aud-optin', 'clean-meeting.mp3');
            const out = await stage.Run(
                rec,
                makeMediaContext({ PIIAction: 'Quarantine', PIIAllowUnscannedMedia: true }, warnings)
            );
            expect(out.Status).toBe('Complete');
            expect(out.Message).toContain('PIIAllowUnscannedMedia');
            expect(rec.GetExtension(SCRUB_PII_STAGE, 'quarantined')).toBe(false);
            expect(rec.GetExtension(SCRUB_PII_STAGE, 'mediaNotScanned')).toBe(true);
            expect(persisted[0]).toMatchObject({
                Action: 'Quarantine',
                Quarantined: false,
                MediaNotScanned: true,
            });
            expect(warnings.length).toBeGreaterThan(0);
        }

        // 6. Contrast: uploaded document with FileID AND extracted body Text is scanned normally (MediaNotScanned=false)
        {
            const persisted: Array<Record<string, unknown>> = [];
            const warnings: string[] = [];
            const stage = new ScrubPIIStage();
            stage.AttributePersister = async (_id, meta) => {
                persisted.push(meta as unknown as Record<string, unknown>);
            };
            const rec = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'upload://file-doc-1', 'doc-1'));
            rec.Restore('Text', 'Completely clean quarterly summary.', 7, 'Extract');
            rec.SetExtension('Pipeline', 'fileID', 'file-doc-1');
            rec.SetExtension('Pipeline', 'contentSourceID', 'src-media');
            const out = await stage.Run(rec, makeMediaContext({ PIIAction: 'Quarantine' }, warnings));
            expect(out.Status).toBe('Complete');
            expect(rec.GetExtension(SCRUB_PII_STAGE, 'mediaNotScanned')).toBe(false);
            expect(persisted[0]).toMatchObject({
                Action: 'Quarantine',
                Quarantined: false,
                MediaNotScanned: false,
            });
            expect(warnings).toHaveLength(0);
        }

        // 7. End-to-end PipelineProcessor (['Extract', 'ScrubPII']) persists ScrubPII:MediaNotScanned='true'
        //    and Skipped downstream statuses so TagStage/EmbedStage never load the unscanned media bytes
        {
            const storedItem: Record<string, unknown> = {
                ID: 'item-media-e2e',
                URL: 'upload://file-passport-e2e',
                Name: 'passport.png',
                Text: null,
                Decorator: null,
                Description: null,
                Checksum: null,
                FileID: 'file-passport-e2e',
                Modality: null,
                ContentSourceID: 'src-media-e2e',
                FieldConfidence: null,
                ExtractionStatus: 'Pending',
                TaggingStatus: 'Pending',
                SegmentationStatus: 'Pending',
                EmbeddingStatus: 'Pending',
            };
            const env = makeInMemoryPipelineProvider({
                storedItem,
                extraItemFields: ['Decorator', 'Description', 'FileID', 'Modality'],
                sourceRow: { ID: 'src-media-e2e', ContentTypeID: 'ct-media-e2e', RedactionModeID: null },
                typeRow: { ID: 'ct-media-e2e', RedactionModeID: null },
            });

            customExtractBehaviour = async (record) => {
                record.Propose('Modality', 'image', 7, 'Extract.Signature');
                record.SetExtension('Pipeline', 'columns', { FileID: 'file-passport-e2e' });
                return Outcome.Complete('routed to multi-modal handling');
            };

            const processor = new PipelineProcessor(
                {
                    Stages: ['ScrubTestConfigurableExtract', SCRUB_PII_STAGE],
                    IsTest: false,
                    Configuration: { PIIAction: 'Quarantine' },
                },
                {
                    Hydrator: (p, u) => new WorkingRecordHydrator(p, u),
                    Committer: (p, u) => new WorkingRecordCommitter(p, u),
                }
            );
            const res = await processor.ProcessRecord(
                { RecordID: 'item-media-e2e', EntityID: 'content-item-entity' },
                { Provider: env.provider, ContextUser: TEST_USER }
            );
            expect(res.Status).toBe('Skipped');
            expect(storedItem['ExtractionStatus']).toBe('Skipped');
            expect(storedItem['TaggingStatus']).toBe('Skipped');
            expect(storedItem['SegmentationStatus']).toBe('Skipped');
            expect(storedItem['EmbeddingStatus']).toBe('Skipped');
            expect(env.attributes.get(SCRUB_PII_QUARANTINED_ATTRIBUTE)?.['Value']).toBe('true');
            expect(env.attributes.get(SCRUB_PII_MEDIA_NOT_SCANNED_ATTRIBUTE)?.['Value']).toBe('true');
            expect(env.attributes.get(SCRUB_PII_ACTION_ATTRIBUTE)?.['Value']).toBe('Quarantine');
        }
    });

    it('detects, scrubs, pseudonymizes, and quarantines column-context strings, numeric/bigint IDs, and nested objects/arrays in Pipeline.customColumns across Run(), Prepare(), ScrubDiscoveredMetadataChild(), and ScrubRootMetadata() (Cycle 3 F-1)', async () => {
        const makeCleanBodyRec = (id: string, customColumns: Record<string, unknown>, persisted = false): WorkingRecord => {
            const rec = new WorkingRecord(
                new WorkingRecordIdentity('Content Item', `https://x.test/cc-f1/${id}`, persisted ? id : undefined)
            );
            rec.SetExtension('Pipeline', 'contentSourceID', 'src-cc-f1');
            rec.Restore('Text', 'Completely clean quarterly report body.', 6, 'Extract');
            rec.Restore('Title', 'Quarterly Report', 5, 'Extract');
            rec.SetExtension('Pipeline', 'customColumns', customColumns);
            return rec;
        };

        const makeDiscoveredMetaChild = (id: string, customColumns: Record<string, unknown>): WorkingRecord => {
            const child = new WorkingRecord(new WorkingRecordIdentity('Content Item', `https://x.test/cc-f1-child/${id}`));
            child.SetExtension('Pipeline', 'contentSourceID', 'src-cc-f1');
            child.SetExtension('Pipeline', 'customColumns', customColumns);
            return child;
        };

        // 1. Redact via Prepare() + Run() (single DetectBatch across all 5 F-1 inputs + 7-digit padded numeric SSN + BigInt SSN + nested array/key)
        {
            const stage = new ScrubPIIStage();
            const customEngine = new PIIProtectionEngine();
            const detectBatchSpy = vi.spyOn(customEngine, 'DetectBatch');
            stage.EngineOverride = customEngine;

            const origMeta = { e: 'bob@acme.com', SSN: 123456789, 'jane@acme.com': 'note' };
            const rUndashedSsn = makeCleanBodyRec('red-ssn', { SSN: '123456789' });
            const rBarePhone = makeCleanBodyRec('red-phone', { MemberPhone: '4155552671' });
            const rTaxId = makeCleanBodyRec('red-tax', { TaxID: '12-3456789' });
            const rNumSsn = makeCleanBodyRec('red-num', { SSN: 123456789, PaddedSSN: 1234567, BigSSN: 123456789n, PageCount: 5 });
            const rNested = makeCleanBodyRec('red-nested', { Meta: origMeta, SSNs: ['123456789', 1234567] });

            const ctx = makeContext({ PIIAction: 'Redact' });
            const allRecs = [rUndashedSsn, rBarePhone, rTaxId, rNumSsn, rNested];
            await stage.Prepare(allRecs, ctx);
            expect(detectBatchSpy).toHaveBeenCalledTimes(1);

            for (const rec of allRecs) {
                const out = await stage.Run(rec, ctx);
                expect(out.Status).toBe('Complete');
                expect(rec.GetExtension<number>(SCRUB_PII_STAGE, 'findingsCount')).toBeGreaterThan(0);
            }
            // Prepare() stashed per-column results so Run() made ZERO additional DetectBatch calls
            expect(detectBatchSpy).toHaveBeenCalledTimes(1);

            expect(rUndashedSsn.GetExtension<Record<string, unknown>>('Pipeline', 'customColumns')).toEqual({
                SSN: '[REDACTED_US_SSN]',
            });
            expect(rBarePhone.GetExtension<Record<string, unknown>>('Pipeline', 'customColumns')).toEqual({
                MemberPhone: '[REDACTED_PHONE_NUMBER]',
            });
            expect(rTaxId.GetExtension<Record<string, unknown>>('Pipeline', 'customColumns')).toEqual({
                TaxID: '[REDACTED_US_EIN]',
            });
            // Numeric/bigint columns without string schema metadata are safely cleared to null; small safe PageCount stays 5
            expect(rNumSsn.GetExtension<Record<string, unknown>>('Pipeline', 'customColumns')).toEqual({
                SSN: null,
                PaddedSSN: null,
                BigSSN: null,
                PageCount: 5,
            });
            expect(rNumSsn.GetExtension<number>(SCRUB_PII_STAGE, 'findingsCount')).toBe(3);
            expect(rNested.GetExtension<Record<string, unknown>>('Pipeline', 'customColumns')).toEqual({
                Meta: {
                    e: '[REDACTED_EMAIL_ADDRESS]',
                    SSN: '[REDACTED_US_SSN]',
                    '[REDACTED_EMAIL_ADDRESS]': 'note',
                },
                SSNs: ['[REDACTED_US_SSN]', '[REDACTED_US_SSN]'],
            });
            // Original nested object must remain unmutated
            expect(origMeta.e).toBe('bob@acme.com');
        }

        // 2. Numeric column schema handling via EntityInfo: string column accepts redacted/pseudonymized string;
        //    nullable numeric column nulls; non-nullable numeric column fails closed with FatalStageError & strips raw value
        {
            const makeEntityProvider = (ssnType: string, allowsNull: boolean): IMetadataProvider =>
                ({
                    EntityByName: (name: string) =>
                        name === 'MJ: Content Items'
                            ? new EntityInfo({
                                  Name: 'MJ: Content Items',
                                  Fields: [
                                      { Name: 'SSN', Type: ssnType, AllowsNull: allowsNull },
                                  ],
                              })
                            : undefined,
                }) as unknown as IMetadataProvider;

            const stage = new ScrubPIIStage();

            // 2a. String SQL column receiving JS number -> accepts redacted string
            const recStrCol = makeCleanBodyRec('schema-str', { SSN: 123456789 });
            const strCtx: StageContext = {
                ...makeContext({ PIIAction: 'Redact' }),
                Provider: makeEntityProvider('nvarchar', true),
            };
            const outStr = await stage.Run(recStrCol, strCtx);
            expect(outStr.Status).toBe('Complete');
            expect(recStrCol.GetExtension<Record<string, unknown>>('Pipeline', 'customColumns')?.['SSN']).toBe('[REDACTED_US_SSN]');

            // 2b. Nullable numeric SQL column -> cleared to null
            const recNullNum = makeCleanBodyRec('schema-num-null', { SSN: 123456789 });
            const nullNumCtx: StageContext = {
                ...makeContext({ PIIAction: 'Redact' }),
                Provider: makeEntityProvider('bigint', true),
            };
            const outNullNum = await stage.Run(recNullNum, nullNumCtx);
            expect(outNullNum.Status).toBe('Complete');
            expect(recNullNum.GetExtension<Record<string, unknown>>('Pipeline', 'customColumns')?.['SSN']).toBeNull();

            // 2c. Non-nullable numeric SQL column -> fails closed with FatalStageError and strips raw value
            const recNotNullNum = makeCleanBodyRec('schema-num-notnull', { SSN: 123456789, PageCount: 4 });
            const notNullNumCtx: StageContext = {
                ...makeContext({ PIIAction: 'Redact' }),
                Provider: makeEntityProvider('int', false),
            };
            await expect(stage.Run(recNotNullNum, notNullNumCtx)).rejects.toBeInstanceOf(FatalStageError);
            const afterFailCustom = recNotNullNum.GetExtension<Record<string, unknown>>('Pipeline', 'customColumns');
            expect(afterFailCustom?.['SSN']).toBeUndefined();
            expect(afterFailCustom?.['PageCount']).toBe(4);
        }

        // 3. Pseudonymize via Run() with durable encrypted vault -> rehydration round-trip for undashed SSN, bare phone, TaxID, and nested Meta
        {
            const stage = new ScrubPIIStage();
            stage.PipelineVaultOwner = TEST_USER;
            stage.AttributeLoader = async () => null;
            stage.AttributePersister = async () => undefined;

            const recPseudo = makeCleanBodyRec(
                'pseudo-cc',
                {
                    SSN: '123456789',
                    MemberPhone: '4155552671',
                    TaxID: '12-3456789',
                    NumericSSN: 123456789,
                    Meta: { e: 'bob@acme.com', SSN: 123456789 },
                },
                true
            );
            const out = await stage.Run(recPseudo, makeContext({ PIIAction: 'Pseudonymize' }, false));
            expect(out.Status).toBe('Complete');
            expect(recPseudo.GetExtension<number>(SCRUB_PII_STAGE, 'findingsCount')).toBe(6);

            const vaultID = recPseudo.GetExtension<string>(SCRUB_PII_STAGE, 'vaultId');
            expect(vaultID).toBeTruthy();

            const scrubbed = recPseudo.GetExtension<Record<string, unknown>>('Pipeline', 'customColumns')!;
            expect(scrubbed['SSN']).toMatch(/^\[\[PII:US_SSN_\d+\]\]$/);
            expect(scrubbed['MemberPhone']).toMatch(/^\[\[PII:PHONE_NUMBER_\d+\]\]$/);
            expect(scrubbed['TaxID']).toMatch(/^\[\[PII:US_EIN_\d+\]\]$/);
            expect(scrubbed['NumericSSN']).toBeNull();
            const scrubbedMeta = scrubbed['Meta'] as Record<string, string>;
            expect(scrubbedMeta['e']).toMatch(/^\[\[PII:EMAIL_ADDRESS_\d+\]\]$/);
            // Nested Meta.SSN shares the same canonical SSN token as top-level SSN
            expect(scrubbedMeta['SSN']).toBe(scrubbed['SSN']);

            const restored = await MJPIIProtectionEngine.Instance.RehydrateWithVaultID(
                `${String(scrubbed['SSN'])}|${String(scrubbed['MemberPhone'])}|${String(scrubbed['TaxID'])}|${scrubbedMeta['e']}`,
                vaultID!,
                TEST_USER
            );
            expect(restored?.Text).toBe('123456789|4155552671|12-3456789|bob@acme.com');
        }

        // 4. Quarantine via Run() catches ALL 5 inputs + strips non-string values (numbers >= 1M, bigints, nested objects/arrays) while preserving PageCount & UUIDs
        {
            const stage = new ScrubPIIStage();
            const uuid = '550e8400-e29b-41d4-a716-446655440000';
            const cases: Array<{ Name: string; Columns: Record<string, unknown>; ExpectedClearedKey: string }> = [
                { Name: 'undashed SSN', Columns: { SSN: '123456789', PageCount: 5, CategoryID: uuid }, ExpectedClearedKey: 'SSN' },
                { Name: 'bare phone', Columns: { MemberPhone: '4155552671', PageCount: 5 }, ExpectedClearedKey: 'MemberPhone' },
                { Name: 'TaxID', Columns: { TaxID: '12-3456789', PageCount: 5 }, ExpectedClearedKey: 'TaxID' },
                { Name: 'numeric SSN', Columns: { SSN: 123456789, PageCount: 5 }, ExpectedClearedKey: 'SSN' },
                { Name: '7-digit padded numeric SSN', Columns: { SSN: 1234567, PageCount: 5 }, ExpectedClearedKey: 'SSN' },
                { Name: 'bigint SSN', Columns: { SSN: 123456789n, PageCount: 5 }, ExpectedClearedKey: 'SSN' },
                { Name: 'nested object email', Columns: { Meta: { e: 'bob@acme.com' }, PageCount: 5 }, ExpectedClearedKey: 'Meta' },
            ];
            for (const c of cases) {
                const rec = makeCleanBodyRec(`quar-${c.Name}`, c.Columns);
                const out = await stage.Run(rec, makeContext({ PIIAction: 'Quarantine' }));
                expect(out.Status, c.Name).toBe('Skipped');
                expect(rec.GetExtension(SCRUB_PII_STAGE, 'quarantined'), c.Name).toBe(true);
                expect(rec.GetExtension<number>(SCRUB_PII_STAGE, 'findingsCount'), c.Name).toBeGreaterThan(0);
                const kept = rec.GetExtension<Record<string, unknown>>('Pipeline', 'customColumns') ?? {};
                expect(kept[c.ExpectedClearedKey], c.Name).toBeUndefined();
                expect(kept['PageCount'], c.Name).toBe(5);
                if (c.Columns['CategoryID']) {
                    expect(kept['CategoryID'], c.Name).toBe(uuid);
                }
                const clearCols = rec.GetExtension<string[]>('Pipeline', 'clearColumns') ?? [];
                expect(clearCols, c.Name).toContain(c.ExpectedClearedKey);
            }
        }

        // 5. ScrubDiscoveredMetadataChild() covers Redact, Pseudonymize, and Quarantine for all 5 shapes
        {
            const stage = new ScrubPIIStage();

            // 5a. Redact
            const childRedact = makeDiscoveredMetaChild('child-red', {
                SSN: '123456789',
                MemberPhone: '4155552671',
                TaxID: '12-3456789',
                NumericSSN: 123456789,
                Meta: { e: 'bob@acme.com' },
                PageCount: 3,
            });
            await stage.ScrubDiscoveredMetadataChild(childRedact, makeContext({ PIIAction: 'Redact' }));
            expect(childRedact.GetExtension<Record<string, unknown>>('Pipeline', 'customColumns')).toEqual({
                SSN: '[REDACTED_US_SSN]',
                MemberPhone: '[REDACTED_PHONE_NUMBER]',
                TaxID: '[REDACTED_US_EIN]',
                NumericSSN: null,
                Meta: { e: '[REDACTED_EMAIL_ADDRESS]' },
                PageCount: 3,
            });

            // 5b. Pseudonymize
            const childPseudo = makeDiscoveredMetaChild('child-pseudo', {
                SSN: '123456789',
                MemberPhone: '4155552671',
                NumericSSN: 123456789,
                Meta: { e: 'bob@acme.com' },
            });
            await stage.ScrubDiscoveredMetadataChild(childPseudo, makeContext({ PIIAction: 'Pseudonymize' }));
            const childPseudoCols = childPseudo.GetExtension<Record<string, unknown>>('Pipeline', 'customColumns')!;
            expect(childPseudoCols['SSN']).toMatch(/^\[\[PII:US_SSN_\d+\]\]$/);
            expect(childPseudoCols['MemberPhone']).toMatch(/^\[\[PII:PHONE_NUMBER_\d+\]\]$/);
            expect(childPseudoCols['NumericSSN']).toBeNull();
            expect((childPseudoCols['Meta'] as Record<string, string>)['e']).toMatch(/^\[\[PII:EMAIL_ADDRESS_\d+\]\]$/);

            // 5c. Quarantine (numeric SSN and nested Meta alone with NO Title)
            for (const [label, cols, key] of [
                ['numeric SSN', { SSN: 123456789, PageCount: 2 }, 'SSN'],
                ['nested Meta', { Meta: { e: 'bob@acme.com' }, PageCount: 2 }, 'Meta'],
                ['undashed SSN', { SSN: '123456789', PageCount: 2 }, 'SSN'],
                ['bare phone', { MemberPhone: '4155552671', PageCount: 2 }, 'MemberPhone'],
            ] as const) {
                const childQuar = makeDiscoveredMetaChild(`child-q-${label}`, { ...cols });
                await stage.ScrubDiscoveredMetadataChild(childQuar, makeContext({ PIIAction: 'Quarantine' }));
                expect(childQuar.GetExtension('Pipeline', 'childSkipped'), label).toBe(true);
                expect(childQuar.IsComplete, label).toBe(true);
                const kept = childQuar.GetExtension<Record<string, unknown>>('Pipeline', 'customColumns') ?? {};
                expect(kept[key], label).toBeUndefined();
                expect(kept['PageCount'], label).toBe(2);
                expect(childQuar.GetExtension<string[]>('Pipeline', 'clearColumns'), label).toContain(key);
            }
        }

        // 6. PipelineProcessor Discover routing catches metadata-only children with ONLY numeric/nested customColumns (no Title/Description)
        {
            @RegisterClass(BasePipelineStage, 'ScrubTestNumericChildDiscoverF1')
            class ScrubTestNumericChildDiscoverF1Stage extends BasePipelineStage {
                public readonly Name = 'ScrubTestNumericChildDiscoverF1';
                public readonly Entity = 'Content Source' as const;
                public readonly StatusField = null;
                public async Run(source: WorkingRecord): Promise<StageOutcome> {
                    const child = new WorkingRecord(
                        new WorkingRecordIdentity('Content Item', 'https://x.test/cc-f1-discover/1')
                    );
                    child.SetExtension('Pipeline', 'customColumns', {
                        SSN: 123456789,
                        Meta: { e: 'bob@acme.com' },
                        PageCount: 7,
                    });
                    source.AddChild(child);
                    return Outcome.Complete();
                }
            }
            void ScrubTestNumericChildDiscoverF1Stage;

            const savedChild: Record<string, unknown> = { ID: 'child-f1-num-1' };
            const fields = [...ITEM_FIELDS, 'SSN', 'Meta', 'PageCount'];
            const childProvider = {
                EntityByName: () => undefined,
                GetEntityObject: async () =>
                    new Proxy(
                        {
                            Fields: fields.map((Name) => ({ Name })),
                            InnerLoad: async () => true,
                            NewRecord: () => undefined,
                            Save: async () => true,
                        },
                        {
                            get: (t, prop: string) =>
                                prop in t ? (t as Record<string, unknown>)[prop] : savedChild[prop],
                            set: (_t, prop: string, val: unknown) => {
                                savedChild[prop] = val;
                                return true;
                            },
                        }
                    ),
                RunView: async () => ({ Success: true, Results: [] }),
            } as unknown as IMetadataProvider;

            const khConfigSpy = vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
            const khSourceSpy = vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentSourceByID').mockReturnValue({
                ID: 'src-cc-f1-disc',
                ContentTypeID: 'ct-1',
                ContentFileTypeID: 'cft-1',
                ContentSourceTypeID: 'cst-1',
            } as unknown as MJContentSourceEntity);
            try {
                const proc = new PipelineProcessor(
                    {
                        Stages: ['ScrubTestNumericChildDiscoverF1'],
                        IsTest: false,
                        Configuration: { PIIAction: 'Redact' },
                    },
                    {
                        Hydrator: () =>
                            ({
                                Hydrate: async () =>
                                    new WorkingRecord(
                                        new WorkingRecordIdentity('Content Source', 'https://x.test/src-f1', 'src-cc-f1-disc')
                                    ),
                            }) as never,
                        Committer: (p, u) => new WorkingRecordCommitter(p, u),
                    }
                );
                const res = await proc.ProcessRecord(
                    { RecordID: 'src-cc-f1-disc', EntityID: 'content-source-entity' },
                    { Provider: childProvider, ContextUser: TEST_USER }
                );
                expect(res.Status).toBe('Succeeded');
                expect(savedChild['SSN']).toBeNull();
                expect(savedChild['Meta']).toEqual({ e: '[REDACTED_EMAIL_ADDRESS]' });
                expect(savedChild['PageCount']).toBe(7);
            } finally {
                khConfigSpy.mockRestore();
                khSourceSpy.mockRestore();
            }
        }

        // 7. ScrubRootMetadata() covers Redact and Quarantine for column-context strings, numeric SSN, and nested Meta
        {
            const stage = new ScrubPIIStage();
            const rootRedact = makeDiscoveredMetaChild('root-red', {
                SSN: '123456789',
                MemberPhone: '4155552671',
                NumericSSN: 123456789,
                Meta: { e: 'bob@acme.com' },
            });
            await stage.ScrubRootMetadata(rootRedact, makeContext({ PIIAction: 'Redact' }));
            expect(rootRedact.GetExtension<Record<string, unknown>>('Pipeline', 'customColumns')).toEqual({
                SSN: '[REDACTED_US_SSN]',
                MemberPhone: '[REDACTED_PHONE_NUMBER]',
                NumericSSN: null,
                Meta: { e: '[REDACTED_EMAIL_ADDRESS]' },
            });
            expect(rootRedact.GetExtension<number>(SCRUB_PII_STAGE, 'findingsCount')).toBe(4);

            const rootQuar = makeDiscoveredMetaChild('root-quar', {
                SSN: 123456789,
                Meta: { e: 'bob@acme.com' },
                PageCount: 4,
            });
            await stage.ScrubRootMetadata(rootQuar, makeContext({ PIIAction: 'Quarantine' }));
            expect(rootQuar.GetExtension(SCRUB_PII_STAGE, 'quarantined')).toBe(true);
            expect(rootQuar.GetExtension<Record<string, unknown>>('Pipeline', 'customColumns')).toEqual({
                PageCount: 4,
            });
            expect(rootQuar.GetExtension<string[]>('Pipeline', 'clearColumns')).toEqual(
                expect.arrayContaining(['SSN', 'Meta'])
            );
        }

        // 8. StripUnscrubbedTextExtensions drops numeric >= 1M, bigint, nested object, array, and Date while keeping UUIDs & small PageCount
        {
            const uuid = '550e8400-e29b-41d4-a716-446655440000';
            const rec = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/strip-f1'));
            rec.SetExtension('Pipeline', 'customColumns', {
                SSN: 123456789,
                BigSSN: 123456789n,
                Meta: { e: 'bob@acme.com' },
                Phones: ['4155552671'],
                BirthDate: new Date('1985-04-12T00:00:00Z'),
                RawNote: 'hello',
                PageCount: 5,
                IsPublic: true,
                CategoryID: uuid,
            });
            const removed = ScrubPIIStage.StripUnscrubbedTextExtensions(rec);
            expect(removed).toEqual(expect.arrayContaining(['SSN', 'BigSSN', 'Meta', 'Phones', 'BirthDate', 'RawNote']));
            expect(rec.GetExtension<Record<string, unknown>>('Pipeline', 'customColumns')).toEqual({
                PageCount: 5,
                IsPublic: true,
                CategoryID: uuid,
            });
        }
    });

    it('fails closed with FatalStageError on out-of-range PIIScoreThreshold, invalid PIIProfile, and non-array PIIAllowList (Cycle 3 F-2)', async () => {
        const stage = new ScrubPIIStage();

        // 1. Out-of-range or non-numeric PIIScoreThreshold throws FatalStageError under both Redact and Quarantine
        for (const badThreshold of [70, -0.1, 1.01, Number.NaN, Number.POSITIVE_INFINITY, '0.70']) {
            for (const action of ['Redact', 'Quarantine'] as const) {
                const rec = makeRecord('f2-thresh', 'Clean Title', 'SSN 123-45-6789 email bob@acme.com');
                await expect(
                    stage.Run(rec, makeContext({ PIIAction: action, PIIScoreThreshold: badThreshold }))
                ).rejects.toSatisfy(
                    (err: unknown) =>
                        err instanceof FatalStageError &&
                        err.message.includes('PIIScoreThreshold') &&
                        err.message.includes('[0, 1]')
                );
            }
        }

        // 2. Previously quarantined item is NOT released when PIIScoreThreshold is out-of-range
        {
            const persisted: Array<Record<string, unknown>> = [];
            const guardedStage = new ScrubPIIStage();
            guardedStage.AttributeLoader = async () => ({
                Action: 'Quarantine',
                FindingsCount: 2,
                EntityTypes: ['US_SSN', 'EMAIL_ADDRESS'],
                Quarantined: true,
            });
            guardedStage.AttributePersister = async (_id, meta) => {
                persisted.push(meta as unknown as Record<string, unknown>);
            };
            const rec = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/f2-q', 'item-f2-q'));
            rec.SetExtension('Pipeline', 'contentSourceID', 'src-f2');
            rec.Restore('Text', 'SSN 123-45-6789 email bob@acme.com', 6, 'Extract');
            await expect(
                guardedStage.Run(rec, makeContext({ PIIAction: 'Quarantine', PIIScoreThreshold: 70 }, false))
            ).rejects.toBeInstanceOf(FatalStageError);
            expect(persisted).toHaveLength(0);
            expect(rec.GetExtension(SCRUB_PII_STAGE, 'releasedFromQuarantine')).toBeUndefined();
        }

        // 3. Valid boundary PIIScoreThreshold values (0, 0.70, 1) are accepted
        for (const okThreshold of [0, 0.7, 1]) {
            const rec = makeRecord(`f2-ok-${okThreshold}`, 'Clean Title', 'Clean body text.');
            const out = await stage.Run(rec, makeContext({ PIIAction: 'Redact', PIIScoreThreshold: okThreshold }));
            expect(out.Status).toBe('Complete');
        }

        // 4. Invalid PIIProfile throws FatalStageError naming PIIProfile and listing valid profiles (NOT raw TypeError)
        for (const badProfile of ['HIPAA', '', 123]) {
            const rec = makeRecord('f2-prof', 'Clean Title', 'SSN 123-45-6789');
            await expect(
                stage.Run(rec, makeContext({ PIIAction: 'Redact', PIIProfile: badProfile }))
            ).rejects.toSatisfy(
                (err: unknown) =>
                    err instanceof FatalStageError &&
                    err.message.includes('PIIProfile') &&
                    err.message.includes('StructuredPII') &&
                    err.message.includes('HIPAA_SafeHarbor') &&
                    err.message.includes('PCIDSS')
            );
        }

        // 5. Invalid PIIAllowList (plain string or array containing non-strings) throws FatalStageError
        for (const badAllowList of ['bob@acme.com', 42, ['bob@acme.com', 123]]) {
            const rec = makeRecord('f2-allow', 'Clean Title', 'Contact bob@acme.com');
            await expect(
                stage.Run(rec, makeContext({ PIIAction: 'Redact', PIIAllowList: badAllowList }))
            ).rejects.toSatisfy(
                (err: unknown) => err instanceof FatalStageError && err.message.includes('PIIAllowList')
            );
        }

        // 6. Valid PIIAllowList string array works as expected
        {
            const rec = makeRecord('f2-allow-ok', 'Clean Title', 'Contact bob@acme.com and alice@acme.com');
            const out = await stage.Run(
                rec,
                makeContext({ PIIAction: 'Redact', PIIAllowList: ['bob@acme.com'] })
            );
            expect(out.Status).toBe('Complete');
            expect(rec.Get('Text')).toBe('Contact bob@acme.com and [REDACTED_EMAIL_ADDRESS]');
        }
    });
});
