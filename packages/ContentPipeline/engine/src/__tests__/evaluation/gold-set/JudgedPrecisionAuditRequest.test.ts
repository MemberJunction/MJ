import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJAIAgentRequestEntity } from '@memberjunction/core-entities';
import {
    AUDIT_SAMPLE_IDENTITY_SCHEMA_VERSION,
    BuildAuditQuestionID,
    BuildAuditSampleIdentity,
    BuildAuditSearchTerms,
    BuildBlindAuditSampleItems,
    BuildJudgedPrecisionAuditFormAndRequest,
    CANON_AUDIT_REQUEST_TYPE_NAME,
    CANON_REVIEWER_AGENT_NAME,
    EvaluateJudgedPrecisionAuditResponse,
    ExtractSourcePassageForAuditItem,
    FormatSourcePassageMatchNote,
    RaiseJudgedPrecisionAuditRequest,
    ReadJudgedPrecisionAuditReport,
    type AuditRequestRecordView,
} from '../../../evaluation/gold-set/JudgedPrecisionAuditRequest.js';
import {
    EvaluateExtractionPrecisionWithJudge,
    ExtractVerifiedSourcePassage,
    MULTI_SECTION_PASSAGE_SEPARATOR,
    SelectSectionForJudgedItem,
    type IExtractionJudgeRunner,
} from '../../../evaluation/gold-set/JudgedPrecisionEvaluator.js';
import {
    JUDGED_PRECISION_SCHEMA_VERSION,
    type JudgedPrecisionSnapshot,
} from '../../../evaluation/gold-set/ModelTierConfig.js';
import type { RealPipelineGoldCorpus } from '../../../evaluation/gold-set/RealPipelineExtractionRunner.js';

const MOCK_USER = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Steward' } as UserInfo;
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const AGENT_ID = '8CC7BB7B-AA0A-4AE7-A9A0-261E4DE2A411';
const OTHER_AGENT_ID = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
const REQ_TYPE_ID = '0F490110-3A9D-4073-8093-97B077F40A15';
const OTHER_REQ_TYPE_ID = 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB';
const REQ_ID = '99999999-9999-4999-8999-999999999999';

function makeSnapshot(overrides?: Partial<JudgedPrecisionSnapshot>): JudgedPrecisionSnapshot {
    return {
        SchemaVersion: JUDGED_PRECISION_SCHEMA_VERSION,
        EvaluatedAtIso: '2026-11-30T23:00:00.000Z',
        JudgeConfigurationName: 'Canon Extraction Judge',
        JudgeConfigurationID: '8AB014FB-C07A-4753-BB4B-17F8A1304D29',
        JudgePromptName: 'Graph Extraction Judge',
        JudgeModelName: 'GPT-6.2 Sol',
        JudgeVendorName: 'OpenAI',
        ExtractorTier: 'STRONG',
        ExtractorModelName: 'Gemini 4 Neon',
        ExtractorVendorName: 'Google',
        SampleSeed: 'test-seed',
        HumanAuditStatus: 'pending',
        HumanAuditRequiredShare: 0.2,
        HumanAuditSampleIndices: [0, 2],
        HumanAuditNote: 'Pending person audit',
        TotalEvaluatedCount: 3,
        SupportedCount: 2,
        UnsupportedCount: 1,
        JudgedPrecision: 0.6667,
        ConceptEvaluatedCount: 2,
        ConceptSupportedCount: 1,
        EdgeEvaluatedCount: 1,
        EdgeSupportedCount: 1,
        MissingPassageCount: 0,
        TotalJudgeCostUSD: 0.05,
        JudgeCostUnknown: false,
        PromptRunIDs: ['pr-1', 'pr-2', 'pr-3'],
        Verdicts: [
            {
                DocumentID: 'doc-1',
                ItemKind: 'concept',
                Label: 'Dues Grace Period',
                ConceptName: 'Dues Grace Period',
                SourcePassage: 'Section 1: Members receive a 60-day Dues Grace Period after invoice issuance.',
                SourcePassageFound: true,
                DetailsSummary: 'Policy: 60-day dues grace period',
                Supported: true,
                Confidence: 0.96,
                Rationale: 'SECRET_JUDGE_RATIONALE_ITEM_0',
                EvidenceQuote: 'SECRET_JUDGE_QUOTE_ITEM_0',
                PromptRunID: 'pr-1',
                CostUSD: 0.01,
                JudgeModelName: 'GPT-6.2 Sol',
                JudgeVendorName: 'OpenAI',
            },
            {
                DocumentID: 'doc-1',
                ItemKind: 'concept',
                Label: 'Unrelated Concept',
                ConceptName: 'Unrelated Concept',
                SourcePassage: 'Section 2: Unrelated Concept overview.',
                SourcePassageFound: true,
                DetailsSummary: 'Not in audit sample',
                Supported: false,
                Confidence: 0.88,
                Rationale: 'SECRET_JUDGE_RATIONALE_ITEM_1',
                EvidenceQuote: null,
                PromptRunID: 'pr-2',
                CostUSD: 0.02,
                JudgeModelName: 'GPT-6.2 Sol',
                JudgeVendorName: 'OpenAI',
            },
            {
                DocumentID: 'doc-2',
                ItemKind: 'edge',
                Label: 'Billing Guide --[Describes]--> Dues Grace Period',
                EdgeSourceName: 'Billing Guide',
                EdgeTypeName: 'Describes',
                EdgeTargetName: 'Dues Grace Period',
                SourcePassage: 'The Billing Guide explains the Dues Grace Period and renewal rules.',
                SourcePassageFound: true,
                DetailsSummary: 'Billing Guide describes Dues Grace Period',
                Supported: true,
                Confidence: 0.92,
                Rationale: 'SECRET_JUDGE_RATIONALE_ITEM_2',
                EvidenceQuote: 'SECRET_JUDGE_QUOTE_ITEM_2',
                PromptRunID: 'pr-3',
                CostUSD: 0.02,
                JudgeModelName: 'GPT-6.2 Sol',
                JudgeVendorName: 'OpenAI',
            },
        ],
        ...overrides,
    };
}

function makeDocTexts(): Map<string, string> {
    return new Map<string, string>([
        ['doc-1', 'Section 1: Members receive a 60-day Dues Grace Period after invoice issuance.'],
        ['doc-2', 'The Billing Guide explains the Dues Grace Period and renewal rules.'],
    ]);
}

function buildStoredResponseSchemaJson(snapshot: JudgedPrecisionSnapshot): string {
    const items = BuildBlindAuditSampleItems(snapshot, makeDocTexts());
    const { ResponseSchema } = BuildJudgedPrecisionAuditFormAndRequest(snapshot, items);
    return JSON.stringify(ResponseSchema);
}

function makeAuditRequestRecord(
    snapshot: JudgedPrecisionSnapshot,
    overrides?: Partial<AuditRequestRecordView>,
): AuditRequestRecordView {
    return {
        ID: REQ_ID,
        AgentID: AGENT_ID,
        RequestTypeID: REQ_TYPE_ID,
        Status: 'Requested',
        ResponseSchema: buildStoredResponseSchemaJson(snapshot),
        ResponseData: null,
        ResponseByUserID: null,
        RespondedAt: null,
        ...overrides,
    };
}

function makeMetadataRunViewMock() {
    return vi.fn().mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: AI Agents') {
            return { Success: true, Results: [{ ID: AGENT_ID, Name: CANON_REVIEWER_AGENT_NAME }] };
        }
        if (params.EntityName === 'MJ: AI Agent Request Types') {
            return { Success: true, Results: [{ ID: REQ_TYPE_ID, Name: CANON_AUDIT_REQUEST_TYPE_NAME }] };
        }
        return { Success: true, Results: [] };
    });
}

function asProvider(
    stub: Pick<IMetadataProvider, 'GetEntityObject'> & Partial<Pick<IMetadataProvider, 'RunView'>>,
): IMetadataProvider {
    return stub as IMetadataProvider;
}

describe('D69 JudgedPrecisionAuditRequest (MJ: AI Agent Requests)', () => {
    it('builds a blind audit form and request body containing document passages, canonical sample identity, and ZERO judge verdicts or rationales', () => {
        const snapshot = makeSnapshot();
        const docs = makeDocTexts();
        const items = BuildBlindAuditSampleItems(snapshot, docs);
        expect(items).toHaveLength(2);
        expect(items.map((i) => i.VerdictIndex)).toEqual([0, 2]);

        const { RequestText, ResponseSchema, SampleIdentity } = BuildJudgedPrecisionAuditFormAndRequest(snapshot, items);
        expect(SampleIdentity.SchemaVersion).toBe(AUDIT_SAMPLE_IDENTITY_SCHEMA_VERSION);
        expect(SampleIdentity.ExtractorTier).toBe('STRONG');
        expect(SampleIdentity.SampleSeed).toBe('test-seed');
        expect(SampleIdentity.EvaluatedAtIso).toBe('2026-11-30T23:00:00.000Z');
        expect(SampleIdentity.ExpectedAgentName).toBe(CANON_REVIEWER_AGENT_NAME);
        expect(SampleIdentity.ExpectedRequestTypeName).toBe(CANON_AUDIT_REQUEST_TYPE_NAME);
        expect(SampleIdentity.ItemSignature).toMatch(/^[0-9a-f]{64}$/);
        expect(ResponseSchema.canonAuditIdentity).toEqual(SampleIdentity);
        expect(ResponseSchema.questions).toHaveLength(2);
        expect(ResponseSchema.questions[0].id).toBe(BuildAuditQuestionID(0));
        expect(ResponseSchema.questions[1].id).toBe(BuildAuditQuestionID(2));
        expect(RequestText).toContain('60-day Dues Grace Period');
        expect(RequestText).toContain('Billing Guide explains the Dues Grace Period');
        expect(RequestText).toContain(SampleIdentity.ItemSignature);

        const serialized = `${RequestText}\n${JSON.stringify(ResponseSchema)}`;
        expect(serialized).not.toContain('SECRET_JUDGE_RATIONALE_ITEM_0');
        expect(serialized).not.toContain('SECRET_JUDGE_QUOTE_ITEM_0');
        expect(serialized).not.toContain('SECRET_JUDGE_RATIONALE_ITEM_2');
        expect(serialized).not.toContain('SECRET_JUDGE_QUOTE_ITEM_2');
        expect(serialized).not.toContain('GPT-6.2 Sol');
        expect(serialized).not.toContain('0.96');
        expect(serialized).not.toContain('0.92');
    });

    it('refuses unsupported legacy SchemaVersion (1.0.0 / v1) and refuses when ANY sampled verdict has SourcePassageFound !== true or empty SourcePassage (Finding 177)', async () => {
        const base = makeSnapshot();

        // 1. Old SchemaVersion '1.0.0' and 'canon-wave1b-judged-precision/v1' are unconditionally refused across all entrypoints.
        for (const legacyVersion of ['1.0.0', 'canon-wave1b-judged-precision/v1']) {
            const legacySnapshot = { ...base, SchemaVersion: legacyVersion } as unknown as JudgedPrecisionSnapshot;
            expect(() => BuildAuditSampleIdentity(legacySnapshot)).toThrow(/unsupported snapshot SchemaVersion/i);
            expect(() => BuildBlindAuditSampleItems(legacySnapshot)).toThrow(/unsupported snapshot SchemaVersion/i);
            expect(() => EvaluateJudgedPrecisionAuditResponse(legacySnapshot, null)).toThrow(
                /unsupported snapshot SchemaVersion/i,
            );
            const legacyRunView = makeMetadataRunViewMock();
            const legacyGetEntity = vi.fn();
            await expect(
                RaiseJudgedPrecisionAuditRequest(
                    { Snapshot: legacySnapshot },
                    MOCK_USER,
                    asProvider({ RunView: legacyRunView, GetEntityObject: legacyGetEntity }),
                ),
            ).rejects.toThrow(/unsupported snapshot SchemaVersion/i);
            await expect(
                ReadJudgedPrecisionAuditReport(
                    legacySnapshot,
                    REQ_ID,
                    MOCK_USER,
                    asProvider({ RunView: legacyRunView, GetEntityObject: legacyGetEntity }),
                ),
            ).rejects.toThrow(/unsupported snapshot SchemaVersion/i);
            expect(legacyRunView).not.toHaveBeenCalled();
            expect(legacyGetEntity).not.toHaveBeenCalled();
        }

        // 2. Sampled item with SourcePassageFound: false is REFUSED (never silently substituted or allowed through).
        const missingPassageSnapshot = makeSnapshot({
            MissingPassageCount: 1,
            Verdicts: base.Verdicts.map((v, idx) =>
                idx === 2
                    ? {
                          ...v,
                          SourcePassage: '',
                          SourcePassageFound: false,
                          SourcePassageMatchMethod: 'not-found' as const,
                          SourcePassageMissingParts: ['Dues Grace Period'],
                      }
                    : v,
            ),
        });
        expect(() => BuildBlindAuditSampleItems(missingPassageSnapshot)).toThrow(
            /D69 audit request refused.*SourcePassageFound !== true.*Dues Grace Period/i,
        );
        const missingRunView = makeMetadataRunViewMock();
        const missingGetEntity = vi.fn();
        await expect(
            RaiseJudgedPrecisionAuditRequest(
                { Snapshot: missingPassageSnapshot },
                MOCK_USER,
                asProvider({ RunView: missingRunView, GetEntityObject: missingGetEntity }),
            ),
        ).rejects.toThrow(/D69 audit request refused.*SourcePassageFound !== true/i);
        expect(missingRunView).not.toHaveBeenCalled();
        expect(missingGetEntity).not.toHaveBeenCalled();

        // 3. Sampled item claiming SourcePassageFound: true with whitespace-only SourcePassage is refused before any DB call.
        const blankPassageSnapshot = makeSnapshot({
            Verdicts: base.Verdicts.map((v, idx) => (idx === 2 ? { ...v, SourcePassage: '   \n\t  ' } : v)),
        });
        expect(() => BuildBlindAuditSampleItems(blankPassageSnapshot)).toThrow(
            /D69 audit request refused.*empty or whitespace-only/i,
        );

        const runViewMock = makeMetadataRunViewMock();
        const getEntityMock = vi.fn();
        await expect(
            RaiseJudgedPrecisionAuditRequest(
                { Snapshot: blankPassageSnapshot },
                MOCK_USER,
                asProvider({ RunView: runViewMock, GetEntityObject: getEntityMock }),
            ),
        ).rejects.toThrow(/D69 audit request refused.*empty or whitespace-only/i);
        expect(runViewMock).not.toHaveBeenCalled();
        expect(getEntityMock).not.toHaveBeenCalled();
    });

    it('defaults RequestForUserID to contextUser.ID when omitted and honors explicit overrides', async () => {
        const snapshot = makeSnapshot();
        const makeSavingProvider = (savedRecord: Partial<MJAIAgentRequestEntity>) => {
            const saveMock = vi.fn().mockResolvedValue(true);
            const provider = asProvider({
                RunView: makeMetadataRunViewMock(),
                GetEntityObject: vi.fn().mockResolvedValue({
                    NewRecord: () => undefined,
                    Save: saveMock,
                    get ID() { return savedRecord.ID; },
                    set AgentID(v: string) { savedRecord.AgentID = v; },
                    set RequestTypeID(v: string) { savedRecord.RequestTypeID = v; },
                    set RequestedAt(v: Date) { savedRecord.RequestedAt = v; },
                    set Status(v: MJAIAgentRequestEntity['Status']) { savedRecord.Status = v; },
                    set Priority(v: number) { savedRecord.Priority = v; },
                    set RequestForUserID(v: string | null) { savedRecord.RequestForUserID = v; },
                    set Request(v: string) { savedRecord.Request = v; },
                    set ResponseSchema(v: string | null) { savedRecord.ResponseSchema = v; },
                }),
            });
            return { provider, saveMock };
        };

        // Omitted RequestForUserID -> defaults to contextUser.ID
        const defaultSaved: Partial<MJAIAgentRequestEntity> = { ID: REQ_ID };
        const defaultSetup = makeSavingProvider(defaultSaved);
        const raisedDefault = await RaiseJudgedPrecisionAuditRequest(
            { Snapshot: snapshot, DocumentTextsByID: makeDocTexts() },
            MOCK_USER,
            defaultSetup.provider,
        );
        expect(defaultSetup.saveMock).toHaveBeenCalledTimes(1);
        expect(raisedDefault.RequestID).toBe(REQ_ID);
        expect(raisedDefault.AgentID).toBe(AGENT_ID);
        expect(raisedDefault.RequestTypeID).toBe(REQ_TYPE_ID);
        expect(raisedDefault.RequestForUserID).toBe(MOCK_USER.ID);
        expect(defaultSaved.RequestForUserID).toBe(MOCK_USER.ID);
        expect(defaultSaved.Status).toBe('Requested');
        expect(defaultSaved.ResponseSchema).toContain(BuildAuditQuestionID(0));
        expect(defaultSaved.ResponseSchema).toContain(AUDIT_SAMPLE_IDENTITY_SCHEMA_VERSION);
        expect(defaultSaved.Request).not.toContain('SECRET_JUDGE_RATIONALE_ITEM_0');

        // Explicit RequestForUserID override
        const overrideSaved: Partial<MJAIAgentRequestEntity> = { ID: REQ_ID };
        const overrideSetup = makeSavingProvider(overrideSaved);
        const raisedOverride = await RaiseJudgedPrecisionAuditRequest(
            { Snapshot: snapshot, DocumentTextsByID: makeDocTexts(), RequestForUserID: OTHER_USER_ID },
            MOCK_USER,
            overrideSetup.provider,
        );
        expect(raisedOverride.RequestForUserID).toBe(OTHER_USER_ID);
        expect(overrideSaved.RequestForUserID).toBe(OTHER_USER_ID);
    });

    it('refuses a DRAFT audit request when read against a STRONG snapshot (and any seed/timestamp/item mismatch)', async () => {
        const strongSnapshot = makeSnapshot({ ExtractorTier: 'STRONG', SampleSeed: 'strong-seed' });
        const draftSnapshot = makeSnapshot({ ExtractorTier: 'DRAFT', SampleSeed: 'draft-seed' });
        const respondedAt = new Date('2026-11-30T23:30:00.000Z');

        // Request raised for DRAFT snapshot, answered validly for DRAFT
        const draftRequest = makeAuditRequestRecord(draftSnapshot, {
            Status: 'Responded',
            ResponseData: JSON.stringify({
                [BuildAuditQuestionID(0)]: 'supported',
                [BuildAuditQuestionID(2)]: 'supported',
            }),
            ResponseByUserID: MOCK_USER.ID,
            RespondedAt: respondedAt,
        });

        // Reading that DRAFT request against the STRONG snapshot MUST be refused
        const mismatchReport = EvaluateJudgedPrecisionAuditResponse(strongSnapshot, draftRequest, {
            ExpectedAgentID: AGENT_ID,
            ExpectedRequestTypeID: REQ_TYPE_ID,
        });
        expect(mismatchReport.AuditStatus).toBe('invalid_mismatch');
        expect(mismatchReport.CheckedByPerson).toBe(false);
        expect(mismatchReport.MeetsTargetEligible).toBe(false);
        expect(mismatchReport.PersonJudgedPrecision).toBeNull();
        expect(mismatchReport.JudgeAgreementRate).toBeNull();
        expect(mismatchReport.StatusMessage).toContain('ExtractorTier');
        expect(mismatchReport.StatusMessage).toContain('SampleSeed');

        // Different EvaluatedAtIso -> refused
        const differentTimestampSnapshot = makeSnapshot({ EvaluatedAtIso: '2026-12-01T00:00:00.000Z' });
        const tsMismatch = EvaluateJudgedPrecisionAuditResponse(
            differentTimestampSnapshot,
            makeAuditRequestRecord(makeSnapshot(), { Status: 'Responded', ResponseData: JSON.stringify({ [BuildAuditQuestionID(0)]: 'supported', [BuildAuditQuestionID(2)]: 'supported' }) }),
        );
        expect(tsMismatch.AuditStatus).toBe('invalid_mismatch');
        expect(tsMismatch.CheckedByPerson).toBe(false);
        expect(tsMismatch.StatusMessage).toContain('EvaluatedAtIso');

        // Different item label -> ItemSignature mismatch -> refused
        const baseSnap = makeSnapshot();
        const alteredVerdicts = baseSnap.Verdicts.map((v, i) => (i === 0 ? { ...v, Label: 'Altered Concept Label' } : v));
        const alteredSnapshot = makeSnapshot({ Verdicts: alteredVerdicts });
        expect(BuildAuditSampleIdentity(alteredSnapshot).ItemSignature).not.toBe(BuildAuditSampleIdentity(baseSnap).ItemSignature);
        const itemMismatch = EvaluateJudgedPrecisionAuditResponse(
            alteredSnapshot,
            makeAuditRequestRecord(baseSnap, { Status: 'Responded', ResponseData: JSON.stringify({ [BuildAuditQuestionID(0)]: 'supported', [BuildAuditQuestionID(2)]: 'supported' }) }),
        );
        expect(itemMismatch.AuditStatus).toBe('invalid_mismatch');
        expect(itemMismatch.CheckedByPerson).toBe(false);
        expect(itemMismatch.StatusMessage).toContain('ItemSignature');
    });

    it('refuses requests owned by the wrong AgentID or wrong RequestTypeID', async () => {
        const snapshot = makeSnapshot();
        const validResponseData = JSON.stringify({
            [BuildAuditQuestionID(0)]: 'supported',
            [BuildAuditQuestionID(2)]: 'unsupported',
        });

        // Wrong AgentID via ReadJudgedPrecisionAuditReport
        const wrongAgentEntity = {
            ...makeAuditRequestRecord(snapshot, {
                AgentID: OTHER_AGENT_ID,
                Status: 'Responded',
                ResponseData: validResponseData,
                ResponseByUserID: MOCK_USER.ID,
                RespondedAt: new Date('2026-11-30T23:30:00.000Z'),
            }),
            InnerLoad: vi.fn().mockResolvedValue(true),
        };
        const wrongAgentReport = await ReadJudgedPrecisionAuditReport(
            snapshot,
            REQ_ID,
            MOCK_USER,
            asProvider({
                RunView: makeMetadataRunViewMock(),
                GetEntityObject: vi.fn().mockResolvedValue(wrongAgentEntity),
            }),
        );
        expect(wrongAgentReport.AuditStatus).toBe('invalid_mismatch');
        expect(wrongAgentReport.CheckedByPerson).toBe(false);
        expect(wrongAgentReport.MeetsTargetEligible).toBe(false);
        expect(wrongAgentReport.StatusMessage).toContain('AgentID mismatch');

        // Wrong RequestTypeID via ReadJudgedPrecisionAuditReport
        const wrongTypeEntity = {
            ...makeAuditRequestRecord(snapshot, {
                RequestTypeID: OTHER_REQ_TYPE_ID,
                Status: 'Responded',
                ResponseData: validResponseData,
                ResponseByUserID: MOCK_USER.ID,
                RespondedAt: new Date('2026-11-30T23:30:00.000Z'),
            }),
            InnerLoad: vi.fn().mockResolvedValue(true),
        };
        const wrongTypeReport = await ReadJudgedPrecisionAuditReport(
            snapshot,
            REQ_ID,
            MOCK_USER,
            asProvider({
                RunView: makeMetadataRunViewMock(),
                GetEntityObject: vi.fn().mockResolvedValue(wrongTypeEntity),
            }),
        );
        expect(wrongTypeReport.AuditStatus).toBe('invalid_mismatch');
        expect(wrongTypeReport.CheckedByPerson).toBe(false);
        expect(wrongTypeReport.MeetsTargetEligible).toBe(false);
        expect(wrongTypeReport.StatusMessage).toContain('RequestTypeID mismatch');
    });

    it('rejects loose answers (yes/no/true/false/booleans/unknown keys/missing keys) with invalid_response', () => {
        const snapshot = makeSnapshot();
        const invalidPayloads: Array<{ label: string; payload: string }> = [
            {
                label: 'yes/no strings',
                payload: JSON.stringify({ [BuildAuditQuestionID(0)]: 'yes', [BuildAuditQuestionID(2)]: 'no' }),
            },
            {
                label: 'true/false strings',
                payload: JSON.stringify({ [BuildAuditQuestionID(0)]: 'true', [BuildAuditQuestionID(2)]: 'false' }),
            },
            {
                label: 'boolean values',
                payload: JSON.stringify({ [BuildAuditQuestionID(0)]: true, [BuildAuditQuestionID(2)]: false }),
            },
            {
                label: 'unknown extra key',
                payload: JSON.stringify({
                    [BuildAuditQuestionID(0)]: 'supported',
                    [BuildAuditQuestionID(2)]: 'unsupported',
                    extra_key: 'supported',
                }),
            },
            {
                label: 'missing required question',
                payload: JSON.stringify({ [BuildAuditQuestionID(0)]: 'supported' }),
            },
            {
                label: 'wrong casing',
                payload: JSON.stringify({ [BuildAuditQuestionID(0)]: 'Supported', [BuildAuditQuestionID(2)]: 'unsupported' }),
            },
        ];

        for (const testCase of invalidPayloads) {
            const report = EvaluateJudgedPrecisionAuditResponse(
                snapshot,
                makeAuditRequestRecord(snapshot, {
                    Status: 'Responded',
                    ResponseData: testCase.payload,
                    ResponseByUserID: MOCK_USER.ID,
                    RespondedAt: new Date('2026-11-30T23:30:00.000Z'),
                }),
                { ExpectedAgentID: AGENT_ID, ExpectedRequestTypeID: REQ_TYPE_ID },
            );
            expect(report.AuditStatus, `Expected invalid_response for ${testCase.label}`).toBe('invalid_response');
            expect(report.CheckedByPerson, `CheckedByPerson must be false for ${testCase.label}`).toBe(false);
            expect(report.MeetsTargetEligible, `MeetsTargetEligible must be false for ${testCase.label}`).toBe(false);
            expect(report.PersonJudgedPrecision, `PersonJudgedPrecision must be null for ${testCase.label}`).toBeNull();
            expect(report.StatusMessage).toContain('ResponseSchema validation');
        }
    });

    it('explicitly reports Rejected, Canceled, and Expired statuses with distinct AuditStatus and clear messages', () => {
        const snapshot = makeSnapshot();
        const cases: Array<{
            entityStatus: 'Rejected' | 'Canceled' | 'Expired';
            expectedAuditStatus: 'rejected' | 'canceled' | 'expired';
            expectedFragment: string;
        }> = [
            { entityStatus: 'Rejected', expectedAuditStatus: 'rejected', expectedFragment: 'Rejected' },
            { entityStatus: 'Canceled', expectedAuditStatus: 'canceled', expectedFragment: 'Canceled' },
            { entityStatus: 'Expired', expectedAuditStatus: 'expired', expectedFragment: 'Expired' },
        ];

        for (const c of cases) {
            const report = EvaluateJudgedPrecisionAuditResponse(
                snapshot,
                makeAuditRequestRecord(snapshot, { Status: c.entityStatus }),
                { ExpectedAgentID: AGENT_ID, ExpectedRequestTypeID: REQ_TYPE_ID },
            );
            expect(report.AuditStatus).toBe(c.expectedAuditStatus);
            expect(report.RequestStatus).toBe(c.entityStatus);
            expect(report.CheckedByPerson).toBe(false);
            expect(report.MeetsTargetEligible).toBe(false);
            expect(report.PersonJudgedPrecision).toBeNull();
            expect(report.JudgeAgreementRate).toBeNull();
            expect(report.StatusMessage).toContain(c.expectedFragment);
            expect(report.StatusMessage.toLowerCase()).toContain('not yet checked by a person');
        }
    });

    it('reports pending until answered, then succeeds on valid supported/unsupported answers with exact person precision and judge agreement', async () => {
        const snapshot = makeSnapshot();

        // Unraised -> pending & ineligible
        const unraised = EvaluateJudgedPrecisionAuditResponse(snapshot, null);
        expect(unraised.AuditStatus).toBe('pending');
        expect(unraised.CheckedByPerson).toBe(false);
        expect(unraised.MeetsTargetEligible).toBe(false);
        expect(unraised.StatusMessage.toLowerCase()).toContain('not yet checked by a person');

        // Requested (unanswered) -> pending & ineligible
        const requested = EvaluateJudgedPrecisionAuditResponse(
            snapshot,
            makeAuditRequestRecord(snapshot, { Status: 'Requested', ResponseData: null }),
            { ExpectedAgentID: AGENT_ID, ExpectedRequestTypeID: REQ_TYPE_ID },
        );
        expect(requested.AuditStatus).toBe('pending');
        expect(requested.CheckedByPerson).toBe(false);
        expect(requested.MeetsTargetEligible).toBe(false);
        expect(requested.StatusMessage.toLowerCase()).toContain('not yet checked by a person');

        // Validly answered -> completed with exact precision & agreement
        const respondedAt = new Date('2026-11-30T23:30:00.000Z');
        const loadedEntity = {
            ...makeAuditRequestRecord(snapshot, {
                Status: 'Responded',
                ResponseData: JSON.stringify({
                    [BuildAuditQuestionID(0)]: 'supported',
                    [BuildAuditQuestionID(2)]: 'unsupported',
                }),
                ResponseByUserID: MOCK_USER.ID,
                RespondedAt: respondedAt,
            }),
            InnerLoad: vi.fn().mockResolvedValue(true),
        };
        const provider = asProvider({
            RunView: makeMetadataRunViewMock(),
            GetEntityObject: vi.fn().mockResolvedValue(loadedEntity),
        });

        const completed = await ReadJudgedPrecisionAuditReport(snapshot, REQ_ID, MOCK_USER, provider);
        expect(completed.AuditStatus).toBe('completed');
        expect(completed.CheckedByPerson).toBe(true);
        expect(completed.MeetsTargetEligible).toBe(true);
        expect(completed.PersonSupportedCount).toBe(1);
        expect(completed.PersonUnsupportedCount).toBe(1);
        expect(completed.PersonJudgedPrecision).toBe(0.5);
        expect(completed.JudgeAgreementCount).toBe(1);
        expect(completed.JudgeAgreementRate).toBe(0.5);
        expect(completed.RespondedByUserID).toBe(MOCK_USER.ID);
        expect(completed.RespondedAtIso).toBe(respondedAt.toISOString());
        expect(completed.Comparisons).toHaveLength(2);
    });

    it('gives the AI judge the whole document while presenting bounded verified multi-section SourcePassage to blind human audit and refusing missing parts (Findings 173 & 177)', async () => {
        const sectionAlpha = '## Alpha Policy\n' + 'Unrelated background prose for Alpha section. '.repeat(220);
        const sectionBilling = '## Billing Guide\nThe Billing Guide governs invoicing and billing policy administration.';
        const sectionGrace =
            '## Dues Grace Period Policy\nMembers receive a 60-day Dues Grace Period after invoice issuance. The Billing Guide describes Dues Grace Period enforcement.';
        const sectionOmega = '## Omega Appendix\n' + 'Trailing archival appendix notes for Omega section. '.repeat(220);
        const multiSectionDoc = `${sectionAlpha}\n\n${sectionBilling}\n\n${sectionGrace}\n\n${sectionOmega}`;

        // 1. SelectSectionForJudgedItem / ExtractVerifiedSourcePassage returns verified bounded sections (zero silent fallback).
        const selectedForConcept = SelectSectionForJudgedItem(multiSectionDoc, {
            ItemKind: 'concept',
            Name: 'Dues Grace Period',
        });
        expect(selectedForConcept).toEqual({
            Found: true,
            Passage: sectionGrace,
            MatchMethod: 'exact',
            MatchedTerm: 'Dues Grace Period',
            MissingParts: [],
        });

        // Same-section edge returns the single matching section.
        const selectedForSameSectionEdge = SelectSectionForJudgedItem(multiSectionDoc, {
            ItemKind: 'edge',
            EdgeSourceName: 'Billing Guide',
            EdgeTargetName: 'Dues Grace Period',
        });
        expect(selectedForSameSectionEdge).toEqual({
            Found: true,
            Passage: sectionGrace,
            MatchMethod: 'exact',
            MatchedTerm: 'Billing Guide | Dues Grace Period',
            SourceEndpointMatch: { MatchMethod: 'exact', MatchedTerm: 'Billing Guide' },
            TargetEndpointMatch: { MatchMethod: 'exact', MatchedTerm: 'Dues Grace Period' },
            MissingParts: [],
        });

        // Cross-section edge combines BOTH sections joined by '\n\n---\n\n'.
        const crossSectionDoc = `${sectionAlpha}\n\n${sectionBilling}\n\n## Dues Grace Period Policy\nMembers receive a 60-day Dues Grace Period after invoice issuance.\n\n${sectionOmega}`;
        const twoSectionEdge = ExtractVerifiedSourcePassage(crossSectionDoc, {
            ItemKind: 'edge',
            EdgeSourceName: 'Billing Guide',
            EdgeTargetName: 'Dues Grace Period',
        });
        expect(twoSectionEdge.Found).toBe(true);
        expect(twoSectionEdge.MatchMethod).toBe('exact');
        expect(twoSectionEdge.MatchedTerm).toBe('Billing Guide | Dues Grace Period');
        expect(twoSectionEdge.MissingParts).toEqual([]);
        expect(twoSectionEdge.Passage).toBe(
            `${sectionBilling}${MULTI_SECTION_PASSAGE_SEPARATOR}## Dues Grace Period Policy\nMembers receive a 60-day Dues Grace Period after invoice issuance.`,
        );

        // Missing concept or missing edge endpoint NEVER silently substitutes or returns whole doc.
        const shortDoc = 'Short guide without headings mentioning Dues Grace Period.';
        expect(SelectSectionForJudgedItem(shortDoc, { ItemKind: 'concept', Name: 'Unmatched Term' })).toEqual({
            Found: false,
            Passage: '',
            MatchMethod: 'not-found',
            MissingParts: ['Unmatched Term'],
        });
        expect(
            ExtractVerifiedSourcePassage(crossSectionDoc, {
                ItemKind: 'edge',
                EdgeSourceName: 'Billing Guide',
                EdgeTargetName: 'Missing Endpoint',
            }),
        ).toEqual({
            Found: false,
            Passage: '',
            MatchMethod: 'not-found',
            MissingParts: ['Missing Endpoint'],
        });

        // 2. End-to-end: EvaluateExtractionPrecisionWithJudge passes WHOLE docText to the judge AND records bounded SourcePassage on every verdict.
        const seenByJudge = new Map<string, string>();
        const corpus: RealPipelineGoldCorpus = {
            CorpusName: 'D69-Finding177-Corpus',
            Version: '1.0.0',
            Documents: [
                {
                    DocumentID: 'doc-multi',
                    Title: 'Multi-Section Governance Guide',
                    Domain: 'Governance & Policy',
                    ContentSourceID: 'src-1',
                    ContentSourceName: 'Guides',
                    AuthorityTier: 'ExecutiveSOP',
                    RepoRelativePath: 'guides/multi.md',
                    Chunks: [],
                    RawMarkdown: crossSectionDoc,
                    Concepts: [],
                    Edges: [],
                },
            ],
        };
        const judgeRunner: IExtractionJudgeRunner = {
            ConfigurationName: 'Canon Extraction Judge',
            ConfigurationID: '8AB014FB-C07A-4753-BB4B-17F8A1304D29',
            PromptName: 'Graph Extraction Judge',
            JudgeModelName: 'GPT-6.2 Sol',
            JudgeVendorName: 'OpenAI',
            JudgeItem: async (input) => {
                seenByJudge.set(`${input.ItemKind}:${input.CandidateDetailsJson}`, input.DocumentText);
                return {
                    Verdict: {
                        Supported: true,
                        Confidence: 0.94,
                        Rationale: 'SECRET_FINDING_173_RATIONALE',
                        EvidenceQuote: 'SECRET_FINDING_173_QUOTE',
                    },
                    PromptRunID: `pr-${input.ItemKind}`,
                    CostUSD: 0.002,
                };
            },
        };
        const judgedSnapshot = await EvaluateExtractionPrecisionWithJudge(
            corpus,
            [
                {
                    DocumentID: 'doc-multi',
                    Concepts: [{ Name: 'Dues Grace Period', ConceptType: 'Policy' }],
                    Edges: [{ SourceName: 'Billing Guide', EdgeTypeName: 'Describes', TargetName: 'Dues Grace Period' }],
                },
            ],
            {
                RepoRoot: process.cwd(),
                ExtractorTier: 'STRONG',
                ExtractorModelName: 'Gemini 4 Neon',
                ExtractorVendorNames: ['Google'],
                SampleSeed: 'finding-177-seed',
                JudgeRunner: judgeRunner,
            },
        );
        expect(judgedSnapshot.SchemaVersion).toBe(JUDGED_PRECISION_SCHEMA_VERSION);
        expect(judgedSnapshot.MissingPassageCount).toBe(0);
        expect(judgedSnapshot.Verdicts).toHaveLength(2);
        expect(judgedSnapshot.Verdicts[0].SourcePassageFound).toBe(true);
        expect(judgedSnapshot.Verdicts[0].SourcePassage).toContain('Dues Grace Period');
        expect(judgedSnapshot.Verdicts[1].SourcePassageFound).toBe(true);
        expect(judgedSnapshot.Verdicts[1].SourcePassage).toBe(twoSectionEdge.Passage);
        for (const textShownToJudge of seenByJudge.values()) {
            expect(textShownToJudge).toBe(crossSectionDoc);
        }

        // 3. Blind audit presents that bounded verified SourcePassage with ZERO judge leak.
        const blindItems = BuildBlindAuditSampleItems({
            ...judgedSnapshot,
            HumanAuditSampleIndices: [0, 1],
        });
        expect(blindItems).toHaveLength(2);
        expect(blindItems[0].DocumentPassage).toBe(judgedSnapshot.Verdicts[0].SourcePassage);
        expect(blindItems[1].DocumentPassage).toBe(twoSectionEdge.Passage);
        const { RequestText, ResponseSchema } = BuildJudgedPrecisionAuditFormAndRequest(
            { ...judgedSnapshot, EvaluatedAtIso: '2026-11-30T23:00:00.000Z', HumanAuditSampleIndices: [0, 1] },
            blindItems,
        );
        const serialized = `${RequestText}\n${JSON.stringify(ResponseSchema)}`;
        expect(RequestText).toContain(twoSectionEdge.Passage);
        expect(ResponseSchema.questions[0].helpText).toContain('Dues Grace Period');
        expect(serialized).not.toContain('SECRET_FINDING_173_RATIONALE');
        expect(serialized).not.toContain('SECRET_FINDING_173_QUOTE');
        expect(serialized).not.toContain('GPT-6.2 Sol');
        expect(serialized).not.toContain('0.94');
        expect(serialized).not.toContain('Passage not found:');

        // 4. Structured search terms & helper linear-time ReDoS safety check.
        const edgeTerms = BuildAuditSearchTerms({
            ItemKind: 'edge',
            Label: 'Unparsed Arbitrary Display Label',
            EdgeSourceName: 'Billing Guide',
            EdgeTypeName: 'Describes',
            EdgeTargetName: 'Dues Grace Period',
        });
        expect(edgeTerms).toEqual(['Billing Guide', 'Dues Grace Period', 'Describes']);

        const longDoc = `${'Introductory filler text. '.repeat(200)}Target section mentions Dues Grace Period in detail.${' Trailing filler text.'.repeat(200)}`;
        const centered = ExtractSourcePassageForAuditItem(longDoc, edgeTerms, 240);
        expect(centered).not.toBeNull();
        expect(centered).toContain('Dues Grace Period');
        expect(ExtractSourcePassageForAuditItem(longDoc, ['Nonexistent Governance Rule'], 240)).toBeNull();

        const adversarial = `${'['.repeat(5000)}${'\t'.repeat(5000)}`;
        const t0 = Date.now();
        expect(ExtractSourcePassageForAuditItem(longDoc, [adversarial], 240)).toBeNull();
        expect(SelectSectionForJudgedItem(multiSectionDoc, { ItemKind: 'concept', Name: adversarial })).toEqual({
            Found: false,
            Passage: '',
            MatchMethod: 'not-found',
            MissingParts: [adversarial.trim()],
        });
        expect(Date.now() - t0).toBeLessThan(100);
    });

    it('displays SourcePassageMatchMethod & structured SourceEndpointMatch/TargetEndpointMatch clearly in audit RequestText and helpText, and succeeds cleanly on the real committed wave1b-judged-precision.json (Findings 173, 189, 196)', () => {
        expect(FormatSourcePassageMatchNote('synonym', 'Derived Agent')).toBe('Matched via synonym: "Derived Agent"');
        expect(FormatSourcePassageMatchNote('entity-name', 'AIPromptRun')).toBe('Matched via entity name: "AIPromptRun"');
        expect(FormatSourcePassageMatchNote('extracted-section', '1. The mental model')).toBe(
            'Extracted from section: "1. The mental model"',
        );
        expect(FormatSourcePassageMatchNote('exact', 'Dues Grace Period')).toBe('Name found: "Dues Grace Period"');
        expect(FormatSourcePassageMatchNote('exact')).toBe('Name found');
        // Finding 196: structured endpoint fields handle terms containing '") + target (' without string scanning
        expect(
            FormatSourcePassageMatchNote(
                'extracted-section',
                undefined,
                { MatchMethod: 'entity-name', MatchedTerm: 'AIPromptRun (") + target (literal)' },
                { MatchMethod: 'extracted-section', MatchedTerm: '2. Cross-record invariants' },
            ),
        ).toBe(
            'Source: Matched via entity name: "AIPromptRun (") + target (literal)"; Target: Extracted from section: "2. Cross-record invariants"',
        );
        expect(
            FormatSourcePassageMatchNote(
                'entity-name',
                undefined,
                { MatchMethod: 'entity-name', MatchedTerm: 'AIPromptRun' },
                { MatchMethod: 'exact', MatchedTerm: 'Unpriced Runs' },
            ),
        ).toBe('Source: Matched via entity name: "AIPromptRun"; Target: Name found: "Unpriced Runs"');

        const base = makeSnapshot();
        const annotatedSnapshot = makeSnapshot({
            Verdicts: base.Verdicts.map((v, idx) =>
                idx === 0
                    ? { ...v, SourcePassageMatchMethod: 'synonym' as const, SourcePassageMatchedTerm: 'Derived Agent' }
                    : idx === 2
                      ? {
                            ...v,
                            SourcePassageMatchMethod: 'extracted-section' as const,
                            SourcePassageMatchedTerm: 'source (entity-name: "BillingGuide") + target (extracted-section: "Billing Guide > Grace Period")',
                            SourceEndpointMatch: { MatchMethod: 'entity-name' as const, MatchedTerm: 'BillingGuide' },
                            TargetEndpointMatch: { MatchMethod: 'extracted-section' as const, MatchedTerm: 'Billing Guide > Grace Period' },
                        }
                      : v,
            ),
        });
        const annotatedItems = BuildBlindAuditSampleItems(annotatedSnapshot);
        const { RequestText, ResponseSchema } = BuildJudgedPrecisionAuditFormAndRequest(annotatedSnapshot, annotatedItems);
        expect(RequestText).toContain('Matched via synonym: "Derived Agent"');
        expect(RequestText).toContain('Source: Matched via entity name: "BillingGuide"; Target: Extracted from section: "Billing Guide > Grace Period"');
        expect(ResponseSchema.questions[0].helpText).toContain('Matched via synonym: "Derived Agent"');
        expect(ResponseSchema.questions[1].helpText).toContain('Source: Matched via entity name: "BillingGuide"; Target: Extracted from section: "Billing Guide > Grace Period"');

        // Real committed wave1b-judged-precision.json must build 20/20 grounded audit items cleanly with ZERO missing passages.
        const realSnapshotPath = resolve(__dirname, '../../../evaluation/gold-set/wave1b-judged-precision.json');
        const realSnapshot = JSON.parse(readFileSync(realSnapshotPath, 'utf8')) as JudgedPrecisionSnapshot;
        expect(realSnapshot.SchemaVersion).toBe(JUDGED_PRECISION_SCHEMA_VERSION);
        expect(realSnapshot.MissingPassageCount).toBe(0);
        const realAuditItems = BuildBlindAuditSampleItems(realSnapshot);
        expect(realAuditItems).toHaveLength(20);
        for (const item of realAuditItems) {
            expect(item.SourcePassageFound).toBe(true);
            expect(item.DocumentPassage.trim().length).toBeGreaterThan(0);
            expect(item.SourcePassageMatchMethod).toBeDefined();
            expect(item.SourcePassageMatchMethod).not.toBe('not-found');
            expect(item.SourcePassageMatchedTerm?.trim().length).toBeGreaterThan(0);
        }
        const realBuilt = BuildJudgedPrecisionAuditFormAndRequest(realSnapshot, realAuditItems);
        expect(realBuilt.ResponseSchema.questions).toHaveLength(20);
    });
});
