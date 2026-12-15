/**
 * @fileoverview D69 Human Spot-Audit via `MJ: AI Agent Requests`.
 * Selects the seeded 20% blind human spot-audit sample (`HumanAuditSampleIndices`), raises an
 * `MJ: AI Agent Requests` row owned by `Canon Reviewer` (`Canon Judged Precision Audit`) omitting all
 * AI judge verdict fields, embeds {@link AuditSampleIdentity} in `ResponseSchema`, and validates
 * responses strictly (`'supported'` | `'unsupported'`) — reporting "not yet checked by a person"
 * (`MeetsTargetEligible: false`) until every sampled item is validly answered.
 * @module @memberjunction/content-pipeline
 */

import { createHash } from 'node:crypto';
import { CompositeKey, IMetadataProvider, RunView, ServerOperationScopeManager, UserInfo } from '@memberjunction/core';
import type { AgentResponseForm, ChoiceQuestionType, FormQuestion } from '@memberjunction/ai-core-plus';
import {
    AGENT_REQUESTS_ENTITY,
    GRAPH_GOVERNANCE_REQUEST_CREATE_OPERATION,
    StampServerCreatedCanonGovernanceSchema,
    type MJAIAgentEntity,
    type MJAIAgentRequestEntity,
    type MJAIAgentRequestTypeEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import {
    JUDGED_PRECISION_SCHEMA_VERSION,
    type JudgedItemVerdict,
    type JudgedPrecisionSnapshot,
    type SourcePassageEndpointMatch,
    type SourcePassageMatchMethod,
    RoundEvaluationMetric,
} from './ModelTierConfig.js';

/** Metadata name of the Canon agent that owns D69 audit requests (`metadata/agents/.canon-reviewer-agent.json`). */
export const CANON_REVIEWER_AGENT_NAME = 'Canon Reviewer';

/** Metadata name of the D69 audit request type (`metadata/agent-request-types/.canon-audit-request-type.json`). */
export const CANON_AUDIT_REQUEST_TYPE_NAME = 'Canon Judged Precision Audit';

/** Schema version for the canonical sample identity embedded in D69 audit requests. */
export const AUDIT_SAMPLE_IDENTITY_SCHEMA_VERSION = 'canon-d69-audit-sample/v1' as const;

/** Maximum characters of source document passage excerpt embedded per audit item in the form help text. */
const MAX_PASSAGE_EXCERPT_CHARS = 1_200; // Keeps 20-item AgentResponseForm readable in MJ's inbox UI

/** Default request priority for D69 human spot-audit tasks (1–100 scale, 50 = Normal). */
const DEFAULT_AUDIT_REQUEST_PRIORITY = 50; // Standard normal priority matching MJ: AI Agent Requests default

/** Minimum token length used when searching source text to center a passage excerpt. */
const MIN_PASSAGE_NEEDLE_CHARS = 3; // Avoids matching 1–2 letter articles or connectors when centering passages

/** Stable answer values stored in `MJAIAgentRequest.ResponseData` for each sampled item. */
export type AuditAnswerValue = 'supported' | 'unsupported';

const VALID_AUDIT_ANSWER_VALUES: ReadonlySet<string> = new Set<AuditAnswerValue>(['supported', 'unsupported']);

const CHOICE_QUESTION_TYPES: ReadonlySet<ChoiceQuestionType['type']> = new Set<ChoiceQuestionType['type']>([
    'buttongroup',
    'radio',
    'dropdown',
    'checkbox',
]);

type JsonPrimitive = string | number | boolean | null;
type JsonValue = JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/**
 * Canonical sample identity binding an `MJ: AI Agent Requests` row to one exact
 * {@link JudgedPrecisionSnapshot} audit sample (without revealing any AI judge verdicts).
 */
export interface AuditSampleIdentity {
    readonly SchemaVersion: typeof AUDIT_SAMPLE_IDENTITY_SCHEMA_VERSION;
    readonly SampleSeed: string;
    readonly ExtractorTier: JudgedPrecisionSnapshot['ExtractorTier'];
    readonly EvaluatedAtIso: string;
    /** SHA-256 hex digest over ordered `VerdictIndex|DocumentID|ItemKind|Label` entries. */
    readonly ItemSignature: string;
    readonly ExpectedAgentName: string;
    readonly ExpectedRequestTypeName: string;
}

/** `AgentResponseForm` extended with the serialized D69 {@link AuditSampleIdentity}. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface AuditAgentResponseForm extends AgentResponseForm {
    readonly canonAuditIdentity: AuditSampleIdentity;
}

/** Distinct evaluation states for a D69 human spot-audit report. */
export type JudgedPrecisionAuditStatus =
    | 'pending'
    | 'completed'
    | 'rejected'
    | 'canceled'
    | 'expired'
    | 'invalid_mismatch'
    | 'invalid_response';

/** One blind human spot-audit item (never carries the AI judge's verdict or rationale). */
export interface BlindAuditSampleItem {
    readonly VerdictIndex: number;
    readonly QuestionID: string;
    readonly DocumentID: string;
    readonly DocumentTitle: string;
    readonly ItemKind: 'concept' | 'edge';
    readonly Label: string;
    /** Explicit non-parsed item terms (`ConceptName` or `EdgeSourceName`/`EdgeTargetName`/`EdgeTypeName`). */
    readonly SearchTerms: readonly string[];
    readonly DetailsSummary: string;
    /** True when the evaluator located every required part of this item in the source document. */
    readonly SourcePassageFound: boolean;
    /** How `DocumentPassage` was matched against the source document (Finding 173). */
    readonly SourcePassageMatchMethod?: SourcePassageMatchMethod;
    /** Exact term, synonym, entity variant, or heading/section ID that matched (Finding 173). */
    readonly SourcePassageMatchedTerm?: string;
    /** Structured source-endpoint match provenance for edge items (Finding 196). */
    readonly SourceEndpointMatch?: SourcePassageEndpointMatch;
    /** Structured target-endpoint match provenance for edge items (Finding 196). */
    readonly TargetEndpointMatch?: SourcePassageEndpointMatch;
    readonly DocumentPassage: string;
}

/** Input for building or raising a D69 human spot-audit request. */
export interface RaiseJudgedPrecisionAuditRequestInput {
    readonly Snapshot: JudgedPrecisionSnapshot;
    /**
     * Optional fallback document text lookup keyed by `DocumentID` for older snapshots whose
     * verdicts do not yet record `SourcePassage`. When `verdict.SourcePassage` is present, it is
     * always preferred verbatim (Finding 173).
     */
    readonly DocumentTextsByID?: ReadonlyMap<string, string>;
    /** Optional document title lookup keyed by `DocumentID`. */
    readonly DocumentTitlesByID?: ReadonlyMap<string, string>;
    /**
     * Optional user ID to assign the request to. Defaults to `contextUser.ID` when omitted;
     * pass explicit `null` only when intentionally targeting the unassigned steward inbox.
     */
    readonly RequestForUserID?: string | null;
    /** Optional request priority override (defaults to 50 / Normal). */
    readonly Priority?: number;
}

/** Result returned after raising a D69 `MJ: AI Agent Requests` row. */
export interface RaisedJudgedPrecisionAuditRequest {
    readonly RequestID: string;
    readonly AgentID: string;
    readonly RequestTypeID: string;
    readonly RequestForUserID: string | null;
    readonly SampleCount: number;
    readonly QuestionIDs: readonly string[];
    readonly SampleIdentity: AuditSampleIdentity;
    readonly RequestText: string;
    readonly ResponseSchema: AuditAgentResponseForm;
}

/** Subset of `MJAIAgentRequestEntity` fields inspected during D69 audit response evaluation. */
export type AuditRequestRecordView = Pick<
    MJAIAgentRequestEntity,
    'ID' | 'AgentID' | 'RequestTypeID' | 'Status' | 'ResponseSchema' | 'ResponseData' | 'ResponseByUserID' | 'RespondedAt'
>;

/** Optional metadata ID expectations verified when evaluating an `MJ: AI Agent Requests` row. */
export interface EvaluateJudgedPrecisionAuditOptions {
    readonly ExpectedAgentID?: string;
    readonly ExpectedRequestTypeID?: string;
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
    readonly AuditStatus: JudgedPrecisionAuditStatus;
    /** True ONLY when a person has validly answered every item in the seeded audit sample (D69). */
    readonly CheckedByPerson: boolean;
    /** True ONLY when `CheckedByPerson === true` — prevents reporting target-met before human audit. */
    readonly MeetsTargetEligible: boolean;
    /** Explicit human-readable status message ("not yet checked by a person" when incomplete/refused). */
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

/** Refuses any snapshot whose `SchemaVersion` does not match {@link JUDGED_PRECISION_SCHEMA_VERSION} (Finding 177). */
export function AssertSupportedJudgedPrecisionSchemaVersion(snapshot: JudgedPrecisionSnapshot): void {
    if (snapshot.SchemaVersion !== JUDGED_PRECISION_SCHEMA_VERSION) {
        throw new Error(
            `D69 audit refused unsupported snapshot SchemaVersion '${String(snapshot.SchemaVersion)}' (expected '${JUDGED_PRECISION_SCHEMA_VERSION}'; regenerate the snapshot before raising or reading an audit request).`,
        );
    }
}

/** Builds the deterministic `ResponseSchema` question ID for a 0-based `Verdicts` index. */
export function BuildAuditQuestionID(verdictIndex: number): string {
    return `audit_item_${verdictIndex}`;
}

/**
 * Computes the canonical {@link AuditSampleIdentity} for `snapshot` without reading any AI judge
 * verdict fields (`Supported`, `Confidence`, `Rationale`, `EvidenceQuote`).
 */
export function BuildAuditSampleIdentity(snapshot: JudgedPrecisionSnapshot): AuditSampleIdentity {
    AssertSupportedJudgedPrecisionSchemaVersion(snapshot);
    const signatureEntries: string[] = [];
    for (const index of snapshot.HumanAuditSampleIndices) {
        const verdict: JudgedItemVerdict | undefined = snapshot.Verdicts[index];
        if (!verdict) {
            throw new Error(
                `D69 audit sample index ${index} is out of bounds for snapshot with ${snapshot.Verdicts.length} verdict(s).`,
            );
        }
        signatureEntries.push(`${index}|${verdict.DocumentID}|${verdict.ItemKind}|${verdict.Label}`);
    }
    const itemSignature = createHash('sha256').update(signatureEntries.join('\n'), 'utf8').digest('hex');
    return {
        SchemaVersion: AUDIT_SAMPLE_IDENTITY_SCHEMA_VERSION,
        SampleSeed: snapshot.SampleSeed,
        ExtractorTier: snapshot.ExtractorTier,
        EvaluatedAtIso: snapshot.EvaluatedAtIso,
        ItemSignature: itemSignature,
        ExpectedAgentName: CANON_REVIEWER_AGENT_NAME,
        ExpectedRequestTypeName: CANON_AUDIT_REQUEST_TYPE_NAME,
    };
}

/**
 * Returns explicit verbatim search terms from structured verdict fields without parsing `Label`
 * (Finding 169). Uses `ConceptName` for concepts and `EdgeSourceName`/`EdgeTargetName`/`EdgeTypeName`
 * for edges, falling back to unparsed `[Label]` only for legacy snapshots lacking structured parts.
 */
export function BuildAuditSearchTerms(
    verdict: Pick<
        JudgedItemVerdict,
        'ItemKind' | 'Label' | 'ConceptName' | 'EdgeSourceName' | 'EdgeTypeName' | 'EdgeTargetName'
    >,
): string[] {
    const rawParts: Array<string | undefined> =
        verdict.ItemKind === 'edge'
            ? [verdict.EdgeSourceName, verdict.EdgeTargetName, verdict.EdgeTypeName]
            : [verdict.ConceptName];
    const structured = rawParts
        .map((part) => (typeof part === 'string' ? part.trim() : ''))
        .filter((part) => part.length >= MIN_PASSAGE_NEEDLE_CHARS);
    if (structured.length > 0) {
        return structured;
    }
    const fallback = verdict.Label.trim();
    return fallback.length >= MIN_PASSAGE_NEEDLE_CHARS ? [fallback] : [];
}

/**
 * Extracts a focused source document passage around explicit `searchTerms` using linear `indexOf`
 * scans (zero regex, zero label parsing — Findings 169 & 173). Returns the whole document when it
 * fits within `maxChars`; when empty or longer with no verbatim term match, returns `null` so
 * callers refuse to raise an audit request lacking a verified passage.
 */
export function ExtractSourcePassageForAuditItem(
    documentText: string,
    searchTerms: readonly string[],
    maxChars: number,
): string | null {
    const trimmed = documentText.trim();
    if (trimmed.length === 0) {
        return null;
    }
    if (trimmed.length <= maxChars) {
        return trimmed;
    }
    const lowerText = trimmed.toLowerCase();
    let hitIndex = -1;
    for (const rawTerm of searchTerms) {
        const needle = rawTerm.trim().toLowerCase();
        if (needle.length < MIN_PASSAGE_NEEDLE_CHARS) {
            continue;
        }
        const idx = lowerText.indexOf(needle);
        if (idx >= 0) {
            hitIndex = idx;
            break;
        }
    }
    if (hitIndex < 0) {
        return null;
    }
    const half = Math.floor(maxChars / 2);
    const start = Math.max(0, hitIndex - half);
    const end = Math.min(trimmed.length, start + maxChars);
    return `${start > 0 ? '…' : ''}${trimmed.slice(start, end)}${end < trimmed.length ? '…' : ''}`;
}

/** Formats an already-verified judge section for compact form `helpText` without ever emitting a missing-passage notice. */
function formatHelpTextPassageExcerpt(
    verifiedSection: string,
    searchTerms: readonly string[],
    maxChars: number,
): string {
    const trimmed = verifiedSection.trim();
    if (trimmed.length <= maxChars) {
        return trimmed;
    }
    const centered = ExtractSourcePassageForAuditItem(trimmed, searchTerms, maxChars);
    if (centered !== null) {
        return centered;
    }
    return `${trimmed.slice(0, maxChars)}… (see full judge section in request body)`;
}

function formatSingleSourcePassageMatchNote(method?: SourcePassageMatchMethod, matchedTerm?: string): string | null {
    const term = matchedTerm?.trim();
    switch (method) {
        case 'exact': return term ? `Name found: "${term}"` : 'Name found';
        case 'entity-name': return term ? `Matched via entity name: "${term}"` : 'Matched via entity name';
        case 'synonym': return term ? `Matched via synonym: "${term}"` : 'Matched via synonym';
        case 'extracted-section': return term ? `Extracted from section: "${term}"` : 'Extracted from recorded source section';
        default: return null;
    }
}

/** Formats a clear match-provenance line using structured endpoint fields when present (Findings 173, 189, 196). */
export function FormatSourcePassageMatchNote(
    method?: SourcePassageMatchMethod,
    matchedTerm?: string,
    sourceEndpointMatch?: SourcePassageEndpointMatch,
    targetEndpointMatch?: SourcePassageEndpointMatch,
): string | null {
    if (sourceEndpointMatch && targetEndpointMatch) {
        const srcNote = formatSingleSourcePassageMatchNote(sourceEndpointMatch.MatchMethod, sourceEndpointMatch.MatchedTerm);
        const tgtNote = formatSingleSourcePassageMatchNote(targetEndpointMatch.MatchMethod, targetEndpointMatch.MatchedTerm);
        if (srcNote && tgtNote) {
            return `Source: ${srcNote}; Target: ${tgtNote}`;
        }
    }
    return formatSingleSourcePassageMatchNote(method, matchedTerm);
}

/**
 * Builds the blind audit sample items from a v2.0.0 {@link JudgedPrecisionSnapshot}.
 * Strictly strips all AI judge verdict fields (`Supported`, `Confidence`, `Rationale`, `EvidenceQuote`).
 * Refuses (`throw`) any snapshot whose `SchemaVersion !== JUDGED_PRECISION_SCHEMA_VERSION` OR where
 * ANY sampled verdict has `SourcePassageFound !== true` or an empty/whitespace-only `SourcePassage` (Findings 173 & 177).
 */
export function BuildBlindAuditSampleItems(
    snapshot: JudgedPrecisionSnapshot,
    _documentTextsByID: ReadonlyMap<string, string> = new Map<string, string>(),
    documentTitlesByID?: ReadonlyMap<string, string>,
): BlindAuditSampleItem[] {
    AssertSupportedJudgedPrecisionSchemaVersion(snapshot);
    const items: BlindAuditSampleItem[] = [];
    for (const index of snapshot.HumanAuditSampleIndices) {
        const verdict: JudgedItemVerdict | undefined = snapshot.Verdicts[index];
        if (!verdict) {
            throw new Error(
                `D69 audit sample index ${index} is out of bounds for snapshot with ${snapshot.Verdicts.length} verdict(s).`,
            );
        }
        if (verdict.SourcePassageFound !== true) {
            const missingDetail =
                verdict.SourcePassageMissingParts && verdict.SourcePassageMissingParts.length > 0
                    ? ` (missing: ${verdict.SourcePassageMissingParts.join(', ')})`
                    : '';
            throw new Error(
                `D69 audit request refused: sampled item ${index} ('${verdict.Label}') has SourcePassageFound !== true${missingDetail}.`,
            );
        }
        const trimmedPassage = typeof verdict.SourcePassage === 'string' ? verdict.SourcePassage.trim() : '';
        if (trimmedPassage.length === 0) {
            throw new Error(
                `D69 audit request refused: sampled item ${index} ('${verdict.Label}') has no source passage (verdict.SourcePassage is empty or whitespace-only).`,
            );
        }
        const searchTerms = BuildAuditSearchTerms(verdict);
        const docTitle = documentTitlesByID?.get(verdict.DocumentID) ?? verdict.DocumentID;
        items.push({
            VerdictIndex: index,
            QuestionID: BuildAuditQuestionID(index),
            DocumentID: verdict.DocumentID,
            DocumentTitle: docTitle,
            ItemKind: verdict.ItemKind,
            Label: verdict.Label,
            SearchTerms: searchTerms,
            DetailsSummary: verdict.DetailsSummary,
            SourcePassageFound: true,
            ...(verdict.SourcePassageMatchMethod ? { SourcePassageMatchMethod: verdict.SourcePassageMatchMethod } : {}),
            ...(verdict.SourcePassageMatchedTerm ? { SourcePassageMatchedTerm: verdict.SourcePassageMatchedTerm } : {}),
            ...(verdict.SourceEndpointMatch ? { SourceEndpointMatch: verdict.SourceEndpointMatch } : {}),
            ...(verdict.TargetEndpointMatch ? { TargetEndpointMatch: verdict.TargetEndpointMatch } : {}),
            DocumentPassage: trimmedPassage,
        });
    }
    return items;
}

/**
 * Builds the `AgentResponseForm` (`ResponseSchema`) and markdown `Request` body for a D69
 * blind human spot-audit request, embedding {@link AuditSampleIdentity} while strictly omitting
 * the AI judge's verdict, confidence, rationale, and evidence quote.
 */
export function BuildJudgedPrecisionAuditFormAndRequest(
    snapshot: JudgedPrecisionSnapshot,
    items: readonly BlindAuditSampleItem[],
): {
    readonly RequestText: string;
    readonly ResponseSchema: AuditAgentResponseForm;
    readonly SampleIdentity: AuditSampleIdentity;
} {
    const sampleIdentity = BuildAuditSampleIdentity(snapshot);
    const questions: FormQuestion[] = items.map((item, position) => {
        const excerpt = formatHelpTextPassageExcerpt(item.DocumentPassage, item.SearchTerms, MAX_PASSAGE_EXCERPT_CHARS);
        const matchNote = FormatSourcePassageMatchNote(
            item.SourcePassageMatchMethod,
            item.SourcePassageMatchedTerm,
            item.SourceEndpointMatch,
            item.TargetEndpointMatch,
        );
        const matchLine = matchNote ? `\nPassage match: ${matchNote}` : '';
        return {
            id: item.QuestionID,
            label: `${position + 1}/${items.length} [${item.ItemKind.toUpperCase()}] ${item.Label} (${item.DocumentTitle})`,
            helpText: `Claim: ${item.DetailsSummary}${matchLine}\n\nSource passage:\n${excerpt}`,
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

    const responseSchema: AuditAgentResponseForm = {
        title: `Canon D49 Blind Spot-Audit (${snapshot.ExtractorTier} — ${items.length} items)`,
        description:
            'Independently verify whether each extracted concept or semantic edge is directly substantiated by its source document passage. AI judge verdicts are intentionally hidden (D69).',
        submitLabel: 'Submit Audit Verdicts',
        questions,
        canonAuditIdentity: sampleIdentity,
    };

    const lines: string[] = [
        `# Canon D49 Blind Human Spot-Audit (${snapshot.ExtractorTier})`,
        '',
        `- **Audit Identity Schema:** \`${sampleIdentity.SchemaVersion}\``,
        `- **Extractor Tier:** ${sampleIdentity.ExtractorTier}`,
        `- **Evaluated At:** ${sampleIdentity.EvaluatedAtIso}`,
        `- **Extractor:** ${snapshot.ExtractorModelName} (${snapshot.ExtractorVendorName})`,
        `- **Sample Seed:** \`${sampleIdentity.SampleSeed}\``,
        `- **Item Signature (SHA-256):** \`${sampleIdentity.ItemSignature}\``,
        `- **Sample Size:** ${items.length} item(s) (${Math.round(snapshot.HumanAuditRequiredShare * 100)}% of ${snapshot.TotalEvaluatedCount} judged items)`,
        '',
        '> AI judge verdicts are intentionally omitted (D69). Answer Supported or Not Supported for every item in the response form.',
        '',
    ];

    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const matchNote = FormatSourcePassageMatchNote(
            item.SourcePassageMatchMethod,
            item.SourcePassageMatchedTerm,
            item.SourceEndpointMatch,
            item.TargetEndpointMatch,
        );
        lines.push(`## Item ${i + 1}: [${item.ItemKind}] ${item.Label}`);
        lines.push(`- **Document:** ${item.DocumentTitle} (\`${item.DocumentID}\`)`);
        lines.push(`- **Question ID:** \`${item.QuestionID}\``);
        lines.push(`- **Extracted Claim:** ${item.DetailsSummary}`);
        if (matchNote) lines.push(`- **Passage Match:** ${matchNote}`);
        lines.push('');
        lines.push('**Source Passage:**');
        lines.push('```text');
        lines.push(item.DocumentPassage);
        lines.push('```');
        lines.push('');
    }

    return { RequestText: lines.join('\n'), ResponseSchema: responseSchema, SampleIdentity: sampleIdentity };
}

/** Resolves the required `Canon Reviewer` agent ID and `Canon Judged Precision Audit` request type ID. */
async function resolveCanonAuditMetadataIDs(
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly AgentID: string; readonly RequestTypeID: string }> {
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

    return {
        AgentID: agentRes.Results[0].ID,
        RequestTypeID: typeRes.Results[0].ID,
    };
}

/**
 * Raises one `MJ: AI Agent Requests` row for the D69 blind human spot-audit sample, owned by
 * the `Canon Reviewer` agent under request type `Canon Judged Precision Audit`.
 * Defaults `RequestForUserID` to `contextUser.ID` unless explicitly specified.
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

    const { AgentID: agentID, RequestTypeID: requestTypeID } = await resolveCanonAuditMetadataIDs(contextUser, provider);
    const { RequestText, ResponseSchema, SampleIdentity } = BuildJudgedPrecisionAuditFormAndRequest(input.Snapshot, items);

    const resolvedRequestForUserID = resolveRequestForUserID(input.RequestForUserID, contextUser);

    const requestEntity = await provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', contextUser);
    requestEntity.NewRecord();
    requestEntity.AgentID = agentID;
    requestEntity.RequestTypeID = requestTypeID;
    requestEntity.RequestedAt = new Date();
    requestEntity.Status = 'Requested';
    requestEntity.Priority = input.Priority ?? DEFAULT_AUDIT_REQUEST_PRIORITY;
    requestEntity.RequestForUserID = resolvedRequestForUserID;
    requestEntity.Request = RequestText;
    requestEntity.ResponseSchema = StampServerCreatedCanonGovernanceSchema(
        JSON.stringify(ResponseSchema),
        contextUser.ID,
    );

    const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_GOVERNANCE_REQUEST_CREATE_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [AGENT_REQUESTS_ENTITY],
            userId: contextUser.ID,
        },
        () => requestEntity.Save(),
    );
    if (!saved) {
        throw new Error(
            `Failed to save D69 MJ: AI Agent Requests row: ${requestEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
    }

    return {
        RequestID: requestEntity.ID,
        AgentID: agentID,
        RequestTypeID: requestTypeID,
        RequestForUserID: resolvedRequestForUserID,
        SampleCount: items.length,
        QuestionIDs: items.map((item) => item.QuestionID),
        SampleIdentity,
        RequestText,
        ResponseSchema,
    };
}

/**
 * Computes the D69 human audit report from a {@link JudgedPrecisionSnapshot} and an `MJ: AI Agent Requests`
 * record (or `null` if no request has been raised yet).
 *
 * Verifies:
 *   1. `AgentID` / `RequestTypeID` ownership when expected IDs are provided (`invalid_mismatch`).
 *   2. Stored `ResponseSchema.canonAuditIdentity` matches `snapshot` (`invalid_mismatch`).
 *   3. Terminal non-completed statuses (`Rejected`, `Canceled`, `Expired`) are reported explicitly.
 *   4. `ResponseData` strictly satisfies the stored `ResponseSchema` (`'supported'` | `'unsupported'`
 *      only, all required questions answered, zero unknown keys — otherwise `invalid_response`).
 */
export function EvaluateJudgedPrecisionAuditResponse(
    snapshot: JudgedPrecisionSnapshot,
    request: AuditRequestRecordView | null,
    options?: EvaluateJudgedPrecisionAuditOptions,
): JudgedPrecisionHumanAuditReport {
    AssertSupportedJudgedPrecisionSchemaVersion(snapshot);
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

    // 1. Verify expected AgentID (`Canon Reviewer`) and RequestTypeID (`Canon Judged Precision Audit`).
    if (options?.ExpectedAgentID && (!request.AgentID || !UUIDsEqual(request.AgentID, options.ExpectedAgentID))) {
        return buildIncompleteReport(request, 'invalid_mismatch', `D69 audit request '${request.ID}' AgentID mismatch: expected '${CANON_REVIEWER_AGENT_NAME}' (${options.ExpectedAgentID}), found '${request.AgentID ?? 'null'}'; judged precision is not yet checked by a person.`, requiredCount);
    }
    if (options?.ExpectedRequestTypeID && (!request.RequestTypeID || !UUIDsEqual(request.RequestTypeID, options.ExpectedRequestTypeID))) {
        return buildIncompleteReport(request, 'invalid_mismatch', `D69 audit request '${request.ID}' RequestTypeID mismatch: expected '${CANON_AUDIT_REQUEST_TYPE_NAME}' (${options.ExpectedRequestTypeID}), found '${request.RequestTypeID ?? 'null'}'; judged precision is not yet checked by a person.`, requiredCount);
    }

    // 2. Parse stored ResponseSchema and verify AuditSampleIdentity matches snapshot.
    const schemaCheck = parseAndVerifyAuditSchema(snapshot, request);
    if ('ErrorMessage' in schemaCheck) return buildIncompleteReport(request, 'invalid_mismatch', schemaCheck.ErrorMessage, requiredCount);

    // 3. Handle terminal non-completed and pending statuses explicitly.
    switch (request.Status) {
        case 'Rejected':
            return buildIncompleteReport(request, 'rejected', `D69 audit request '${request.ID}' was Rejected before human verification completed; judged precision is not yet checked by a person.`, requiredCount);
        case 'Canceled':
            return buildIncompleteReport(request, 'canceled', `D69 audit request '${request.ID}' was Canceled before human verification completed; judged precision is not yet checked by a person.`, requiredCount);
        case 'Expired':
            return buildIncompleteReport(request, 'expired', `D69 audit request '${request.ID}' Expired before a person responded; judged precision is not yet checked by a person.`, requiredCount);
        case 'Requested':
            return buildIncompleteReport(request, 'pending', `Judged precision is not yet checked by a person (MJ: AI Agent Requests '${request.ID}' is 'Requested', 0/${requiredCount} audit item(s) answered).`, requiredCount);
        case 'Responded':
        case 'Approved':
            break;
        default:
            return buildIncompleteReport(request, 'invalid_response', `D69 audit request '${request.ID}' has unrecognized status '${String(request.Status)}'; judged precision is not yet checked by a person.`, requiredCount);
    }

    // 4. Strictly validate ResponseData against stored ResponseSchema.
    const validation = validateResponseDataAgainstSchema(request, schemaCheck.AllowedOptionsByQuestionID, schemaCheck.RequiredQuestionIDs);
    if ('ErrorMessage' in validation) {
        return buildIncompleteReport(request, 'invalid_response', validation.ErrorMessage, requiredCount);
    }

    const comparisons: HumanJudgeItemComparison[] = [];
    for (const index of snapshot.HumanAuditSampleIndices) {
        const verdict = snapshot.Verdicts[index];
        if (!verdict) {
            return buildIncompleteReport(
                request,
                'invalid_mismatch',
                `D69 audit sample index ${index} is out of bounds for snapshot with ${snapshot.Verdicts.length} verdict(s).`,
                requiredCount,
            );
        }
        const questionID = BuildAuditQuestionID(index);
        const answer = validation.AnswersByQuestionID.get(questionID);
        if (!answer) {
            return buildIncompleteReport(
                request,
                'invalid_response',
                `D69 audit request '${request.ID}' failed ResponseSchema validation: missing answer for required question '${questionID}'.`,
                requiredCount,
            );
        }
        const personSupported = answer === 'supported';
        comparisons.push({
            VerdictIndex: index,
            QuestionID: questionID,
            DocumentID: verdict.DocumentID,
            ItemKind: verdict.ItemKind,
            Label: verdict.Label,
            PersonSupported: personSupported,
            JudgeSupported: verdict.Supported,
            Agreed: personSupported === verdict.Supported,
        });
    }

    if (requiredCount === 0 || comparisons.length !== requiredCount) {
        return buildIncompleteReport(
            request,
            'invalid_response',
            `D69 audit request '${request.ID}' failed ResponseSchema validation: answered ${comparisons.length}/${requiredCount} required audit item(s).`,
            requiredCount,
            comparisons,
        );
    }

    const personSupportedCount = comparisons.filter((c) => c.PersonSupported).length;
    const personUnsupportedCount = comparisons.length - personSupportedCount;
    const judgeAgreementCount = comparisons.filter((c) => c.Agreed).length;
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
        RespondedAtIso: formatRespondedAtIso(request.RespondedAt),
        Comparisons: comparisons,
    };
}

/**
 * Loads an `MJ: AI Agent Requests` row by ID, verifies its `Canon Reviewer` agent ownership,
 * `Canon Judged Precision Audit` request type, sample identity binding, and strict schema
 * conformance against `snapshot` (D69).
 */
export async function ReadJudgedPrecisionAuditReport(
    snapshot: JudgedPrecisionSnapshot,
    requestID: string | null | undefined,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<JudgedPrecisionHumanAuditReport> {
    AssertSupportedJudgedPrecisionSchemaVersion(snapshot);
    if (!requestID || requestID.trim().length === 0) {
        return EvaluateJudgedPrecisionAuditResponse(snapshot, null);
    }
    const [{ AgentID, RequestTypeID }, entity] = await Promise.all([
        resolveCanonAuditMetadataIDs(contextUser, provider),
        provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', contextUser),
    ]);
    const loaded = await entity.InnerLoad(CompositeKey.FromID(requestID)); // first-pk-ok: single PK ID
    if (!loaded) {
        throw new Error(`D69 MJ: AI Agent Requests row '${requestID}' could not be loaded.`);
    }
    return EvaluateJudgedPrecisionAuditResponse(snapshot, entity, {
        ExpectedAgentID: AgentID,
        ExpectedRequestTypeID: RequestTypeID,
    });
}

function resolveRequestForUserID(requestedUserID: string | null | undefined, contextUser: UserInfo): string | null {
    if (requestedUserID === null) {
        return null;
    }
    if (typeof requestedUserID === 'string') {
        const trimmed = requestedUserID.trim();
        return trimmed.length > 0 ? trimmed : contextUser.ID;
    }
    return contextUser.ID;
}

function formatRespondedAtIso(respondedAt: Date | string | null | undefined): string | null {
    if (respondedAt instanceof Date) {
        return respondedAt.toISOString();
    }
    return typeof respondedAt === 'string' ? respondedAt : null;
}

function buildIncompleteReport(
    request: AuditRequestRecordView,
    auditStatus: Exclude<JudgedPrecisionAuditStatus, 'completed'>,
    statusMessage: string,
    requiredCount: number,
    comparisons: readonly HumanJudgeItemComparison[] = [],
): JudgedPrecisionHumanAuditReport {
    const personSupportedCount = comparisons.filter((c) => c.PersonSupported).length;
    const personUnsupportedCount = comparisons.length - personSupportedCount;
    const judgeAgreementCount = comparisons.filter((c) => c.Agreed).length;
    return {
        RequestID: request.ID,
        RequestStatus: request.Status,
        AuditStatus: auditStatus,
        CheckedByPerson: false,
        MeetsTargetEligible: false,
        StatusMessage: statusMessage,
        RequiredSampleCount: requiredCount,
        AnsweredCount: comparisons.length,
        PersonSupportedCount: personSupportedCount,
        PersonUnsupportedCount: personUnsupportedCount,
        PersonJudgedPrecision: null,
        JudgeAgreementCount: judgeAgreementCount,
        JudgeAgreementRate: null,
        RespondedByUserID: request.ResponseByUserID ?? null,
        RespondedAtIso: formatRespondedAtIso(request.RespondedAt),
        Comparisons: comparisons,
    };
}

type SchemaVerificationResult =
    | {
          readonly Ok: true;
          readonly AllowedOptionsByQuestionID: ReadonlyMap<string, ReadonlySet<AuditAnswerValue>>;
          readonly RequiredQuestionIDs: readonly string[];
      }
    | {
          readonly Ok: false;
          readonly ErrorMessage: string;
      };

function parseAndVerifyAuditSchema(
    snapshot: JudgedPrecisionSnapshot,
    request: AuditRequestRecordView,
): SchemaVerificationResult {
    if (!request.ResponseSchema || request.ResponseSchema.trim().length === 0) {
        return {
            Ok: false,
            ErrorMessage: `D69 audit request '${request.ID}' is missing ResponseSchema (cannot verify sample identity or response schema); judged precision is not yet checked by a person.`,
        };
    }

    const parsedSchema = SafeJSONParse<Partial<AuditAgentResponseForm>>(request.ResponseSchema);
    if (!parsedSchema || typeof parsedSchema !== 'object' || Array.isArray(parsedSchema)) {
        return {
            Ok: false,
            ErrorMessage: `D69 audit request '${request.ID}' has an unparseable ResponseSchema JSON payload; judged precision is not yet checked by a person.`,
        };
    }

    const storedIdentity = parsedSchema.canonAuditIdentity;
    if (!storedIdentity || typeof storedIdentity !== 'object' || Array.isArray(storedIdentity)) {
        return {
            Ok: false,
            ErrorMessage: `D69 audit request '${request.ID}' ResponseSchema is missing canonAuditIdentity metadata; judged precision is not yet checked by a person.`,
        };
    }

    const expectedIdentity = BuildAuditSampleIdentity(snapshot);
    const identityFields: ReadonlyArray<readonly [keyof AuditSampleIdentity, string, string]> = [
        ['SchemaVersion', String(storedIdentity.SchemaVersion), expectedIdentity.SchemaVersion],
        ['SampleSeed', String(storedIdentity.SampleSeed), expectedIdentity.SampleSeed],
        ['ExtractorTier', String(storedIdentity.ExtractorTier), expectedIdentity.ExtractorTier],
        ['EvaluatedAtIso', String(storedIdentity.EvaluatedAtIso), expectedIdentity.EvaluatedAtIso],
        ['ItemSignature', String(storedIdentity.ItemSignature), expectedIdentity.ItemSignature],
        ['ExpectedAgentName', String(storedIdentity.ExpectedAgentName), expectedIdentity.ExpectedAgentName],
        ['ExpectedRequestTypeName', String(storedIdentity.ExpectedRequestTypeName), expectedIdentity.ExpectedRequestTypeName],
    ];
    const mismatches = identityFields
        .filter(([, actual, expected]) => actual !== expected)
        .map(([field, actual, expected]) => `${field} ('${actual}' !== '${expected}')`);
    if (mismatches.length > 0) {
        return {
            Ok: false,
            ErrorMessage: `D69 audit request '${request.ID}' sample identity mismatch against snapshot: ${mismatches.join(', ')}; judged precision is not yet checked by a person.`,
        };
    }

    if (!Array.isArray(parsedSchema.questions) || parsedSchema.questions.length === 0) {
        return {
            Ok: false,
            ErrorMessage: `D69 audit request '${request.ID}' ResponseSchema has no questions; judged precision is not yet checked by a person.`,
        };
    }

    const expectedQuestionIDs = snapshot.HumanAuditSampleIndices.map((idx) => BuildAuditQuestionID(idx));
    const expectedQuestionIDSet = new Set<string>(expectedQuestionIDs);
    const allowedOptionsByQuestionID = new Map<string, ReadonlySet<AuditAnswerValue>>();
    const requiredQuestionIDs: string[] = [];

    for (const question of parsedSchema.questions) {
        if (!question || typeof question !== 'object' || typeof question.id !== 'string' || question.id.trim().length === 0) {
            return {
                Ok: false,
                ErrorMessage: `D69 audit request '${request.ID}' ResponseSchema contains a malformed question entry; judged precision is not yet checked by a person.`,
            };
        }
        if (allowedOptionsByQuestionID.has(question.id)) {
            return {
                Ok: false,
                ErrorMessage: `D69 audit request '${request.ID}' ResponseSchema contains duplicate question ID '${question.id}'; judged precision is not yet checked by a person.`,
            };
        }
        if (!expectedQuestionIDSet.has(question.id)) {
            return {
                Ok: false,
                ErrorMessage: `D69 audit request '${request.ID}' ResponseSchema declares unexpected question ID '${question.id}' not in snapshot sample; judged precision is not yet checked by a person.`,
            };
        }
        const allowedOptions = extractChoiceOptionValues(question);
        if (!allowedOptions || allowedOptions.size === 0) {
            return {
                Ok: false,
                ErrorMessage: `D69 audit request '${request.ID}' ResponseSchema question '${question.id}' does not declare valid 'supported'/'unsupported' choice options; judged precision is not yet checked by a person.`,
            };
        }
        allowedOptionsByQuestionID.set(question.id, allowedOptions);
        if (question.required !== false) {
            requiredQuestionIDs.push(question.id);
        }
    }

    for (const expectedID of expectedQuestionIDs) {
        if (!allowedOptionsByQuestionID.has(expectedID)) {
            return {
                Ok: false,
                ErrorMessage: `D69 audit request '${request.ID}' ResponseSchema is missing expected question '${expectedID}' for snapshot sample; judged precision is not yet checked by a person.`,
            };
        }
    }

    return { Ok: true, AllowedOptionsByQuestionID: allowedOptionsByQuestionID, RequiredQuestionIDs: requiredQuestionIDs };
}

function extractChoiceOptionValues(question: FormQuestion): ReadonlySet<AuditAnswerValue> | null {
    const qType = question.type;
    if (!qType || typeof qType !== 'object' || !CHOICE_QUESTION_TYPES.has(qType.type as ChoiceQuestionType['type'])) return null;
    const choiceType = qType as ChoiceQuestionType;
    if (!Array.isArray(choiceType.options) || choiceType.options.length === 0) return null;
    const values = new Set<AuditAnswerValue>();
    for (const opt of choiceType.options) {
        if (!opt || typeof opt !== 'object' || typeof opt.value !== 'string' || !VALID_AUDIT_ANSWER_VALUES.has(opt.value)) return null;
        values.add(opt.value as AuditAnswerValue);
    }
    return values;
}

type ResponseDataValidationResult =
    | { readonly Ok: true; readonly AnswersByQuestionID: ReadonlyMap<string, AuditAnswerValue> }
    | { readonly Ok: false; readonly ErrorMessage: string };

function validateResponseDataAgainstSchema(
    request: AuditRequestRecordView,
    allowedOptionsByQuestionID: ReadonlyMap<string, ReadonlySet<AuditAnswerValue>>,
    requiredQuestionIDs: readonly string[],
): ResponseDataValidationResult {
    if (!request.ResponseData || request.ResponseData.trim().length === 0) {
        return { Ok: false, ErrorMessage: `D69 audit request '${request.ID}' (${request.Status}) failed ResponseSchema validation: ResponseData is empty; judged precision is not yet checked by a person.` };
    }
    const parsed = SafeJSONParse<JsonValue>(request.ResponseData);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { Ok: false, ErrorMessage: `D69 audit request '${request.ID}' (${request.Status}) failed ResponseSchema validation: ResponseData must be a JSON object; judged precision is not yet checked by a person.` };
    }

    const record = parsed as Readonly<Record<string, JsonValue>>;
    const errors: string[] = [];
    const answersByQuestionID = new Map<string, AuditAnswerValue>();

    for (const key of Object.keys(record)) {
        if (!allowedOptionsByQuestionID.has(key)) errors.push(`unexpected key '${key}' not declared in ResponseSchema`);
    }
    for (const questionID of requiredQuestionIDs) {
        if (!Object.prototype.hasOwnProperty.call(record, questionID)) errors.push(`missing required answer for '${questionID}'`);
    }
    for (const [questionID, allowedOptions] of allowedOptionsByQuestionID.entries()) {
        if (!Object.prototype.hasOwnProperty.call(record, questionID)) continue;
        const rawValue = record[questionID];
        if (typeof rawValue !== 'string') {
            errors.push(`invalid non-string answer for '${questionID}' (got ${rawValue === null ? 'null' : typeof rawValue}; expected one of ${[...allowedOptions].map((v) => `'${v}'`).join(', ')})`);
            continue;
        }
        if (!VALID_AUDIT_ANSWER_VALUES.has(rawValue) || !allowedOptions.has(rawValue as AuditAnswerValue)) {
            errors.push(`invalid answer '${rawValue}' for '${questionID}' (expected exact schema option ${[...allowedOptions].map((v) => `'${v}'`).join(' | ')})`);
            continue;
        }
        answersByQuestionID.set(questionID, rawValue as AuditAnswerValue);
    }

    if (errors.length > 0) {
        return { Ok: false, ErrorMessage: `D69 audit request '${request.ID}' failed ResponseSchema validation: ${errors.join('; ')}; judged precision is not yet checked by a person.` };
    }
    return { Ok: true, AnswersByQuestionID: answersByQuestionID };
}
