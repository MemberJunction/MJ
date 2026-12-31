import { ExtractAlternateBaseViewFromDisplayState, GetIndexRestrictedFieldNames, ProjectEntityValueRowsForUser, RunView, type EntityInfo, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { DocumentLiveBlockEngine, QueryEngine, type ApprovedSnapshotSource, type DocumentBlockSpec, type MJQueryDependencyEntity, type MJQueryEntity, type MJQueryEntityEntity, type MJQuerySQLEntity, type MJUserViewEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import type { ArtifactTableRenderSpec, PageJsonPrimitive } from '@memberjunction/public-pages-core';
import { SnapshotDenial } from './SnapshotDenial.js';
import { SnapshotDigest } from './ArtifactSnapshotSigner.js';

const PRIVATE_COLUMN = /(?:password|credential|secret|token|webhook|apikey|extrafilter|parameters|frozenbyuser|connectionstring|providerkey)/i;

export function PublicScalar(value: object | PageJsonPrimitive | undefined): PageJsonPrimitive {
    if (value instanceof Date) return value.toISOString();
    if (typeof value === 'string') {
        if (/(?:[?&](?:token|sig|key|x-amz-signature)=|\bBearer\s+|https?:\/\/[^/\s]+:[^/\s]+@|(?:password|webhook|api[_-]?key|access[_-]?token|secret)\s*["']?\s*[:=])/i.test(value)) {
            throw new Error('Private data is not a public presentation value.');
        }
        return value;
    }
    return typeof value === 'number' || typeof value === 'boolean' ? value : null;
}

function security(entity: EntityInfo, user: UserInfo) {
    if (!entity.GetUserPermisions(user)?.CanRead) throw new SnapshotDenial('Source access denied.');
    return { EntityID: entity.ID, RLS: entity.GetEffectiveRowFilterWhereClause(user, 'Read', ''),
        Denied: [...entity.GetEffectiveDeniedReadFields(user)].sort(), Restricted: [...GetIndexRestrictedFieldNames(entity)].sort() };
}

export function PublicFields(entity: EntityInfo, user: UserInfo, requested: string[]): string[] {
    const denied = new Set([...entity.GetEffectiveDeniedReadFields(user), ...GetIndexRestrictedFieldNames(entity)].map(name => name.toLowerCase()));
    const selected = new Set(requested.map(key => key.toLowerCase()));
    return entity.Fields.filter(field => {
        const names = [field.Name, field.CodeName].filter(Boolean).map(name => name.toLowerCase());
        return names.some(key => selected.has(key)) && !names.some(key => denied.has(key) || PRIVATE_COLUMN.test(key));
    }).map(field => field.Name);
}

export function ResolveQueryEntities(provider: IMetadataProvider, ids: readonly string[]): EntityInfo[] {
    if (!ids.length) throw new SnapshotDenial('Missing query provenance.');
    return ids.map(id => {
        const entity = provider.EntityByID(id);
        if (!entity || entity.EffectiveReadFieldSecurityApplies !== false) throw new SnapshotDenial('Unapproved query source.');
        return entity;
    });
}

// AlternateBaseView is an extended-entity getter backed by DisplayState, not a database column.
const VIEW_FIELDS = [
    'ID', 'EntityID', 'Entity', 'EntityBaseView', 'WhereClause', 'CustomWhereClause', 'FilterState', 'CustomFilterState',
    'SmartFilterEnabled', 'SmartFilterPrompt', 'SmartFilterWhereClause', 'SortState', 'DisplayState', 'Properties',
    'GridState', 'CardState', 'ViewTypeID'
] satisfies (keyof MJUserViewEntity)[];

async function describeView(provider: IMetadataProvider, user: UserInfo, spec: DocumentBlockSpec, columns: string[], execute: boolean) {
    let view: MJUserViewEntity | undefined;
    if (spec.ViewID) {
        if (!IsValidUUID(spec.ViewID)) throw new Error('Invalid view.');
        const result = await RunView.FromMetadataProvider(provider).RunView<MJUserViewEntity>({
            EntityName: 'MJ: User Views', ExtraFilter: "ID='" + EscapeSQLString(spec.ViewID) + "'", ResultType: 'simple', BypassCache: true,
            Fields: VIEW_FIELDS
        }, user);
        if (!result.Success) throw new Error('View lookup failed.');
        if (result.Results.length !== 1 || !UUIDsEqual(result.Results[0].ID, spec.ViewID)) throw new SnapshotDenial('Missing view.');
        view = result.Results[0];
    } else if (spec.ViewName) throw new Error('Pin the view by ID.');
    // A newly composed view must change the descriptor on a check-only sweep. Never run or
    // approve it: the referenced view is outside this occurrence's reviewed definition.
    const nested = [view?.WhereClause, view?.SmartFilterWhereClause, view?.FilterState, view?.Properties, spec.ExtraFilter]
        .some(value => typeof value === 'string' && /\{%\s*UserView\b/i.test(value));
    if (nested && execute) throw new SnapshotDenial('Nested views cannot be published.');
    const entity = view ? provider.EntityByID(view.EntityID) : provider.EntityByName(spec.EntityName ?? '');
    if (!entity || (spec.EntityName && !UUIDsEqual(provider.EntityByName(spec.EntityName)?.ID, entity.ID))) throw new Error('Unresolved view source.');
    return { Entity: entity, SourceID: view?.ID ?? entity.ID, ApprovedColumns: PublicFields(entity, user, columns),
        DefinitionDigest: SnapshotDigest([entity.ID, view, ExtractAlternateBaseViewFromDisplayState(view?.DisplayState),
            nested, spec.DisplayState, spec.ExtraFilter, spec.OrderBy, spec.MaxRows]),
        AuthorizationDigest: SnapshotDigest(security(entity, user)) };
}

function queryDigest(query: MJQueryEntity, variants: MJQuerySQLEntity[], ids: string[]): string {
    const sql = variants.map(row => [row.SQLDialectID, row.SQL]).sort();
    return SnapshotDigest([query.SQL, query.SQLDialectID, query.UsesTemplate, query.ExternalDataSourceID, sql, ids]);
}

async function currentQuery(provider: IMetadataProvider, user: UserInfo, queryID: string) {
    const filter = "QueryID='" + EscapeSQLString(queryID) + "'";
    type DefinitionRow = MJQueryEntity | MJQueryEntityEntity | MJQuerySQLEntity | MJQueryDependencyEntity;
    const [queries, links, dialects, dependencies] = await RunView.FromMetadataProvider(provider).RunViews<DefinitionRow>([
        { EntityName: 'MJ: Queries', ExtraFilter: "ID='" + EscapeSQLString(queryID) + "'", BypassCache: true,
            ResultType: 'simple', Fields: ['ID', 'SQL', 'SQLDialectID', 'UsesTemplate', 'ExternalDataSourceID', 'Status'] },
        { EntityName: 'MJ: Query Entities', ExtraFilter: filter, IgnoreMaxRows: true, BypassCache: true, ResultType: 'simple', Fields: ['EntityID'] },
        { EntityName: 'MJ: Query SQLs', ExtraFilter: filter, IgnoreMaxRows: true, BypassCache: true, ResultType: 'simple', Fields: ['SQLDialectID', 'SQL'] },
        { EntityName: 'MJ: Query Dependencies', ExtraFilter: filter, MaxRows: 1, BypassCache: true, ResultType: 'simple', Fields: ['ID'] }
    ], user);
    if (![queries, links, dialects, dependencies].every(result => result.Success && Array.isArray(result.Results))) {
        throw new Error('Query provenance lookup failed.');
    }
    const query = queries.Results[0] as MJQueryEntity;
    if (!UUIDsEqual(query?.ID, queryID) || query.Status !== 'Approved') throw new SnapshotDenial('Current query unavailable.');
    const variants = dialects.Results as MJQuerySQLEntity[];
    if (query.SQL === undefined || variants.some(row => !row.SQLDialectID || typeof row.SQL !== 'string')) {
        throw new Error('Incomplete query definition.');
    }
    if (dependencies.Results.length || [query.SQL, ...variants.map(row => row.SQL)].some(sql => /\{\{\s*query\s*:/i.test(sql ?? ''))) {
        throw new SnapshotDenial('Composed queries cannot be published.');
    }
    const ids = (links.Results as MJQueryEntityEntity[]).map(row => row.EntityID).sort();
    return { Entities: ResolveQueryEntities(provider, ids), Digest: queryDigest(query, variants, ids) };
}

async function describeQuery(provider: IMetadataProvider, user: UserInfo, spec: DocumentBlockSpec, columns: string[], execute: boolean) {
    if (!spec.QueryID || !IsValidUUID(spec.QueryID)) throw new Error('Pin the query by ID.');
    const engine = QueryEngine.GetProviderInstance(provider, QueryEngine) as QueryEngine;
    await engine.Config(false, user, provider);
    const query = engine.Queries.find(q => UUIDsEqual(q.ID, spec.QueryID));
    if (!query) throw new Error('Query metadata unavailable.');
    if (!query.UserCanRun(user).canRun) throw new SnapshotDenial('Query access denied.');
    const ids = engine.QueryEntities.filter(row => UUIDsEqual(row.QueryID, query.ID)).map(row => row.EntityID).sort();
    const current = await currentQuery(provider, user, query.ID);
    const dialects = engine.QuerySQLs.filter(row => UUIDsEqual(row.QueryID, query.ID));
    // ExecuteBlock consumes the provider's query engine. Only execute when it agrees with the fresh read.
    if (execute && (current.Digest !== queryDigest(query, dialects, ids) ||
        engine.QueryDependencies.some(row => UUIDsEqual(row.QueryID, query.ID)))) throw new Error('Query cache is out of date.');
    return { Entity: undefined, SourceID: query.ID, ApprovedColumns: columns.filter(name => !PRIVATE_COLUMN.test(name)),
        DefinitionDigest: SnapshotDigest([current.Digest, spec.Parameters, spec.MaxRows]),
        AuthorizationDigest: SnapshotDigest(current.Entities.map(entity => security(entity, user))) };
}

export async function ProjectSource(provider: IMetadataProvider, user: UserInfo, spec: DocumentBlockSpec,
    path: string, requested: string[], execute: boolean, scheduled: boolean): Promise<{ Source: ApprovedSnapshotSource; Table: ArtifactTableRenderSpec }> {
    if (!requested.length || (spec.Kind !== 'EntityView' && spec.Kind !== 'SavedQuery')) throw new Error('Unapproved data block.');
    const { Entity, ...descriptor } = spec.Kind === 'EntityView' ? await describeView(provider, user, spec, requested, execute) :
        await describeQuery(provider, user, spec, requested, execute);
    const headers = descriptor.ApprovedColumns;
    if (!headers.length) throw new SnapshotDenial('No publishable fields.');
    const source: ApprovedSnapshotSource = { ...descriptor, Kind: spec.Kind, OccurrencePath: path };
    if (!execute) return { Source: source, Table: { Headers: headers, Rows: [] } };
    const result = await DocumentLiveBlockEngine.Instance.ExecuteBlock({
        ...spec, Mode: scheduled ? 'Live' : spec.Mode, Fields: headers, EntityName: Entity?.Name
    }, user, provider);
    if (result.AccessDenied) throw new SnapshotDenial('Data projection denied.');
    if (!result.Success || (Entity && result.EntityName && result.EntityName !== Entity.Name)) {
        throw new Error('Data projection failed.');
    }
    const keys = headers.map(key => Entity?.Fields.find(field => field.Name === key)?.CodeName ?? key);
    const rows = Entity ? ProjectEntityValueRowsForUser(provider, Entity, result.Rows, user) : result.Rows;
    return { Source: source, Table: { Headers: headers, Rows: (rows ?? []).map(row =>
        headers.map((key, index) => Object.hasOwn(row, key) ? PublicScalar(row[key]) :
            Object.hasOwn(row, keys[index]) ? PublicScalar(row[keys[index]]) : null)) } };
}
