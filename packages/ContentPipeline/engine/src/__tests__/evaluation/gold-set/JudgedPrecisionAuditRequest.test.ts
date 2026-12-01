import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJAIAgentRequestEntity } from '@memberjunction/core-entities';
import {
    BuildAuditQuestionID,
    BuildBlindAuditSampleItems,
    BuildJudgedPrecisionAuditFormAndRequest,
    CANON_AUDIT_REQUEST_TYPE_NAME,
    CANON_REVIEWER_AGENT_NAME,
    EvaluateJudgedPrecisionAuditResponse,
    RaiseJudgedPrecisionAuditRequest,
    ReadJudgedPrecisionAuditReport,
} from '../../../evaluation/gold-set/JudgedPrecisionAuditRequest.js';
import type { JudgedPrecisionSnapshot } from '../../../evaluation/gold-set/ModelTierConfig.js';

const MOCK_USER = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Steward' } as UserInfo;
const AGENT_ID = '8CC7BB7B-AA0A-4AE7-A9A0-261E4DE2A411';
const REQ_TYPE_ID = '0F490110-3A9D-4073-8093-97B077F40A15';
const REQ_ID = '99999999-9999-4999-8999-999999999999';

function makeSnapshot(): JudgedPrecisionSnapshot {
    return {
        SchemaVersion: 'canon-wave1b-judged-precision/v1',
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
        TotalJudgeCostUSD: 0.05,
        JudgeCostUnknown: false,
        PromptRunIDs: ['pr-1', 'pr-2', 'pr-3'],
        Verdicts: [
            {
                DocumentID: 'doc-1',
                ItemKind: 'concept',
                Label: 'Dues Grace Period',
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
                Label: 'Billing Guide -> Dues Grace Period [Describes]',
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
    };
}

function asProvider(stub: Pick<IMetadataProvider, 'GetEntityObject'> & Partial<Pick<IMetadataProvider, 'RunView'>>): IMetadataProvider {
    return stub as IMetadataProvider;
}

describe('D69 JudgedPrecisionAuditRequest (MJ: AI Agent Requests)', () => {
    it('builds a blind audit form and request body containing document passages and ZERO judge verdicts or rationales', () => {
        const snapshot = makeSnapshot();
        const docs = new Map<string, string>([
            ['doc-1', 'Section 1: Members receive a 60-day Dues Grace Period after invoice issuance.'],
            ['doc-2', 'The Billing Guide explains the Dues Grace Period and renewal rules.'],
        ]);
        const items = BuildBlindAuditSampleItems(snapshot, docs);
        expect(items).toHaveLength(2);
        expect(items.map((i) => i.VerdictIndex)).toEqual([0, 2]);

        const { RequestText, ResponseSchema } = BuildJudgedPrecisionAuditFormAndRequest(snapshot, items);
        expect(ResponseSchema.questions).toHaveLength(2);
        expect(ResponseSchema.questions[0].id).toBe(BuildAuditQuestionID(0));
        expect(ResponseSchema.questions[1].id).toBe(BuildAuditQuestionID(2));
        expect(RequestText).toContain('60-day Dues Grace Period');
        expect(RequestText).toContain('Billing Guide explains the Dues Grace Period');

        const serialized = `${RequestText}\n${JSON.stringify(ResponseSchema)}`;
        expect(serialized).not.toContain('SECRET_JUDGE_RATIONALE_ITEM_0');
        expect(serialized).not.toContain('SECRET_JUDGE_QUOTE_ITEM_0');
        expect(serialized).not.toContain('SECRET_JUDGE_RATIONALE_ITEM_2');
        expect(serialized).not.toContain('SECRET_JUDGE_QUOTE_ITEM_2');
        expect(serialized).not.toContain('GPT-6.2 Sol');
        expect(serialized).not.toContain('0.96');
        expect(serialized).not.toContain('0.92');
    });

    it('raises an MJ: AI Agent Requests row owned by Canon Reviewer with request type Canon Judged Precision Audit', async () => {
        const snapshot = makeSnapshot();
        const savedRecord: Partial<MJAIAgentRequestEntity> = { ID: REQ_ID };
        const saveMock = vi.fn().mockResolvedValue(true);
        const provider = asProvider({
            RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: AI Agents') {
                    return { Success: true, Results: [{ ID: AGENT_ID, Name: CANON_REVIEWER_AGENT_NAME }] };
                }
                if (params.EntityName === 'MJ: AI Agent Request Types') {
                    return { Success: true, Results: [{ ID: REQ_TYPE_ID, Name: CANON_AUDIT_REQUEST_TYPE_NAME }] };
                }
                return { Success: true, Results: [] };
            }),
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

        const raised = await RaiseJudgedPrecisionAuditRequest(
            {
                Snapshot: snapshot,
                DocumentTextsByID: new Map([
                    ['doc-1', 'Members receive a 60-day Dues Grace Period.'],
                    ['doc-2', 'Billing Guide describes Dues Grace Period.'],
                ]),
            },
            MOCK_USER,
            provider,
        );

        expect(saveMock).toHaveBeenCalledTimes(1);
        expect(raised.RequestID).toBe(REQ_ID);
        expect(raised.AgentID).toBe(AGENT_ID);
        expect(raised.RequestTypeID).toBe(REQ_TYPE_ID);
        expect(savedRecord.Status).toBe('Requested');
        expect(savedRecord.ResponseSchema).toContain(BuildAuditQuestionID(0));
        expect(savedRecord.Request).not.toContain('SECRET_JUDGE_RATIONALE_ITEM_0');
    });

    it('reports "not yet checked by a person" and MeetsTargetEligible=false until every sampled item is answered, then computes person verdicts and judge agreement', async () => {
        const snapshot = makeSnapshot();

        // Unraised -> pending & ineligible
        const unraised = EvaluateJudgedPrecisionAuditResponse(snapshot, null);
        expect(unraised.CheckedByPerson).toBe(false);
        expect(unraised.MeetsTargetEligible).toBe(false);
        expect(unraised.StatusMessage.toLowerCase()).toContain('not yet checked by a person');

        // Requested (unanswered) -> pending & ineligible
        const requested = EvaluateJudgedPrecisionAuditResponse(snapshot, {
            ID: REQ_ID,
            Status: 'Requested',
            ResponseData: null,
            ResponseByUserID: null,
            RespondedAt: null,
        });
        expect(requested.CheckedByPerson).toBe(false);
        expect(requested.MeetsTargetEligible).toBe(false);
        expect(requested.StatusMessage.toLowerCase()).toContain('not yet checked by a person');

        // Answered -> completed, reports person verdicts + agreement with judge
        const respondedAt = new Date('2026-11-30T23:30:00.000Z');
        const loadedEntity = {
            ID: REQ_ID,
            Status: 'Responded' as const,
            ResponseData: JSON.stringify({
                [BuildAuditQuestionID(0)]: 'supported',
                [BuildAuditQuestionID(2)]: 'unsupported',
            }),
            ResponseByUserID: MOCK_USER.ID,
            RespondedAt: respondedAt,
            InnerLoad: vi.fn().mockResolvedValue(true),
        };
        const provider = asProvider({
            GetEntityObject: vi.fn().mockResolvedValue(loadedEntity),
        });

        const completed = await ReadJudgedPrecisionAuditReport(snapshot, REQ_ID, MOCK_USER, provider);
        expect(completed.CheckedByPerson).toBe(true);
        expect(completed.MeetsTargetEligible).toBe(true);
        expect(completed.AuditStatus).toBe('completed');
        expect(completed.PersonSupportedCount).toBe(1);
        expect(completed.PersonUnsupportedCount).toBe(1);
        expect(completed.PersonJudgedPrecision).toBe(0.5);
        expect(completed.JudgeAgreementCount).toBe(1);
        expect(completed.JudgeAgreementRate).toBe(0.5);
        expect(completed.Comparisons).toHaveLength(2);
    });
});
