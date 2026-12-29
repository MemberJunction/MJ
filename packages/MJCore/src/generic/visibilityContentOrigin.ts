/**
 * @fileoverview Built-in derived-content origin gate for {@link ResolveVisibility} (U3 / D6).
 *
 * Walks `MJ: Content Item Chunks` and `MJ: Content Items` (and any IS-A subtype of either):
 * chunk → item (→ root item via `RootParentID`) → `MJ: Entity Record Documents` → origin record,
 * then verifies the origin record recursively through `ResolveSubNodes` so entity RLS, field-level
 * security, and registered {@link BaseVisibilityRule} policies (such as `MJ: Artifacts` MJ 6970
 * delegated document permissions) apply uniformly across Search and Graph.
 *
 * @module @memberjunction/core
 */

import { EscapeSQLString, NormalizeUUID } from '@memberjunction/global';
import type { EntityInfo } from './entityInfo';
import type { IMetadataProvider } from './interfaces';
import { LogError } from './logging';
import type { UserInfo } from './securityInfo';
import type { RunView } from '../views/runView';
import type {
    VisibilityDecidingStep,
    VisibilityNodeRef,
    VisibilityOutcome,
    VisibilityRuleContext,
} from './visibility';

export type ContentFamilyLevel = 'chunk' | 'item';

const CONTENT_ITEMS_ENTITY = 'MJ: Content Items';
const CONTENT_CHUNKS_ENTITY = 'MJ: Content Item Chunks';
const ENTITY_RECORD_DOCUMENTS_ENTITY = 'MJ: Entity Record Documents';

type GenericRow = Record<string, string | number | boolean | Date | null | undefined>;

interface ContentItemRow {
    ID: string;
    ParentID: string | null;
    RootParentID: string | null;
    EntityRecordDocumentID: string | null;
}

interface EntityRecordDocumentRow {
    ID: string;
    EntityID?: string | null;
    Entity?: string | null;
    RecordID: string | null;
}

/** Minimal node descriptor needed by {@link EvaluateContentOriginGate}. */
export interface ContentOriginNodeItem {
    readonly Key: string;
    readonly CanonicalRecordID: string;
}

/** Callback that narrows a node's visibility outcome in the caller's working decision map. */
export type NarrowContentOriginOutcome = (
    item: ContentOriginNodeItem,
    outcome: VisibilityOutcome,
    step: VisibilityDecidingStep,
    reason?: string,
) => void;

/**
 * Returns `'chunk'` for `MJ: Content Item Chunks` (or an IS-A subtype), `'item'` for
 * `MJ: Content Items` (or an IS-A subtype), or `null` for any other entity.
 */
export function GetContentFamilyLevel(entity: EntityInfo, provider: IMetadataProvider): ContentFamilyLevel | null {
    const visited = new Set<string>();
    let current: EntityInfo | undefined = entity;
    while (current && !visited.has(current.ID)) {
        if (current.Name === CONTENT_CHUNKS_ENTITY) return 'chunk';
        if (current.Name === CONTENT_ITEMS_ENTITY) return 'item';
        visited.add(current.ID);
        current = current.ParentID ? safeEntityByID(provider, current.ParentID) : undefined;
    }
    return null;
}

/**
 * Evaluates derived-content origin provenance for a batch of content items or chunks across every
 * principal in `ctx.Principals`, narrowing hidden/redacted items via `narrowOutcome`.
 */
export async function EvaluateContentOriginGate(
    entity: EntityInfo,
    level: ContentFamilyLevel,
    items: readonly ContentOriginNodeItem[],
    ctx: VisibilityRuleContext,
    narrowOutcome: NarrowContentOriginOutcome,
): Promise<void> {
    const rv = ctx.CreateRunView();
    const recordIDs = Array.from(new Set(items.map((i) => i.CanonicalRecordID)));

    type OriginResolutionMap = Map<string, VisibilityNodeRef | null>;
    let perPrincipalOrigins: OriginResolutionMap[];
    try {
        perPrincipalOrigins = await Promise.all(
            ctx.Principals.map((principal) => resolveContentOriginsForPrincipal(rv, entity, level, recordIDs, principal, ctx.Provider)),
        );
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`ResolveVisibility: content origin resolution failed for "${entity.Name}": ${msg}`);
        for (const item of items) {
            narrowOutcome(item, 'Hidden', 'DerivedContent', msg);
        }
        return;
    }

    const originRefsToCheck: VisibilityNodeRef[] = [];
    const originRefByItemKey = new Map<string, VisibilityNodeRef | null>();

    for (const item of items) {
        const firstOrigin = perPrincipalOrigins[0].get(item.CanonicalRecordID);
        if (firstOrigin === undefined) {
            narrowOutcome(item, 'Hidden', 'DerivedContent', 'Content origin chain could not be read');
            continue;
        }
        let audienceFailed = false;
        let resolvedOrigin: VisibilityNodeRef | null = firstOrigin;
        for (let i = 1; i < perPrincipalOrigins.length; i++) {
            const otherOrigin = perPrincipalOrigins[i].get(item.CanonicalRecordID);
            if (otherOrigin === undefined) {
                audienceFailed = true;
                break;
            }
            if (!resolvedOrigin && otherOrigin) {
                resolvedOrigin = otherOrigin;
            }
        }
        if (audienceFailed) {
            narrowOutcome(item, 'Hidden', 'AudienceIntersection', 'Content origin chain not readable by all audience readers');
            continue;
        }
        originRefByItemKey.set(item.Key, resolvedOrigin);
        if (resolvedOrigin) {
            originRefsToCheck.push(resolvedOrigin);
        }
    }

    if (originRefsToCheck.length === 0) {
        return;
    }

    const originDecisions = await ctx.ResolveSubNodes(originRefsToCheck, { SkipBaseRowCheck: false });
    for (const item of items) {
        const origin = originRefByItemKey.get(item.Key);
        if (!origin) {
            continue;
        }
        const originKey = ctx.NodeKey(origin);
        const decision = originDecisions.get(originKey);
        if (!decision || decision.Outcome === 'Hidden') {
            const step: VisibilityDecidingStep =
                decision?.DecidingStep === 'DelegatedDocument' || decision?.DecidingStep === 'AudienceIntersection'
                    ? decision.DecidingStep
                    : 'DerivedContent';
            narrowOutcome(item, 'Hidden', step, decision?.Reason ?? `Origin record ${origin.EntityName} is hidden`);
        } else if (decision.Outcome === 'Redacted') {
            narrowOutcome(item, 'Redacted', decision.DecidingStep, decision.Reason ?? `Origin record ${origin.EntityName} is redacted`);
        }
    }
}

async function resolveContentOriginsForPrincipal(
    rv: RunView,
    entity: EntityInfo,
    level: ContentFamilyLevel,
    recordIDs: readonly string[],
    principal: UserInfo,
    provider: IMetadataProvider,
): Promise<Map<string, VisibilityNodeRef | null>> {
    const itemOfRecord =
        level === 'chunk'
            ? await lookupChunkItems(rv, entity, recordIDs, principal)
            : new Map(recordIDs.map((id) => [id, id]));
    const itemIDs = Array.from(new Set(itemOfRecord.values()));
    const erdOfItem = await lookupItemOrigins(rv, itemIDs, principal);
    const erdIDs = Array.from(new Set(Array.from(erdOfItem.values()).filter((id): id is string => id !== null)));
    const originOfErd = await lookupEntityRecordDocuments(rv, erdIDs, principal, provider);

    const origins = new Map<string, VisibilityNodeRef | null>();
    for (const id of recordIDs) {
        const itemID = itemOfRecord.get(id);
        if (itemID === undefined) continue;
        const erdID = erdOfItem.get(itemID);
        if (erdID === undefined) continue;
        if (erdID === null) {
            origins.set(id, null);
            continue;
        }
        const origin = originOfErd.get(erdID);
        if (origin) {
            origins.set(id, origin);
        }
    }
    return origins;
}

async function lookupChunkItems(
    rv: RunView,
    entity: EntityInfo,
    chunkIDs: readonly string[],
    principal: UserInfo,
): Promise<Map<string, string>> {
    const pkName = entity.FirstPrimaryKey.Name; // first-pk-ok: content-chunk IS-A family shares single-column key
    const rows = await runStrictLookup<GenericRow>(rv, entity.Name, [pkName, 'ContentItemID'], pkName, chunkIDs, principal);
    if (!rows) {
        throw new Error(`lookup of "${entity.Name}" failed; every chunk depends on it`);
    }
    const map = new Map<string, string>();
    for (const row of rows) {
        const pk = row[pkName];
        const itemID = row['ContentItemID'];
        if (typeof pk === 'string' && typeof itemID === 'string') {
            map.set(NormalizeUUID(pk), NormalizeUUID(itemID));
        }
    }
    return map;
}

async function lookupItemOrigins(
    rv: RunView,
    itemIDs: readonly string[],
    principal: UserInfo,
): Promise<Map<string, string | null>> {
    const fields = ['ID', 'ParentID', 'RootParentID', 'EntityRecordDocumentID'];
    const rows = await runStrictLookup<ContentItemRow>(rv, CONTENT_ITEMS_ENTITY, fields, 'ID', itemIDs, principal);
    if (!rows) {
        throw new Error(`lookup of "${CONTENT_ITEMS_ENTITY}" failed; every content row depends on it`);
    }
    const map = new Map<string, string | null>();
    const rootOfChild = new Map<string, string>();
    for (const row of rows) {
        const id = NormalizeUUID(row.ID);
        const root = row.RootParentID ? NormalizeUUID(row.RootParentID) : null;
        if (row.EntityRecordDocumentID) {
            map.set(id, NormalizeUUID(row.EntityRecordDocumentID));
        } else if (!row.ParentID) {
            map.set(id, null);
        } else if (root && root !== id) {
            rootOfChild.set(id, root);
        } else {
            LogError(`ResolveVisibility: content item ${id} has ParentID without a resolvable RootParentID; hiding.`);
        }
    }
    if (rootOfChild.size === 0) {
        return map;
    }
    const roots = Array.from(new Set(rootOfChild.values()));
    const rootRows = (await runStrictLookup<ContentItemRow>(rv, CONTENT_ITEMS_ENTITY, fields, 'ID', roots, principal)) ?? [];
    const docOfRoot = new Map(
        rootRows.map((r) => [NormalizeUUID(r.ID), r.EntityRecordDocumentID ? NormalizeUUID(r.EntityRecordDocumentID) : null]),
    );
    for (const [child, root] of rootOfChild) {
        const doc = docOfRoot.get(root);
        if (doc !== undefined) {
            map.set(child, doc);
        }
    }
    return map;
}

async function lookupEntityRecordDocuments(
    rv: RunView,
    erdIDs: readonly string[],
    principal: UserInfo,
    provider: IMetadataProvider,
): Promise<Map<string, VisibilityNodeRef>> {
    const map = new Map<string, VisibilityNodeRef>();
    if (erdIDs.length === 0) {
        return map;
    }
    const res = await rv.RunView<EntityRecordDocumentRow>(
        {
            EntityName: ENTITY_RECORD_DOCUMENTS_ENTITY,
            Fields: ['ID', 'Entity', 'EntityID', 'RecordID'],
            ExtraFilter: `ID IN (${erdIDs.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
            ResultType: 'simple',
            MaxRows: erdIDs.length,
            SkipTotalRowCount: true,
        },
        principal,
    );
    if (!res.Success) {
        LogError(
            `ResolveVisibility: lookup of "${ENTITY_RECORD_DOCUMENTS_ENTITY}" failed for user ${principal.ID}: ${res.ErrorMessage ?? 'unknown error'}`,
        );
        return map;
    }
    const rows = res.Results ?? [];
    for (const row of rows) {
        const hasId = Object.prototype.hasOwnProperty.call(row, 'ID');
        const hasRecordId = Object.prototype.hasOwnProperty.call(row, 'RecordID');
        const hasEntity = Object.prototype.hasOwnProperty.call(row, 'Entity') || Object.prototype.hasOwnProperty.call(row, 'EntityID');
        if (!hasId || !hasRecordId || !hasEntity) {
            LogError(
                `ResolveVisibility: lookup of "${ENTITY_RECORD_DOCUMENTS_ENTITY}" omitted required link column for user ${principal.ID} (FLS denial); failing closed.`,
            );
            return new Map<string, VisibilityNodeRef>();
        }
        const originEntity = safeEntityLookup(provider, row.Entity ?? '', row.EntityID ?? undefined);
        const entityName = originEntity?.Name ?? (row.Entity ?? '');
        if (entityName && row.RecordID) {
            map.set(NormalizeUUID(row.ID), {
                EntityName: entityName,
                ...(originEntity?.ID ? { EntityID: originEntity.ID } : row.EntityID ? { EntityID: row.EntityID } : {}),
                RecordID: row.RecordID,
            });
        }
    }
    return map;
}

async function runStrictLookup<T extends object>(
    rv: RunView,
    entityName: string,
    fields: string[],
    keyField: string,
    ids: readonly string[],
    principal: UserInfo,
): Promise<T[] | null> {
    if (ids.length === 0) {
        return [];
    }
    const res = await rv.RunView<T>(
        {
            EntityName: entityName,
            Fields: fields,
            ExtraFilter: `${keyField} IN (${ids.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
            ResultType: 'simple',
            MaxRows: ids.length,
            SkipTotalRowCount: true,
        },
        principal,
    );
    if (!res.Success) {
        LogError(`ResolveVisibility: lookup of "${entityName}" failed for user ${principal.ID}: ${res.ErrorMessage ?? 'unknown error'}`);
        return null;
    }
    const missing = fields.find((f) => (res.Results ?? []).some((row) => !Object.prototype.hasOwnProperty.call(row, f)));
    if (missing) {
        LogError(`ResolveVisibility: lookup of "${entityName}" omitted required column "${missing}" for user ${principal.ID} (FLS denial); failing closed.`);
        return null;
    }
    return res.Results ?? [];
}

function safeEntityLookup(provider: IMetadataProvider, entityName: string, entityId?: string): EntityInfo | undefined {
    if (entityId) {
        const byId = safeEntityByID(provider, entityId);
        if (byId) return byId;
    }
    try {
        return provider.EntityByName(entityName) ?? undefined;
    } catch {
        return undefined;
    }
}

function safeEntityByID(provider: IMetadataProvider, entityId: string): EntityInfo | undefined {
    try {
        return provider.EntityByID(entityId) ?? undefined;
    } catch {
        return undefined;
    }
}
