/**
 * @fileoverview D69 Human Spot-Audit via `MJ: AI Agent Requests`.
 *
 * Per Sponsor Rulings D49 & D69:
 *   - Every D49 cross-vendor judged precision run selects a seeded 20% human spot-audit sample
 *     (`HumanAuditSampleIndices`).
 *   - Rather than tracking human audits outside the product, {@link RaiseJudgedPrecisionAuditRequest}
 *     creates one `MJ: AI Agent Requests` row owned by the `Canon Reviewer` agent under request
 *     type `Canon Judged Precision Audit`.
 *   - The request presents each sampled concept or edge alongside its source document passage
 *     and **STRICTLY OMITS** the AI judge's verdict (`Supported`, `Confidence`, `Rationale`,
 *     `EvidenceQuote`) so the person evaluates independently (blind spot-audit).
 *   - {@link ReadJudgedPrecisionAuditReport} reads the answered request's `ResponseData` against
 *     its `ResponseSchema`, reports person verdicts and person-vs-judge agreement, and until
 *     every sampled item is answered reports judged precision as **"not yet checked by a person"**
 *     and `MeetsTargetEligible: false` (never claiming the D50 target is met before human audit).
 *
 * @module @memberjunction/content-pipeline
 */

import { CompositeKey, IMetadataProvider, RunView, UserInfo } from '@memberjunction/core';
import type { AgentResponseForm, FormQuestion } from '@memberjunction/ai-core-plus';
import type {
    MJAIAgentEntity,
    MJAIAgentRequestEntity,
    MJAIAgentRequestTypeEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, SafeJSONParse } from '@memberjunction/global';
import {
    type JudgedItemVerdict,
    type JudgedPrecisionSnapshot,
    RoundEvaluationMetric,
} from './ModelTierConfig.js';

/** Metadata name of the Canon agent that owns D69 audit requests (`metadata/agents/.canon-reviewer-agent.json`). */
export const CANON_REVIEWER_AGENT_NAME = 'Canon Reviewer';

/** Metadata name of the D69 audit request type (`metadata/agent-request-types/.canon-audit-request-type.json`). */
export const CANON_AUDIT_REQUEST_TYPE_NAME = 'Canon Judged Precision Audit';

/** Maximum characters of source document passage excerpt embedded per audit item in the form help text. */
const MAX_PASSAGE_EXCERPT_CHARS = 1_200; // Keeps 20-item AgentResponseForm readable in MJ's inbox UI

/** Maximum characters of source document passage included per item in the markdown request body. */
const MAX_REQUEST_BODY_PASSAGE_CHARS = 2_400; // Provides full surrounding context without bloating the request row

/** Default request priority for D69 human spot-audit tasks (1–100 scale, 50 = Normal). */
const DEFAULT_AUDIT_REQUEST_PRIORITY = 50; // Standard normal priority matching MJ: AI Agent Requests default

/** Stable answer values stored in `MJAIAgentRequest.ResponseData` for each sampled item. */
export type AuditAnswerValue = 'supported' | 'unsupported';

/** One blind human spot-audit item (never carries the AI judge's verdict or rationale). */
export interface BlindAuditSampleItem {
    readonly VerdictIndex: number;
    readonly QuestionID: string;
    readonly DocumentID: string;
    readonly DocumentTitle: string;
    readonly ItemKind: 'concept' | 'edge';
    readonly Label: string;
    readonly DetailsSummary: string;
    readonly DocumentPassage: string;
}

/** Input for building or raising a D69 human spot-audit request. */
export interface RaiseJudgedPrecisionAuditRequestInput {
    readonly Snapshot: JudgedPrecisionSnapshot;
    /** Document text lookup keyed by `DocumentID` (used to present the source passage to the person). */
    readonly DocumentTextsByID: ReadonlyMap<string, string>;
    /** Optional document title lookup keyed by `DocumentID`. */
    readonly DocumentTitlesByID?: ReadonlyMap<string, string>;
    /** Optional user ID to assign the request to (`null` leaves it in the general steward inbox). */
    readonly RequestForUserID?: string | null;
    /** Optional request priority override (defaults to 50 / Normal). */
    readonly Priority?: number;
}

/** Result returned after raising a D69 `MJ: AI Agent Requests` row. */
export interface RaisedJudgedPrecisionAuditRequest {
    readonly RequestID: string;
    readonly AgentID: string;
    readonly RequestTypeID: string;
    readonly SampleCount: number;
    readonly QuestionIDs: readonly string[];
    readonly RequestText: string;
    readonly ResponseSchema: AgentResponseForm;
}

/** Per-item comparison between a person's blind audit verdict and the AI judge's verdict. */
export interface HumanJudgeItemComparison {
    readonly VerdictIndex: number;
    readonly QuestionID: string;
    readonly DocumentID: string;
    readonly ItemKind: 'concept' | 'edge';
    readonly Label: string;
    readonly PersonSupported: boolean;
    readonly JudgeSupported: boolean;
    readonly Agreed: boolean;
}

/** D69 human spot-audit evaluation report derived from an `MJ: AI Agent Requests` row. */
export interface JudgedPrecisionHumanAuditReport {
    readonly RequestID: string | null;
    readonly RequestStatus: MJAIAgentRequestEntity['Status'] | 'NotRaised';
    readonly AuditStatus: 'pending' | 'completed';
    /** True ONLY when a person has answered every item in the seeded audit sample (D69). */
    readonly CheckedByPerson: boolean;
    /** True ONLY when `CheckedByPerson === true` — prevents reporting target-met before human audit. */
    readonly MeetsTargetEligible: boolean;
    /** Explicit human-readable status message ("not yet checked by a person" when pending). */
    readonly StatusMessage: string;
    readonly RequiredSampleCount: number;
    readonly AnsweredCount: number;
    readonly PersonSupportedCount: number;
    readonly PersonUnsupportedCount: number;
    readonly PersonJudgedPrecision: number | null;
    readonly JudgeAgreementCount: number;
    readonly JudgeAgreementRate: number | null;
    readonly RespondedByUserID: string | null;
    readonly RespondedAtIso: string | null;
    readonly Comparisons: readonly HumanJudgeItemComparison[];
}

/** Builds the deterministic `ResponseSchema` question ID for a 0-based `Verdicts` index. */
export function BuildAuditQuestionID(verdictIndex: number): string {
    return `audit_item_${verdictIndex}`;
}

/**
 * Extracts a focused source document passage around a concept/edge label for blind human review.
 * Never inspects or includes any judge fields (`Supported`, `Confidence`, `Rationale`, `EvidenceQuote`).
 */
export function ExtractSourcePassageForAuditItem(
    documentText: string,
    label: string,
    maxChars: number,
): string {
    const trimmed = documentText.trim();
    if (trimmed.length <= maxChars) {
        return trimmed;
    }
    const lowerText = trimmed.toLowerCase();
    const needles = label
        .split(/\s*->\s*|\s*\[[^\]]*\]\s*/g)
        .map((part) => part.trim().toLowerCase())
        .filter((part) => part.length >= 3);

    let hitIndex = -1;
    for (const needle of needles) {
        const idx = lowerText.indexOf(needle);
        if (idx >= 0) {
            hitIndex = idx;
            break;
        }
    }
    if (hitIndex < 0) {
        return `${trimmed.slice(0, maxChars)}…`;
    }
    const half = Math.floor(maxChars / 2);
    const start = Math.max(0, hitIndex - half);
    const end = Math.min(trimmed.length, start + maxChars);
    const prefix = start > 0 ? '…' : '';
    const suffix = end < trimmed.length ? '…' : '';
    return `${prefix}${trimmed.slice(start, end)}${suffix}`;
}

/**
 * Builds the blind audit sample items from a {@link JudgedPrecisionSnapshot}.
 * Strictly strips all AI judge verdict fields (`Supported`, `Confidence`, `Rationale`, `EvidenceQuote`).
 */
export function BuildBlindAuditSampleItems(
    snapshot: JudgedPrecisionSnapshot,
    documentTextsByID: ReadonlyMap<string, string>,
    documentTitlesByID?: ReadonlyMap<string, string>,
): BlindAuditSampleItem[] {
    const items: BlindAuditSampleItem[] = [];
    for (const index of snapshot.HumanAuditSampleIndices) {
        const verdict: JudgedItemVerdict | undefined = snapshot.Verdicts[index];
        if (!verdict) {
            throw new Error(
                `D69 audit sample index ${index} is out of bounds for snapshot with ${snapshot.Verdicts.length} verdict(s).`,
            );
        }
        const rawDoc = documentTextsByID.get(verdict.DocumentID) ?? '';
        const docTitle = documentTitlesByID?.get(verdict.DocumentID) ?? verdict.DocumentID;
        items.push({
            VerdictIndex: index,
            QuestionID: BuildAuditQuestionID(index),
            DocumentID: verdict.DocumentID,
            DocumentTitle: docTitle,
            ItemKind: verdict.ItemKind,
            Label: verdict.Label,
            DetailsSummary: verdict.DetailsSummary,
            DocumentPassage: ExtractSourcePassageForAuditItem(rawDoc, verdict.Label, MAX_REQUEST_BODY_PASSAGE_CHARS),
        });
    }
    return items;
}

/**
 * Builds the `AgentResponseForm` (`ResponseSchema`) and markdown `Request` body for a D69
 * blind human spot-audit request. Strictly omits the AI judge's verdict, confidence, and rationale.
 */
export function BuildJudgedPrecisionAuditFormAndRequest(
    snapshot: JudgedPrecisionSnapshot,
    items: readonly BlindAuditSampleItem[],
): { readonly RequestText: string; readonly ResponseSchema: AgentResponseForm } {
    const questions: FormQuestion[] = items.map((item, position) => {
        const excerpt = ExtractSourcePassageForAuditItem(item.DocumentPassage, item.Label, MAX_PASSAGE_EXCERPT_CHARS);
        return {
            id: item.QuestionID,
            label: `${position + 1}/${items.length} [${item.ItemKind.toUpperCase()}] ${item.Label} (${item.DocumentTitle})`,
            helpText: `Claim: ${item.DetailsSummary}\n\nSource passage:\n${excerpt}`,
            required: true,
            widthHint: 'wide',
            type: {
                type: 'buttongroup',
                options: [
                    { value: 'supported', label: 'Supported' },
                    { value: 'unsupported', label: 'Not Supported' },
                ],
            },
        };
    });

    const responseSchema: AgentResponseForm = {
        title: `Canon D49 Blind Spot-Audit (${snapshot.ExtractorTier} — ${items.length} items)`,
        description:
            'Independently verify whether each extracted concept or semantic edge is directly substantiated by its source document passage. AI judge verdicts are intentionally hidden (D69).',
        submitLabel: 'Submit Audit Verdicts',
        questions,
    };

    const lines: string[] = [
        `# Canon D49 Blind Human Spot-Audit (${snapshot.ExtractorTier})`,
        '',
        `- **Evaluated At:** ${snapshot.EvaluatedAtIso}`,
        `- **Extractor:** ${snapshot.ExtractorModelName} (${snapshot.ExtractorVendorName})`,
        `- **Sample Seed:** \`${snapshot.SampleSeed}\``,
        `- **Sample Size:** ${items.length} item(s) (${Math.round(snapshot.HumanAuditRequiredShare * 100)}% of ${snapshot.TotalEvaluatedCount} judged items)`,
        '',
        '> AI judge verdicts are intentionally omitted (D69). Answer Supported or Not Supported for every item in the response form.',
        '',
    ];

    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        lines.push(`## Item ${i + 1}: [${item.ItemKind}] ${item.Label}`);
        lines.push(`- **Document:** ${item.DocumentTitle} (\`${item.DocumentID}\`)`);
        lines.push(`- **Question ID:** \`${item.QuestionID}\``);
        lines.push(`- **Extracted Claim:** ${item.DetailsSummary}`);
        lines.push('');
        lines.push('**Source Passage:**');
        lines.push('```text');
        lines.push(item.DocumentPassage);
        lines.push('```');
        lines.push('');
    }

    return {
        RequestText: lines.join('\n'),
        ResponseSchema: responseSchema,
    };
}

/**
 * Raises one `MJ: AI Agent Requests` row for the D69 blind human spot-audit sample, owned by
 * the `Canon Reviewer` agent under request type `Canon Judged Precision Audit`.
 */
export async function RaiseJudgedPrecisionAuditRequest(
    input: RaiseJudgedPrecisionAuditRequestInput,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<RaisedJudgedPrecisionAuditRequest> {
    const items = BuildBlindAuditSampleItems(input.Snapshot, input.DocumentTextsByID, input.DocumentTitlesByID);
    if (items.length === 0) {
        throw new Error('Cannot raise a D69 audit request when HumanAuditSampleIndices is empty.');
    }

    const rv = RunView.FromMetadataProvider(provider);
    const [agentRes, typeRes] = await Promise.all([
        rv.RunView<Pick<MJAIAgentEntity, 'ID' | 'Name'>>(
            {
                EntityName: 'MJ: AI Agents',
                Fields: ['ID', 'Name'],
                ExtraFilter: `Name = '${EscapeSQLString(CANON_REVIEWER_AGENT_NAME)}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser,
        ),
        rv.RunView<Pick<MJAIAgentRequestTypeEntity, 'ID' | 'Name'>>(
            {
                EntityName: 'MJ: AI Agent Request Types',
                Fields: ['ID', 'Name'],
                ExtraFilter: `Name = '${EscapeSQLString(CANON_AUDIT_REQUEST_TYPE_NAME)}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser,
        ),
    ]);

    if (!agentRes.Success || !agentRes.Results || agentRes.Results.length === 0) {
        throw new Error(
            `D69 audit request requires metadata agent '${CANON_REVIEWER_AGENT_NAME}' in 'MJ: AI Agents'${agentRes.ErrorMessage ? `: ${agentRes.ErrorMessage}` : ''}.`,
        );
    }
    if (!typeRes.Success || !typeRes.Results || typeRes.Results.length === 0) {
        throw new Error(
            `D69 audit request requires metadata request type '${CANON_AUDIT_REQUEST_TYPE_NAME}' in 'MJ: AI Agent Request Types'${typeRes.ErrorMessage ? `: ${typeRes.ErrorMessage}` : ''}.`,
        );
    }

    const agentID = agentRes.Results[0].ID;
    const requestTypeID = typeRes.Results[0].ID;
    const { RequestText, ResponseSchema } = BuildJudgedPrecisionAuditFormAndRequest(input.Snapshot, items);

    const requestEntity = await provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', contextUser);
    requestEntity.NewRecord();
    requestEntity.AgentID = agentID;
    requestEntity.RequestTypeID = requestTypeID;
    requestEntity.RequestedAt = new Date();
    requestEntity.Status = 'Requested';
    requestEntity.Priority = input.Priority ?? DEFAULT_AUDIT_REQUEST_PRIORITY;
    requestEntity.RequestForUserID = input.RequestForUserID ?? null;
    requestEntity.Request = RequestText;
    requestEntity.ResponseSchema = JSON.stringify(ResponseSchema);

    const saved = await requestEntity.Save();
    if (!saved) {
        throw new Error(
            `Failed to save D69 MJ: AI Agent Requests row: ${requestEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
    }

    return {
        RequestID: requestEntity.ID,
        AgentID: agentID,
        RequestTypeID: requestTypeID,
        SampleCount: items.length,
        QuestionIDs: items.map((item) => item.QuestionID),
        RequestText,
        ResponseSchema,
    };
}

/**
 * Computes the D69 human audit report from a {@link JudgedPrecisionSnapshot} and an `MJ: AI Agent Requests`
 * record (or `null` if no request has been raised yet).
 *
 * Until the request is answered with valid verdicts for every sampled item, returns:
 *   - `AuditStatus: 'pending'`
 *   - `CheckedByPerson: false`
 *   - `MeetsTargetEligible: false`
 *   - `StatusMessage` containing `"not yet checked by a person"`.
 */
export function EvaluateJudgedPrecisionAuditResponse(
    snapshot: JudgedPrecisionSnapshot,
    request: Pick<
        MJAIAgentRequestEntity,
        'ID' | 'Status' | 'ResponseData' | 'ResponseByUserID' | 'RespondedAt'
    > | null,
): JudgedPrecisionHumanAuditReport {
    const requiredCount = snapshot.HumanAuditSampleIndices.length;
    if (!request) {
        return {
            RequestID: null,
            RequestStatus: 'NotRaised',
            AuditStatus: 'pending',
            CheckedByPerson: false,
            MeetsTargetEligible: false,
            StatusMessage: `Judged precision is not yet checked by a person (no D69 MJ: AI Agent Requests row raised for ${requiredCount} audit item(s)).`,
            RequiredSampleCount: requiredCount,
            AnsweredCount: 0,
            PersonSupportedCount: 0,
            PersonUnsupportedCount: 0,
            PersonJudgedPrecision: null,
            JudgeAgreementCount: 0,
            JudgeAgreementRate: null,
            RespondedByUserID: null,
            RespondedAtIso: null,
            Comparisons: [],
        };
    }

    const answeredStatuses: ReadonlySet<MJAIAgentRequestEntity['Status']> = new Set(['Responded', 'Approved']);
    const parsedResponse = request.ResponseData
        ? SafeJSONParse<Record<string, string | boolean | null | undefined>>(request.ResponseData)
        : null;

    const comparisons: HumanJudgeItemComparison[] = [];
    if (answeredStatuses.has(request.Status) && parsedResponse && typeof parsedResponse === 'object' && !Array.isArray(parsedResponse)) {
        for (const index of snapshot.HumanAuditSampleIndices) {
            const verdict = snapshot.Verdicts[index];
            if (!verdict) {
                continue;
            }
            const questionID = BuildAuditQuestionID(index);
            const parsedBool = parseAuditAnswerBoolean(parsedResponse[questionID]);
            if (parsedBool === null) {
                continue;
            }
            comparisons.push({
                VerdictIndex: index,
                QuestionID: questionID,
                DocumentID: verdict.DocumentID,
                ItemKind: verdict.ItemKind,
                Label: verdict.Label,
                PersonSupported: parsedBool,
                JudgeSupported: verdict.Supported,
                Agreed: parsedBool === verdict.Supported,
            });
        }
    }

    const complete = requiredCount > 0 && comparisons.length === requiredCount;
    const personSupportedCount = comparisons.filter((c) => c.PersonSupported).length;
    const personUnsupportedCount = comparisons.length - personSupportedCount;
    const judgeAgreementCount = comparisons.filter((c) => c.Agreed).length;
    const respondedAtIso = request.RespondedAt instanceof Date
        ? request.RespondedAt.toISOString()
        : (typeof request.RespondedAt === 'string' ? request.RespondedAt : null);

    if (!complete) {
        return {
            RequestID: request.ID,
            RequestStatus: request.Status,
            AuditStatus: 'pending',
            CheckedByPerson: false,
            MeetsTargetEligible: false,
            StatusMessage:
                `Judged precision is not yet checked by a person ` +
                `(MJ: AI Agent Requests '${request.ID}' is '${request.Status}', ${comparisons.length}/${requiredCount} audit item(s) answered).`,
            RequiredSampleCount: requiredCount,
            AnsweredCount: comparisons.length,
            PersonSupportedCount: personSupportedCount,
            PersonUnsupportedCount: personUnsupportedCount,
            PersonJudgedPrecision: null,
            JudgeAgreementCount: judgeAgreementCount,
            JudgeAgreementRate: null,
            RespondedByUserID: request.ResponseByUserID ?? null,
            RespondedAtIso: respondedAtIso,
            Comparisons: comparisons,
        };
    }

    const personPrecision = RoundEvaluationMetric(personSupportedCount / comparisons.length);
    const agreementRate = RoundEvaluationMetric(judgeAgreementCount / comparisons.length);
    return {
        RequestID: request.ID,
        RequestStatus: request.Status,
        AuditStatus: 'completed',
        CheckedByPerson: true,
        MeetsTargetEligible: true,
        StatusMessage:
            `Human spot-audit complete (${comparisons.length}/${requiredCount} items): ` +
            `person precision ${personSupportedCount}/${comparisons.length} (${personPrecision.toFixed(4)}), ` +
            `person-vs-judge agreement ${judgeAgreementCount}/${comparisons.length} (${agreementRate.toFixed(4)}).`,
        RequiredSampleCount: requiredCount,
        AnsweredCount: comparisons.length,
        PersonSupportedCount: personSupportedCount,
        PersonUnsupportedCount: personUnsupportedCount,
        PersonJudgedPrecision: personPrecision,
        JudgeAgreementCount: judgeAgreementCount,
        JudgeAgreementRate: agreementRate,
        RespondedByUserID: request.ResponseByUserID ?? null,
        RespondedAtIso: respondedAtIso,
        Comparisons: comparisons,
    };
}

/** Loads an `MJ: AI Agent Requests` row by ID and evaluates it against `snapshot` (D69). */
export async function ReadJudgedPrecisionAuditReport(
    snapshot: JudgedPrecisionSnapshot,
    requestID: string | null | undefined,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<JudgedPrecisionHumanAuditReport> {
    if (!requestID || requestID.trim().length === 0) {
        return EvaluateJudgedPrecisionAuditResponse(snapshot, null);
    }
    const entity = await provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', contextUser);
    const loaded = await entity.InnerLoad(CompositeKey.FromID(requestID)); // first-pk-ok: single PK ID
    if (!loaded) {
        throw new Error(`D69 MJ: AI Agent Requests row '${requestID}' could not be loaded.`);
    }
    return EvaluateJudgedPrecisionAuditResponse(snapshot, entity);
}

function parseAuditAnswerBoolean(raw: string | boolean | null | undefined): boolean | null {
    if (typeof raw === 'boolean') {
        return raw;
    }
    if (typeof raw === 'string') {
        const normalized = raw.trim().toLowerCase();
        if (normalized === 'supported' || normalized === 'true' || normalized === 'yes') {
            return true;
        }
        if (normalized === 'unsupported' || normalized === 'not supported' || normalized === 'false' || normalized === 'no') {
            return false;
        }
    }
    return null;
}
