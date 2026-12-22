import {
    IMetadataProvider,
    Metadata,
    RunView,
    UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, GroupByUUID, NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    GraphEngine,
    LoadForeignKeyEdgeProvider,
    MJGraphEdgeProviderEntity,
    MJGraphEntity,
    MJGraphLinkEntity,
    MJGraphPermissionEntity,
    MJGraphTypeEntity,
    type ForeignKeyEdgeProviderConfig,
} from '@memberjunction/core-entities';

/** Graph Type name used for per-content-source Document Structure graphs (non-Canon). */
export const DOCUMENT_STRUCTURE_GRAPH_TYPE_NAME = 'Knowledge';
/** Edge Type name projected by Document Structure ForeignKeyEdgeProvider registrations. */
export const DOCUMENT_STRUCTURE_EDGE_TYPE_NAME = 'Contains';
/** Provider name for top-level Content Item -> section chunk edges. */
export const DOCUMENT_STRUCTURE_SECTIONS_PROVIDER_NAME = 'Document Sections';
/** Provider name for section chunk -> subsection chunk edges. */
export const DOCUMENT_STRUCTURE_SUBSECTIONS_PROVIDER_NAME = 'Subsections';
/** DriverClass registered for both Document Structure providers. */
export const DOCUMENT_STRUCTURE_DRIVER_CLASS = 'ForeignKeyEdgeProvider';
/** Default per-step row cap matching MAX_GRAPH_PROVIDER_ROWS_PER_STEP so large documents expand in one step. */
export const DOCUMENT_STRUCTURE_DEFAULT_MAX_ROWS_PER_STEP = 1000;

const CONTENT_SOURCES_ENTITY_NAME = 'MJ: Content Sources';
const CONTENT_ITEMS_ENTITY_NAME = 'MJ: Content Items';
const CONTENT_CHUNKS_ENTITY_NAME = 'MJ: Content Item Chunks';
const GRAPH_NAME_MAX_LENGTH = 255; // Matches __mj.Graph.Name nvarchar(255) column width
const DEFAULT_SCOPE_ID_SUFFIX_LENGTH = 8; // Leading 8 hex chars of scope ID disambiguate identical source names across tenants
const SECTIONS_PROVIDER_SEQUENCE = 10; // Top-level sections provider executes before subsections
const SUBSECTIONS_PROVIDER_SEQUENCE = 20; // Subsections provider executes after top-level sections

/**
 * Specification for one of the two derived edge providers (`Document Sections` and `Subsections`)
 * attached to a per-content-source Document Structure graph.
 */
export interface DocumentStructureEdgeProviderSpec {
    readonly Name: string;
    readonly Description: string;
    readonly DriverClass: typeof DOCUMENT_STRUCTURE_DRIVER_CLASS;
    readonly Sequence: number;
    readonly Configuration: ForeignKeyEdgeProviderConfig;
}

/**
 * Optional permission grant to ensure on the provisioned Document Structure graph.
 * Exactly one of `UserID` or `RoleID` must be supplied.
 */
export interface DocumentStructureGraphPermissionGrant {
    readonly UserID?: string | null;
    readonly RoleID?: string | null;
    readonly PermissionLevel: MJGraphPermissionEntity['PermissionLevel'];
}

/**
 * Options for {@link EnsureContentSourceDocumentStructureGraph}.
 */
export interface EnsureDocumentStructureGraphOptions {
    /**
     * Primary Content Source ID covered by this Document Structure graph.
     * For multi-source (e.g., per-organization) graphs, include additional source IDs in {@link ContentSourceIDs}.
     */
    readonly ContentSourceID: string;
    /**
     * Optional additional or full list of Content Source IDs covered by this graph.
     * Always merged with `ContentSourceID` (deduplicated case-insensitively).
     */
    readonly ContentSourceIDs?: readonly string[];
    /**
     * Human-readable Content Source (or tenant/scope) name used to build the collision-safe default
     * graph name `<SourceName> — Document Structure [<8-char ID>]` when `GraphName` is omitted.
     */
    readonly ContentSourceName?: string;
    /**
     * Optional explicit graph name override. When omitted, a collision-safe name incorporating the
     * leading 8 characters of `ScopeRecordID` is generated so identically named sources across
     * tenants never collide on `__mj.Graph.Name`.
     */
    readonly GraphName?: string;
    /** Optional graph description override. */
    readonly Description?: string;
    /**
     * Optional entity name written to `MJ: Graphs.ScopeEntityID`.
     * Defaults to `'MJ: Content Sources'`; multi-tenant callers (e.g., per-organization graphs)
     * may override this together with `ScopeRecordID`.
     */
    readonly ScopeEntityName?: string;
    /**
     * Optional record ID written to `MJ: Graphs.ScopeRecordID`.
     * Defaults to `ContentSourceID`.
     */
    readonly ScopeRecordID?: string;
    /**
     * Optional `MJ: Graph Permissions` grants to ensure on the graph.
     * No global `UI`/`Developer`/`Integration` grants are ever added automatically so graph access
     * follows content source ownership.
     */
    readonly Permissions?: readonly DocumentStructureGraphPermissionGrant[];
    /**
     * When `true` (default), refreshes `GraphEngine.Instance` whenever a graph or provider is
     * created or updated so runtime-provisioned graphs are immediately traversable without a restart.
     */
    readonly RefreshEngine?: boolean;
    /**
     * Optional `MaxRowsPerStep` override applied to both `ForeignKeyEdgeProvider` configs
     * (defaults to {@link DOCUMENT_STRUCTURE_DEFAULT_MAX_ROWS_PER_STEP}).
     */
    readonly MaxRowsPerStep?: number;
}

/**
 * Result returned by {@link EnsureContentSourceDocumentStructureGraph}.
 */
export interface EnsureDocumentStructureGraphResult {
    readonly Graph: MJGraphEntity;
    readonly Providers: readonly MJGraphEdgeProviderEntity[];
    readonly Links: readonly MJGraphLinkEntity[];
    readonly Permissions: readonly MJGraphPermissionEntity[];
    /** `true` when a new `MJ: Graphs` row was created; `false` when an existing scoped graph was reused. */
    readonly Created: boolean;
    /** `true` when any provider, link, or permission was created or updated. */
    readonly Updated: boolean;
}

/**
 * Formats a collision-safe default Document Structure graph name that stays within
 * `__mj.Graph.Name`'s 255-character limit while disambiguating identical source names across tenants.
 */
export function FormatDefaultDocumentStructureGraphName(
    sourceName: string | undefined,
    scopeRecordID: string,
): string {
    const cleanHex = scopeRecordID.replace(/-/g, '').trim().slice(0, DEFAULT_SCOPE_ID_SUFFIX_LENGTH).toUpperCase();
    const suffix = cleanHex.length > 0 ? ` — Document Structure [${cleanHex}]` : ' — Document Structure';
    const baseName = sourceName?.trim() || 'Content Source';
    const maxBaseLength = Math.max(1, GRAPH_NAME_MAX_LENGTH - suffix.length);
    const truncatedBase = baseName.length > maxBaseLength ? baseName.slice(0, maxBaseLength).trimEnd() : baseName;
    return `${truncatedBase}${suffix}`;
}

/**
 * Builds the two `ForeignKeyEdgeProvider` specifications (`Document Sections` and `Subsections`)
 * scoped to one or more Content Source IDs via `ForeignKeyScopeFilter`.
 */
export function BuildDocumentStructureGraphProviderConfigs(
    contentSourceIDs: string | readonly string[],
    maxRowsPerStep: number = DOCUMENT_STRUCTURE_DEFAULT_MAX_ROWS_PER_STEP,
): readonly DocumentStructureEdgeProviderSpec[] {
    const normalizedIds = normalizeDistinctIds(typeof contentSourceIDs === 'string' ? [contentSourceIDs] : contentSourceIDs);
    if (normalizedIds.length === 0) {
        throw new Error('BuildDocumentStructureGraphProviderConfigs requires at least one non-empty ContentSourceID.');
    }
    const scopeValue: string | readonly string[] = normalizedIds.length === 1 ? normalizedIds[0] : normalizedIds;

    return [
        {
            Name: DOCUMENT_STRUCTURE_SECTIONS_PROVIDER_NAME,
            Description: 'Contains edges from a Content Item in this source to each of its top-level sections (live chunks with no parent chunk).',
            DriverClass: DOCUMENT_STRUCTURE_DRIVER_CLASS,
            Sequence: SECTIONS_PROVIDER_SEQUENCE,
            Configuration: {
                SourceEntity: CONTENT_CHUNKS_ENTITY_NAME,
                ForeignKeyField: 'ContentItemID',
                TargetEntity: CONTENT_ITEMS_ENTITY_NAME,
                EdgeType: DOCUMENT_STRUCTURE_EDGE_TYPE_NAME,
                Reverse: true,
                Weight: 1,
                ExtraFilter: '[ParentChunkID] IS NULL AND [DeleteStatus] IS NULL',
                MaxRowsPerStep: maxRowsPerStep,
                ScopeFilter: {
                    ForeignKeyField: 'ContentItemID',
                    Field: 'ContentSourceID',
                    Value: scopeValue,
                },
            },
        },
        {
            Name: DOCUMENT_STRUCTURE_SUBSECTIONS_PROVIDER_NAME,
            Description: 'Contains edges from a section in this source to each of its subsections (live chunks whose ParentChunkID names it).',
            DriverClass: DOCUMENT_STRUCTURE_DRIVER_CLASS,
            Sequence: SUBSECTIONS_PROVIDER_SEQUENCE,
            Configuration: {
                SourceEntity: CONTENT_CHUNKS_ENTITY_NAME,
                ForeignKeyField: 'ParentChunkID',
                TargetEntity: CONTENT_CHUNKS_ENTITY_NAME,
                EdgeType: DOCUMENT_STRUCTURE_EDGE_TYPE_NAME,
                Reverse: true,
                Weight: 1,
                ExtraFilter: '[DeleteStatus] IS NULL',
                MaxRowsPerStep: maxRowsPerStep,
                ScopeFilter: {
                    ForeignKeyField: 'ContentItemID',
                    Field: 'ContentSourceID',
                    Value: scopeValue,
                },
            },
        },
    ];
}

/**
 * Idempotently provisions (or updates) a per-content-source (or multi-source) `Knowledge` (`OnDemand`)
 * Document Structure graph with scoped `ForeignKeyEdgeProvider` registrations, `MJ: Graph Links`
 * (`LinkType = 'Source'`), and optional `MJ: Graph Permissions`.
 *
 * Lookup is keyed strictly by `(ScopeEntityID, ScopeRecordID)` plus Document Structure provider
 * signature — never by `Graph.Name` alone — so identically named Content Sources across tenants
 * never collide or cross-link. `ContentSource.GraphID` is left untouched so it remains free for
 * Canon or semantic overlay graphs.
 */
export async function EnsureContentSourceDocumentStructureGraph(
    options: EnsureDocumentStructureGraphOptions,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<EnsureDocumentStructureGraphResult> {
    LoadForeignKeyEdgeProvider();

    const contentSourceIDs = normalizeDistinctIds([options.ContentSourceID, ...(options.ContentSourceIDs ?? [])]);
    if (contentSourceIDs.length === 0) {
        throw new Error('EnsureContentSourceDocumentStructureGraph requires a non-empty ContentSourceID.');
    }

    const md = provider ?? Metadata.Provider;
    const scopeEntityName = options.ScopeEntityName?.trim() || CONTENT_SOURCES_ENTITY_NAME;
    const scopeRecordID = options.ScopeRecordID?.trim() || contentSourceIDs[0];
    const scopeEntity = md.EntityByName(scopeEntityName);
    if (!scopeEntity) {
        throw new Error(`Scope entity '${scopeEntityName}' not found in metadata.`);
    }
    const contentSourcesEntity = md.EntityByName(CONTENT_SOURCES_ENTITY_NAME);
    if (!contentSourcesEntity) {
        throw new Error(`Entity '${CONTENT_SOURCES_ENTITY_NAME}' not found in metadata.`);
    }

    const knowledgeTypeId = await resolveKnowledgeGraphTypeId(md, contextUser);
    const existing = await findExistingDocumentStructureGraph(
        md,
        contextUser,
        scopeEntity.ID,
        scopeRecordID,
        knowledgeTypeId,
    );

    let graph = existing?.Graph;
    const created = graph == null;
    if (!graph) {
        graph = await createDocumentStructureGraph(
            md,
            contextUser,
            options,
            knowledgeTypeId,
            scopeEntity.ID,
            scopeRecordID,
            contentSourceIDs,
        );
    }

    const desiredSpecs = BuildDocumentStructureGraphProviderConfigs(contentSourceIDs, options.MaxRowsPerStep);
    const providerOutcome = await ensureEdgeProviders(
        md,
        contextUser,
        graph.ID,
        desiredSpecs,
        existing?.Providers ?? [],
    );

    const permOutcome = await ensureGraphPermissions(
        md,
        contextUser,
        graph.ID,
        options.Permissions ?? [],
    );

    const linkOutcome = await ensureSourceGraphLinks(
        md,
        contextUser,
        graph.ID,
        contentSourcesEntity.ID,
        contentSourceIDs,
    );

    const updated = providerOutcome.Changed || permOutcome.Changed || linkOutcome.Changed;
    const shouldRefresh = options.RefreshEngine ?? true;
    if (shouldRefresh && (created || providerOutcome.Changed)) {
        await GraphEngine.Instance.Config(true, contextUser, md);
    }

    return {
        Graph: graph,
        Providers: providerOutcome.Providers,
        Links: linkOutcome.Links,
        Permissions: permOutcome.Permissions,
        Created: created,
        Updated: updated,
    };
}

function normalizeDistinctIds(values: readonly (string | null | undefined)[]): string[] {
    const seen = new UUIDSet();
    const result: string[] = [];
    for (const raw of values) {
        const trimmed = raw?.trim();
        if (trimmed && !seen.Has(trimmed)) {
            seen.Add(trimmed);
            result.push(trimmed);
        }
    }
    return result;
}

function buildDefaultDescription(sourceName: string | undefined, contentSourceIDs: readonly string[]): string {
    const label = sourceName?.trim()
        ? `for '${sourceName.trim()}'`
        : contentSourceIDs.length === 1
          ? `for Content Source ${contentSourceIDs[0]}`
          : `for ${contentSourceIDs.length} Content Sources`;
    return (
        `Per-content-source Document Structure graph ${label}. ` +
        'Projects each Content Item outline as a tree of derived Contains edges from MJ: Content Items ' +
        'to top-level sections and from sections to subsections, scoped to the owning Content Source(s) ' +
        'and evaluated as the calling user.'
    );
}

async function resolveKnowledgeGraphTypeId(md: IMetadataProvider, contextUser: UserInfo): Promise<string> {
    const rv = RunView.FromMetadataProvider(md);
    const res = await rv.RunView<MJGraphTypeEntity>(
        {
            EntityName: 'MJ: Graph Types',
            ExtraFilter: `[Name] = '${EscapeSQLString(DOCUMENT_STRUCTURE_GRAPH_TYPE_NAME)}'`,
            ResultType: 'entity_object',
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(`Failed loading MJ: Graph Types: ${res.ErrorMessage}`);
    }
    const graphType = res.Results[0];
    if (!graphType) {
        throw new Error(`Graph Type '${DOCUMENT_STRUCTURE_GRAPH_TYPE_NAME}' not found in MJ: Graph Types.`);
    }
    return graphType.ID;
}

interface ExistingGraphMatch {
    Graph: MJGraphEntity;
    Providers: MJGraphEdgeProviderEntity[];
}

async function findExistingDocumentStructureGraph(
    md: IMetadataProvider,
    contextUser: UserInfo,
    scopeEntityId: string,
    scopeRecordId: string,
    knowledgeTypeId: string,
): Promise<ExistingGraphMatch | null> {
    const rv = RunView.FromMetadataProvider(md);
    const graphRes = await rv.RunView<MJGraphEntity>(
        {
            EntityName: 'MJ: Graphs',
            ExtraFilter:
                `[ScopeEntityID] = '${EscapeSQLString(scopeEntityId)}' AND ` +
                `LOWER([ScopeRecordID]) = '${EscapeSQLString(scopeRecordId.toLowerCase())}'`,
            ResultType: 'entity_object',
            BypassCache: true,
        },
        contextUser,
    );
    if (!graphRes.Success) {
        throw new Error(`Failed querying MJ: Graphs for scope (${scopeEntityId}, ${scopeRecordId}): ${graphRes.ErrorMessage}`);
    }

    const candidates = graphRes.Results.filter(
        (g) => UUIDsEqual(g.GraphTypeID, knowledgeTypeId) && g.LoadMode === 'OnDemand',
    );
    if (candidates.length === 0) {
        return null;
    }

    const graphIdList = candidates.map((g) => `'${EscapeSQLString(g.ID)}'`).join(', ');
    const providerRes = await rv.RunView<MJGraphEdgeProviderEntity>(
        {
            EntityName: 'MJ: Graph Edge Providers',
            ExtraFilter: `[GraphID] IN (${graphIdList})`,
            OrderBy: '[Sequence] ASC',
            ResultType: 'entity_object',
            BypassCache: true,
        },
        contextUser,
    );
    if (!providerRes.Success) {
        throw new Error(`Failed querying MJ: Graph Edge Providers: ${providerRes.ErrorMessage}`);
    }

    const providersByGraph = GroupByUUID(providerRes.Results, (p) => p.GraphID);
    for (const candidate of candidates) {
        const graphProviders = providersByGraph.Get(candidate.ID) ?? [];
        if (isDocumentStructureProviderSet(graphProviders)) {
            return { Graph: candidate, Providers: graphProviders };
        }
    }
    return null;
}

function isDocumentStructureProviderSet(providers: readonly MJGraphEdgeProviderEntity[]): boolean {
    return providers.some((p) => {
        if (p.DriverClass !== DOCUMENT_STRUCTURE_DRIVER_CLASS || !p.Configuration) {
            return false;
        }
        try {
            const parsed = JSON.parse(p.Configuration) as Partial<ForeignKeyEdgeProviderConfig>;
            const sourceEntity = (parsed.SourceEntity ?? parsed.EntityName ?? '').trim().toLowerCase();
            const edgeType = (parsed.EdgeType ?? parsed.EdgeTypeName ?? '').trim().toLowerCase();
            return (
                sourceEntity === CONTENT_CHUNKS_ENTITY_NAME.toLowerCase() &&
                edgeType === DOCUMENT_STRUCTURE_EDGE_TYPE_NAME.toLowerCase()
            );
        } catch {
            return false;
        }
    });
}

async function createDocumentStructureGraph(
    md: IMetadataProvider,
    contextUser: UserInfo,
    options: EnsureDocumentStructureGraphOptions,
    knowledgeTypeId: string,
    scopeEntityId: string,
    scopeRecordId: string,
    contentSourceIDs: readonly string[],
): Promise<MJGraphEntity> {
    const graph = await md.GetEntityObject<MJGraphEntity>('MJ: Graphs', contextUser);
    graph.NewRecord();
    graph.Name = options.GraphName?.trim() || FormatDefaultDocumentStructureGraphName(options.ContentSourceName, scopeRecordId);
    graph.Description = options.Description?.trim() || buildDefaultDescription(options.ContentSourceName, contentSourceIDs);
    graph.GraphTypeID = knowledgeTypeId;
    graph.LoadMode = 'OnDemand';
    graph.Status = 'Active';
    graph.ScopeEntityID = scopeEntityId;
    graph.ScopeRecordID = scopeRecordId;

    const saved = await graph.Save();
    if (!saved) {
        throw new Error(`Failed saving Document Structure graph '${graph.Name}': ${graph.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
    return graph;
}

async function ensureEdgeProviders(
    md: IMetadataProvider,
    contextUser: UserInfo,
    graphId: string,
    specs: readonly DocumentStructureEdgeProviderSpec[],
    existingProviders: readonly MJGraphEdgeProviderEntity[],
): Promise<{ Providers: MJGraphEdgeProviderEntity[]; Changed: boolean }> {
    const result: MJGraphEdgeProviderEntity[] = [];
    let changed = false;

    for (const spec of specs) {
        const desiredConfigJson = JSON.stringify(spec.Configuration);
        const existing = existingProviders.find((p) => p.Name.trim().toLowerCase() === spec.Name.toLowerCase());

        if (!existing) {
            const providerEntity = await md.GetEntityObject<MJGraphEdgeProviderEntity>('MJ: Graph Edge Providers', contextUser);
            providerEntity.NewRecord();
            providerEntity.GraphID = graphId;
            providerEntity.Name = spec.Name;
            providerEntity.Description = spec.Description;
            providerEntity.DriverClass = spec.DriverClass;
            providerEntity.Configuration = desiredConfigJson;
            providerEntity.Sequence = spec.Sequence;
            providerEntity.IsActive = true;

            const saved = await providerEntity.Save();
            if (!saved) {
                throw new Error(
                    `Failed saving graph edge provider '${spec.Name}': ${providerEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }
            result.push(providerEntity);
            changed = true;
            continue;
        }

        const needsUpdate =
            existing.DriverClass !== spec.DriverClass ||
            existing.Sequence !== spec.Sequence ||
            !existing.IsActive ||
            !configurationsEqual(existing.Configuration, spec.Configuration);

        if (needsUpdate) {
            existing.DriverClass = spec.DriverClass;
            existing.Description = spec.Description;
            existing.Configuration = desiredConfigJson;
            existing.Sequence = spec.Sequence;
            existing.IsActive = true;

            const saved = await existing.Save();
            if (!saved) {
                throw new Error(
                    `Failed updating graph edge provider '${spec.Name}': ${existing.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }
            changed = true;
        }
        result.push(existing);
    }

    return { Providers: result, Changed: changed };
}

function normalizeConfigForComparison(cfg: ForeignKeyEdgeProviderConfig): ForeignKeyEdgeProviderConfig {
    if (!cfg.ScopeFilter) {
        return cfg;
    }
    const rawVal = cfg.ScopeFilter.Value;
    const normalizedValues = (typeof rawVal === 'string' ? [rawVal] : [...rawVal])
        .map((v) => NormalizeUUID(v))
        .sort();
    return {
        ...cfg,
        ScopeFilter: {
            ...cfg.ScopeFilter,
            Value: normalizedValues,
        },
    };
}

function configurationsEqual(rawJson: string | null, desired: ForeignKeyEdgeProviderConfig): boolean {
    if (!rawJson) {
        return false;
    }
    try {
        const parsed = JSON.parse(rawJson) as ForeignKeyEdgeProviderConfig;
        return JSON.stringify(normalizeConfigForComparison(parsed)) === JSON.stringify(normalizeConfigForComparison(desired));
    } catch {
        return false;
    }
}

async function ensureGraphPermissions(
    md: IMetadataProvider,
    contextUser: UserInfo,
    graphId: string,
    grants: readonly DocumentStructureGraphPermissionGrant[],
): Promise<{ Permissions: MJGraphPermissionEntity[]; Changed: boolean }> {
    if (grants.length === 0) {
        return { Permissions: [], Changed: false };
    }

    const rv = RunView.FromMetadataProvider(md);
    const res = await rv.RunView<MJGraphPermissionEntity>(
        {
            EntityName: 'MJ: Graph Permissions',
            ExtraFilter: `[GraphID] = '${EscapeSQLString(graphId)}'`,
            ResultType: 'entity_object',
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(`Failed loading MJ: Graph Permissions for graph '${graphId}': ${res.ErrorMessage}`);
    }

    const existingByUser = new UUIDMap<MJGraphPermissionEntity>();
    const existingByRole = new UUIDMap<MJGraphPermissionEntity>();
    for (const row of res.Results) {
        if (row.UserID) {
            existingByUser.Set(row.UserID, row);
        } else if (row.RoleID) {
            existingByRole.Set(row.RoleID, row);
        }
    }
    const ensured: MJGraphPermissionEntity[] = [];
    let changed = false;

    for (const grant of grants) {
        const userId = grant.UserID?.trim() || null;
        const roleId = grant.RoleID?.trim() || null;
        if ((userId != null) === (roleId != null)) {
            throw new Error('Each DocumentStructureGraphPermissionGrant must specify exactly one of UserID or RoleID.');
        }

        const match = userId != null ? existingByUser.Get(userId) : existingByRole.Get(roleId);

        if (!match) {
            const perm = await md.GetEntityObject<MJGraphPermissionEntity>('MJ: Graph Permissions', contextUser);
            perm.NewRecord();
            perm.GraphID = graphId;
            perm.UserID = userId;
            perm.RoleID = roleId;
            perm.PermissionLevel = grant.PermissionLevel;
            const saved = await perm.Save();
            if (!saved) {
                throw new Error(
                    `Failed saving MJ: Graph Permissions grant: ${perm.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }
            if (userId != null) {
                existingByUser.Set(userId, perm);
            } else if (roleId != null) {
                existingByRole.Set(roleId, perm);
            }
            ensured.push(perm);
            changed = true;
        } else if (match.PermissionLevel !== grant.PermissionLevel) {
            match.PermissionLevel = grant.PermissionLevel;
            const saved = await match.Save();
            if (!saved) {
                throw new Error(
                    `Failed updating MJ: Graph Permissions grant: ${match.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }
            ensured.push(match);
            changed = true;
        } else {
            ensured.push(match);
        }
    }

    return { Permissions: ensured, Changed: changed };
}

async function ensureSourceGraphLinks(
    md: IMetadataProvider,
    contextUser: UserInfo,
    graphId: string,
    contentSourcesEntityId: string,
    contentSourceIDs: readonly string[],
): Promise<{ Links: MJGraphLinkEntity[]; Changed: boolean }> {
    const rv = RunView.FromMetadataProvider(md);
    const res = await rv.RunView<MJGraphLinkEntity>(
        {
            EntityName: 'MJ: Graph Links',
            ExtraFilter:
                `[GraphID] = '${EscapeSQLString(graphId)}' AND ` +
                `[EntityID] = '${EscapeSQLString(contentSourcesEntityId)}' AND ` +
                `[LinkType] = 'Source'`,
            ResultType: 'entity_object',
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(`Failed loading MJ: Graph Links for graph '${graphId}': ${res.ErrorMessage}`);
    }

    const links = [...res.Results];
    const linkedIds = new UUIDSet(links.map((l) => l.RecordID));
    let changed = false;

    for (const sourceId of contentSourceIDs) {
        if (linkedIds.Has(sourceId)) {
            continue;
        }
        const link = await md.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', contextUser);
        link.NewRecord();
        link.GraphID = graphId;
        link.EntityID = contentSourcesEntityId;
        link.RecordID = sourceId;
        link.LinkType = 'Source';
        link.Description = 'Content Source covered by this Document Structure graph.';

        const saved = await link.Save();
        if (!saved) {
            throw new Error(
                `Failed saving MJ: Graph Links row for source '${sourceId}': ${link.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        linkedIds.Add(sourceId);
        links.push(link);
        changed = true;
    }

    return { Links: links, Changed: changed };
}
