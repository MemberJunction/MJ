/**
 * @fileoverview General Canon taxonomy & semantic-model importer interface and
 * shared ledger-backed import runner (Wave 8 Slice 8.1 & Decision D48 / MJ#6811).
 *
 * Every external taxonomy or model importer (SKOS, Portable Canon Bundles, Apache Ossie 0.1.1)
 * implements {@link ICanonTaxonomyImporter} and executes through {@link RunCanonTaxonomyImport}:
 * - **Dry run by default** (`DryRun: true`): parses, validates against schema and
 *   `MJ: Graph Edge Type Endpoints`, skips existing concepts/edges, open proposals, and D68
 *   rejected items, and writes NOTHING unless `DryRun === false`.
 * - **One proposal ledger**: every accepted concept or edge becomes an `'Awaiting Approval'`
 *   ledger entry via {@link RecordCanonProposal} (`SamplerStrategy: 'Taxonomy Import'`).
 *   No importer EVER writes an `Approved` concept or edge directly (Frozen Test #8).
 * - **Caller-scoped graph `Read` / `Use` permission** (Decision A36): refuses dry runs without
 *   `Read` and refuses persistent writes (`DryRun: false`) without `Use`.
 * - **Zero-leak hidden/redacted existence checks**: checks existing concepts, edges, open
 *   proposals, and rejected proposals as the system user without exposing existence oracles
 *   between hidden concepts, invisible open proposals, and invisible rejected items.
 *
 * @module @memberjunction/core-entities
 */

import {
    CompositeKey,
    LogError,
    RunView,
    ServerOperationScopeManager,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type {
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJGraphEdgeTypeEndpointEntity,
    MJGraphEdgeTypeEntity,
    MJGraphEntity,
} from '../../generated/entities/__mj';
import {
    ComputeCanonProposalClaimHash,
    GRAPH_PROPOSAL_TAXONOMY_IMPORT_OPERATION,
    LookupLedgerClaimHashStates,
    PROPOSAL_LEDGER_ENTITY,
    RecordCanonProposal,
    type CanonProposalSourceInput,
    type CanonProposalTrustCeiling,
    type ClaimHashLookupResult,
    type ProposalJsonObject,
} from '../CanonProposalLedger';
import { TAXONOMY_IMPORT_SAMPLER_STRATEGY } from '../CanonProposalOverrule';
import { ResolveSystemReadUserOrThrow } from '../CanonProposalScoringInputsResolver';
import {
    CanUserReadEntity,
    GraphEdgeEndpointAllows,
    GraphEngine,
    NeutralGraphNodeLabel,
    type GraphEdgeEndpointRule,
} from '../GraphEngine';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_CONCEPT_TYPES_ENTITY = 'MJ: Graph Concept Types';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const GRAPHS_ENTITY = 'MJ: Graphs';
const GRAPH_EDGE_TYPES_ENTITY = 'MJ: Graph Edge Types';
const GRAPH_EDGE_TYPE_ENDPOINTS_ENTITY = 'MJ: Graph Edge Type Endpoints';

const NOT_VISIBLE_CONCEPT_LABEL = '[Not Visible]';
const INVISIBLE_CONCEPT_REASON = 'Concept exists, not visible to you.';
const INVISIBLE_EDGE_REASON = 'Edge or endpoint exists, not visible to you.';

/** Maximum taxonomy import payload size in bytes (5 MiB) to prevent event-loop DoS on untrusted input (ADV-3). */
export const MAX_CANON_IMPORT_PAYLOAD_BYTES = 5 * 1024 * 1024; // 5 MiB safety ceiling for single taxonomy payload parsing
const IMPORT_SCAN_PAGE_SIZE = 5000; // Keyset page size matching CoreVisibilityRules to prevent silent MaxRows truncation
const MAX_IMPORT_GRAPH_SCAN_ROWS = 100_000; // Safety ceiling matching CoreVisibilityRules D38 bound on paginated RunView loops
const MAX_IMPORT_PROPOSAL_TITLE_LENGTH = 250; // Leaves headroom under MJ: AI Agent Learning Cycle Proposals Title NVARCHAR(255)
const MAX_IMPORT_PROBLEM_SEGMENT_LENGTH = 64; // Bounds segment length so concatenated ProblemKey stays under NVARCHAR(200)
const MAX_IMPORT_EDGE_PROBLEM_KEY_LENGTH = 195; // Keeps generated edge ProblemKey safely under NVARCHAR(200)
const IMPORT_SQL_IN_CHUNK_SIZE = 100; // Bounds SQL IN (...) parameter count across SQL Server and PostgreSQL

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
    /**
     * Target active Canon graph name or UUID. Caller must hold `Read` for `DryRun` (default)
     * and `Use` (`'Execute'`) when writing proposals (`DryRun: false`) per Decision A36.
     */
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
    /**
     * Optional verified Content Source / record backing attached to created proposals (Q3).
     * Authority tiers and trust ceilings are derived server-side from these sources, never from the import file.
     */
    readonly Sources?: readonly CanonProposalSourceInput[];
}

/** Per-concept outcome reported by {@link RunCanonTaxonomyImport}. */
export interface CanonImportConceptOutcome {
    readonly Name: string;
    readonly ConceptType: CanonImportConceptType;
    readonly Status:
        | 'WouldPropose'
        | 'Proposed'
        | 'SkippedExisting'
        | 'SkippedOpenProposal'
        | 'SkippedRejected'
        | 'SkippedDuplicateInInput'
        | 'Error';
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
        | 'SkippedExisting'
        | 'SkippedOpenProposal'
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

const CONCEPT_STATUS_PRIORITY: Readonly<Record<string, number>> = {
    Approved: 0,
    Provisional: 1,
    Proposed: 2,
    Draft: 3,
    Rejected: 4,
    Deprecated: 5,
};

const EDGE_STATUS_PRIORITY: Readonly<Record<string, number>> = {
    Approved: 0,
    Provisional: 1,
    Proposed: 2,
    Rejected: 3,
};

const UNRANKED_STATUS_PRIORITY = 99; // Fallback priority rank below known lifecycle statuses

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

function isHiddenConceptEndpoint(
    ref: CanonImportEndpointRef,
    invisibleConceptKeys: ReadonlySet<string>,
    hiddenConceptIds?: ReadonlySet<string>,
): boolean {
    if (ref.Kind === 'Concept') {
        return invisibleConceptKeys.has(normalizeNameKey(ref.ConceptName));
    }
    return Boolean(
        hiddenConceptIds &&
            ref.EntityName.trim().toLowerCase() === GRAPH_CONCEPTS_ENTITY.toLowerCase() &&
            hiddenConceptIds.has(NormalizeUUID(ref.RecordID)),
    );
}

function maskEndpointLabelForCaller(
    ref: CanonImportEndpointRef,
    invisibleConceptKeys: ReadonlySet<string>,
    hiddenConceptIds?: ReadonlySet<string>,
): string {
    return isHiddenConceptEndpoint(ref, invisibleConceptKeys, hiddenConceptIds)
        ? `Concept:${NOT_VISIBLE_CONCEPT_LABEL}`
        : formatEndpointLabel(ref);
}

/** Stable, format- and batch-independent endpoint identity used for ClaimHash (ADV-4 / H3). */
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
    return normalized.slice(start, end).slice(0, MAX_IMPORT_PROBLEM_SEGMENT_LENGTH);
}

function buildImportFailureResult(params: {
    readonly format: string;
    readonly specVersion: string;
    readonly graphId: string | null;
    readonly graphName: string | null;
    readonly dryRun: boolean;
    readonly validationErrors: readonly CanonImportValidationError[];
    readonly warnings: readonly string[];
    readonly errorMessage: string;
}): CanonTaxonomyImportResult {
    return {
        Success: false,
        Format: params.format,
        SpecVersion: params.specVersion,
        TargetGraphID: params.graphId,
        TargetGraphName: params.graphName,
        DryRun: params.dryRun,
        ValidationErrors: params.validationErrors,
        Warnings: params.warnings,
        ConceptOutcomes: [],
        EdgeOutcomes: [],
        WrittenProposalCount: 0,
        PlannedProposalCount: 0,
        SkippedCount: 0,
        ErrorMessage: params.errorMessage,
    };
}

interface ConceptRowSummary {
    readonly ID: string;
    readonly Name: string;
    readonly Status: MJGraphConceptEntity['Status'];
}

interface StoredEdgeSummary {
    readonly ID: string;
    readonly EdgeTypeID: string;
    readonly SourceEntityID: string;
    readonly SourceRecordID: string;
    readonly TargetEntityID: string;
    readonly TargetRecordID: string;
    readonly Status: MJGraphEdgeEntity['Status'];
}

interface EdgeTypeSchemaItem {
    readonly ID: string;
    readonly GraphID?: string | null;
    readonly Name: string;
    readonly IsDirected?: boolean;
    readonly AllowStored: boolean;
}

interface ResolvedImportGraphContext {
    readonly graph: { readonly ID: string; readonly Name: string };
    readonly systemUser: UserInfo | null;
    readonly edgeTypes: readonly EdgeTypeSchemaItem[];
    readonly validateEdgeEndpoint: (edgeTypeId: string, side: 'Source' | 'Target', entityId: string) => boolean;
}

interface ConceptInventoryAndTypes {
    readonly systemUser: UserInfo;
    readonly visibleExistingByName: ReadonlyMap<string, { readonly ID: string; readonly Status: MJGraphConceptEntity['Status'] }>;
    readonly visibleStatusById: ReadonlyMap<string, MJGraphConceptEntity['Status']>;
    readonly hiddenConceptNames: ReadonlySet<string>;
    readonly hiddenConceptIds: ReadonlySet<string>;
    readonly conceptTypeIdByLower: ReadonlyMap<string, string>;
    readonly defaultConceptTypeId: string | null;
}

interface ExistingEdgeClassification {
    readonly Hidden: boolean;
    readonly BestVisibleStatus: MJGraphEdgeEntity['Status'] | null;
}

interface KeysetReadResult<T> {
    readonly Success: boolean;
    readonly Results: readonly T[];
    readonly ErrorMessage?: string;
}

async function readRowsWithKeyset<T extends { readonly ID: string }>(
    rv: RunView,
    entityName: string,
    fields: string[],
    extraFilter: string | undefined,
    user: UserInfo,
): Promise<KeysetReadResult<T>> {
    const collected: T[] = [];
    const effectiveFields = fields.some((f) => f.trim().toLowerCase() === 'id') ? fields : ['ID', ...fields];
    let afterKey: CompositeKey | undefined;
    let lastIdNorm: string | null = null;

    let hasMore = true;
    while (hasMore) {
        const res = await rv.RunView<T>(
            {
                EntityName: entityName,
                ExtraFilter: extraFilter,
                Fields: effectiveFields,
                OrderBy: '[ID] ASC',
                AfterKey: afterKey,
                MaxRows: IMPORT_SCAN_PAGE_SIZE,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            user,
        );
        if (!res.Success) {
            return { Success: false, Results: [], ErrorMessage: res.ErrorMessage ?? 'unknown error' };
        }
        const page = res.Results ?? [];
        collected.push(...page);
        if (collected.length > MAX_IMPORT_GRAPH_SCAN_ROWS) {
            return {
                Success: false,
                Results: [],
                ErrorMessage: `Entity '${entityName}' scan exceeded safety ceiling of ${MAX_IMPORT_GRAPH_SCAN_ROWS} rows.`,
            };
        }
        if (page.length < IMPORT_SCAN_PAGE_SIZE) {
            hasMore = false;
            break;
        }
        const lastRow = page[page.length - 1];
        const nextId = typeof lastRow?.ID === 'string' ? lastRow.ID.trim() : '';
        const nextIdNorm = nextId.toLowerCase();
        if (!nextId || nextIdNorm === lastIdNorm) {
            return {
                Success: false,
                Results: [],
                ErrorMessage: `Keyset cursor on '${entityName}' failed to advance past '${nextId}'.`,
            };
        }
        lastIdNorm = nextIdNorm;
        afterKey = CompositeKey.FromID(nextId); // first-pk-ok: all queried Canon graph entities use single GUID PK 'ID'
    }
    return { Success: true, Results: collected };
}

function matchActiveGraphByRef(
    graphs: ReadonlyArray<Pick<MJGraphEntity, 'ID' | 'Name' | 'Status'>>,
    graphRef: string,
): { readonly ID: string; readonly Name: string } | undefined {
    const trimmed = graphRef.trim();
    if (!trimmed) {
        return undefined;
    }
    // Finding 434: always match UUID ID before Name so a crafted Name matching another graph's ID cannot shadow it.
    const byId = graphs.find((g) => g.Status === 'Active' && UUIDsEqual(g.ID, trimmed));
    if (byId) {
        return { ID: byId.ID, Name: byId.Name };
    }
    const lower = trimmed.toLowerCase();
    const byName = graphs.find((g) => g.Status === 'Active' && g.Name.trim().toLowerCase() === lower);
    return byName ? { ID: byName.ID, Name: byName.Name } : undefined;
}

async function resolveGraphFromProvider(
    targetGraphRef: string,
    requiredPermission: 'Read' | 'Execute',
    contextUser: UserInfo,
    systemUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly ID: string; readonly Name: string } | null> {
    const graphsEntity = provider.EntityByName?.(GRAPHS_ENTITY);
    if (!CanUserReadEntity(graphsEntity, contextUser)) {
        return null;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const graphsRes = await readRowsWithKeyset<Pick<MJGraphEntity, 'ID' | 'Name' | 'Status'>>(
        rv,
        GRAPHS_ENTITY,
        ['ID', 'Name', 'Status'],
        "[Status] = 'Active'",
        systemUser,
    );
    if (!graphsRes.Success) {
        return null;
    }
    const matched = matchActiveGraphByRef(graphsRes.Results, targetGraphRef);
    if (!matched) {
        return null;
    }
    const allowed = await GraphEngine.Instance.CheckGraphPermission(
        contextUser,
        matched.ID,
        requiredPermission,
        provider,
    );
    return allowed ? matched : null;
}

async function loadEdgeSchemaFromProvider(
    graphId: string,
    systemUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{
    readonly edgeTypes: readonly EdgeTypeSchemaItem[];
    readonly endpoints: readonly GraphEdgeEndpointRule[];
} | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const edgeTypeFilter = `([GraphID] IS NULL OR [GraphID] = '${EscapeSQLString(graphId)}')`;
    const [edgeTypesRes, endpointsRes] = await Promise.all([
        readRowsWithKeyset<MJGraphEdgeTypeEntity & { readonly ID: string }>(
            rv,
            GRAPH_EDGE_TYPES_ENTITY,
            ['ID', 'GraphID', 'Name', 'IsDirected', 'AllowStored'],
            edgeTypeFilter,
            systemUser,
        ),
        readRowsWithKeyset<MJGraphEdgeTypeEndpointEntity & { readonly ID: string }>(
            rv,
            GRAPH_EDGE_TYPE_ENDPOINTS_ENTITY,
            ['ID', 'EdgeTypeID', 'Side', 'EntityID'],
            undefined,
            systemUser,
        ),
    ]);
    if (!edgeTypesRes.Success || !endpointsRes.Success) {
        return null;
    }
    return {
        edgeTypes: edgeTypesRes.Results,
        endpoints: endpointsRes.Results,
    };
}

/**
 * Resolves caller graph access BEFORE payload parsing (ADV-3) and loads edge-type/endpoint rules
 * from `provider` when full graph schema metadata is present so multi-provider deployments never
 * share `GraphEngine.Instance` state across providers (falls back cleanly for minimal test mocks).
 */
async function resolveImportGraphContext(
    targetGraphRef: string,
    requiredPermission: 'Read' | 'Execute',
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ResolvedImportGraphContext | null> {
    const hasConfiguredProvider = Boolean(provider && typeof provider.EntityByName === 'function');
    if (!hasConfiguredProvider) {
        return null;
    }

    const hasEdgeTypeMetadata = Boolean(
        provider.EntityByName(GRAPH_EDGE_TYPES_ENTITY) && provider.EntityByName(GRAPH_EDGE_TYPE_ENDPOINTS_ENTITY),
    );
    const engineBoundToOtherProvider =
        GraphEngine.Instance.Loaded && GraphEngine.Instance.ProviderToUse !== provider;

    if (hasEdgeTypeMetadata || (engineBoundToOtherProvider && provider.EntityByName(GRAPHS_ENTITY))) {
        const systemUser = await ResolveSystemReadUserOrThrow(provider);
        const graph = await resolveGraphFromProvider(targetGraphRef, requiredPermission, contextUser, systemUser, provider);
        if (!graph) {
            return null;
        }
        if (hasEdgeTypeMetadata) {
            const schema = await loadEdgeSchemaFromProvider(graph.ID, systemUser, provider);
            if (!schema) {
                return null;
            }
            return {
                graph,
                systemUser,
                edgeTypes: schema.edgeTypes,
                validateEdgeEndpoint: (edgeTypeId, side, entityId) =>
                    GraphEdgeEndpointAllows(schema.endpoints, edgeTypeId, side, entityId),
            };
        }
        return {
            graph,
            systemUser,
            edgeTypes: GraphEngine.Instance.EdgeTypes,
            validateEdgeEndpoint: (edgeTypeId, side, entityId) =>
                GraphEngine.Instance.ValidateEdgeEndpoint(edgeTypeId, side, entityId),
        };
    }

    await GraphEngine.Instance.Config(false, contextUser, provider);
    const graph = await GraphEngine.Instance.GetGraphForUser(
        targetGraphRef,
        contextUser,
        undefined,
        provider,
        requiredPermission,
    );
    if (!graph) {
        return null;
    }
    return {
        graph: { ID: graph.ID, Name: graph.Name },
        systemUser: null,
        edgeTypes: GraphEngine.Instance.EdgeTypes,
        validateEdgeEndpoint: (edgeTypeId, side, entityId) =>
            GraphEngine.Instance.ValidateEdgeEndpoint(edgeTypeId, side, entityId),
    };
}

function classifyConceptsByVisibility(
    systemRows: readonly ConceptRowSummary[],
    callerRows: readonly ConceptRowSummary[],
): {
    readonly visibleExistingByName: ReadonlyMap<string, { readonly ID: string; readonly Status: MJGraphConceptEntity['Status'] }>;
    readonly visibleStatusById: ReadonlyMap<string, MJGraphConceptEntity['Status']>;
    readonly hiddenConceptNames: ReadonlySet<string>;
    readonly hiddenConceptIds: ReadonlySet<string>;
} {
    const callerById = new Map<string, ConceptRowSummary>();
    for (const row of callerRows) {
        if (row.ID) {
            callerById.set(NormalizeUUID(row.ID), row);
        }
    }

    const visibleExistingByName = new Map<string, { readonly ID: string; readonly Status: MJGraphConceptEntity['Status'] }>();
    const visibleStatusById = new Map<string, MJGraphConceptEntity['Status']>();
    const hiddenConceptNames = new Set<string>();
    const hiddenConceptIds = new Set<string>();

    for (const sysRow of systemRows) {
        const key = normalizeNameKey(sysRow.Name ?? '');
        if (!key) {
            continue;
        }
        const callerRow = sysRow.ID ? callerById.get(NormalizeUUID(sysRow.ID)) : undefined;
        const neutralLabel = sysRow.ID ? NeutralGraphNodeLabel(GRAPH_CONCEPTS_ENTITY, sysRow.ID) : '';
        const isUnredactedVisible = Boolean(
            callerRow &&
                callerRow.Name &&
                callerRow.Name.trim() !== neutralLabel &&
                normalizeNameKey(callerRow.Name) === key,
        );
        if (!isUnredactedVisible) {
            // Hidden/redacted always takes precedence if any colliding normalized name is invisible.
            hiddenConceptNames.add(key);
            if (sysRow.ID) {
                hiddenConceptIds.add(NormalizeUUID(sysRow.ID));
            }
            visibleExistingByName.delete(key);
            continue;
        }
        if (sysRow.ID) {
            visibleStatusById.set(NormalizeUUID(sysRow.ID), callerRow!.Status);
        }
        if (hiddenConceptNames.has(key)) {
            continue;
        }
        const existing = visibleExistingByName.get(key);
        const candRank = CONCEPT_STATUS_PRIORITY[callerRow!.Status] ?? UNRANKED_STATUS_PRIORITY;
        const prevRank = existing ? (CONCEPT_STATUS_PRIORITY[existing.Status] ?? UNRANKED_STATUS_PRIORITY) : Number.POSITIVE_INFINITY;
        if (candRank < prevRank) {
            visibleExistingByName.set(key, { ID: sysRow.ID, Status: callerRow!.Status });
        }
    }

    return { visibleExistingByName, visibleStatusById, hiddenConceptNames, hiddenConceptIds };
}

async function loadConceptTypesLookup(
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{
    readonly ok: boolean;
    readonly errorMessage?: string;
    readonly byLower: ReadonlyMap<string, string>;
    readonly defaultId: string | null;
}> {
    if (!provider.EntityByName(GRAPH_CONCEPT_TYPES_ENTITY)) {
        return { ok: true, byLower: new Map(), defaultId: null };
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID: string; Name: string }>(
        {
            EntityName: GRAPH_CONCEPT_TYPES_ENTITY,
            Fields: ['ID', 'Name'],
            ResultType: 'simple',
            IgnoreMaxRows: true,
        },
        contextUser,
    );
    if (!res.Success) {
        return {
            ok: false,
            errorMessage: `Failed loading ${GRAPH_CONCEPT_TYPES_ENTITY}: ${res.ErrorMessage ?? 'unknown error'}`,
            byLower: new Map(),
            defaultId: null,
        };
    }
    const byLower = new Map<string, string>();
    for (const ct of res.Results ?? []) {
        byLower.set(ct.Name.trim().toLowerCase(), ct.ID);
    }
    const defaultId = byLower.get('term') ?? (res.Results?.[0]?.ID ?? null);
    return { ok: true, byLower, defaultId };
}

/**
 * Loads target graph concepts as BOTH `contextUser` (caller visibility / redaction / RLS) and
 * `systemUser` (authoritative existence check) via keyset pagination so hidden or redacted
 * concepts are never treated as absent and re-proposed, while failing closed on read errors.
 */
async function loadConceptInventoryAndTypes(
    graphId: string,
    graphName: string,
    cachedSystemUser: UserInfo | null,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly inventory: ConceptInventoryAndTypes | null; readonly errorMessage?: string }> {
    const systemUser = cachedSystemUser ?? (await ResolveSystemReadUserOrThrow(provider));
    const rv = RunView.FromMetadataProvider(provider);
    const filter = `[GraphID] = '${EscapeSQLString(graphId)}'`;
    const [callerExistingRes, systemExistingRes, conceptTypes] = await Promise.all([
        readRowsWithKeyset<ConceptRowSummary>(rv, GRAPH_CONCEPTS_ENTITY, ['ID', 'Name', 'Status'], filter, contextUser),
        readRowsWithKeyset<ConceptRowSummary>(rv, GRAPH_CONCEPTS_ENTITY, ['ID', 'Name', 'Status'], filter, systemUser),
        loadConceptTypesLookup(contextUser, provider),
    ]);

    if (!callerExistingRes.Success || !systemExistingRes.Success) {
        const errDetail = callerExistingRes.ErrorMessage ?? systemExistingRes.ErrorMessage ?? 'unknown error';
        return {
            inventory: null,
            errorMessage: `Failed loading existing concepts for graph '${graphName}': ${errDetail}`,
        };
    }
    if (!conceptTypes.ok) {
        return {
            inventory: null,
            errorMessage: conceptTypes.errorMessage ?? `Failed loading concept types for graph '${graphName}'.`,
        };
    }

    const { visibleExistingByName, visibleStatusById, hiddenConceptNames, hiddenConceptIds } = classifyConceptsByVisibility(
        systemExistingRes.Results,
        callerExistingRes.Results,
    );

    return {
        inventory: {
            systemUser,
            visibleExistingByName,
            visibleStatusById,
            hiddenConceptNames,
            hiddenConceptIds,
            conceptTypeIdByLower: conceptTypes.byLower,
            defaultConceptTypeId: conceptTypes.defaultId,
        },
    };
}

function findEdgeTypeForGraph(
    edgeTypeName: string,
    graphId: string,
    edgeTypes: readonly EdgeTypeSchemaItem[],
): EdgeTypeSchemaItem | undefined {
    const targetLower = edgeTypeName.trim().toLowerCase();
    let globalMatch: EdgeTypeSchemaItem | undefined;
    for (const et of edgeTypes) {
        if (et.Name.trim().toLowerCase() !== targetLower) {
            continue;
        }
        if (et.GraphID != null) {
            if (UUIDsEqual(et.GraphID, graphId)) {
                return et;
            }
            continue;
        }
        globalMatch = globalMatch ?? et;
    }
    return globalMatch;
}

function isUndirectedEdgeType(edgeType: Pick<EdgeTypeSchemaItem, 'Name' | 'IsDirected'>): boolean {
    return edgeType.IsDirected === false || (edgeType.IsDirected == null && edgeType.Name.trim().toLowerCase() === 'relatedto');
}

function buildStoredEdgeLookupKey(params: {
    readonly edgeTypeId: string;
    readonly undirected: boolean;
    readonly srcEntityId: string;
    readonly srcRecordId: string;
    readonly tgtEntityId: string;
    readonly tgtRecordId: string;
}): string {
    const left = `${params.srcEntityId.trim().toLowerCase()}|${params.srcRecordId.trim().toLowerCase()}`;
    const right = `${params.tgtEntityId.trim().toLowerCase()}|${params.tgtRecordId.trim().toLowerCase()}`;
    const [first, second] = params.undirected && left > right ? [right, left] : [left, right];
    return `${params.edgeTypeId.trim().toLowerCase()}|${first}|${second}`;
}

async function loadExistingEdgesInventory(params: {
    readonly graphId: string;
    readonly parsed: CanonParsedImportModel;
    readonly edgeTypes: readonly EdgeTypeSchemaItem[];
    readonly systemUser: UserInfo;
    readonly contextUser: UserInfo;
    readonly provider: IMetadataProvider;
}): Promise<{ readonly byKey: ReadonlyMap<string, ExistingEdgeClassification>; readonly errorMessage?: string }> {
    const byKey = new Map<string, ExistingEdgeClassification>();
    if (params.parsed.Edges.length === 0 || !params.provider.EntityByName(GRAPH_EDGES_ENTITY)) {
        return { byKey };
    }

    const edgeTypesById = new UUIDMap<EdgeTypeSchemaItem>();
    const referencedTypeIds = new UUIDSet();
    for (const edge of params.parsed.Edges) {
        const et = findEdgeTypeForGraph(edge.EdgeTypeName, params.graphId, params.edgeTypes);
        if (et && et.AllowStored) {
            edgeTypesById.Set(et.ID, et);
            referencedTypeIds.Add(et.ID);
        }
    }
    if (referencedTypeIds.Size === 0) {
        return { byKey };
    }

    const rv = RunView.FromMetadataProvider(params.provider);
    const typeIdList = Array.from(referencedTypeIds);
    const systemEdges: StoredEdgeSummary[] = [];
    const callerEdgeIds = new UUIDSet();

    for (let i = 0; i < typeIdList.length; i += IMPORT_SQL_IN_CHUNK_SIZE) {
        const chunk = typeIdList.slice(i, i + IMPORT_SQL_IN_CHUNK_SIZE);
        const typeClause = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const filter = `[GraphID] = '${EscapeSQLString(params.graphId)}' AND [EdgeTypeID] IN (${typeClause})`;
        const fields = [
            'ID',
            'EdgeTypeID',
            'SourceEntityID',
            'SourceRecordID',
            'TargetEntityID',
            'TargetRecordID',
            'Status',
        ];
        const [sysRes, callerRes] = await Promise.all([
            readRowsWithKeyset<StoredEdgeSummary>(rv, GRAPH_EDGES_ENTITY, fields, filter, params.systemUser),
            readRowsWithKeyset<StoredEdgeSummary>(rv, GRAPH_EDGES_ENTITY, ['ID'], filter, params.contextUser),
        ]);
        if (!sysRes.Success || !callerRes.Success) {
            return {
                byKey,
                errorMessage: sysRes.ErrorMessage ?? callerRes.ErrorMessage ?? 'Failed loading existing graph edges.',
            };
        }
        systemEdges.push(...sysRes.Results);
        for (const cRow of callerRes.Results) {
            if (cRow.ID) {
                callerEdgeIds.Add(cRow.ID);
            }
        }
    }

    for (const edgeRow of systemEdges) {
        const edgeType = edgeTypesById.Get(edgeRow.EdgeTypeID);
        if (!edgeType || !edgeRow.SourceEntityID || !edgeRow.SourceRecordID || !edgeRow.TargetEntityID || !edgeRow.TargetRecordID) {
            continue;
        }
        const key = buildStoredEdgeLookupKey({
            edgeTypeId: edgeRow.EdgeTypeID,
            undirected: isUndirectedEdgeType(edgeType),
            srcEntityId: edgeRow.SourceEntityID,
            srcRecordId: edgeRow.SourceRecordID,
            tgtEntityId: edgeRow.TargetEntityID,
            tgtRecordId: edgeRow.TargetRecordID,
        });
        const callerCanSee = Boolean(edgeRow.ID && callerEdgeIds.Has(edgeRow.ID));
        const prev = byKey.get(key);
        if (!callerCanSee) {
            byKey.set(key, { Hidden: true, BestVisibleStatus: null });
            continue;
        }
        if (prev?.Hidden) {
            continue;
        }
        const candRank = EDGE_STATUS_PRIORITY[edgeRow.Status] ?? UNRANKED_STATUS_PRIORITY;
        const prevRank = prev?.BestVisibleStatus
            ? (EDGE_STATUS_PRIORITY[prev.BestVisibleStatus] ?? UNRANKED_STATUS_PRIORITY)
            : Number.POSITIVE_INFINITY;
        if (candRank < prevRank) {
            byKey.set(key, { Hidden: false, BestVisibleStatus: edgeRow.Status });
        }
    }

    return { byKey };
}

interface ConceptClaimSpec {
    readonly problemKey: string;
    readonly claim: string;
    readonly claimHash: string;
}

async function buildConceptClaimSpec(
    trimmedName: string,
    key: string,
    graphId: string,
): Promise<ConceptClaimSpec> {
    // H3 / ADV-4: Claim & ProblemKey omit graphName (graphId is already hashed by ComputeCanonProposalClaimHash)
    // and remain format- & batch-independent so renames and cross-format imports deduplicate reliably.
    const problemKey = `import:concept:${sanitizeProblemSegment(trimmedName)}`;
    const claim = `Import concept '${key}' into target graph.`;
    const claimHash = await ComputeCanonProposalClaimHash('Create Canon Concept', graphId, `${problemKey}|${claim}`);
    return { problemKey, claim, claimHash };
}

interface EdgeClaimSpec {
    readonly problemKey: string;
    readonly claim: string;
    readonly claimHash: string;
}

async function buildEdgeClaimSpec(
    edge: CanonImportEdgeItem,
    edgeType: Pick<EdgeTypeSchemaItem, 'Name' | 'IsDirected'>,
    graphId: string,
): Promise<EdgeClaimSpec> {
    const rawSrcId = normalizeEndpointClaimIdentity(edge.Source);
    const rawTgtId = normalizeEndpointClaimIdentity(edge.Target);
    const undirected = isUndirectedEdgeType(edgeType);
    const [canonSrc, canonTgt] = undirected && rawSrcId > rawTgtId ? [rawTgtId, rawSrcId] : [rawSrcId, rawTgtId];
    const edgeKey = `${sanitizeProblemSegment(edgeType.Name)}:${sanitizeProblemSegment(canonSrc)}:${sanitizeProblemSegment(canonTgt)}`;
    const problemKey = `import:edge:${edgeKey}`.slice(0, MAX_IMPORT_EDGE_PROBLEM_KEY_LENGTH);
    const claim = undirected
        ? `Import undirected '${edgeType.Name}' edge between ${canonSrc} and ${canonTgt} in target graph.`
        : `Import '${edgeType.Name}' edge from ${canonSrc} to ${canonTgt} in target graph.`;
    const claimHash = await ComputeCanonProposalClaimHash('Create Graph Edge', graphId, `${problemKey}|${claim}`);
    return { problemKey, claim, claimHash };
}

interface PrecomputedClaimSpecs {
    readonly conceptSpecs: ReadonlyMap<number, ConceptClaimSpec>;
    readonly edgeSpecs: ReadonlyMap<number, EdgeClaimSpec>;
    readonly ledgerStates: ClaimHashLookupResult;
}

async function precomputeAndLookupLedgerClaims(
    parsed: CanonParsedImportModel,
    graphId: string,
    edgeTypes: readonly EdgeTypeSchemaItem[],
    systemUser: UserInfo,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<PrecomputedClaimSpecs> {
    const conceptSpecs = new Map<number, ConceptClaimSpec>();
    const edgeSpecs = new Map<number, EdgeClaimSpec>();
    const allHashes: string[] = [];

    for (let i = 0; i < parsed.Concepts.length; i += 1) {
        const trimmedName = parsed.Concepts[i].Name.trim();
        if (!trimmedName) {
            continue;
        }
        const spec = await buildConceptClaimSpec(trimmedName, normalizeNameKey(trimmedName), graphId);
        conceptSpecs.set(i, spec);
        allHashes.push(spec.claimHash);
    }

    for (let i = 0; i < parsed.Edges.length; i += 1) {
        const edge = parsed.Edges[i];
        const edgeType = findEdgeTypeForGraph(edge.EdgeTypeName, graphId, edgeTypes);
        if (!edgeType || !edgeType.AllowStored) {
            continue;
        }
        const spec = await buildEdgeClaimSpec(edge, edgeType, graphId);
        edgeSpecs.set(i, spec);
        allHashes.push(spec.claimHash);
    }

    const ledgerStates = await LookupLedgerClaimHashStates(allHashes, systemUser, contextUser, provider);
    return { conceptSpecs, edgeSpecs, ledgerStates };
}

interface ConceptPassResult {
    readonly outcomes: readonly CanonImportConceptOutcome[];
    readonly acceptedOrExistingConceptNames: ReadonlySet<string>;
    readonly invisibleConceptKeys: ReadonlySet<string>;
    readonly warnings: readonly string[];
    readonly writtenProposalCount: number;
    readonly plannedProposalCount: number;
    readonly skippedCount: number;
}

function buildInvisibleConceptOutcome(conceptType: CanonImportConceptType): CanonImportConceptOutcome {
    // H4: Collapse hidden DB concepts, invisible open proposals, and invisible rejected proposals into
    // one indistinguishable outcome so callers gain zero existence/lifecycle oracle.
    return {
        Name: NOT_VISIBLE_CONCEPT_LABEL,
        ConceptType: conceptType,
        Status: 'SkippedExisting',
        ProposalID: null,
        Reason: INVISIBLE_CONCEPT_REASON,
    };
}

async function tryRecordConceptProposal(params: {
    readonly concept: CanonImportConceptItem;
    readonly trimmedName: string;
    readonly resolvedConceptTypeId: string;
    readonly spec: ConceptClaimSpec;
    readonly parsed: CanonParsedImportModel;
    readonly graphId: string;
    readonly batchKey: string;
    readonly trustCeiling: CanonProposalTrustCeiling;
    readonly sources?: readonly CanonProposalSourceInput[];
    readonly contextUser: UserInfo;
    readonly provider: IMetadataProvider;
}): Promise<CanonImportConceptOutcome> {
    const { concept, trimmedName, resolvedConceptTypeId, spec, parsed, graphId, batchKey, trustCeiling, sources, contextUser, provider } = params;
    const proposedPayload: ProposalJsonObject = {
        name: trimmedName,
        conceptType: concept.ConceptType,
        conceptTypeId: resolvedConceptTypeId,
        authorityTierId: null,
        description: concept.Description ?? null,
        specification: concept.Specification ?? null,
        synonyms: concept.Synonyms ? [...concept.Synonyms] : [],
        externalUri: concept.ExternalUri ?? null,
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
                        Title: `Import ${parsed.Format} concept: ${trimmedName}`.slice(0, MAX_IMPORT_PROPOSAL_TITLE_LENGTH),
                        Claim: spec.claim,
                        Rationale: `Imported from ${parsed.Format} (${parsed.SpecVersion}, batch=${batchKey})${parsed.Title ? ` '${parsed.Title}'` : ''}. Lands as Proposed pending steward review (D48 / MJ#6811).`,
                        ProblemKey: spec.problemKey,
                        ProblemSummary: `External ${parsed.Format} concept candidate '${trimmedName}'`,
                        ProposedPayload: proposedPayload,
                        GraphID: graphId,
                        ClaimHash: spec.claimHash,
                        SourceTrustCeiling: trustCeiling,
                        InitialStatus: 'Awaiting Approval',
                        ...(sources && sources.length > 0 ? { Sources: sources } : {}),
                    },
                    contextUser,
                    provider,
                ),
        );
        return {
            Name: trimmedName,
            ConceptType: concept.ConceptType,
            Status: 'Proposed',
            ProposalID: recorded.Proposal.ID,
        };
    } catch (err: unknown) {
        LogError(
            `CanonTaxonomyImporter: failed recording concept proposal for '${trimmedName}' in graph '${graphId}': ${err instanceof Error ? err.message : String(err)}`,
        );
        return {
            Name: trimmedName,
            ConceptType: concept.ConceptType,
            Status: 'Error',
            Reason: 'Failed recording concept proposal; see server logs for details.',
        };
    }
}

interface ConceptPassMutableState {
    readonly seenInputConcepts: Set<string>;
    readonly acceptedOrExistingConceptNames: Set<string>;
    readonly invisibleConceptKeys: Set<string>;
    readonly warnings: string[];
}

function checkPreExistingOrSuppressedConcept(
    concept: CanonImportConceptItem,
    trimmedName: string,
    key: string,
    index: number,
    graphName: string,
    inventory: ConceptInventoryAndTypes,
    claims: PrecomputedClaimSpecs,
    state: ConceptPassMutableState,
): CanonImportConceptOutcome | null {
    if (state.seenInputConcepts.has(key)) {
        return {
            Name: trimmedName,
            ConceptType: concept.ConceptType,
            Status: 'SkippedDuplicateInInput',
            Reason: 'Duplicate concept name in the same import payload.',
        };
    }
    state.seenInputConcepts.add(key);

    if (inventory.hiddenConceptNames.has(key)) {
        state.invisibleConceptKeys.add(key);
        return buildInvisibleConceptOutcome(concept.ConceptType);
    }

    const existing = inventory.visibleExistingByName.get(key);
    if (existing) {
        const isRejected = existing.Status === 'Rejected';
        return {
            Name: trimmedName,
            ConceptType: concept.ConceptType,
            Status: isRejected ? 'SkippedRejected' : 'SkippedExisting',
            Reason: isRejected
                ? 'Concept was previously Rejected in this graph (D68 suppression).'
                : `Concept '${trimmedName}' already exists in graph '${graphName}' (Status=${existing.Status}).`,
        };
    }

    const spec = claims.conceptSpecs.get(index)!;
    const ledgerState = claims.ledgerStates.ByHash.get(spec.claimHash.toLowerCase());
    if (ledgerState?.OpenProposal) {
        if (claims.ledgerStates.CallerVisibleProposalIDs.Has(ledgerState.OpenProposal.ID)) {
            state.acceptedOrExistingConceptNames.add(key);
            return {
                Name: trimmedName,
                ConceptType: concept.ConceptType,
                Status: 'SkippedOpenProposal',
                ProposalID: ledgerState.OpenProposal.ID,
                Reason: `An open proposal with identical ClaimHash already exists (Status=${ledgerState.OpenProposal.Status}).`,
            };
        }
        state.invisibleConceptKeys.add(key);
        return buildInvisibleConceptOutcome(concept.ConceptType);
    }

    if (ledgerState?.RejectedProposal) {
        if (claims.ledgerStates.CallerVisibleProposalIDs.Has(ledgerState.RejectedProposal.ID)) {
            return {
                Name: trimmedName,
                ConceptType: concept.ConceptType,
                Status: 'SkippedRejected',
                Reason: 'Previously Rejected proposal with identical ClaimHash (D68 suppression).',
            };
        }
        state.invisibleConceptKeys.add(key);
        return buildInvisibleConceptOutcome(concept.ConceptType);
    }

    return null;
}

async function processImportConcepts(params: {
    readonly parsed: CanonParsedImportModel;
    readonly graphId: string;
    readonly graphName: string;
    readonly dryRun: boolean;
    readonly batchKey: string;
    readonly trustCeiling: CanonProposalTrustCeiling;
    readonly sources?: readonly CanonProposalSourceInput[];
    readonly inventory: ConceptInventoryAndTypes;
    readonly claims: PrecomputedClaimSpecs;
    readonly contextUser: UserInfo;
    readonly provider: IMetadataProvider;
}): Promise<ConceptPassResult> {
    const { parsed, graphId, graphName, dryRun, batchKey, trustCeiling, sources, inventory, claims, contextUser, provider } = params;
    const outcomes: CanonImportConceptOutcome[] = [];
    const acceptedOrExistingConceptNames = new Set<string>();
    const invisibleConceptKeys = new Set<string>(inventory.hiddenConceptNames);
    const warnings: string[] = [...parsed.Warnings];

    for (const [nameKey, row] of inventory.visibleExistingByName) {
        if (row.Status !== 'Rejected' && row.Status !== 'Deprecated') {
            acceptedOrExistingConceptNames.add(nameKey);
        }
    }

    const state: ConceptPassMutableState = {
        seenInputConcepts: new Set<string>(),
        acceptedOrExistingConceptNames,
        invisibleConceptKeys,
        warnings,
    };
    const hasConceptTypeEntity = Boolean(provider.EntityByName?.(GRAPH_CONCEPT_TYPES_ENTITY));
    let writtenProposalCount = 0;
    let plannedProposalCount = 0;
    let skippedCount = 0;

    for (let i = 0; i < parsed.Concepts.length; i += 1) {
        const concept = parsed.Concepts[i];
        const trimmedName = concept.Name.trim();
        if (!trimmedName) {
            continue;
        }
        const key = normalizeNameKey(trimmedName);
        const skippedOutcome = checkPreExistingOrSuppressedConcept(
            concept,
            trimmedName,
            key,
            i,
            graphName,
            inventory,
            claims,
            state,
        );
        if (skippedOutcome) {
            skippedCount += 1;
            outcomes.push(skippedOutcome);
            continue;
        }

        // Q3: Authority tier comes only from verified Content Source or the approver — never the import file.
        if (concept.SourceAuthorityTierName?.trim()) {
            warnings.push(
                `Ignored file-supplied AuthorityTierName '${concept.SourceAuthorityTierName.trim()}' on concept '${trimmedName}' (Q3: authority tier is determined by the Content Source or approver).`,
            );
        }

        const resolvedConceptTypeId =
            inventory.conceptTypeIdByLower.get(concept.ConceptType.trim().toLowerCase()) ??
            inventory.defaultConceptTypeId;

        if (dryRun) {
            if (!resolvedConceptTypeId && hasConceptTypeEntity) {
                outcomes.push({
                    Name: trimmedName,
                    ConceptType: concept.ConceptType,
                    Status: 'Error',
                    Reason: `Unable to resolve MJ: Graph Concept Types ID for ConceptType '${concept.ConceptType}'.`,
                });
                continue;
            }
            acceptedOrExistingConceptNames.add(key);
            plannedProposalCount += 1;
            outcomes.push({
                Name: trimmedName,
                ConceptType: concept.ConceptType,
                Status: 'WouldPropose',
                Reason: 'Dry run enabled; proposal not written.',
            });
            continue;
        }

        if (!resolvedConceptTypeId) {
            outcomes.push({
                Name: trimmedName,
                ConceptType: concept.ConceptType,
                Status: 'Error',
                Reason: `Unable to resolve MJ: Graph Concept Types ID for ConceptType '${concept.ConceptType}'.`,
            });
            continue;
        }

        const writtenOutcome = await tryRecordConceptProposal({
            concept,
            trimmedName,
            resolvedConceptTypeId,
            spec: claims.conceptSpecs.get(i)!,
            parsed,
            graphId,
            batchKey,
            trustCeiling,
            sources,
            contextUser,
            provider,
        });
        outcomes.push(writtenOutcome);
        if (writtenOutcome.Status === 'Proposed') {
            acceptedOrExistingConceptNames.add(key);
            writtenProposalCount += 1;
            plannedProposalCount += 1;
        }
    }

    return {
        outcomes,
        acceptedOrExistingConceptNames,
        invisibleConceptKeys,
        warnings,
        writtenProposalCount,
        plannedProposalCount,
        skippedCount,
    };
}

interface EdgePassResult {
    readonly outcomes: readonly CanonImportEdgeOutcome[];
    readonly writtenProposalCount: number;
    readonly plannedProposalCount: number;
    readonly skippedCount: number;
}

function resolveImportEdgeEndpointEntityId(
    ref: CanonImportEndpointRef,
    conceptsEntityId: string,
    graphName: string,
    visibleExistingByName: ReadonlyMap<string, { readonly ID: string; readonly Status: MJGraphConceptEntity['Status'] }>,
    visibleStatusById: ReadonlyMap<string, MJGraphConceptEntity['Status']>,
    acceptedOrExistingConceptNames: ReadonlySet<string>,
    provider: IMetadataProvider,
): { readonly entityId: string; readonly recordId: string | null; readonly resolved: boolean; readonly reason?: string } {
    if (ref.Kind === 'Concept') {
        const nameKey = normalizeNameKey(ref.ConceptName);
        const existing = visibleExistingByName.get(nameKey);
        if (existing?.Status === 'Rejected') {
            return {
                entityId: conceptsEntityId,
                recordId: existing.ID,
                resolved: false,
                reason: `Endpoint concept '${ref.ConceptName}' is Rejected (D68).`,
            };
        }
        if (existing?.Status === 'Deprecated') {
            return {
                entityId: conceptsEntityId,
                recordId: existing.ID,
                resolved: false,
                reason: `Endpoint concept '${ref.ConceptName}' is Deprecated and cannot receive new edges.`,
            };
        }
        if (!acceptedOrExistingConceptNames.has(nameKey)) {
            return {
                entityId: conceptsEntityId,
                recordId: null,
                resolved: false,
                reason: `Endpoint concept '${ref.ConceptName}' not found in import payload or target graph.`,
            };
        }
        return {
            entityId: conceptsEntityId,
            recordId: existing?.ID ?? null,
            resolved: Boolean(conceptsEntityId),
        };
    }
    const info = provider.EntityByName(ref.EntityName);
    if (!info) {
        return {
            entityId: '',
            recordId: null,
            resolved: false,
            reason: `Endpoint entity '${ref.EntityName}' does not exist in metadata.`,
        };
    }
    const recordId = ref.RecordID.trim();
    if (conceptsEntityId && UUIDsEqual(info.ID, conceptsEntityId)) {
        const conceptStatus = visibleStatusById.get(NormalizeUUID(recordId));
        if (!conceptStatus) {
            return {
                entityId: conceptsEntityId,
                recordId,
                resolved: false,
                reason: `Endpoint concept record '${recordId}' not found in target graph '${graphName}'.`,
            };
        }
        if (conceptStatus === 'Rejected') {
            return {
                entityId: conceptsEntityId,
                recordId,
                resolved: false,
                reason: `Endpoint concept record '${recordId}' is Rejected (D68).`,
            };
        }
        if (conceptStatus === 'Deprecated') {
            return {
                entityId: conceptsEntityId,
                recordId,
                resolved: false,
                reason: `Endpoint concept record '${recordId}' is Deprecated and cannot receive new edges.`,
            };
        }
    }
    return { entityId: info.ID, recordId, resolved: true };
}

function buildInvisibleEdgeOutcome(
    edgeTypeName: string,
    sourceLabel: string,
    targetLabel: string,
): CanonImportEdgeOutcome {
    // H4: Collapse hidden endpoints, invisible DB edges, invisible open edge proposals, and invisible
    // rejected edge proposals into one indistinguishable response shape.
    return {
        EdgeTypeName: edgeTypeName,
        SourceLabel: sourceLabel,
        TargetLabel: targetLabel,
        Status: 'SkippedUnresolvedEndpoint',
        ProposalID: null,
        Reason: INVISIBLE_EDGE_REASON,
    };
}

async function tryRecordEdgeProposal(params: {
    readonly edge: CanonImportEdgeItem;
    readonly edgeType: EdgeTypeSchemaItem;
    readonly sourceLabel: string;
    readonly targetLabel: string;
    readonly srcEntityId: string;
    readonly srcRecordId: string | null;
    readonly tgtEntityId: string;
    readonly tgtRecordId: string | null;
    readonly spec: EdgeClaimSpec;
    readonly parsed: CanonParsedImportModel;
    readonly graphId: string;
    readonly batchKey: string;
    readonly trustCeiling: CanonProposalTrustCeiling;
    readonly sources?: readonly CanonProposalSourceInput[];
    readonly contextUser: UserInfo;
    readonly provider: IMetadataProvider;
}): Promise<CanonImportEdgeOutcome> {
    const {
        edge,
        edgeType,
        sourceLabel,
        targetLabel,
        srcEntityId,
        srcRecordId,
        tgtEntityId,
        tgtRecordId,
        spec,
        parsed,
        graphId,
        batchKey,
        trustCeiling,
        sources,
        contextUser,
        provider,
    } = params;

    const proposedPayload: ProposalJsonObject = {
        edgeTypeId: edgeType.ID,
        edgeTypeName: edgeType.Name,
        sourceEntityId: srcEntityId,
        sourceEntityName: edge.Source.Kind === 'Concept' ? GRAPH_CONCEPTS_ENTITY : edge.Source.EntityName,
        sourceRecordId: srcRecordId,
        sourceConceptName: edge.Source.Kind === 'Concept' ? edge.Source.ConceptName : null,
        targetEntityId: tgtEntityId,
        targetEntityName: edge.Target.Kind === 'Concept' ? GRAPH_CONCEPTS_ENTITY : edge.Target.EntityName,
        targetRecordId: tgtRecordId,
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
                        Title: `Import ${parsed.Format} edge: ${sourceLabel} -[${edgeType.Name}]-> ${targetLabel}`.slice(
                            0,
                            MAX_IMPORT_PROPOSAL_TITLE_LENGTH,
                        ),
                        Claim: spec.claim,
                        Rationale: `Imported edge from ${parsed.Format} (${parsed.SpecVersion}) validated against MJ: Graph Edge Type Endpoints. Lands as Proposed pending steward review.`,
                        ProblemKey: spec.problemKey,
                        ProblemSummary: `External ${parsed.Format} edge '${edgeType.Name}'`,
                        ProposedPayload: proposedPayload,
                        GraphID: graphId,
                        ClaimHash: spec.claimHash,
                        SourceTrustCeiling: trustCeiling,
                        InitialStatus: 'Awaiting Approval',
                        ...(sources && sources.length > 0 ? { Sources: sources } : {}),
                    },
                    contextUser,
                    provider,
                ),
        );
        return {
            EdgeTypeName: edgeType.Name,
            SourceLabel: sourceLabel,
            TargetLabel: targetLabel,
            Status: 'Proposed',
            ProposalID: recorded.Proposal.ID,
        };
    } catch (err: unknown) {
        LogError(
            `CanonTaxonomyImporter: failed recording edge proposal for ${sourceLabel} -[${edgeType.Name}]-> ${targetLabel} in graph '${graphId}': ${err instanceof Error ? err.message : String(err)}`,
        );
        return {
            EdgeTypeName: edgeType.Name,
            SourceLabel: sourceLabel,
            TargetLabel: targetLabel,
            Status: 'Error',
            Reason: 'Failed recording edge proposal; see server logs for details.',
        };
    }
}

interface ValidatedEdgeCandidate {
    readonly edgeType: EdgeTypeSchemaItem;
    readonly spec: EdgeClaimSpec;
    readonly sourceLabel: string;
    readonly targetLabel: string;
    readonly srcEntityId: string;
    readonly srcRecordId: string | null;
    readonly tgtEntityId: string;
    readonly tgtRecordId: string | null;
}

function evaluateEdgeSuppressedOrSkipped(params: {
    readonly edge: CanonImportEdgeItem;
    readonly index: number;
    readonly conceptsEntityId: string;
    readonly graphContext: ResolvedImportGraphContext;
    readonly graphName: string;
    readonly inventory: ConceptInventoryAndTypes;
    readonly conceptPass: ConceptPassResult;
    readonly existingEdgesByKey: ReadonlyMap<string, ExistingEdgeClassification>;
    readonly claims: PrecomputedClaimSpecs;
    readonly seenInputEdges: Set<string>;
    readonly provider: IMetadataProvider;
}): { readonly outcome?: CanonImportEdgeOutcome; readonly candidate?: ValidatedEdgeCandidate } {
    const {
        edge,
        index,
        conceptsEntityId,
        graphContext,
        graphName,
        inventory,
        conceptPass,
        existingEdgesByKey,
        claims,
        seenInputEdges,
        provider,
    } = params;
    const sourceLabel = maskEndpointLabelForCaller(edge.Source, conceptPass.invisibleConceptKeys, inventory.hiddenConceptIds);
    const targetLabel = maskEndpointLabelForCaller(edge.Target, conceptPass.invisibleConceptKeys, inventory.hiddenConceptIds);

    const edgeType = findEdgeTypeForGraph(edge.EdgeTypeName, graphContext.graph.ID, graphContext.edgeTypes);
    if (!edgeType || !edgeType.AllowStored) {
        return {
            outcome: {
                EdgeTypeName: edge.EdgeTypeName,
                SourceLabel: sourceLabel,
                TargetLabel: targetLabel,
                Status: 'SkippedInvalidEdgeType',
                Reason: !edgeType
                    ? `Unknown MJ: Graph Edge Types name '${edge.EdgeTypeName}'.`
                    : `Edge type '${edgeType.Name}' is provider-only (AllowStored = false) and cannot be stored in MJ: Graph Edges.`,
            },
        };
    }

    const spec = claims.edgeSpecs.get(index)!;
    const touchesInvisible =
        isHiddenConceptEndpoint(edge.Source, conceptPass.invisibleConceptKeys, inventory.hiddenConceptIds) ||
        isHiddenConceptEndpoint(edge.Target, conceptPass.invisibleConceptKeys, inventory.hiddenConceptIds);
    if (touchesInvisible) {
        return { outcome: buildInvisibleEdgeOutcome(edgeType.Name, sourceLabel, targetLabel) };
    }

    const dedupKey = spec.claimHash.toLowerCase();
    if (seenInputEdges.has(dedupKey)) {
        return {
            outcome: {
                EdgeTypeName: edgeType.Name,
                SourceLabel: sourceLabel,
                TargetLabel: targetLabel,
                Status: 'SkippedDuplicateInInput',
                Reason: 'Duplicate edge in the same import payload.',
            },
        };
    }
    seenInputEdges.add(dedupKey);

    const srcResolved = resolveImportEdgeEndpointEntityId(
        edge.Source,
        conceptsEntityId,
        graphName,
        inventory.visibleExistingByName,
        inventory.visibleStatusById,
        conceptPass.acceptedOrExistingConceptNames,
        provider,
    );
    const tgtResolved = resolveImportEdgeEndpointEntityId(
        edge.Target,
        conceptsEntityId,
        graphName,
        inventory.visibleExistingByName,
        inventory.visibleStatusById,
        conceptPass.acceptedOrExistingConceptNames,
        provider,
    );
    if (!srcResolved.resolved || !tgtResolved.resolved) {
        return {
            outcome: {
                EdgeTypeName: edgeType.Name,
                SourceLabel: sourceLabel,
                TargetLabel: targetLabel,
                Status: 'SkippedUnresolvedEndpoint',
                Reason: srcResolved.reason ?? tgtResolved.reason ?? 'Unresolved edge endpoint.',
            },
        };
    }

    const sourceAllowed = graphContext.validateEdgeEndpoint(edgeType.ID, 'Source', srcResolved.entityId);
    const targetAllowed = graphContext.validateEdgeEndpoint(edgeType.ID, 'Target', tgtResolved.entityId);
    if (!sourceAllowed || !targetAllowed) {
        return {
            outcome: {
                EdgeTypeName: edgeType.Name,
                SourceLabel: sourceLabel,
                TargetLabel: targetLabel,
                Status: 'SkippedInvalidEndpoint',
                Reason: `Edge type '${edgeType.Name}' endpoint rules reject ${!sourceAllowed ? `source (${sourceLabel})` : `target (${targetLabel})`} per MJ: Graph Edge Type Endpoints.`,
            },
        };
    }

    if (srcResolved.recordId && tgtResolved.recordId) {
        const storedEdgeKey = buildStoredEdgeLookupKey({
            edgeTypeId: edgeType.ID,
            undirected: isUndirectedEdgeType(edgeType),
            srcEntityId: srcResolved.entityId,
            srcRecordId: srcResolved.recordId,
            tgtEntityId: tgtResolved.entityId,
            tgtRecordId: tgtResolved.recordId,
        });
        const existingEdge = existingEdgesByKey.get(storedEdgeKey);
        if (existingEdge) {
            if (existingEdge.Hidden) {
                return { outcome: buildInvisibleEdgeOutcome(edgeType.Name, sourceLabel, targetLabel) };
            }
            const isRejected = existingEdge.BestVisibleStatus === 'Rejected';
            return {
                outcome: {
                    EdgeTypeName: edgeType.Name,
                    SourceLabel: sourceLabel,
                    TargetLabel: targetLabel,
                    Status: isRejected ? 'SkippedRejected' : 'SkippedExisting',
                    Reason: isRejected
                        ? 'Edge was previously Rejected in this graph (D68 suppression).'
                        : `Edge already exists in graph '${graphName}' (Status=${existingEdge.BestVisibleStatus}).`,
                },
            };
        }
    }

    const ledgerState = claims.ledgerStates.ByHash.get(spec.claimHash.toLowerCase());
    if (ledgerState?.OpenProposal) {
        if (claims.ledgerStates.CallerVisibleProposalIDs.Has(ledgerState.OpenProposal.ID)) {
            return {
                outcome: {
                    EdgeTypeName: edgeType.Name,
                    SourceLabel: sourceLabel,
                    TargetLabel: targetLabel,
                    Status: 'SkippedOpenProposal',
                    ProposalID: ledgerState.OpenProposal.ID,
                    Reason: `An open edge proposal with identical ClaimHash already exists (Status=${ledgerState.OpenProposal.Status}).`,
                },
            };
        }
        return { outcome: buildInvisibleEdgeOutcome(edgeType.Name, sourceLabel, targetLabel) };
    }

    if (ledgerState?.RejectedProposal) {
        if (claims.ledgerStates.CallerVisibleProposalIDs.Has(ledgerState.RejectedProposal.ID)) {
            return {
                outcome: {
                    EdgeTypeName: edgeType.Name,
                    SourceLabel: sourceLabel,
                    TargetLabel: targetLabel,
                    Status: 'SkippedRejected',
                    Reason: 'Previously Rejected edge proposal with identical ClaimHash (D68).',
                },
            };
        }
        return { outcome: buildInvisibleEdgeOutcome(edgeType.Name, sourceLabel, targetLabel) };
    }

    return {
        candidate: {
            edgeType,
            spec,
            sourceLabel,
            targetLabel,
            srcEntityId: srcResolved.entityId,
            srcRecordId: srcResolved.recordId,
            tgtEntityId: tgtResolved.entityId,
            tgtRecordId: tgtResolved.recordId,
        },
    };
}

async function processImportEdges(params: {
    readonly parsed: CanonParsedImportModel;
    readonly graphContext: ResolvedImportGraphContext;
    readonly dryRun: boolean;
    readonly batchKey: string;
    readonly trustCeiling: CanonProposalTrustCeiling;
    readonly sources?: readonly CanonProposalSourceInput[];
    readonly inventory: ConceptInventoryAndTypes;
    readonly conceptPass: ConceptPassResult;
    readonly existingEdgesByKey: ReadonlyMap<string, ExistingEdgeClassification>;
    readonly claims: PrecomputedClaimSpecs;
    readonly contextUser: UserInfo;
    readonly provider: IMetadataProvider;
}): Promise<EdgePassResult> {
    const {
        parsed,
        graphContext,
        dryRun,
        batchKey,
        trustCeiling,
        sources,
        inventory,
        conceptPass,
        existingEdgesByKey,
        claims,
        contextUser,
        provider,
    } = params;
    const conceptsEntityId = provider.EntityByName(GRAPH_CONCEPTS_ENTITY)?.ID ?? '';
    const outcomes: CanonImportEdgeOutcome[] = [];
    const seenInputEdges = new Set<string>();
    let writtenProposalCount = 0;
    let plannedProposalCount = 0;
    let skippedCount = 0;

    for (let i = 0; i < parsed.Edges.length; i += 1) {
        const edge = parsed.Edges[i];
        const evaluated = evaluateEdgeSuppressedOrSkipped({
            edge,
            index: i,
            conceptsEntityId,
            graphContext,
            graphName: graphContext.graph.Name,
            inventory,
            conceptPass,
            existingEdgesByKey,
            claims,
            seenInputEdges,
            provider,
        });
        if (evaluated.outcome) {
            skippedCount += 1;
            outcomes.push(evaluated.outcome);
            continue;
        }
        const cand = evaluated.candidate!;
        if (dryRun) {
            plannedProposalCount += 1;
            outcomes.push({
                EdgeTypeName: cand.edgeType.Name,
                SourceLabel: cand.sourceLabel,
                TargetLabel: cand.targetLabel,
                Status: 'WouldPropose',
                Reason: 'Dry run enabled; proposal not written.',
            });
            continue;
        }

        const writtenOutcome = await tryRecordEdgeProposal({
            edge,
            edgeType: cand.edgeType,
            sourceLabel: cand.sourceLabel,
            targetLabel: cand.targetLabel,
            srcEntityId: cand.srcEntityId,
            srcRecordId: cand.srcRecordId,
            tgtEntityId: cand.tgtEntityId,
            tgtRecordId: cand.tgtRecordId,
            spec: cand.spec,
            parsed,
            graphId: graphContext.graph.ID,
            batchKey,
            trustCeiling,
            sources,
            contextUser,
            provider,
        });
        outcomes.push(writtenOutcome);
        if (writtenOutcome.Status === 'Proposed') {
            writtenProposalCount += 1;
            plannedProposalCount += 1;
        }
    }

    return { outcomes, writtenProposalCount, plannedProposalCount, skippedCount };
}

/**
 * Execute any {@link ICanonTaxonomyImporter} against a target Canon graph.
 *
 * Guarantees:
 * 1. Dry run by default (`DryRun = options.DryRun ?? true`) — writes nothing unless explicitly opted in.
 * 2. Refuses invalid source payloads before touching the database.
 * 3. Enforces caller graph `Read` for dry runs and graph `Use` (`'Execute'`) for persistent writes (Decision A36).
 * 4. Checks concept/edge/proposal existence as system user so hidden/redacted items are never re-proposed (`"exists, not visible to you"`, no name/status leak).
 * 5. Skips duplicate open proposals (`ClaimHash`), D68 rejected proposals/concepts/edges, and pre-existing graph edges.
 * 6. Ignores file-supplied authority tiers (Q3: tier comes only from Content Source or approver).
 * 7. Validates every edge against `MJ: Graph Edge Type Endpoints`.
 * 8. Writes ONLY `'Awaiting Approval'` ledger entries via {@link RecordCanonProposal} — never `Approved` rows.
 */
export async function RunCanonTaxonomyImport(
    importer: ICanonTaxonomyImporter,
    rawInput: string | Record<string, unknown>,
    options: CanonTaxonomyImportOptions,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<CanonTaxonomyImportResult> {
    const dryRun = options.DryRun ?? true;
    if (typeof rawInput === 'string' && Buffer.byteLength(rawInput, 'utf8') > MAX_CANON_IMPORT_PAYLOAD_BYTES) {
        return buildImportFailureResult({
            format: importer.Format,
            specVersion: importer.SpecVersion,
            graphId: null,
            graphName: null,
            dryRun,
            validationErrors: [
                { Path: 'Payload', Message: `Import payload exceeds maximum allowed size (${MAX_CANON_IMPORT_PAYLOAD_BYTES} bytes).` },
            ],
            warnings: [],
            errorMessage: `Import refused: payload exceeds maximum allowed size (${MAX_CANON_IMPORT_PAYLOAD_BYTES} bytes).`,
        });
    }

    const targetGraphRef = options.TargetGraphNameOrID?.trim() ?? '';
    if (!targetGraphRef) {
        return buildImportFailureResult({
            format: importer.Format,
            specVersion: importer.SpecVersion,
            graphId: null,
            graphName: null,
            dryRun,
            validationErrors: [{ Path: 'TargetGraphNameOrID', Message: 'Target graph name or ID is required.' }],
            warnings: [],
            errorMessage: 'TargetGraphNameOrID is required.',
        });
    }

    const requiredPermission = dryRun ? 'Read' : 'Execute';
    const requiredLabel = dryRun ? 'Read' : 'Use';
    const graphContext = await resolveImportGraphContext(targetGraphRef, requiredPermission, contextUser, provider);
    if (!graphContext && provider && typeof provider.EntityByName === 'function') {
        return buildImportFailureResult({
            format: importer.Format,
            specVersion: importer.SpecVersion,
            graphId: null,
            graphName: null,
            dryRun,
            validationErrors: [],
            warnings: [],
            errorMessage: `Access denied or graph not found: caller must hold ${requiredLabel} permission on active graph '${targetGraphRef}' (Decision A36).`,
        });
    }

    const parsed = importer.ParseAndValidate(rawInput);
    if (parsed.ValidationErrors.length > 0) {
        return buildImportFailureResult({
            format: parsed.Format,
            specVersion: parsed.SpecVersion,
            graphId: graphContext?.graph.ID ?? null,
            graphName: graphContext?.graph.Name ?? null,
            dryRun,
            validationErrors: parsed.ValidationErrors,
            warnings: parsed.Warnings,
            errorMessage: `Import refused: ${parsed.ValidationErrors.length} schema validation error(s): ${parsed.ValidationErrors.map((e) => `${e.Path}: ${e.Message}`).join('; ')}`,
        });
    }

    if (!graphContext) {
        return buildImportFailureResult({
            format: parsed.Format,
            specVersion: parsed.SpecVersion,
            graphId: null,
            graphName: null,
            dryRun,
            validationErrors: [],
            warnings: parsed.Warnings,
            errorMessage: `Access denied or graph not found: caller must hold ${requiredLabel} permission on active graph '${targetGraphRef}' (Decision A36).`,
        });
    }

    const { inventory, errorMessage } = await loadConceptInventoryAndTypes(
        graphContext.graph.ID,
        graphContext.graph.Name,
        graphContext.systemUser,
        contextUser,
        provider,
    );
    if (!inventory) {
        return buildImportFailureResult({
            format: parsed.Format,
            specVersion: parsed.SpecVersion,
            graphId: graphContext.graph.ID,
            graphName: graphContext.graph.Name,
            dryRun,
            validationErrors: [],
            warnings: parsed.Warnings,
            errorMessage: errorMessage ?? `Failed loading existing concepts for graph '${graphContext.graph.Name}'.`,
        });
    }

    const existingEdges = await loadExistingEdgesInventory({
        graphId: graphContext.graph.ID,
        parsed,
        edgeTypes: graphContext.edgeTypes,
        systemUser: inventory.systemUser,
        contextUser,
        provider,
    });
    if (existingEdges.errorMessage) {
        return buildImportFailureResult({
            format: parsed.Format,
            specVersion: parsed.SpecVersion,
            graphId: graphContext.graph.ID,
            graphName: graphContext.graph.Name,
            dryRun,
            validationErrors: [],
            warnings: parsed.Warnings,
            errorMessage: existingEdges.errorMessage,
        });
    }

    const trustCeiling = clampTrustCeiling(options.SourceTrustCeiling, importer.DefaultTrustCeiling);
    const batchKey = sanitizeProblemSegment(options.ImportBatchKey ?? `${parsed.Format}-${parsed.SpecVersion}`);
    const claims = await precomputeAndLookupLedgerClaims(
        parsed,
        graphContext.graph.ID,
        graphContext.edgeTypes,
        inventory.systemUser,
        contextUser,
        provider,
    );

    const conceptPass = await processImportConcepts({
        parsed,
        graphId: graphContext.graph.ID,
        graphName: graphContext.graph.Name,
        dryRun,
        batchKey,
        trustCeiling,
        sources: options.Sources,
        inventory,
        claims,
        contextUser,
        provider,
    });
    const edgePass = await processImportEdges({
        parsed,
        graphContext,
        dryRun,
        batchKey,
        trustCeiling,
        sources: options.Sources,
        inventory,
        conceptPass,
        existingEdgesByKey: existingEdges.byKey,
        claims,
        contextUser,
        provider,
    });

    const hadError =
        conceptPass.outcomes.some((c) => c.Status === 'Error') ||
        edgePass.outcomes.some((e) => e.Status === 'Error');

    return {
        Success: !hadError,
        Format: parsed.Format,
        SpecVersion: parsed.SpecVersion,
        TargetGraphID: graphContext.graph.ID,
        TargetGraphName: graphContext.graph.Name,
        DryRun: dryRun,
        ValidationErrors: [],
        Warnings: conceptPass.warnings,
        ConceptOutcomes: conceptPass.outcomes,
        EdgeOutcomes: edgePass.outcomes,
        WrittenProposalCount: conceptPass.writtenProposalCount + edgePass.writtenProposalCount,
        PlannedProposalCount: conceptPass.plannedProposalCount + edgePass.plannedProposalCount,
        SkippedCount: conceptPass.skippedCount + edgePass.skippedCount,
        ...(hadError ? { ErrorMessage: 'One or more proposals failed to write; inspect ConceptOutcomes and EdgeOutcomes.' } : {}),
    };
}

/** True when two graph concept IDs match (re-exported convenience helper for importers). */
export function AreImportIdsEqual(a: string | null | undefined, b: string | null | undefined): boolean {
    return UUIDsEqual(a, b);
}
