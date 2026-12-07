/**
 * @fileoverview General Canon taxonomy & semantic-model importer interface and
 * shared ledger-backed import runner (Wave 8 Slice 8.1 & Decision D48 / MJ#6811).
 *
 * Every external taxonomy or model importer (SKOS, Portable Canon Bundles, Apache Ossie 0.1.1)
 * implements {@link ICanonTaxonomyImporter} and executes through {@link RunCanonTaxonomyImport}:
 * - **Dry run by default** (`DryRun: true`): parses, validates against schema and
 *   `MJ: Graph Edge Type Endpoints`, skips existing concept names and D68 rejected items,
 *   and writes NOTHING unless `DryRun === false`.
 * - **One proposal ledger**: every accepted concept or edge becomes a `Proposed` ledger entry
 *   via {@link RecordCanonProposal} (`SamplerStrategy: 'Taxonomy Import'`, `InitialStatus: 'Awaiting Approval'`).
 *   No importer EVER writes an `Approved` concept or edge directly (Frozen Test #8).
 * - **Caller-scoped graph `Use` permission** (Decision A36): refuses imports against graphs
 *   the caller cannot Use.
 *
 * @module @memberjunction/core-entities
 */

import { RunView, ServerOperationScopeManager, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import type { MJGraphConceptEntity } from '../../generated/entities/__mj';
import {
    ComputeCanonProposalClaimHash,
    GRAPH_PROPOSAL_TAXONOMY_IMPORT_OPERATION,
    HasRejectedProposalWithClaimHash,
    PROPOSAL_LEDGER_ENTITY,
    RecordCanonProposal,
    type CanonProposalTrustCeiling,
    type ProposalJsonObject,
} from '../CanonProposalLedger';
import { TAXONOMY_IMPORT_SAMPLER_STRATEGY } from '../CanonProposalOverrule';
import { GraphEngine } from '../GraphEngine';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_CONCEPT_TYPES_ENTITY = 'MJ: Graph Concept Types';
const GRAPH_AUTHORITY_TIERS_ENTITY = 'MJ: Graph Authority Tiers';

/** Maximum taxonomy import payload size in bytes (5 MiB) to prevent event-loop DoS on untrusted input (ADV-3). */
export const MAX_CANON_IMPORT_PAYLOAD_BYTES = 5 * 1024 * 1024; // 5 MiB safety ceiling for single taxonomy payload parsing

/** Valid Canon concept types derived directly from `MJGraphConceptEntity['ConceptType']` (Rule 2c). */
export type CanonImportConceptType = MJGraphConceptEntity['ConceptType'];

/** Reference to a concept or MJ metadata/data record at an edge endpoint. */
export type CanonImportEndpointRef =
    | { readonly Kind: 'Concept'; readonly ConceptName: string }
    | { readonly Kind: 'Record'; readonly EntityName: string; readonly RecordID: string };

/** One parsed concept candidate emitted by an {@link ICanonTaxonomyImporter}. */
export interface CanonImportConceptItem {
    readonly Name: string;
    readonly ConceptType: CanonImportConceptType;
    readonly Description?: string | null;
    readonly Specification?: string | null;
    readonly Synonyms?: readonly string[];
    readonly ExternalUri?: string | null;
    readonly SourceAuthorityTierName?: string | null;
    readonly Metadata?: ProposalJsonObject;
}

/** One parsed typed edge candidate emitted by an {@link ICanonTaxonomyImporter}. */
export interface CanonImportEdgeItem {
    readonly EdgeTypeName: string;
    readonly Source: CanonImportEndpointRef;
    readonly Target: CanonImportEndpointRef;
    readonly Description?: string | null;
    readonly Weight?: number | null;
    readonly Attributes?: ProposalJsonObject;
}

/** Structured validation failure produced by an importer's schema validator. */
export interface CanonImportValidationError {
    readonly Path: string;
    readonly Message: string;
}

/** Format-neutral output returned by {@link ICanonTaxonomyImporter.ParseAndValidate}. */
export interface CanonParsedImportModel {
    readonly Format: string;
    readonly SpecVersion: string;
    readonly Title?: string | null;
    readonly Concepts: readonly CanonImportConceptItem[];
    readonly Edges: readonly CanonImportEdgeItem[];
    readonly Warnings: readonly string[];
    readonly ValidationErrors: readonly CanonImportValidationError[];
}

/**
 * General importer interface (Wave 8 Slice 8.1 & Decision D48).
 * Implementations parse and validate a specific external format into {@link CanonParsedImportModel};
 * persistence, endpoint validation, D68 suppression, and dry-run gating live once in
 * {@link RunCanonTaxonomyImport}.
 */
export interface ICanonTaxonomyImporter {
    readonly Format: string;
    readonly SpecVersion: string;
    /** Default source trust ceiling applied to proposals created from this format. */
    readonly DefaultTrustCeiling: CanonProposalTrustCeiling;
    /** Parse and strictly validate the raw source payload without side effects. */
    ParseAndValidate(rawInput: string | Record<string, unknown>): CanonParsedImportModel;
}

/** Options controlling {@link RunCanonTaxonomyImport}. */
export interface CanonTaxonomyImportOptions {
    /** Target active Canon graph name or UUID. Caller must hold `Use` permission (Decision A36). */
    readonly TargetGraphNameOrID: string;
    /**
     * When true (the default per D48 and MJ#6811), validates and reports every planned proposal
     * and skip reason without writing any database rows.
     */
    readonly DryRun?: boolean;
    /** Optional override for the ledger's `SourceTrustCeiling` (cannot exceed importer default). */
    readonly SourceTrustCeiling?: CanonProposalTrustCeiling;
    /** Optional problem-key prefix identifying the import batch. */
    readonly ImportBatchKey?: string;
}

/** Per-concept outcome reported by {@link RunCanonTaxonomyImport}. */
export interface CanonImportConceptOutcome {
    readonly Name: string;
    readonly ConceptType: CanonImportConceptType;
    readonly Status: 'WouldPropose' | 'Proposed' | 'SkippedExisting' | 'SkippedRejected' | 'SkippedDuplicateInInput' | 'Error';
    readonly ProposalID?: string | null;
    readonly Reason?: string | null;
}

/** Per-edge outcome reported by {@link RunCanonTaxonomyImport}. */
export interface CanonImportEdgeOutcome {
    readonly EdgeTypeName: string;
    readonly SourceLabel: string;
    readonly TargetLabel: string;
    readonly Status:
        | 'WouldPropose'
        | 'Proposed'
        | 'SkippedInvalidEdgeType'
        | 'SkippedInvalidEndpoint'
        | 'SkippedUnresolvedEndpoint'
        | 'SkippedRejected'
        | 'SkippedDuplicateInInput'
        | 'Error';
    readonly ProposalID?: string | null;
    readonly Reason?: string | null;
}

/** Full result of {@link RunCanonTaxonomyImport}. */
export interface CanonTaxonomyImportResult {
    readonly Success: boolean;
    readonly Format: string;
    readonly SpecVersion: string;
    readonly TargetGraphID: string | null;
    readonly TargetGraphName: string | null;
    readonly DryRun: boolean;
    readonly ValidationErrors: readonly CanonImportValidationError[];
    readonly Warnings: readonly string[];
    readonly ConceptOutcomes: readonly CanonImportConceptOutcome[];
    readonly EdgeOutcomes: readonly CanonImportEdgeOutcome[];
    readonly WrittenProposalCount: number;
    readonly PlannedProposalCount: number;
    readonly SkippedCount: number;
    readonly ErrorMessage?: string;
}

const VALID_CONCEPT_TYPES: ReadonlySet<string> = new Set<CanonImportConceptType>([
    'Domain',
    'Metric',
    'Policy',
    'Process',
    'Role',
    'Term',
]);

/** Narrow a string to a valid `MJGraphConceptEntity['ConceptType']` (or return `fallback`). */
export function NormalizeCanonConceptType(
    raw: string | null | undefined,
    fallback: CanonImportConceptType = 'Term',
): CanonImportConceptType {
    if (!raw) {
        return fallback;
    }
    const trimmed = raw.trim();
    if (VALID_CONCEPT_TYPES.has(trimmed)) {
        return trimmed as CanonImportConceptType;
    }
    const lower = trimmed.toLowerCase();
    for (const candidate of VALID_CONCEPT_TYPES) {
        if (candidate.toLowerCase() === lower) {
            return candidate as CanonImportConceptType;
        }
    }
    return fallback;
}

const TRUST_CEILING_RANK: Record<CanonProposalTrustCeiling, number> = {
    'Untrusted External': 0,
    'Provisional User': 1,
    'Verified Active': 2,
    'Approved Canon': 3,
};

function clampTrustCeiling(
    requested: CanonProposalTrustCeiling | undefined,
    importerDefault: CanonProposalTrustCeiling,
): CanonProposalTrustCeiling {
    if (!requested) {
        return importerDefault;
    }
    return TRUST_CEILING_RANK[requested] <= TRUST_CEILING_RANK[importerDefault]
        ? requested
        : importerDefault;
}

function normalizeNameKey(name: string): string {
    return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function formatEndpointLabel(ref: CanonImportEndpointRef): string {
    return ref.Kind === 'Concept'
        ? `Concept:${ref.ConceptName}`
        : `${ref.EntityName}:${ref.RecordID}`;
}

/** Stable, format- and batch-independent endpoint identity used for D68 rejection ClaimHash (ADV-4). */
function normalizeEndpointClaimIdentity(ref: CanonImportEndpointRef): string {
    return ref.Kind === 'Concept'
        ? `concept:${normalizeNameKey(ref.ConceptName)}`
        : `record:${ref.EntityName.trim().toLowerCase()}:${ref.RecordID.trim().toLowerCase()}`;
}

function sanitizeProblemSegment(value: string): string {
    const normalized = value.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
    let start = 0;
    let end = normalized.length;
    while (start < end && normalized[start] === '-') {
        start++;
    }
    while (end > start && normalized[end - 1] === '-') {
        end--;
    }
    return normalized.slice(start, end).slice(0, 64); // Keep ProblemKey well under AIAgentLearningCycleProposal.ProblemKey NVARCHAR(200)
}

/**
 * Execute any {@link ICanonTaxonomyImporter} against a target Canon graph.
 *
 * Guarantees:
 * 1. Dry run by default (`DryRun = options.DryRun ?? true`) — writes nothing unless explicitly opted in.
 * 2. Refuses invalid source payloads before touching the database.
 * 3. Enforces caller graph `Use` permission (`'Execute'`, Decision A36).
 * 4. Skips existing concept names (case-insensitive) and D68 rejected concepts / claim hashes.
 * 5. Validates every edge against `MJ: Graph Edge Type Endpoints` (`GraphEngine.ValidateEdgeEndpoint`).
 * 6. Writes ONLY `Proposed` ledger entries via {@link RecordCanonProposal} — never `Approved` rows.
 */
export async function RunCanonTaxonomyImport(
    importer: ICanonTaxonomyImporter,
    rawInput: string | Record<string, unknown>,
    options: CanonTaxonomyImportOptions,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<CanonTaxonomyImportResult> {
    const dryRun = options.DryRun ?? true;

    // ADV-3: Enforce payload byte ceiling BEFORE parsing untrusted input.
    if (typeof rawInput === 'string' && Buffer.byteLength(rawInput, 'utf8') > MAX_CANON_IMPORT_PAYLOAD_BYTES) {
        return {
            Success: false,
            Format: importer.Format,
            SpecVersion: importer.SpecVersion,
            TargetGraphID: null,
            TargetGraphName: null,
            DryRun: dryRun,
            ValidationErrors: [
                {
                    Path: 'Payload',
                    Message: `Import payload exceeds maximum allowed size (${MAX_CANON_IMPORT_PAYLOAD_BYTES} bytes).`,
                },
            ],
            Warnings: [],
            ConceptOutcomes: [],
            EdgeOutcomes: [],
            WrittenProposalCount: 0,
            PlannedProposalCount: 0,
            SkippedCount: 0,
            ErrorMessage: `Import refused: payload exceeds maximum allowed size (${MAX_CANON_IMPORT_PAYLOAD_BYTES} bytes).`,
        };
    }

    const targetGraphRef = options.TargetGraphNameOrID?.trim() ?? '';
    if (!targetGraphRef) {
        return {
            Success: false,
            Format: importer.Format,
            SpecVersion: importer.SpecVersion,
            TargetGraphID: null,
            TargetGraphName: null,
            DryRun: dryRun,
            ValidationErrors: [{ Path: 'TargetGraphNameOrID', Message: 'Target graph name or ID is required.' }],
            Warnings: [],
            ConceptOutcomes: [],
            EdgeOutcomes: [],
            WrittenProposalCount: 0,
            PlannedProposalCount: 0,
            SkippedCount: 0,
            ErrorMessage: 'TargetGraphNameOrID is required.',
        };
    }

    // ADV-3: Enforce caller graph Use permission BEFORE parsing caller-supplied payload (when provider is wired).
    const hasConfiguredProvider = Boolean(provider && typeof provider.EntityByName === 'function');
    let graph: Awaited<ReturnType<typeof GraphEngine.Instance.GetGraphForUser>> = null;
    if (hasConfiguredProvider) {
        await GraphEngine.Instance.Config(false, contextUser, provider);
        graph = await GraphEngine.Instance.GetGraphForUser(
            targetGraphRef,
            contextUser,
            undefined,
            provider,
            'Execute',
        );
        if (!graph) {
            return {
                Success: false,
                Format: importer.Format,
                SpecVersion: importer.SpecVersion,
                TargetGraphID: null,
                TargetGraphName: null,
                DryRun: dryRun,
                ValidationErrors: [],
                Warnings: [],
                ConceptOutcomes: [],
                EdgeOutcomes: [],
                WrittenProposalCount: 0,
                PlannedProposalCount: 0,
                SkippedCount: 0,
                ErrorMessage: `Access denied or graph not found: caller must hold Use permission on active graph '${targetGraphRef}' (Decision A36).`,
            };
        }
    }

    const parsed = importer.ParseAndValidate(rawInput);

    if (parsed.ValidationErrors.length > 0) {
        return {
            Success: false,
            Format: parsed.Format,
            SpecVersion: parsed.SpecVersion,
            TargetGraphID: graph?.ID ?? null,
            TargetGraphName: graph?.Name ?? null,
            DryRun: dryRun,
            ValidationErrors: parsed.ValidationErrors,
            Warnings: parsed.Warnings,
            ConceptOutcomes: [],
            EdgeOutcomes: [],
            WrittenProposalCount: 0,
            PlannedProposalCount: 0,
            SkippedCount: 0,
            ErrorMessage: `Import refused: ${parsed.ValidationErrors.length} schema validation error(s): ${parsed.ValidationErrors.map((e) => `${e.Path}: ${e.Message}`).join('; ')}`,
        };
    }

    if (!graph) {
        return {
            Success: false,
            Format: parsed.Format,
            SpecVersion: parsed.SpecVersion,
            TargetGraphID: null,
            TargetGraphName: null,
            DryRun: dryRun,
            ValidationErrors: [],
            Warnings: parsed.Warnings,
            ConceptOutcomes: [],
            EdgeOutcomes: [],
            WrittenProposalCount: 0,
            PlannedProposalCount: 0,
            SkippedCount: 0,
            ErrorMessage: `Access denied or graph not found: caller must hold Use permission on active graph '${targetGraphRef}' (Decision A36).`,
        };
    }

    const rv = RunView.FromMetadataProvider(provider);
    const [existingRes, conceptTypesRes, authorityTiersRes] = await Promise.all([
        rv.RunView<{
            ID: string;
            Name: string;
            Status: MJGraphConceptEntity['Status'];
        }>(
            {
                EntityName: GRAPH_CONCEPTS_ENTITY,
                ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}'`,
                Fields: ['ID', 'Name', 'Status'],
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            contextUser,
        ),
        provider.EntityByName(GRAPH_CONCEPT_TYPES_ENTITY)
            ? rv.RunView<{ ID: string; Name: string }>(
                  {
                      EntityName: GRAPH_CONCEPT_TYPES_ENTITY,
                      Fields: ['ID', 'Name'],
                      ResultType: 'simple',
                      IgnoreMaxRows: true,
                  },
                  contextUser,
              )
            : Promise.resolve({ Success: true, Results: [] }),
        provider.EntityByName(GRAPH_AUTHORITY_TIERS_ENTITY)
            ? rv.RunView<{ ID: string; Name: string }>(
                  {
                      EntityName: GRAPH_AUTHORITY_TIERS_ENTITY,
                      Fields: ['ID', 'Name'],
                      ResultType: 'simple',
                      IgnoreMaxRows: true,
                  },
                  contextUser,
              )
            : Promise.resolve({ Success: true, Results: [] }),
    ]);

    const conceptTypeIdByLower = new Map<string, string>();
    for (const ct of conceptTypesRes.Results ?? []) {
        conceptTypeIdByLower.set(ct.Name.trim().toLowerCase(), ct.ID);
    }
    const defaultConceptTypeId = conceptTypeIdByLower.get('term') ?? (conceptTypesRes.Results?.[0]?.ID ?? null);

    const authorityTierIdByLower = new Map<string, string>();
    for (const tier of authorityTiersRes.Results ?? []) {
        authorityTierIdByLower.set(tier.Name.trim().toLowerCase(), tier.ID);
    }
    if (!existingRes.Success) {
        return {
            Success: false,
            Format: parsed.Format,
            SpecVersion: parsed.SpecVersion,
            TargetGraphID: graph.ID,
            TargetGraphName: graph.Name,
            DryRun: dryRun,
            ValidationErrors: [],
            Warnings: parsed.Warnings,
            ConceptOutcomes: [],
            EdgeOutcomes: [],
            WrittenProposalCount: 0,
            PlannedProposalCount: 0,
            SkippedCount: 0,
            ErrorMessage: `Failed loading existing concepts for graph '${graph.Name}': ${existingRes.ErrorMessage ?? 'unknown error'}`,
        };
    }

    const existingByName = new Map<string, { ID: string; Status: MJGraphConceptEntity['Status'] }>();
    for (const row of existingRes.Results ?? []) {
        existingByName.set(normalizeNameKey(row.Name), { ID: row.ID, Status: row.Status });
    }

    const trustCeiling = clampTrustCeiling(options.SourceTrustCeiling, importer.DefaultTrustCeiling);
    const batchKey = sanitizeProblemSegment(options.ImportBatchKey ?? `${parsed.Format}-${parsed.SpecVersion}`);

    const conceptOutcomes: CanonImportConceptOutcome[] = [];
    const acceptedOrExistingConceptNames = new Set<string>(existingByName.keys());
    const seenInputConcepts = new Set<string>();
    let writtenProposalCount = 0;
    let plannedProposalCount = 0;
    let skippedCount = 0;

    for (const concept of parsed.Concepts) {
        const trimmedName = concept.Name.trim();
        const key = normalizeNameKey(trimmedName);
        if (!trimmedName) {
            continue;
        }
        if (seenInputConcepts.has(key)) {
            skippedCount += 1;
            conceptOutcomes.push({
                Name: trimmedName,
                ConceptType: concept.ConceptType,
                Status: 'SkippedDuplicateInInput',
                Reason: 'Duplicate concept name in the same import payload.',
            });
            continue;
        }
        seenInputConcepts.add(key);

        const existing = existingByName.get(key);
        if (existing) {
            skippedCount += 1;
            const isRejected = existing.Status === 'Rejected';
            conceptOutcomes.push({
                Name: trimmedName,
                ConceptType: concept.ConceptType,
                Status: isRejected ? 'SkippedRejected' : 'SkippedExisting',
                Reason: isRejected
                    ? 'Concept was previously Rejected in this graph (D68 suppression).'
                    : `Concept '${trimmedName}' already exists in graph '${graph.Name}' (Status=${existing.Status}).`,
            });
            continue;
        }

        // ADV-4: Keep ProblemKey and Claim strictly format- and batch-independent so RecordCanonProposal's
        // ClaimHash (`${problemKey}|${claim}`) matches across different ImportBatchKeys and importer formats (D68).
        const problemKey = `import:concept:${sanitizeProblemSegment(trimmedName)}`;
        const claim = `Import concept '${key}' into '${graph.Name}'.`;
        const claimHash = await ComputeCanonProposalClaimHash(
            'Create Canon Concept',
            graph.ID,
            `${problemKey}|${claim}`,
        );
        if (await HasRejectedProposalWithClaimHash(claimHash, contextUser, provider)) {
            skippedCount += 1;
            conceptOutcomes.push({
                Name: trimmedName,
                ConceptType: concept.ConceptType,
                Status: 'SkippedRejected',
                Reason: 'Previously Rejected proposal with identical ClaimHash (D68 suppression).',
            });
            continue;
        }

        acceptedOrExistingConceptNames.add(key);
        if (dryRun) {
            plannedProposalCount += 1;
            conceptOutcomes.push({
                Name: trimmedName,
                ConceptType: concept.ConceptType,
                Status: 'WouldPropose',
                Reason: 'Dry run enabled; proposal not written.',
            });
            continue;
        }

        const resolvedConceptTypeId =
            conceptTypeIdByLower.get(concept.ConceptType.trim().toLowerCase()) ?? defaultConceptTypeId;
        const resolvedAuthorityTierId = concept.SourceAuthorityTierName
            ? (authorityTierIdByLower.get(concept.SourceAuthorityTierName.trim().toLowerCase()) ?? null)
            : null;
        if (!resolvedConceptTypeId) {
            conceptOutcomes.push({
                Name: trimmedName,
                ConceptType: concept.ConceptType,
                Status: 'Error',
                Reason: `Unable to resolve MJ: Graph Concept Types ID for ConceptType '${concept.ConceptType}'.`,
            });
            continue;
        }

        const proposedPayload: ProposalJsonObject = {
            name: trimmedName,
            conceptType: concept.ConceptType,
            conceptTypeId: resolvedConceptTypeId,
            authorityTierId: resolvedAuthorityTierId,
            description: concept.Description ?? null,
            specification: concept.Specification ?? null,
            synonyms: concept.Synonyms ? [...concept.Synonyms] : [],
            externalUri: concept.ExternalUri ?? null,
            sourceAuthorityTierName: concept.SourceAuthorityTierName ?? null,
            importFormat: parsed.Format,
            importSpecVersion: parsed.SpecVersion,
            importBatchKey: batchKey,
            origin: 'Inferred',
            status: 'Proposed',
            ...(concept.Metadata ? { metadata: concept.Metadata } : {}),
        };

        try {
            // ADV-13: Run inside dedicated ServerEngine scope so clients cannot forge SamplerStrategy='Taxonomy Import'.
            const recorded = await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: GRAPH_PROPOSAL_TAXONOMY_IMPORT_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                    userId: contextUser.ID,
                },
                () =>
                    RecordCanonProposal(
                        {
                            ProposalType: 'Create Canon Concept',
                            SamplerStrategy: TAXONOMY_IMPORT_SAMPLER_STRATEGY,
                            Title: `Import ${parsed.Format} concept: ${trimmedName}`,
                            Claim: claim,
                            Rationale: `Imported from ${parsed.Format} (${parsed.SpecVersion}, batch=${batchKey})${parsed.Title ? ` '${parsed.Title}'` : ''}. Lands as Proposed pending steward review (D48 / MJ#6811).`,
                            ProblemKey: problemKey,
                            ProblemSummary: `External ${parsed.Format} concept candidate '${trimmedName}'`,
                            ProposedPayload: proposedPayload,
                            GraphID: graph.ID,
                            ClaimHash: claimHash,
                            SourceTrustCeiling: trustCeiling,
                            InitialStatus: 'Awaiting Approval',
                        },
                        contextUser,
                        provider,
                    ),
            );
            writtenProposalCount += 1;
            plannedProposalCount += 1;
            conceptOutcomes.push({
                Name: trimmedName,
                ConceptType: concept.ConceptType,
                Status: 'Proposed',
                ProposalID: recorded.Proposal.ID,
            });
        } catch (err: unknown) {
            conceptOutcomes.push({
                Name: trimmedName,
                ConceptType: concept.ConceptType,
                Status: 'Error',
                Reason: err instanceof Error ? err.message : String(err),
            });
        }
    }

    const conceptsEntityInfo = provider.EntityByName(GRAPH_CONCEPTS_ENTITY);
    const conceptsEntityId = conceptsEntityInfo?.ID ?? '';
    const edgeOutcomes: CanonImportEdgeOutcome[] = [];
    const seenInputEdges = new Set<string>();

    for (const edge of parsed.Edges) {
        const sourceLabel = formatEndpointLabel(edge.Source);
        const targetLabel = formatEndpointLabel(edge.Target);
        const edgeType = GraphEngine.Instance.EdgeTypes.find(
            (et) => et.Name.trim().toLowerCase() === edge.EdgeTypeName.trim().toLowerCase(),
        );

        if (!edgeType || !edgeType.AllowStored) {
            skippedCount += 1;
            edgeOutcomes.push({
                EdgeTypeName: edge.EdgeTypeName,
                SourceLabel: sourceLabel,
                TargetLabel: targetLabel,
                Status: 'SkippedInvalidEdgeType',
                Reason: !edgeType
                    ? `Unknown MJ: Graph Edge Types name '${edge.EdgeTypeName}'.`
                    : `Edge type '${edgeType.Name}' is provider-only (AllowStored = false) and cannot be stored in MJ: Graph Edges.`,
            });
            continue;
        }

        const dedupKey = `${edgeType.ID.toLowerCase()}|${sourceLabel.toLowerCase()}|${targetLabel.toLowerCase()}`;
        if (seenInputEdges.has(dedupKey)) {
            skippedCount += 1;
            edgeOutcomes.push({
                EdgeTypeName: edgeType.Name,
                SourceLabel: sourceLabel,
                TargetLabel: targetLabel,
                Status: 'SkippedDuplicateInInput',
                Reason: 'Duplicate edge in the same import payload.',
            });
            continue;
        }
        seenInputEdges.add(dedupKey);

        const resolveEndpointEntityId = (ref: CanonImportEndpointRef): { entityId: string; resolved: boolean; reason?: string } => {
            if (ref.Kind === 'Concept') {
                const nameKey = normalizeNameKey(ref.ConceptName);
                const existing = existingByName.get(nameKey);
                if (existing?.Status === 'Rejected') {
                    return { entityId: conceptsEntityId, resolved: false, reason: `Endpoint concept '${ref.ConceptName}' is Rejected (D68).` };
                }
                if (!acceptedOrExistingConceptNames.has(nameKey)) {
                    return { entityId: conceptsEntityId, resolved: false, reason: `Endpoint concept '${ref.ConceptName}' not found in import payload or target graph.` };
                }
                return { entityId: conceptsEntityId, resolved: Boolean(conceptsEntityId) };
            }
            const info = provider.EntityByName(ref.EntityName);
            if (!info) {
                return { entityId: '', resolved: false, reason: `Endpoint entity '${ref.EntityName}' does not exist in metadata.` };
            }
            return { entityId: info.ID, resolved: true };
        };

        const srcResolved = resolveEndpointEntityId(edge.Source);
        const tgtResolved = resolveEndpointEntityId(edge.Target);
        if (!srcResolved.resolved || !tgtResolved.resolved) {
            skippedCount += 1;
            edgeOutcomes.push({
                EdgeTypeName: edgeType.Name,
                SourceLabel: sourceLabel,
                TargetLabel: targetLabel,
                Status: 'SkippedUnresolvedEndpoint',
                Reason: srcResolved.reason ?? tgtResolved.reason ?? 'Unresolved edge endpoint.',
            });
            continue;
        }

        const sourceAllowed = GraphEngine.Instance.ValidateEdgeEndpoint(edgeType.ID, 'Source', srcResolved.entityId);
        const targetAllowed = GraphEngine.Instance.ValidateEdgeEndpoint(edgeType.ID, 'Target', tgtResolved.entityId);
        if (!sourceAllowed || !targetAllowed) {
            skippedCount += 1;
            edgeOutcomes.push({
                EdgeTypeName: edgeType.Name,
                SourceLabel: sourceLabel,
                TargetLabel: targetLabel,
                Status: 'SkippedInvalidEndpoint',
                Reason: `Edge type '${edgeType.Name}' endpoint rules reject ${!sourceAllowed ? `source (${sourceLabel})` : `target (${targetLabel})`} per MJ: Graph Edge Type Endpoints.`,
            });
            continue;
        }

        // ADV-4: Keep edge ProblemKey and Claim strictly format- and batch-independent so RecordCanonProposal's
        // ClaimHash (`${problemKey}|${claim}`) matches across different ImportBatchKeys and importer formats (D68).
        const srcClaimId = normalizeEndpointClaimIdentity(edge.Source);
        const tgtClaimId = normalizeEndpointClaimIdentity(edge.Target);
        const edgeKey = `${sanitizeProblemSegment(edgeType.Name)}:${sanitizeProblemSegment(srcClaimId)}:${sanitizeProblemSegment(tgtClaimId)}`;
        const problemKey = `import:edge:${edgeKey}`.slice(0, 195); // Stay under NVARCHAR(200) ProblemKey cap
        const claim = `Import '${edgeType.Name}' edge from ${srcClaimId} to ${tgtClaimId} in '${graph.Name}'.`;
        const claimHash = await ComputeCanonProposalClaimHash(
            'Create Graph Edge',
            graph.ID,
            `${problemKey}|${claim}`,
        );
        if (await HasRejectedProposalWithClaimHash(claimHash, contextUser, provider)) {
            skippedCount += 1;
            edgeOutcomes.push({
                EdgeTypeName: edgeType.Name,
                SourceLabel: sourceLabel,
                TargetLabel: targetLabel,
                Status: 'SkippedRejected',
                Reason: 'Previously Rejected edge proposal with identical ClaimHash (D68).',
            });
            continue;
        }

        if (dryRun) {
            plannedProposalCount += 1;
            edgeOutcomes.push({
                EdgeTypeName: edgeType.Name,
                SourceLabel: sourceLabel,
                TargetLabel: targetLabel,
                Status: 'WouldPropose',
                Reason: 'Dry run enabled; proposal not written.',
            });
            continue;
        }

        const existingSrc = edge.Source.Kind === 'Concept' ? existingByName.get(normalizeNameKey(edge.Source.ConceptName)) : undefined;
        const existingTgt = edge.Target.Kind === 'Concept' ? existingByName.get(normalizeNameKey(edge.Target.ConceptName)) : undefined;
        const proposedPayload: ProposalJsonObject = {
            edgeTypeId: edgeType.ID,
            edgeTypeName: edgeType.Name,
            sourceEntityId: srcResolved.entityId,
            sourceEntityName: edge.Source.Kind === 'Concept' ? GRAPH_CONCEPTS_ENTITY : edge.Source.EntityName,
            sourceRecordId: edge.Source.Kind === 'Concept' ? (existingSrc?.ID ?? null) : edge.Source.RecordID,
            sourceConceptName: edge.Source.Kind === 'Concept' ? edge.Source.ConceptName : null,
            targetEntityId: tgtResolved.entityId,
            targetEntityName: edge.Target.Kind === 'Concept' ? GRAPH_CONCEPTS_ENTITY : edge.Target.EntityName,
            targetRecordId: edge.Target.Kind === 'Concept' ? (existingTgt?.ID ?? null) : edge.Target.RecordID,
            targetConceptName: edge.Target.Kind === 'Concept' ? edge.Target.ConceptName : null,
            description: edge.Description ?? null,
            weight: edge.Weight ?? null,
            attributes: edge.Attributes ?? null,
            importFormat: parsed.Format,
            importSpecVersion: parsed.SpecVersion,
            importBatchKey: batchKey,
            origin: 'Inferred',
            status: 'Proposed',
        };

        try {
            // ADV-13: Run inside dedicated ServerEngine scope so clients cannot forge SamplerStrategy='Taxonomy Import'.
            const recorded = await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: GRAPH_PROPOSAL_TAXONOMY_IMPORT_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                    userId: contextUser.ID,
                },
                () =>
                    RecordCanonProposal(
                        {
                            ProposalType: 'Create Graph Edge',
                            SamplerStrategy: TAXONOMY_IMPORT_SAMPLER_STRATEGY,
                            Title: `Import ${parsed.Format} edge: ${sourceLabel} -[${edgeType.Name}]-> ${targetLabel}`.slice(0, 250),
                            Claim: claim,
                            Rationale: `Imported edge from ${parsed.Format} (${parsed.SpecVersion}) validated against MJ: Graph Edge Type Endpoints. Lands as Proposed pending steward review.`,
                            ProblemKey: problemKey,
                            ProblemSummary: `External ${parsed.Format} edge '${edgeType.Name}'`,
                            ProposedPayload: proposedPayload,
                            GraphID: graph.ID,
                            ClaimHash: claimHash,
                            SourceTrustCeiling: trustCeiling,
                            InitialStatus: 'Awaiting Approval',
                        },
                        contextUser,
                        provider,
                    ),
            );
            writtenProposalCount += 1;
            plannedProposalCount += 1;
            edgeOutcomes.push({
                EdgeTypeName: edgeType.Name,
                SourceLabel: sourceLabel,
                TargetLabel: targetLabel,
                Status: 'Proposed',
                ProposalID: recorded.Proposal.ID,
            });
        } catch (err: unknown) {
            edgeOutcomes.push({
                EdgeTypeName: edgeType.Name,
                SourceLabel: sourceLabel,
                TargetLabel: targetLabel,
                Status: 'Error',
                Reason: err instanceof Error ? err.message : String(err),
            });
        }
    }

    const hadError =
        conceptOutcomes.some((c) => c.Status === 'Error') ||
        edgeOutcomes.some((e) => e.Status === 'Error');

    return {
        Success: !hadError,
        Format: parsed.Format,
        SpecVersion: parsed.SpecVersion,
        TargetGraphID: graph.ID,
        TargetGraphName: graph.Name,
        DryRun: dryRun,
        ValidationErrors: [],
        Warnings: parsed.Warnings,
        ConceptOutcomes: conceptOutcomes,
        EdgeOutcomes: edgeOutcomes,
        WrittenProposalCount: writtenProposalCount,
        PlannedProposalCount: plannedProposalCount,
        SkippedCount: skippedCount,
        ...(hadError ? { ErrorMessage: 'One or more proposals failed to write; inspect ConceptOutcomes and EdgeOutcomes.' } : {}),
    };
}

/** True when two graph concept IDs match (re-exported convenience helper for importers). */
export function AreImportIdsEqual(a: string | null | undefined, b: string | null | undefined): boolean {
    return UUIDsEqual(a, b);
}
