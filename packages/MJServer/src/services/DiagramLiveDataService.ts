/**
 * Server-side viewer-scoped FLS + RLS resolver for:
 *  1. Feature A — Authorized `ErdMetadataSnapshot` resolution (`ResolveErdMetadataSnapshot`)
 *  2. Feature B — Viewer-scoped Live Entity & Dynamic Group projection (`ResolveLiveBinding`)
 *
 * Security invariants:
 * - Every read executes strictly under the caller's `provider` + `contextUser`.
 * - Enforces entity `CanRead`, row-level security via `RunView`/`RunQuery`, and field-level
 *   security via `GetEffectiveDeniedReadFields` + `ProjectEntityValueRowsForUser` BEFORE formatting.
 * - Rejects filter, ordering, and grouping clauses referencing any denied field.
 * - Never returns raw DB rows or denied field values; denied display slots become `{ Kind: 'restricted' }`.
 * - Ephemeral projection cache is WeakMap-scoped per `IMetadataProvider` and keyed by
 *   `UserScopedCacheKey` + permission epoch + canonical binding signature.
 */
import {
    CompositeKey,
    EntityInfo,
    IMetadataProvider,
    IRunQueryProvider,
    ProjectEntityValueRowsForUser,
    RunQuery,
    RunView,
    UserInfo,
} from '@memberjunction/core';
import {
    BaseSingleton,
    EscapeSQLString,
    UserCacheKeySegment,
    UserScopedCacheKey,
    UUIDsEqual,
    UUIDSet,
} from '@memberjunction/global';
import {
    BuildBindingKey,
    ComputeErdFieldSignatureHash,
    ValidateLiveDiagramBinding,
    type BindingFilterClause,
    type BindingKey,
    type CardTemplateSpec,
    type DisplayCell,
    type DynamicDataGroupBinding,
    type ErdFieldDescriptor,
    type ErdForeignKey,
    type ErdLiveEntity,
    type ErdMetadataSnapshot,
    type LiveDiagramBinding,
    type LiveEntityRecordBinding,
    type ProjectedMember,
} from '@memberjunction/diagram-core';

/** Short ephemeral TTL (ms) for viewer-scoped in-memory live diagram projections. */
export const DEFAULT_DIAGRAM_PROJECTION_CACHE_TTL_MS = 30_000; // 30s short viewer-scoped live projection cache
/** Maximum rows resolved per live dynamic diagram group in a single refresh frame. */
export const DEFAULT_LIVE_DIAGRAM_MAX_ROWS = 250; // bounds server memory and canvas card count per live group
/** Default card width (px) for projected live members. */
const DEFAULT_PROJECTED_CARD_WIDTH_PX = 252; // fixed slot width prevents KPI changes from shifting neighbors
/** Default card height (px) for projected live members. */
const DEFAULT_PROJECTED_CARD_HEIGHT_PX = 158; // fixed slot height accommodates title, subtitle, and KPI badges

/** Viewer-scoped response returned by `DiagramLiveDataService.ResolveLiveBinding`. */
export interface LiveDiagramResolutionResponse {
    Status: 'ok' | 'restricted' | 'error';
    Members: readonly ProjectedMember[];
    FlsGuardActive: boolean;
    ResolvedAt: string;
    ErrorMessage?: string;
}

/** Optional cache and epoch controls passed by resolvers/tests. */
export interface ResolveLiveDiagramOptions {
    PermissionEpoch?: string;
    MaxRows?: number;
    BypassCache?: boolean;
}

interface CachedProjectionEntry {
    ExpiresAtMs: number;
    Response: LiveDiagramResolutionResponse;
}

/**
 * Stateless service with per-provider WeakMap ephemeral projection cache.
 * WeakMap guarantees dead request providers are automatically collected by V8.
 */
export class DiagramLiveDataService extends BaseSingleton<DiagramLiveDataService> {
    public static get Instance(): DiagramLiveDataService {
        return super.getInstance<DiagramLiveDataService>();
    }

    public constructor() {
        super();
    }

    private readonly cacheByProvider = new WeakMap<IMetadataProvider, Map<string, CachedProjectionEntry>>();

    /** Purges all cached live projections for a specific `(provider, userId)` scope. */
    public InvalidateUserScope(provider: IMetadataProvider, userId: string): void {
        const providerMap = this.cacheByProvider.get(provider);
        if (!providerMap) return;
        const segment = UserCacheKeySegment(userId);
        if (!segment) return;
        const suffix = `:${segment}`;
        for (const key of Array.from(providerMap.keys())) {
            if (key.endsWith(suffix)) {
                providerMap.delete(key);
            }
        }
    }

    /**
     * Resolves an authorized `ErdMetadataSnapshot` for the viewing user under `provider`,
     * excluding inaccessible entities, `GetEffectiveDeniedReadFields` columns, and any FK touching
     * an inaccessible entity or denied key column.
     */
    public ResolveErdMetadataSnapshot(
        provider: IMetadataProvider,
        contextUser: UserInfo,
        requestedEntityIds?: readonly string[],
    ): ErdMetadataSnapshot {
        if (!provider || !contextUser) {
            return { Entities: [], ForeignKeys: [], ComparableEntityIDs: [] };
        }
        const filterSet = requestedEntityIds && requestedEntityIds.length > 0 ? new UUIDSet(requestedEntityIds) : null;
        const capturedAt = new Date().toISOString();
        const entities: ErdLiveEntity[] = [];
        const comparableIds: string[] = [];
        const readableFieldIdsByEntity = new Map<string, UUIDSet>();
        const readableEntityMap = new Map<string, EntityInfo>();

        for (const entityInfo of provider.Entities) {
            if (filterSet && !filterSet.Has(entityInfo.ID)) continue;
            const perms = entityInfo.GetUserPermisions(contextUser);
            if (!perms.CanRead) continue;

            const deniedLower = collectDeniedFieldsLower(entityInfo, contextUser);
            const authorizedFields: ErdFieldDescriptor[] = [];
            const fieldIdSet = new UUIDSet();

            for (const field of entityInfo.Fields) {
                if (deniedLower.has(field.Name.trim().toLowerCase())) continue;
                fieldIdSet.Add(field.ID);
                authorizedFields.push({
                    FieldID: field.ID,
                    Name: field.Name,
                    Type: formatSqlType(field.Type, field.Length),
                    Ordinal: field.Sequence,
                    Nullable: field.AllowsNull,
                    PrimaryKey: field.IsPrimaryKey,
                });
            }

            comparableIds.push(entityInfo.ID);
            readableFieldIdsByEntity.set(entityInfo.ID.toLowerCase(), fieldIdSet);
            readableEntityMap.set(entityInfo.ID.toLowerCase(), entityInfo);
            entities.push({
                EntityID: entityInfo.ID,
                EntityName: entityInfo.Name,
                SchemaName: entityInfo.SchemaName,
                CapturedAt: capturedAt,
                FieldSignatureHash: ComputeErdFieldSignatureHash(authorizedFields),
                Fields: authorizedFields,
            });
        }

        const foreignKeys = collectAuthorizedForeignKeys(readableEntityMap, readableFieldIdsByEntity);
        return {
            Entities: entities,
            ForeignKeys: foreignKeys,
            ComparableEntityIDs: comparableIds,
        };
    }

    /**
     * Resolves a `LiveEntityRecordBinding` or `DynamicDataGroupBinding` strictly under
     * the viewing user's `provider` and `contextUser`, enforcing RLS + FLS before returning.
     */
    public async ResolveLiveBinding(
        provider: IMetadataProvider,
        contextUser: UserInfo,
        binding: LiveDiagramBinding,
        options: ResolveLiveDiagramOptions = {},
    ): Promise<LiveDiagramResolutionResponse> {
        if (!provider || !contextUser) {
            return restrictedResponse('Authenticated user and metadata provider are required.');
        }

        const validationErrors = ValidateLiveDiagramBinding(binding, 'live-binding').filter((i) => i.Severity === 'error');
        if (validationErrors.length > 0) {
            return restrictedResponse(`Invalid live binding: ${validationErrors.map((e) => e.Message).join('; ')}`);
        }

        const cacheKey = buildProjectionCacheKey(contextUser, binding, options.PermissionEpoch ?? 'v0');
        if (!options.BypassCache && cacheKey) {
            const hit = this.readCache(provider, cacheKey);
            if (hit) return hit;
        }

        const resolved =
            binding.Kind === 'LiveEntityRecord'
                ? await this.resolveSingleRecord(provider, contextUser, binding)
                : await this.resolveDynamicGroup(provider, contextUser, binding, options);

        if (resolved.Status === 'ok' && cacheKey && !options.BypassCache) {
            this.writeCache(provider, cacheKey, resolved);
        }
        return resolved;
    }

    private async resolveSingleRecord(
        provider: IMetadataProvider,
        contextUser: UserInfo,
        binding: LiveEntityRecordBinding,
    ): Promise<LiveDiagramResolutionResponse> {
        const entityInfo = provider.EntityByName(binding.EntityName);
        if (!entityInfo || !entityInfo.GetUserPermisions(contextUser).CanRead) {
            return restrictedResponse(`Entity "${binding.EntityName}" is unavailable or restricted.`);
        }
        if (entityInfo.PrimaryKeys.length !== 1) {
            return restrictedResponse(`Entity "${binding.EntityName}" uses an unsupported composite primary key.`);
        }

        const deniedLower = collectDeniedFieldsLower(entityInfo, contextUser);
        const pkField = entityInfo.FirstPrimaryKey; // first-pk-ok: single-column PK verified above
        if (deniedLower.has(pkField.Name.trim().toLowerCase())) {
            return restrictedResponse('Primary key column is restricted.');
        }

        const requestedFields = collectReadableTemplateFields(entityInfo, binding.TemplateSpec, deniedLower);
        const rv = RunView.FromMetadataProvider(provider);
        const filter = `[${pkField.Name}] = '${EscapeSQLString(binding.RecordID)}'`;
        const viewRes = await rv.RunView<Record<string, unknown>>(
            {
                EntityName: entityInfo.Name,
                ExtraFilter: filter,
                Fields: requestedFields,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            contextUser,
        );

        if (!viewRes.Success) {
            return errorResponse('Unable to load live entity record.');
        }

        // fls-guard: project viewer-scoped rows through ProjectEntityValueRowsForUser before formatting
        const projectedRows = projectRowsForViewer(provider, entityInfo, viewRes.Results ?? [], contextUser);
        if (projectedRows.length === 0) {
            return { Status: 'ok', Members: [], FlsGuardActive: deniedLower.size > 0, ResolvedAt: new Date().toISOString() };
        }

        const { Cells, FlsGuardActive } = buildProjectedCells(projectedRows[0]!, binding.TemplateSpec, deniedLower);
        const recordKey = BuildBindingKey(entityInfo.Name, CompositeKey.FromEntityRecord(entityInfo, projectedRows[0]!).ToCompactURLSegment());
        return {
            Status: 'ok',
            Members: [
                {
                    Key: recordKey,
                    Cells: Cells,
                    Order: 0,
                    Size: { Width: DEFAULT_PROJECTED_CARD_WIDTH_PX, Height: DEFAULT_PROJECTED_CARD_HEIGHT_PX },
                },
            ],
            FlsGuardActive: FlsGuardActive,
            ResolvedAt: new Date().toISOString(),
        };
    }

    private async resolveDynamicGroup(
        provider: IMetadataProvider,
        contextUser: UserInfo,
        binding: DynamicDataGroupBinding,
        options: ResolveLiveDiagramOptions,
    ): Promise<LiveDiagramResolutionResponse> {
        if (binding.Source.Kind === 'Query') {
            return this.resolveSavedQueryGroup(provider, contextUser, binding);
        }

        const entityInfo = provider.EntityByName(binding.Source.EntityName);
        if (!entityInfo || !entityInfo.GetUserPermisions(contextUser).CanRead) {
            return restrictedResponse(`Source entity "${binding.Source.EntityName}" is unavailable or restricted.`);
        }
        if (entityInfo.PrimaryKeys.length !== 1) {
            return restrictedResponse(`Source entity "${binding.Source.EntityName}" uses an unsupported composite primary key.`);
        }

        const deniedLower = collectDeniedFieldsLower(entityInfo, contextUser);
        // Reject filters, order-by, and grouping on any denied input BEFORE executing RunView!
        const inputCheckError = validateInputsAgainstFls(entityInfo, binding, deniedLower);
        if (inputCheckError) {
            return restrictedResponse(inputCheckError);
        }

        const extraFilter = compileTypedExtraFilter(entityInfo, binding.Source.ExtraFilter ?? []);
        const orderBy = compileTypedOrderBy(entityInfo, binding.Source.OrderBy ?? []);
        const relationFieldInfo = entityInfo.Fields.find(
            (f) => f.Name.trim().toLowerCase() === binding.RelationRule.Field.trim().toLowerCase(),
        );
        const relationReadable = Boolean(relationFieldInfo && !deniedLower.has(relationFieldInfo.Name.trim().toLowerCase()));
        const requestedFields = collectReadableTemplateFields(
            entityInfo,
            binding.TemplateSpec,
            deniedLower,
            relationReadable && relationFieldInfo ? [relationFieldInfo.Name] : [],
        );

        const maxRows = Math.min(
            DEFAULT_LIVE_DIAGRAM_MAX_ROWS,
            Math.max(1, options.MaxRows ?? DEFAULT_LIVE_DIAGRAM_MAX_ROWS),
        );
        const rv = RunView.FromMetadataProvider(provider);
        const viewRes = await rv.RunView<Record<string, unknown>>(
            {
                EntityName: entityInfo.Name,
                ViewID: binding.Source.ViewID,
                ExtraFilter: extraFilter,
                OrderBy: orderBy,
                Fields: requestedFields,
                MaxRows: maxRows,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!viewRes.Success) {
            return errorResponse('Unable to execute live binding view.');
        }

        // fls-guard: project all rows through ProjectEntityValueRowsForUser before slot mapping
        const projectedRows = projectRowsForViewer(provider, entityInfo, viewRes.Results ?? [], contextUser);
        let anyFlsMasked = !relationReadable && Boolean(relationFieldInfo);
        const members: ProjectedMember[] = [];
        const crossParentIds = new UUIDSet();

        projectedRows.forEach((row, index) => {
            const pkSeg = CompositeKey.FromEntityRecord(entityInfo, row).ToCompactURLSegment();
            const key = BuildBindingKey(entityInfo.Name, pkSeg);
            const { Cells, FlsGuardActive } = buildProjectedCells(row, binding.TemplateSpec, deniedLower);
            if (FlsGuardActive) anyFlsMasked = true;

            let parentKey: BindingKey | undefined;
            let clusterToken: string | undefined;

            if (relationReadable && relationFieldInfo) {
                const rawRelVal = readFieldCaseInsensitive(row, relationFieldInfo.Name);
                if (rawRelVal !== null && rawRelVal !== undefined && String(rawRelVal).trim()) {
                    const relStr = String(rawRelVal).trim();
                    if (binding.RelationRule.Kind === 'SelfForeignKey') {
                        parentKey = BuildBindingKey(entityInfo.Name, relStr);
                    } else if (binding.RelationRule.Kind === 'CrossEntityForeignKey') {
                        crossParentIds.Add(relStr);
                        parentKey = BuildBindingKey(binding.RelationRule.ParentEntityName, relStr);
                    } else if (binding.RelationRule.Kind === 'GroupByCluster') {
                        clusterToken = relStr;
                    }
                }
            }

            members.push({
                Key: key,
                Cells: Cells,
                ParentKey: parentKey,
                ClusterToken: clusterToken,
                Order: index,
                Size: { Width: DEFAULT_PROJECTED_CARD_WIDTH_PX, Height: DEFAULT_PROJECTED_CARD_HEIGHT_PX },
            });
        });

        if (binding.RelationRule.Kind === 'CrossEntityForeignKey' && crossParentIds.Size > 0) {
            const parentRes = await this.batchFetchCrossEntityParents(
                provider,
                contextUser,
                binding.RelationRule.ParentEntityName,
                binding.RelationRule.ParentTemplate,
                Array.from(crossParentIds),
            );
            if (parentRes.FlsGuardActive) anyFlsMasked = true;
            const permittedParentKeys = new Set(parentRes.Members.map((p) => p.Key));
            for (const m of members) {
                if (m.ParentKey && !permittedParentKeys.has(m.ParentKey)) {
                    // Denied parent record yields no edge and no dangling stub!
                    m.ParentKey = undefined;
                }
            }
            members.push(...parentRes.Members);
        }

        return {
            Status: 'ok',
            Members: members,
            FlsGuardActive: anyFlsMasked,
            ResolvedAt: new Date().toISOString(),
        };
    }

    private async resolveSavedQueryGroup(
        provider: IMetadataProvider,
        contextUser: UserInfo,
        binding: DynamicDataGroupBinding,
    ): Promise<LiveDiagramResolutionResponse> {
        if (binding.Source.Kind !== 'Query') {
            return restrictedResponse('Expected Query binding source.');
        }
        const queryInfo = provider.Queries?.find((q) => UUIDsEqual(q.ID, binding.Source.Kind === 'Query' ? binding.Source.QueryID : ''));
        if (!queryInfo) {
            return restrictedResponse('Saved query metadata could not be verified for viewer authorization.');
        }
        const primaryEntityRef = queryInfo.Entities?.[0];
        if (!primaryEntityRef) {
            // Unverifiable entity provenance fails closed per §3.2!
            return restrictedResponse('Saved query lacks verifiable entity lineage for FLS/RLS enforcement.');
        }
        const entityInfo = provider.EntityByName(primaryEntityRef.Entity);
        if (!entityInfo || !entityInfo.GetUserPermisions(contextUser).CanRead) {
            return restrictedResponse('Contributing source entity for saved query is restricted.');
        }
        const deniedLower = collectDeniedFieldsLower(entityInfo, contextUser);
        const inputCheckError = validateInputsAgainstFls(entityInfo, binding, deniedLower);
        if (inputCheckError) {
            return restrictedResponse(inputCheckError);
        }

        const rq = new RunQuery(resolveRunQueryProvider(provider));
        const queryRes = await rq.RunQuery(
            {
                QueryID: binding.Source.QueryID,
                Parameters: binding.Source.Parameters as Record<string, string | number | boolean> | undefined,
                MaxRows: DEFAULT_LIVE_DIAGRAM_MAX_ROWS,
            },
            contextUser,
        );
        if (!queryRes.Success || !Array.isArray(queryRes.Results)) {
            return errorResponse('Saved query execution failed or was denied.');
        }

        // fls-guard: project lineage-mapped query rows through ProjectEntityValueRowsForUser
        const projectedRows = projectRowsForViewer(provider, entityInfo, queryRes.Results as Record<string, unknown>[], contextUser);
        const relationFieldInfo = entityInfo.Fields.find(
            (f) => f.Name.trim().toLowerCase() === binding.RelationRule.Field.trim().toLowerCase(),
        );
        const relationFieldDenied = Boolean(
            relationFieldInfo && deniedLower.has(relationFieldInfo.Name.trim().toLowerCase()),
        );
        const relationReadable = !relationFieldDenied;
        let anyFlsMasked = relationFieldDenied || deniedLower.size > 0;
        const members: ProjectedMember[] = [];
        const crossParentIds = new UUIDSet();

        for (let idx = 0; idx < projectedRows.length; idx++) {
            const row = projectedRows[idx]!;
            let pkSeg: string;
            try {
                pkSeg = CompositeKey.FromEntityRecord(entityInfo, row).ToCompactURLSegment();
            } catch {
                // Row lacks verifiable entity primary key -> restrict entire binding per §3.2
                return restrictedResponse('Saved query results lack verifiable primary key identity.');
            }
            const { Cells, FlsGuardActive } = buildProjectedCells(row, binding.TemplateSpec, deniedLower);
            if (FlsGuardActive) anyFlsMasked = true;

            let parentKey: BindingKey | undefined;
            let clusterToken: string | undefined;
            if (relationReadable) {
                const rawRelVal = readFieldCaseInsensitive(row, relationFieldInfo?.Name ?? binding.RelationRule.Field);
                if (rawRelVal !== null && rawRelVal !== undefined && String(rawRelVal).trim()) {
                    const relStr = String(rawRelVal).trim();
                    if (binding.RelationRule.Kind === 'SelfForeignKey') {
                        parentKey = BuildBindingKey(entityInfo.Name, relStr);
                    } else if (binding.RelationRule.Kind === 'CrossEntityForeignKey') {
                        crossParentIds.Add(relStr);
                        parentKey = BuildBindingKey(binding.RelationRule.ParentEntityName, relStr);
                    } else if (binding.RelationRule.Kind === 'GroupByCluster') {
                        clusterToken = relStr;
                    }
                }
            }

            members.push({
                Key: BuildBindingKey(entityInfo.Name, pkSeg),
                Cells: Cells,
                ParentKey: parentKey,
                ClusterToken: clusterToken,
                Order: idx,
                Size: { Width: DEFAULT_PROJECTED_CARD_WIDTH_PX, Height: DEFAULT_PROJECTED_CARD_HEIGHT_PX },
            });
        }

        if (binding.RelationRule.Kind === 'CrossEntityForeignKey' && crossParentIds.Size > 0) {
            const parentRes = await this.batchFetchCrossEntityParents(
                provider,
                contextUser,
                binding.RelationRule.ParentEntityName,
                binding.RelationRule.ParentTemplate,
                Array.from(crossParentIds),
            );
            if (parentRes.FlsGuardActive) anyFlsMasked = true;
            const permittedParentKeys = new Set(parentRes.Members.map((p) => p.Key));
            for (const m of members) {
                if (m.ParentKey && !permittedParentKeys.has(m.ParentKey)) {
                    m.ParentKey = undefined;
                }
            }
            members.push(...parentRes.Members);
        }

        return {
            Status: 'ok',
            Members: members,
            FlsGuardActive: anyFlsMasked,
            ResolvedAt: new Date().toISOString(),
        };
    }

    private async batchFetchCrossEntityParents(
        provider: IMetadataProvider,
        contextUser: UserInfo,
        parentEntityName: string,
        parentTemplate: CardTemplateSpec,
        parentIds: readonly string[],
    ): Promise<{ Members: ProjectedMember[]; FlsGuardActive: boolean }> {
        const parentEntity = provider.EntityByName(parentEntityName);
        if (!parentEntity || !parentEntity.GetUserPermisions(contextUser).CanRead || parentEntity.PrimaryKeys.length !== 1) {
            return { Members: [], FlsGuardActive: true };
        }
        const deniedLower = collectDeniedFieldsLower(parentEntity, contextUser);
        const pkField = parentEntity.FirstPrimaryKey; // first-pk-ok: single-column PK verified above
        if (deniedLower.has(pkField.Name.trim().toLowerCase())) {
            return { Members: [], FlsGuardActive: true };
        }

        const fields = collectReadableTemplateFields(parentEntity, parentTemplate, deniedLower);
        const inList = parentIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<Record<string, unknown>>(
            {
                EntityName: parentEntity.Name,
                ExtraFilter: `[${pkField.Name}] IN (${inList})`,
                Fields: fields,
                MaxRows: Math.min(DEFAULT_LIVE_DIAGRAM_MAX_ROWS, parentIds.length),
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!res.Success) {
            return { Members: [], FlsGuardActive: true };
        }

        // fls-guard: project batch-fetched parent rows through ProjectEntityValueRowsForUser before linking
        const projectedRows = projectRowsForViewer(provider, parentEntity, res.Results ?? [], contextUser);
        let anyFlsMasked = deniedLower.size > 0;
        const members: ProjectedMember[] = projectedRows.map((row, idx) => {
            const pkSeg = CompositeKey.FromEntityRecord(parentEntity, row).ToCompactURLSegment();
            const { Cells, FlsGuardActive } = buildProjectedCells(row, parentTemplate, deniedLower);
            if (FlsGuardActive) anyFlsMasked = true;
            return {
                Key: BuildBindingKey(parentEntity.Name, pkSeg),
                Cells: Cells,
                Order: idx,
                Size: { Width: DEFAULT_PROJECTED_CARD_WIDTH_PX, Height: DEFAULT_PROJECTED_CARD_HEIGHT_PX },
            };
        });
        return { Members: members, FlsGuardActive: anyFlsMasked };
    }

    private readCache(provider: IMetadataProvider, key: string): LiveDiagramResolutionResponse | null {
        const map = this.cacheByProvider.get(provider);
        const entry = map?.get(key);
        if (!entry) return null;
        if (Date.now() > entry.ExpiresAtMs) {
            map?.delete(key);
            return null;
        }
        return entry.Response;
    }

    private writeCache(provider: IMetadataProvider, key: string, response: LiveDiagramResolutionResponse): void {
        let map = this.cacheByProvider.get(provider);
        if (!map) {
            map = new Map<string, CachedProjectionEntry>();
            this.cacheByProvider.set(provider, map);
        }
        map.set(key, {
            ExpiresAtMs: Date.now() + DEFAULT_DIAGRAM_PROJECTION_CACHE_TTL_MS,
            Response: response,
        });
    }
}

// ---------------------------------------------------------------------------
// Internal security & projection helpers
// ---------------------------------------------------------------------------

function collectDeniedFieldsLower(entityInfo: EntityInfo, user: UserInfo): Set<string> {
    if (!entityInfo.EffectiveReadFieldSecurityApplies) {
        return new Set<string>();
    }
    return new Set(Array.from(entityInfo.GetEffectiveDeniedReadFields(user)).map((f) => f.trim().toLowerCase()));
}

function projectRowsForViewer(
    provider: IMetadataProvider,
    entityInfo: EntityInfo,
    rows: readonly Record<string, unknown>[],
    user: UserInfo,
): Record<string, unknown>[] {
    if (!entityInfo.EffectiveReadFieldSecurityApplies) {
        return [...rows];
    }
    // fls-guard: enforce per-viewer field projection on simple rows prior to formatting
    return (ProjectEntityValueRowsForUser(provider, entityInfo, [...rows], user) ?? []) as Record<string, unknown>[];
}

function validateInputsAgainstFls(
    entityInfo: EntityInfo,
    binding: DynamicDataGroupBinding,
    deniedLower: ReadonlySet<string>,
): string | null {
    const entityFieldNames = new Set(entityInfo.Fields.map((f) => f.Name.trim().toLowerCase()));
    if (binding.Source.Kind === 'RunView') {
        for (const clause of binding.Source.ExtraFilter ?? []) {
            const lower = clause.Field.trim().toLowerCase();
            if (!entityFieldNames.has(lower) || deniedLower.has(lower)) {
                return `Filter field "${clause.Field}" is denied or unavailable.`;
            }
        }
        for (const order of binding.Source.OrderBy ?? []) {
            const lower = order.Field.trim().toLowerCase();
            if (!entityFieldNames.has(lower) || deniedLower.has(lower)) {
                return `OrderBy field "${order.Field}" is denied or unavailable.`;
            }
        }
    }
    if (binding.RelationRule.Kind === 'GroupByCluster') {
        const lower = binding.RelationRule.Field.trim().toLowerCase();
        if (!entityFieldNames.has(lower) || deniedLower.has(lower)) {
            return `GroupByCluster field "${binding.RelationRule.Field}" is denied or unavailable.`;
        }
    }
    return null;
}

function compileTypedExtraFilter(entityInfo: EntityInfo, clauses: readonly BindingFilterClause[]): string {
    if (clauses.length === 0) return '';
    const fieldMap = new Map(entityInfo.Fields.map((f) => [f.Name.trim().toLowerCase(), f.Name]));
    const parts: string[] = [];
    for (const clause of clauses) {
        const canonicalName = fieldMap.get(clause.Field.trim().toLowerCase());
        if (!canonicalName) continue;
        const sqlOp =
            clause.Operator === 'eq' ? '=' : clause.Operator === 'ne' ? '<>' : clause.Operator === 'lt' ? '<' : '>';
        const literal = formatSqlLiteral(clause.Value);
        parts.push(`[${canonicalName}] ${sqlOp} ${literal}`);
    }
    return parts.join(' AND ');
}

function compileTypedOrderBy(entityInfo: EntityInfo, orderBy: readonly { Field: string; Direction: 'ASC' | 'DESC' }[]): string {
    const fieldMap = new Map(entityInfo.Fields.map((f) => [f.Name.trim().toLowerCase(), f.Name]));
    const parts: string[] = [];
    for (const o of orderBy) {
        const canonicalName = fieldMap.get(o.Field.trim().toLowerCase());
        if (canonicalName) {
            parts.push(`[${canonicalName}] ${o.Direction}`);
        }
    }
    // Always append stable primary key tie-breaker per §3.2
    const pkField = entityInfo.FirstPrimaryKey; // first-pk-ok: stable deterministic sort tie-breaker
    if (pkField && !parts.some((p) => p.toLowerCase().startsWith(`[${pkField.Name.toLowerCase()}]`))) {
        parts.push(`[${pkField.Name}] ASC`);
    }
    return parts.join(', ');
}

function collectReadableTemplateFields(
    entityInfo: EntityInfo,
    spec: CardTemplateSpec,
    deniedLower: ReadonlySet<string>,
    extraReadableFields: readonly string[] = [],
): string[] {
    const fieldMap = new Map(entityInfo.Fields.map((f) => [f.Name.trim().toLowerCase(), f.Name]));
    const wanted = new Set<string>();
    for (const pk of entityInfo.PrimaryKeys) {
        wanted.add(pk.Name);
    }
    const candidates = [
        spec.TitleField,
        spec.SubtitleField,
        spec.AvatarField,
        spec.StatusField,
        ...(spec.KpiFields ?? []),
        ...extraReadableFields,
    ];
    for (const name of candidates) {
        if (!name) continue;
        const lower = name.trim().toLowerCase();
        const canonical = fieldMap.get(lower);
        if (canonical && !deniedLower.has(lower)) {
            wanted.add(canonical);
        }
    }
    return Array.from(wanted);
}

function buildProjectedCells(
    row: Record<string, unknown>,
    spec: CardTemplateSpec,
    deniedLower: ReadonlySet<string>,
): { Cells: Record<string, DisplayCell>; FlsGuardActive: boolean } {
    const cells: Record<string, DisplayCell> = {};
    let flsGuardActive = false;

    const projectSlot = (slotKey: string, fieldName: string | undefined): void => {
        if (!fieldName) return;
        const lower = fieldName.trim().toLowerCase();
        if (deniedLower.has(lower)) {
            cells[slotKey] = { Kind: 'restricted' };
            flsGuardActive = true;
            return;
        }
        const val = readFieldCaseInsensitive(row, fieldName);
        cells[slotKey] = { Kind: 'value', Text: val === null || val === undefined ? '' : String(val) };
    };

    projectSlot('TitleField', spec.TitleField);
    projectSlot('SubtitleField', spec.SubtitleField);
    projectSlot('AvatarField', spec.AvatarField);
    projectSlot('StatusField', spec.StatusField);
    (spec.KpiFields ?? []).forEach((kpiField, idx) => {
        projectSlot(`Kpi_${idx}`, kpiField);
    });

    return { Cells: cells, FlsGuardActive: flsGuardActive };
}

function collectAuthorizedForeignKeys(
    readableEntityMap: ReadonlyMap<string, EntityInfo>,
    readableFieldIdsByEntity: ReadonlyMap<string, UUIDSet>,
): ErdForeignKey[] {
    const fks: ErdForeignKey[] = [];
    const seen = new Set<string>();

    for (const childEntity of readableEntityMap.values()) {
        const childFields = readableFieldIdsByEntity.get(childEntity.ID.toLowerCase());
        if (!childFields) continue;
        for (const field of childEntity.Fields) {
            if (!field.RelatedEntityID || !childFields.Has(field.ID)) continue;
            const parentEntity = readableEntityMap.get(field.RelatedEntityID.toLowerCase());
            if (!parentEntity || parentEntity.PrimaryKeys.length !== 1) continue;
            const parentPk = parentEntity.FirstPrimaryKey; // first-pk-ok: FK target is single-column PK by design
            const parentFields = readableFieldIdsByEntity.get(parentEntity.ID.toLowerCase());
            if (!parentFields?.Has(parentPk.ID)) continue;

            const relId = `${childEntity.ID.toLowerCase()}:${field.ID.toLowerCase()}->${parentEntity.ID.toLowerCase()}:${parentPk.ID.toLowerCase()}`;
            if (seen.has(relId)) continue;
            seen.add(relId);

            fks.push({
                RelationshipID: relId,
                Name: field.Name,
                ChildEntityID: childEntity.ID,
                ParentEntityID: parentEntity.ID,
                Pairs: [{ ChildFieldID: field.ID, ParentFieldID: parentPk.ID }],
                Optional: field.AllowsNull,
                Unique: field.IsUnique,
            });
        }
    }
    return fks;
}

function buildProjectionCacheKey(user: UserInfo, binding: LiveDiagramBinding, permissionEpoch: string): string | null {
    const scoped = UserScopedCacheKey(user.ID, 'diagram-live', `${permissionEpoch}:${JSON.stringify(binding)}`);
    return scoped;
}

function readFieldCaseInsensitive(row: Record<string, unknown>, fieldName: string): unknown {
    if (fieldName in row) return row[fieldName];
    const target = fieldName.trim().toLowerCase();
    for (const [k, v] of Object.entries(row)) {
        if (k.trim().toLowerCase() === target) return v;
    }
    return undefined;
}

function formatSqlLiteral(value: string | number | boolean): string {
    if (typeof value === 'boolean') return value ? '1' : '0';
    if (typeof value === 'number') return String(value);
    return `'${EscapeSQLString(value)}'`;
}

function formatSqlType(type: string, length: number): string {
    if (length > 0 && /^(?:n?varchar|n?char|varbinary)$/i.test(type)) {
        return `${type}(${length})`;
    }
    return type;
}

function restrictedResponse(message: string): LiveDiagramResolutionResponse {
    return {
        Status: 'restricted',
        Members: [],
        FlsGuardActive: true,
        ResolvedAt: new Date().toISOString(),
        ErrorMessage: message,
    };
}

function errorResponse(message: string): LiveDiagramResolutionResponse {
    return {
        Status: 'error',
        Members: [],
        FlsGuardActive: false,
        ResolvedAt: new Date().toISOString(),
        ErrorMessage: message,
    };
}

function resolveRunQueryProvider(provider: IMetadataProvider): IRunQueryProvider | null {
    if ('RunQuery' in provider && typeof (provider as Partial<IRunQueryProvider>).RunQuery === 'function') {
        return provider as IMetadataProvider & IRunQueryProvider;
    }
    return null;
}
