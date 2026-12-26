import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { BasePipelineStage, type StageContext, WorkingRecord } from '@memberjunction/content-pipeline-base';
import {
    type IPIIRedactionOperator,
    InMemoryPIIVaultStorage,
    type PIIOperatorApplyContext,
    PIIProtectionEngine,
} from '@memberjunction/pii-protection';
import {
    BasePIIRedactionMode,
    MJPIIProtectionEngine,
    RedactionModeResolver,
    type RedactionModeRow,
} from '@memberjunction/pii-protection-mj';
import { SCRUB_PII_STAGE, ScrubPIIStage } from '../stages/ScrubPIIStage.js';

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

function makeRecord(id: string, title: string, text: string, sourceID = 'src-1'): WorkingRecord {
    const rec = new WorkingRecord({ Entity: 'Content Item', RecordID: id, EphemeralID: id });
    rec.Restore('Title', title, 5, 'Extract');
    rec.Restore('Text', text, 5, 'Extract');
    rec.SetExtension('Pipeline', 'contentSourceID', sourceID);
    return rec;
}

function makeContext(config: Record<string, unknown> = {}, isTest = false): StageContext {
    return {
        ContextUser: { ID: '11111111-1111-4111-8111-111111111111', Name: 'Admin' } as unknown as UserInfo,
        Provider: {} as unknown as IMetadataProvider,
        Configuration: config,
        IsTest: isTest,
        Signal: new AbortController().signal,
        ReportProgress: () => undefined,
        Log: { Info: () => undefined, Warning: () => undefined, Error: () => undefined },
        ResolveAccess: async () => null,
    };
}

describe('ScrubPIIStage', () => {
    void CPCustomMaskRedactionMode;
    let vaultStorage: InMemoryPIIVaultStorage;

    beforeEach(() => {
        vaultStorage = new InMemoryPIIVaultStorage();
        MJPIIProtectionEngine.Instance.Configure({
            VaultStorage: vaultStorage,
            ModeResolver: new RedactionModeResolver({ Loader: async () => MODE_ROWS }),
        });
    });

    it('registers under BasePipelineStage "ScrubPII" with IsolatesRetryState=true and proper Declaration', () => {
        const resolved = BasePipelineStage.Resolve(SCRUB_PII_STAGE);
        expect(resolved).toBeInstanceOf(ScrubPIIStage);
        expect(resolved!.IsolatesRetryState).toBe(true);
        expect(resolved!.Declaration.Reads).toEqual(['Text', 'Title']);
        expect(resolved!.Declaration.Writes).toEqual(['Text', 'Title']);
        expect(resolved!.Declaration.WritesExtensions).toContain('ScrubPII.vaultId');
    });

    it('mode Off skips cleanly without modifying text', async () => {
        const stage = new ScrubPIIStage();
        const rec = makeRecord('r-off', 'Alice alice@example.org', 'SSN 123-45-6789');
        const outcome = await stage.Run(rec, makeContext({ PIIAction: 'Off' }));

        expect(outcome.Status).toBe('Skipped');
        expect(rec.Get('Text')).toBe('SSN 123-45-6789');
        expect(rec.GetExtension('ScrubPII', 'action')).toBe('Off');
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

    it('mode Pseudonymize replaces spans with placeholders and stores reversible vault handle in ScrubPII.vaultId', async () => {
        const stage = new ScrubPIIStage();
        const rec = makeRecord('r-pseudo', 'User alice@example.org', 'Email alice@example.org SSN 123-45-6789');
        const outcome = await stage.Run(rec, makeContext({ PIIAction: 'Pseudonymize' }));

        expect(outcome.Status).toBe('Complete');
        expect(rec.Get('Title')).toBe('User [[PII:EMAIL_ADDRESS_1]]');
        expect(rec.Get('Text')).toBe('Email [[PII:EMAIL_ADDRESS_1]] SSN [[PII:US_SSN_1]]');
        const vaultId = rec.GetExtension<string>('ScrubPII', 'vaultId');
        expect(vaultId).toBeTruthy();
        expect(await vaultStorage.Has(vaultId!)).toBe(true);
    });

    it('mode Quarantine marks record complete and skips downstream stages when PII is found', async () => {
        const stage = new ScrubPIIStage();
        const rec = makeRecord('r-quar', 'Invoice', 'Patient SSN 123-45-6789');
        const outcome = await stage.Run(rec, makeContext({ PIIAction: 'Quarantine' }));

        expect(outcome.Status).toBe('Skipped');
        expect(rec.IsComplete).toBe(true);
        expect(rec.GetExtension('ScrubPII', 'quarantined')).toBe(true);
        expect(rec.GetExtension('ScrubPII', 'findingsCount')).toBe(1);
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
});
