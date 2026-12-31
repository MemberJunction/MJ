import { EntityInfo, EntityFieldInfo, EntityPermissionInfo, EntityAlternateBaseViewInfo, IsDatestampsOnlyReturnMode, IsValidSQLIdentifier, Metadata, UserInfo, ShouldJoinRecordGeoCodes, HasNativeLatLngFields, NativeLatitudeField, NativeLongitudeField, ListEmbeddedGeoSpecs } from '@memberjunction/core';
import { logError, logStatus, LogWarning, StartSpinner, UpdateSpinner, SucceedSpinner, FailSpinner } from '../Misc/status_logging';
import * as fs from 'fs';
import path from 'path';

import { DeclaredColumnRun, RecordsOf, type EntityColumns } from './declared-columns/declared-column-run';
import { CombinedRecordStatements, EntitiesNeedingViewOrder, EntitiesWithChangedRecords, EntitiesWithFieldPlans, FieldPlanFor, FieldSyncStatements, LoadFieldRows, NewDeclaredFields, NewRecordSQL, OrderSchemas, PendingFieldFor, type FieldSyncState, type PendingDeclaredField } from './declared-columns/declared-column-pass';
import { ComputedMoves, EntitiesWithComputedColumns, UnappliedComputedColumns, ViewsWithTableOf, type ComputedRemoval } from './declared-columns/computed-moves';
import { DROP_COMPUTED_ADVICE, IsMovingToTable, LoadTableColumns } from './declared-columns/computed-columns';
import { ApplyPreparedChange, MayBeInTable, PrepareTableChanges, type DeclaredMetadataContext, type PreparedChange } from './declared-columns/metadata-pass';
import { ClearRecordSQL } from './declared-columns/field-sync';
import { ReadTableState } from './declared-columns/table-state';
import { ColumnKindOf } from './declared-columns/view-columns';
import type { ViewColumn } from './declared-columns/column-sql';
import type { FieldRow } from './declared-columns/field-settings';
import { SQLUtilityBase } from './sql';
import { DescribeSQLPassFailure, NeverWritesView, SQLObjectKeyFromDescription, type SQLPassFailure } from './sqlPassFailures';
import { CodeGenDatabaseProvider, CRUDType, BaseViewGenerationContext, CascadeDeleteContext, CodeGenConnection, PhasedExecutionResult, OrderAlternateBaseViewsTopologically, ISAParentJoinAlias, ExcludedBaseViewFieldNames, OwnTableFields } from './codeGenDatabaseProvider';
import { ValidateISAHierarchyRules, LogISAValidationIssues } from './isa-validation';

import { AutoIndexForeignKeys, AutoIndexSoftPrimaryKeys, configInfo, CustomSqlScripts, dbDatabase, mjCoreSchema, MAX_INDEX_NAME_LENGTH } from '../Config/config';
import { ComputeSchemasToExcludeForIncludeList } from './schema-scope';
import { ExpandWildcardExcludeSchemas } from './heal-schema-params';
import { EntitiesNotInExcludedSchemas, EntityInCustomBaseViewRefreshScope, SchemaNameInList, ShouldEmitCascadeForRelatedEntity } from './schema-filters';
import { IsSchemaExcludedByConfig } from './exclude-tables';
import { ManageMetadataBase, ViewRegenEntry } from './manage-metadata';

import { UserCache } from '@memberjunction/generic-database-provider';
import { CombineFiles, LogIf, SortBySequenceAndCreatedAt } from '../Misc/util';
import { MJEntityEntity } from '@memberjunction/core-entities';
import { MJGlobal, UUIDsEqual, NormalizeUUID, IndexByUUID } from '@memberjunction/global';
import { SQLLogging } from '../Misc/sql_logging';
import { TempBatchFile } from '../Misc/temp_batch_file';
import { writeFileIfChanged as writeFileIfChangedShared } from '../Misc/file-write';


export const SPType = {
    Create: 'Create',
    Update: 'Update',
    Delete: 'Delete',
  } as const;

export type SPType = typeof SPType[keyof typeof SPType];

/** @deprecated Use {@link EntitiesNotInExcludedSchemas}. */
export function entitiesNotInExcludedSchemas<T extends { SchemaName: string }>(
    entities: T[],
    excludeSchemas: string[],
): T[] {
    return EntitiesNotInExcludedSchemas(entities, excludeSchemas);
}

/** Precomputed SQL fragments for phased provider execution, avoiding double SQL generation and database queries. */
export interface PrecomputedEntityPhasedSQL {
    TvfSQL: string;
    ViewSQL: string;
    CrudCreateSQL: string;
    CrudUpdateSQL: string;
    CrudDeleteSQL: string;
    FtsSQL: string;
    ViewPermSQL: string;
    /** Zero-row probe of a view body holding declared SQL, or null. */
    ViewProbeSQL?: string | null;
}

/** Parsed index name and ordered key columns extracted from generated `CREATE INDEX` DDL. */
export interface GeneratedIndexSpec {
    Name: string;
    KeyColumns: string[];
}

interface ExistingIndexCatalogRow {
    schema_name?: string | null;
    table_name?: string | null;
    index_name?: string | null;
    has_filter?: boolean | number | string | null;
    is_disabled?: boolean | number | string | null;
    is_hypothetical?: boolean | number | string | null;
    key_ordinal?: number | string | null;
    column_name?: string | null;
}

/**
 * Maximum concurrent entities processed per wave during phased PostgreSQL code generation.
 * Capped at 6 to bound concurrent pooled `pg.PoolClient` checkouts per wave well below
 * the default 10-connection `pg.Pool` limit, leaving headroom for `42P16` fallback
 * introspection queries and metadata reads.
 */
export const MAX_PG_PHASED_WAVE_CONCURRENCY = 6;

/**
 * Partitions entities into waves where all entities within each wave can be executed concurrently
 * without SQL object creation or dependency conflicts on PostgreSQL.
 *
 * Conflict rules:
 *   1. Direct FK / IS-A parent dependency: referencing entities run in later waves than referenced entities.
 *   2. 2-hop shared-dependent conflict: two entities both joined into a third entity's view never share a wave.
 *   3. Custom / layered / alternate base view entities are isolated into singleton waves.
 *   4. Topological wave assignment ensures referenced views exist before dependent views update.
 */
export function PartitionEntitiesIntoConflictFreeWaves(entities: EntityInfo[], maxWaveSize: number): EntityInfo[][] {
    if (entities.length === 0) {
        return [];
    }
    if (maxWaveSize <= 1 || entities.length <= 1) {
        return entities.map(e => [e]);
    }

    // Assign each entity an index 0..N-1 and map NormalizeUUID(e.ID) -> index
    const idToIndex = new Map<string, number>();
    for (let i = 0; i < entities.length; i++) {
        const e = entities[i];
        if (e.ID) {
            idToIndex.set(NormalizeUUID(e.ID), i);
        }
    }

    // For each entity i, collect all referenced entity indices refs[i]
    // i depends on j (j must be executed before or in an earlier wave than i)
    const refs: Array<Set<number>> = entities.map(() => new Set<number>());
    for (let i = 0; i < entities.length; i++) {
        const e = entities[i];
        const eRefs = refs[i];

        // Every f.RelatedEntityID on e.Fields
        for (const f of e.Fields ?? []) {
            if (f.RelatedEntityID) {
                const j = idToIndex.get(NormalizeUUID(f.RelatedEntityID));
                if (j !== undefined && j !== i) {
                    eRefs.add(j);
                }
            }
        }

        // e.ParentID
        if (e.ParentID) {
            const j = idToIndex.get(NormalizeUUID(e.ParentID));
            if (j !== undefined && j !== i) {
                eRefs.add(j);
            }
        }

        // every p.ID in e.ParentChain ?? []
        for (const p of e.ParentChain ?? []) {
            if (p?.ID) {
                const j = idToIndex.get(NormalizeUUID(p.ID));
                if (j !== undefined && j !== i) {
                    eRefs.add(j);
                }
            }
        }
    }

    // Build undirected conflicts: Array<Set<number>>
    const conflicts: Array<Set<number>> = entities.map(() => new Set<number>());
    for (let i = 0; i < entities.length; i++) {
        for (const j of refs[i]) {
            conflicts[i].add(j);
            conflicts[j].add(i);
        }
    }

    // 2-hop shared-dependent edge:
    // for each entity w, if w references both a and b, a and b conflict
    for (let w = 0; w < entities.length; w++) {
        const arr = Array.from(refs[w]);
        for (let aIdx = 0; aIdx < arr.length; aIdx++) {
            const a = arr[aIdx];
            for (let bIdx = aIdx + 1; bIdx < arr.length; bIdx++) {
                const b = arr[bIdx];
                if (a !== b) {
                    conflicts[a].add(b);
                    conflicts[b].add(a);
                }
            }
        }
    }

    // Custom / layered / alternate base view isolation
    const isIsolated = (e: EntityInfo): boolean => {
        return !e.BaseViewGenerated || e.HasLayeredBaseView || ((e.AlternateBaseViews?.length ?? 0) > 0);
    };

    // Topological + 2-hop conflict wave assignment using Kahn's algorithm over refs
    // In refs: i references j => j must come before i (j is a dependency of i).
    // inDegree[i] is the number of unplaced dependencies of i.
    const inDegree: number[] = refs.map(r => r.size);
    const dependentsOf: Array<number[]> = entities.map(() => []);
    for (let i = 0; i < entities.length; i++) {
        for (const j of refs[i]) {
            dependentsOf[j].push(i);
        }
    }

    const placed = new Set<number>();
    const waves: EntityInfo[][] = [];
    const waveIndices: Array<Set<number>> = [];
    const waveIsIsolated: boolean[] = [];
    const entityWaveIndex = new Map<number, number>();

    while (placed.size < entities.length) {
        // Ready candidates: unplaced entities with inDegree === 0
        let readyCandidates: number[] = [];
        for (let i = 0; i < entities.length; i++) {
            if (!placed.has(i) && inDegree[i] === 0) {
                readyCandidates.push(i);
            }
        }

        // If cycle exists, break cycle deterministically by picking unplaced entity with smallest index
        if (readyCandidates.length === 0) {
            let bestIndex = -1;
            let minDegree = Infinity;
            for (let i = 0; i < entities.length; i++) {
                if (!placed.has(i)) {
                    if (inDegree[i] < minDegree || (inDegree[i] === minDegree && (bestIndex === -1 || i < bestIndex))) {
                        minDegree = inDegree[i];
                        bestIndex = i;
                    }
                }
            }
            readyCandidates = [bestIndex];
        }

        // Process ready candidates deterministically in index order
        readyCandidates.sort((a, b) => a - b);
        for (const curr of readyCandidates) {
            if (placed.has(curr)) continue;

            const e = entities[curr];
            const isolated = isIsolated(e);

            // minWave: must be strictly greater than wave index of any already-placed dependency j in refs[curr]
            let minWave = 0;
            for (const j of refs[curr]) {
                const jWave = entityWaveIndex.get(j);
                if (jWave !== undefined) {
                    minWave = Math.max(minWave, jWave + 1);
                }
            }

            if (isolated) {
                // Must be placed alone in a dedicated singleton wave [e]
                // Find smallest w >= minWave that doesn't exist yet, or allocate new wave
                let targetWave = minWave;
                while (targetWave < waves.length) {
                    targetWave++;
                }
                waves[targetWave] = [e];
                waveIndices[targetWave] = new Set<number>([curr]);
                waveIsIsolated[targetWave] = true;
                entityWaveIndex.set(curr, targetWave);
            } else {
                // Find smallest w >= minWave such that:
                // 1. !waveIsIsolated[w]
                // 2. waves[w].length < maxWaveSize
                // 3. no entity member in waveIndices[w] conflicts with curr
                let targetWave = minWave;
                let found = false;
                while (targetWave < waves.length) {
                    if (!waveIsIsolated[targetWave] && waves[targetWave].length < maxWaveSize) {
                        let hasConflict = false;
                        for (const member of waveIndices[targetWave]) {
                            if (conflicts[curr].has(member)) {
                                hasConflict = true;
                                break;
                            }
                        }
                        if (!hasConflict) {
                            found = true;
                            break;
                        }
                    }
                    targetWave++;
                }

                if (!found) {
                    waves[targetWave] = [e];
                    waveIndices[targetWave] = new Set<number>([curr]);
                    waveIsIsolated[targetWave] = false;
                } else {
                    waves[targetWave].push(e);
                    waveIndices[targetWave].add(curr);
                }
                entityWaveIndex.set(curr, targetWave);
            }

            placed.add(curr);
            for (const dep of dependentsOf[curr]) {
                if (inDegree[dep] > 0) {
                    inDegree[dep]--;
                }
            }
        }
    }

    return waves.filter(w => Array.isArray(w) && w.length > 0);
}

/** @deprecated Use {@link PartitionEntitiesIntoConflictFreeWaves}. */
export const partitionEntitiesIntoConflictFreeWaves = PartitionEntitiesIntoConflictFreeWaves;

/** One parent column an IS-A child's base view selects from a parent's base table. */
export interface InheritedParentColumn {
    /** The join alias of the parent's base table in the child's view (`__mj_isa_p1` is the direct parent). */
    Alias: string;
    /** The parent entity whose base table holds the column. */
    Parent: EntityInfo;
    /** The parent's field. */
    Field: EntityFieldInfo;
}

/**
 * The parent columns an IS-A child's generated base view selects, in parent-chain order and each
 * parent's field order. Joins every ancestor's base table directly and skips:
 * - primary keys and `__mj_*` system columns (which belong to the child's own table),
 * - non-computed virtual fields (view-only joins / hierarchy columns that don't exist on the parent's base table),
 * - virtual/computed mirrors on an intermediate parent that already exist on a higher ancestor (#5899),
 * - the lower-case names `goneFrom` gives for a parent: computed columns leaving its table, or already gone.
 */
export function InheritedParentColumns(
    entity: Pick<EntityInfo, 'IsChildType' | 'ParentChain'>,
    goneFrom?: (parent: EntityInfo) => ReadonlySet<string>
): InheritedParentColumn[] {
    if (!entity.IsChildType) return [];
    const chain = entity.ParentChain;
    if (!chain || chain.length === 0) return [];

    const columns: InheritedParentColumn[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < chain.length; i++) {
        const parent = chain[i];
        const alias = ISAParentJoinAlias(i);
        const ancestorFieldNames = new Set(
            chain.slice(i + 1).flatMap(a => a.Fields.map(f => f.Name.toLowerCase()))
        );
        const gone = goneFrom?.(parent);
        for (const field of parent.Fields) {
            if (field.IsPrimaryKey || field.Name.startsWith('__mj_')) continue;
            const key = field.Name.toLowerCase();
            if (field.IsVirtual && (!field.IsComputed || ancestorFieldNames.has(key))) continue;
            if (seen.has(key) || gone?.has(key)) continue;
            seen.add(key);
            columns.push({ Alias: alias, Parent: parent, Field: field });
        }
    }
    return columns;
}

/** An IS-A child outside this run's scope whose live view lacks columns its in-scope parent now has. */
export interface OutOfScopeISAChildDrift {
    ChildName: string;
    ChildSchema: string;
    ViewName: string;
    MissingColumns: string[];
}

/**
 * Compares out-of-scope IS-A children's live view columns against the parent columns their view
 * would select ({@link InheritedParentColumns}). Only children with at least one in-scope parent are
 * considered: a parent app's run adds the column but cannot regenerate a sibling app's view (#4821).
 * `liveColumns` maps `schema.view` (lower case) to the view's column names; a view absent from the
 * map does not exist or was not read, and is skipped rather than reported as missing every column.
 */
export function FindOutOfScopeISAChildDrift(
    entities: EntityInfo[],
    excludeSchemas: string[],
    liveColumns: Map<string, Set<string>>,
): OutOfScopeISAChildDrift[] {
    const drift: OutOfScopeISAChildDrift[] = [];
    for (const child of OutOfScopeISAChildrenWithInScopeParent(entities, excludeSchemas)) {
        const viewName = child.GeneratedViewName;
        const live = liveColumns.get(`${child.SchemaName.trim()}.${viewName.trim()}`.toLowerCase());
        if (!live) continue;
        const missing = InheritedParentColumns(child)
            .filter(c => !IsSchemaExcludedByConfig(c.Parent.SchemaName, excludeSchemas))
            .map(c => c.Field.Name)
            .filter(name => !live.has(name.trim().toLowerCase()));
        if (missing.length > 0) {
            drift.push({ ChildName: child.Name, ChildSchema: child.SchemaName, ViewName: viewName, MissingColumns: missing });
        }
    }
    return drift;
}

/** IS-A children in an excluded schema with at least one parent in this run's scope. */
export function OutOfScopeISAChildrenWithInScopeParent(entities: EntityInfo[], excludeSchemas: string[]): EntityInfo[] {
    return entities.filter(e =>
        e.IsChildType &&
        !e.VirtualEntity &&
        !e.ExternalDataSourceID &&
        IsSchemaExcludedByConfig(e.SchemaName, excludeSchemas) &&
        e.ParentChain.some(p => !IsSchemaExcludedByConfig(p.SchemaName, excludeSchemas))
    );
}

export interface AlternateBaseViewDependencyEntry {
    ReferencedSchema: string;
    ReferencedObject: string;
    ReferencedType?: string;
}

export interface AlternateBaseViewAuditInput {
    entityName: string;
    entitySchemaName: string;
    baseViewName: string;
    baseViewColumns: readonly string[];
    registeredAlternateViewNames: ReadonlySet<string>;
    alternateView: {
        Name: string;
        EffectiveSchemaName: string;
        ViewName: string;
        CachePolicy: 'Default' | 'Bypass';
        ParentView?: {
            Name: string;
            EffectiveSchemaName: string;
            ViewName: string;
        };
    };
    viewExists: boolean;
    viewColumns: readonly string[];
    viewDefinition: string | null;
    dependencies: readonly AlternateBaseViewDependencyEntry[];
}

function stripSQLCommentsAndStringsForAudit(sql: string): string {
    return sql
        .replace(/--[^\r\n]*/g, ' ')
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/'(?:''|[^'])*'/g, "''");
}

function escapeRegExpForAudit(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function checkAlternateViewExpectedDependency(input: AlternateBaseViewAuditInput): boolean {
    const alt = input.alternateView;
    const expectedSchema = alt.ParentView ? alt.ParentView.EffectiveSchemaName : input.entitySchemaName;
    const expectedObject = alt.ParentView ? alt.ParentView.ViewName : input.baseViewName;
    if (input.dependencies.length > 0) {
        return input.dependencies.some(
            (d) =>
                d.ReferencedObject.toLowerCase() === expectedObject.toLowerCase() &&
                (!d.ReferencedSchema || d.ReferencedSchema.toLowerCase() === expectedSchema.toLowerCase())
        );
    }
    if (!input.viewDefinition) {
        return false;
    }
    const stripped = stripSQLCommentsAndStringsForAudit(input.viewDefinition);
    const identBoundary = new RegExp(
        `(?:^|[^A-Za-z0-9_])[\\[""]?${escapeRegExpForAudit(expectedObject)}[\\]""]?(?=$|[^A-Za-z0-9_])`,
        'i'
    );
    return identBoundary.test(stripped);
}

function findClockExpressionsInViewDefinition(viewDefinition: string | null): string[] {
    if (!viewDefinition) {
        return [];
    }
    const stripped = stripSQLCommentsAndStringsForAudit(viewDefinition);
    const clockMatches = new Set<string>();
    const fnCallRegex = /\b(GETDATE|GETUTCDATE|SYSDATETIME|SYSDATETIMEOFFSET|SYSUTCDATETIME|NOW|CLOCK_TIMESTAMP|STATEMENT_TIMESTAMP|TRANSACTION_TIMESTAMP)\s*\(/gi;
    let m: RegExpExecArray | null;
    while ((m = fnCallRegex.exec(stripped)) !== null) {
        clockMatches.add(m[1].toUpperCase() + '()');
    }
    const kwClockRegex = /\b(CURRENT_TIMESTAMP|LOCALTIMESTAMP|CURRENT_DATE|CURRENT_TIME)\b/gi;
    while ((m = kwClockRegex.exec(stripped)) !== null) {
        clockMatches.add(m[1].toUpperCase());
    }
    return [...clockMatches];
}

function isEntityHierarchyFunction(objectName: string): boolean {
    return /^fn_?[a-z0-9_]+_get_(?:root_id|hierarchy_meta|descendants|ancestors)$/i.test(objectName);
}

function findExternalDependenciesForDefaultCache(input: AlternateBaseViewAuditInput): string[] {
    if (input.dependencies.length === 0) {
        return [];
    }
    const allowedRelations = new Set<string>([
        `${input.entitySchemaName}.${input.baseViewName}`.toLowerCase(),
        ...input.registeredAlternateViewNames,
    ]);
    const externalRelations: string[] = [];
    for (const dep of input.dependencies) {
        const depType = (dep.ReferencedType ?? '').toUpperCase();
        if (depType.includes('FUNCTION') && isEntityHierarchyFunction(dep.ReferencedObject)) {
            continue;
        }
        const depSchema = dep.ReferencedSchema || input.entitySchemaName;
        const depKey = `${depSchema}.${dep.ReferencedObject}`.toLowerCase();
        if (!allowedRelations.has(depKey) && !externalRelations.includes(`${depSchema}.${dep.ReferencedObject}`)) {
            externalRelations.push(`${depSchema}.${dep.ReferencedObject}`);
        }
    }
    return externalRelations;
}

/**
 * Pure parity and safety evaluator for a registered alternate base view (Phase 4.3).
 */
export function EvaluateAlternateBaseViewParityAndSafety(
    input: AlternateBaseViewAuditInput
): string[] {
    const warnings: string[] = [];
    const alt = input.alternateView;
    const qualifiedAlt = `${alt.EffectiveSchemaName}.${alt.ViewName}`;

    if (!input.viewExists) {
        warnings.push(
            `[AlternateBaseView] Entity '${input.entityName}' alternate view '${alt.Name}' (${qualifiedAlt}) does not exist in the database.`
        );
        return warnings;
    }

    const altColSet = new Set(input.viewColumns.map((c) => c.toLowerCase()));
    const missingCols = input.baseViewColumns.filter((c) => !altColSet.has(c.toLowerCase()));
    if (missingCols.length > 0) {
        warnings.push(
            `[AlternateBaseView] Entity '${input.entityName}' alternate view '${alt.Name}' (${qualifiedAlt}) is missing column(s) from BaseView '${input.baseViewName}': ${missingCols.join(', ')}. Alternate base views must project the exact column set of BaseView (D10).`
        );
    }

    if (!checkAlternateViewExpectedDependency(input)) {
        const expectedSchema = alt.ParentView ? alt.ParentView.EffectiveSchemaName : input.entitySchemaName;
        const expectedObject = alt.ParentView ? alt.ParentView.ViewName : input.baseViewName;
        const expectedLabel = alt.ParentView ? `parent alternate view '${alt.ParentView.Name}'` : 'BaseView';
        warnings.push(
            `[AlternateBaseView] Entity '${input.entityName}' alternate view '${alt.Name}' (${qualifiedAlt}) does not depend on ${expectedLabel} '${expectedSchema}.${expectedObject}' (breaks D10).`
        );
    }

    if (alt.CachePolicy === 'Default') {
        const clockMatches = findClockExpressionsInViewDefinition(input.viewDefinition);
        if (clockMatches.length > 0) {
            warnings.push(
                `[AlternateBaseView] Entity '${input.entityName}' alternate view '${alt.Name}' (${qualifiedAlt}) references clock expression(s) (${clockMatches.join(', ')}) while CachePolicy = 'Default'. Set CachePolicy = 'Bypass' so time-sensitive predicates do not serve stale cached results.`
            );
        }
        const externalRelations = findExternalDependenciesForDefaultCache(input);
        if (externalRelations.length > 0) {
            warnings.push(
                `[AlternateBaseView] Entity '${input.entityName}' alternate view '${alt.Name}' (${qualifiedAlt}) depends on external relation(s) (${externalRelations.join(', ')}) while CachePolicy = 'Default'. Cache invalidation only tracks saves to '${input.entityName}'; consider setting CachePolicy = 'Bypass'.`
            );
        }
    }

    return warnings;
}


/**
 * This class is responsible for generating database level objects like views, stored procedures, permissions, etc. You can sub-class this class to create your own SQL generation logic or implement support for other
 * databases. The base class implements support for SQL Server. In future versions of MJ, we will break out an abstract base class that has the skeleton of the logic and then the SQL Server version will be a sub-class
 * of that abstract base class and other databases will be sub-classes of the abstract base class as well.
 */
export class SQLCodeGenBase {
    protected _sqlUtilityObject: SQLUtilityBase = MJGlobal.Instance.ClassFactory.CreateInstance<SQLUtilityBase>(SQLUtilityBase)!;
    public get SQLUtilityObject(): SQLUtilityBase {
        // Execute through this generator's provider: the failures it records while executing
        // files are read back from `_dbProvider` by the SQL pass, so the two must be one instance.
        this._sqlUtilityObject.DBProvider = this._dbProvider;
        return this._sqlUtilityObject;
    }

    /**
     * The database-specific code generation provider, resolved from
     * `MJGlobal.ClassFactory` against the configured `dbPlatform`. Each provider
     * (`SQLServerCodeGenProvider`, `PostgreSQLCodeGenProvider`, …) registers
     * itself with `@RegisterClass(CodeGenDatabaseProvider, '<platform>')` —
     * the canonical {@link DatabasePlatform} value as its key — so this
     * single line picks up the right one without dialect-specific branching.
     * Subclasses can override via `@RegisterClass(... priority)` to plug in
     * customized codegen behavior, same hook every other MJ class uses.
     */
    protected _dbProvider: CodeGenDatabaseProvider =
        MJGlobal.Instance.ClassFactory.CreateInstance<CodeGenDatabaseProvider>(
            CodeGenDatabaseProvider,
            configInfo.dbPlatform,
        )!;
    public get DBProvider(): CodeGenDatabaseProvider {
        return this._dbProvider;
    }
    public set DBProvider(value: CodeGenDatabaseProvider) {
        this._dbProvider = value;
    }

    /**
     * Array of entity names that qualify for forced regeneration based on the whereClause filter
     */
    protected entitiesQualifiedForForcedRegeneration: string[] = [];

    /**
     * Flag indicating whether to filter entities for forced regeneration based on entityWhereClause
     */
    protected filterEntitiesQualifiedForRegeneration: boolean = false;

    /**
     * Tracks cascade delete dependencies between entities.
     * Key: Entity ID whose update/delete SP is called by other entities' delete SPs
     * Value: Set of Entity IDs that have CascadeDeletes=true and call this entity's update/delete SP
     */
    protected cascadeDeleteDependencies: Map<string, Set<string>> = new Map();

    /**
     * Tracks entities that need their delete stored procedures regenerated due to cascade dependencies
     */
    protected entitiesNeedingDeleteSPRegeneration: Set<string> = new Set();
    
    /**
     * Ordered list of entity IDs for delete SP regeneration (dependency order)
     */
    protected orderedEntitiesForDeleteSPRegeneration: string[] = [];

    /**
     * `schema.routine` keys (lowercased) present in the database at the start of
     * this SQL-generation pass. Used to force-log CREATE PROC for routines that
     * were dropped out-of-band (BigSchemaDemo recreate, a failed prior batch)
     * while the entity itself is not in newEntityList/modifiedEntityList.
     */
    protected existingRoutines: Set<string> | null = null;

    /**
     * Map of `schema.routine` (lowercased) to its live `OBJECT_DEFINITION` text on SQL Server,
     * used by {@link isRoutineSaveReturnModeChanged} to detect when `Entity.Configuration.SaveReturnMode`
     * changed via `mj sync push` without a physical table/column change, and by
     * {@link isRoutineDefinitionDrifted} to detect any other difference from the generated body.
     */
    protected existingRoutineDefinitions: Map<string, string> | null = null;

    /**
     * Map of `schema.view` (lowercased) to its live `OBJECT_DEFINITION` text on SQL Server,
     * preloaded in one bulk query to eliminate per-entity round-trips in `checkBaseViewChangedInDB`.
     */
    protected existingBaseViewDefinitions: Map<string, string> | null = null;

    /**
     * Map of `schema.view` (lowercased) to its live column name Set (lowercased) on PostgreSQL,
     * preloaded in one bulk query to eliminate per-entity round-trips in `checkBaseViewColumnsChangedPG`.
     */
    protected existingBaseViewColumnsPG: Map<string, Set<string>> | null = null;

    /**
     * `schema.table.index` keys (lowercased) present in the database at the start of this
     * SQL-generation pass. Used by {@link hasMissingGeneratedIndexes} to force-log auto-generated
     * FK / soft-PK index DDL when metadata sync adds a new generated index on an otherwise
     * unmodified table whose `IDX_AUTO_MJ_*` index does not yet exist in the database.
     */
    protected existingIndexes: Set<string> | null = null;

    /**
     * `schema.table` (lowercased) mapped to the ordered key-column lists (lowercased, `null` for
     * expression key slots) of every unfiltered, enabled, non-hypothetical index present on that
     * table at the start of this SQL-generation pass. Mirrors the leading-column `IF NOT EXISTS`
     * guard emitted by SQL Server and PostgreSQL index DDL so indexes intentionally skipped by
     * prefix coverage are not falsely treated as missing on subsequent CodeGen runs.
     */
    protected existingIndexKeyColumns: Map<string, Array<Array<string | null>>> | null = null;

    private _bufferedWaveLogEntries: Map<string, Array<{ Sql: string; Description: string; SchemaName: string }>> | null = null;

    /**
     * `schema.routine` keys of CRUD routines whose live definition differed from the body generated
     * this run, so they were force-logged and re-executed. Reported once after generation.
     */
    protected driftedRoutines: Set<string> = new Set();

    /**
     * Names of LAYERED entities whose generated inner view was written to the migration log this
     * run. Their application-owned outer view must be refreshed in the same migration, even when the
     * entity is on neither the new nor the modified list (the inner view changed on its own).
     */
    protected layeredEntitiesWithLoggedInnerView: Set<string> = new Set();

    /**
     * Every failure recorded by the current {@link ManageSQLScriptsAndExecution} pass, each tied to
     * its entity where it has one. The CRUD self-heal in `runCodeGen` reads this to clear the
     * SQL-pass failure only when it repaired every entry.
     */
    protected sqlPassFailures: SQLPassFailure[] = [];

    /** The failures recorded by the last {@link ManageSQLScriptsAndExecution} pass. */
    public get SQLPassFailures(): ReadonlyArray<SQLPassFailure> {
        return this.sqlPassFailures;
    }

    /** Records a failure of a step that has no single entity, such as a custom SQL script. */
    protected RecordSQLPassStepFailure(step: string, message: string): void {
        this.sqlPassFailures.push({ Step: step, EntityName: null, Message: message });
    }

    /**
     * Names of LAYERED entities whose outer-view refresh was written right after their inner view
     * ({@link logLayeredOuterViewRefresh}). STEP 2(f) does not log their refresh a second time.
     */
    protected layeredEntitiesWithInlineRefresh: Set<string> = new Set();

    /** The declared columns of the current SQL pass, or null when nothing is declared or recorded. */
    protected declaredColumns: DeclaredColumnRun | null = null;

    /** Entities whose base view failed in this pass, and so still has its previous columns. */
    protected viewFailedEntityNames: Set<string> = new Set();

    /** The computed columns that are leaving or entering their tables in this pass. */
    protected computedMoves: ComputedMoves = new ComputedMoves();

    /** Keys of the declared fields this run creates. See `EntityFieldPlan.Created`. */
    protected createdDeclaredFields: ReadonlySet<string> = new Set();

    /**
     * Entities in scope whose views this pass does not write, because they are not in the API. Their
     * removed columns must still be finished.
     */
    protected entitiesWithoutViews: EntityInfo[] = [];

    /** True when entity SQL failed and nothing says for which entity, so no view is known to be written. */
    protected viewOutcomeUnknown = false;

    /** True when a custom or layered view could not be refreshed, so it can still have its previous columns. */
    protected customViewRefreshFailed = false;

    /** The select expression of each self-referencing name join that calculates a declared name. */
    protected selfLinkSelects: Map<EntityFieldInfo, string> = new Map();

    /**
     * Records each failed batch the provider collected while executing SQL files (see
     * `CodeGenDatabaseProvider.SQLObjectFailures`), tied to the entity whose base view or CRUD
     * routine the batch names, or to no entity when it names none of them. Returns how many it
     * recorded; 0 means the provider gave no object-level detail.
     */
    protected RecordSQLObjectFailures(step: string, entities: EntityInfo[]): number {
        const failures = this._dbProvider.SQLObjectFailures;
        if (failures.length === 0) return 0;
        const ownerByObject = new Map<string, string>();
        for (const e of entities) {
            const names = [
                e.BaseView,
                e.GeneratedViewName,
                this._dbProvider.getCRUDRoutineName(e, CRUDType.Create),
                this._dbProvider.getCRUDRoutineName(e, CRUDType.Update),
                this._dbProvider.getCRUDRoutineName(e, CRUDType.Delete),
            ];
            for (const name of names) {
                if (name) ownerByObject.set(`${e.SchemaName}.${name}`.toLowerCase(), e.Name);
            }
            for (const view of e.AlternateBaseViews) {
                ownerByObject.set(`${view.SchemaName ?? e.SchemaName}.${view.ViewName}`.toLowerCase(), e.Name);
            }
        }
        for (const f of failures) {
            const key = SQLObjectKeyFromDescription(f.Object);
            this.sqlPassFailures.push({
                Step: step,
                EntityName: key ? ownerByObject.get(key) ?? null : null,
                Message: `${f.Object}: ${f.Message.substring(0, 400)}`,
            });
        }
        return failures.length;
    }

    /**
     * Executes the entity SQL files (STEP 2(e)) and, when a batch fails, records the failures for
     * the SQL pass: one per failed object when the provider collected them, tied to its entity, or
     * one step-level entry when the provider gave no detail. Object failures left on the provider
     * by earlier steps (a failed before-sql script) are cleared first, so they are not reported
     * here or tied to an entity. When a file failed as a whole, or a failed batch that could have
     * written a view names no entity, any view can be the one that failed.
     */
    protected async ExecuteEntitySQLFiles(files: string[], entities: EntityInfo[]): Promise<boolean> {
        const step = 'Executing entity SQL files';
        const utility = this.SQLUtilityObject;
        this._dbProvider.ClearSQLObjectFailures();
        const success = await utility.executeSQLFiles(files, configInfo?.verboseOutput ?? false);
        if (success) return true;
        const before = this.sqlPassFailures.length;
        const detailed = new Set(this._dbProvider.SQLObjectFailures.map(f => f.File));
        const wholesale = utility.FailedSQLFiles.filter(file => !detailed.has(file));
        if (this.RecordSQLObjectFailures(step, entities) === 0) {
            this.RecordSQLPassStepFailure(step, 'One or more entity SQL files had failed batches');
        }
        else if (wholesale.length > 0) {
            this.RecordSQLPassStepFailure(step, `${wholesale.length} entity SQL file(s) failed as a whole: ${wholesale.map(f => path.basename(f)).join(', ')}`);
        }
        this.viewOutcomeUnknown ||= this.sqlPassFailures.slice(before).some(f => f.EntityName === null && !NeverWritesView(f.Message));
        return false;
    }

    public async ManageSQLScriptsAndExecution(pool: CodeGenConnection, entities: EntityInfo[], directory: string, currentUser: UserInfo): Promise<boolean> {
        try {
            this.existingRoutines = null;
            this.existingRoutineDefinitions = null;
            this.existingIndexes = null;
            this.existingIndexKeyColumns = null;
            this.driftedRoutines = new Set();
            this.layeredEntitiesWithLoggedInnerView = new Set();
            this.sqlPassFailures = [];
            this.viewFailedEntityNames = new Set();
            this.viewOutcomeUnknown = false;
            this.customViewRefreshFailed = false;
            this.layeredEntitiesWithInlineRefresh = new Set();
            // Build list of entities qualified for forced regeneration if entityWhereClause is provided
            if (configInfo.forceRegeneration?.enabled && configInfo.forceRegeneration?.entityWhereClause) {
                this.filterEntitiesQualifiedForRegeneration = true; // Enable filtering
                try {
                    const whereClause = configInfo.forceRegeneration.entityWhereClause;
                    const qs = this._dbProvider.Dialect.QuoteSchema.bind(this._dbProvider.Dialect);
                    const qi = this._dbProvider.Dialect.QuoteIdentifier.bind(this._dbProvider.Dialect);
                    const quotedWhereClause = this._dbProvider.quoteSQLForExecution(whereClause);
                    const query = `
                        SELECT ${qi('Name')}
                        FROM ${qs(mjCoreSchema, 'Entity')}
                        WHERE ${quotedWhereClause}
                    `;
                    const result = await pool.query(query);
                    this.entitiesQualifiedForForcedRegeneration = result.recordset.map((r: Record<string, unknown>) => r.Name as string);
                    
                    logStatus(`Force regeneration filter enabled: ${this.entitiesQualifiedForForcedRegeneration.length} entities qualified based on entityWhereClause: ${whereClause}`);
                } catch (error) {
                    logError(`CRITICAL ERROR: Failed to execute forceRegeneration.entityWhereClause query: ${error}`);
                    logError(`WHERE clause: ${configInfo.forceRegeneration.entityWhereClause}`);
                    logError(`Stopping execution due to invalid entityWhereClause configuration`);
                    throw new Error(`Invalid forceRegeneration.entityWhereClause: ${error}`);
                }
            }

            // STEP 1 - execute any custom SQL scripts for object creation that need to happen first - for example, if
            //          we have custom base views, need to have them defined before we do
            //          the rest as the generated stuff might use custom base views in compiled
            //          objects like spCreate for a given entity might reference the vw for that entity
            StartSpinner('Running custom SQL scripts...');
            const startTime: Date = new Date();
            // A failed before-sql script fails the step but does not stop the run: the remaining steps
            // still run so the final result lists every failure, not just the first.
            const beforeScriptsSucceeded = await this.RunCustomSQLScripts(pool, 'before-sql');
            if (!beforeScriptsSucceeded) {
                FailSpinner('Failed to run custom SQL scripts');
                this.RecordSQLPassStepFailure('before-sql scripts', 'One or more before-sql scripts failed');
            }
            else {
                SucceedSpinner(`Custom SQL scripts completed (${(new Date().getTime() - startTime.getTime())/1000}s)`);
            }

            // ALWAYS use the first filter where we only include entities that have IncludeInAPI = 1
            // Entities are already sorted by name in PostProcessEntityMetadata (see providerBase.ts)
            const baselineEntities = entities.filter(e => e.IncludeInAPI);

            // OPTIMIZATION: Use a Set for O(1) lookups instead of O(n) array finds to improve performance
            const includedEntities = EntitiesNotInExcludedSchemas(baselineEntities, configInfo.excludeSchemas);

            await this.loadExistingRoutines(pool, entities);
            await this.loadExistingBaseViews(pool, includedEntities);
            await this.loadExistingIndexes(pool, includedEntities);

            // Declared columns are all validated before any view is written.
            const outsideAPI = EntitiesNotInExcludedSchemas(entities.filter(e => !e.IncludeInAPI), configInfo.excludeSchemas);
            if (!await this.PrepareDeclaredColumns(pool, includedEntities, outsideAPI)) {
                return false;
            }

            // Initialize temp batch files for each schema
            // These will be populated as SQL is generated and will be used for actual execution
            const sortedSchemas = Array.from(new Set(baselineEntities.map(e => e.SchemaName))).sort();
            const viewDependencies = this.declaredColumns?.Dependencies() ?? [];
            const schemas = viewDependencies.length > 0 ? OrderSchemas(sortedSchemas, includedEntities, viewDependencies) : sortedSchemas;
            TempBatchFile.initialize(directory, schemas);

            // STEP 1.5 - Check for cascade delete dependencies that require regeneration
            StartSpinner('Analyzing cascade delete dependencies...');
            await this.markEntitiesForCascadeDeleteRegeneration(pool, includedEntities);
            SucceedSpinner('Cascade delete dependency analysis completed');

            // STEP 2(a) - clean out all *.generated.sql and *.permissions.generated.sql files from the directory.
            // Only in-scope schemas' directories (#3384): STEP 2(b) rewrites those, and an out-of-scope
            // schema's files are another run's to regenerate, so deleting them would leave them missing.
            StartSpinner('Cleaning generated files...');
            this.DeleteGeneratedEntityFiles(directory, includedEntities);
            SucceedSpinner('Cleaned generated files');

            // STEP 2(a.5) - field-level security / permission-reconciliation run context.
            // One async pass over the live catalog (permission state + service-login role
            // memberships) so the synchronous permission emitters can (1) REVOKE-and-reassert
            // within the managed scope — which is what makes GRANT/DENY *removal* reach the
            // database at all — and (2) emit field-security column DENYs safely. SQL Server
            // only: PostgreSQL has no DENY primitive, so per decision D2 it emits nothing.
            await this.prepareFieldSecurityRunContext(pool);

            // STEP 2(b) - generate all the SQL files and execute them
            StartSpinner(`Generating SQL for ${includedEntities.length} entities...`);
            const step2StartTime: Date = new Date();

            // When the provider offers a phased executor (PG today), run per-entity
            // execution DURING file generation. This gives us view → CRUD fns →
            // grants phasing with 42P16 recovery, and lets us skip the bulk
            // file-execution pass at step 2(e) — re-running the same SQL there
            // could re-trigger 42P16 without the phased recovery wrapper.
            const useProviderPhasedExecution = !!this._dbProvider.executeEntityPhased;
            const perEntitySkipExecution = !useProviderPhasedExecution;

            // First, separate entities that need cascade delete regeneration from others
            // Views that join or read a declared column are written last, in dependency order.
            const viewOrdered = EntitiesNeedingViewOrder(includedEntities, viewDependencies);
            const viewOrderedIDs = new Set(viewOrdered.map(e => e.ID));
            const entitiesWithoutCascadeRegeneration = includedEntities.filter(e => !this.entitiesNeedingDeleteSPRegeneration.has(e.ID) && !viewOrderedIDs.has(e.ID));
            const includedByID = IndexByUUID(includedEntities);
            const entitiesForCascadeRegeneration = this.orderedEntitiesForDeleteSPRegeneration
                .map(id => includedByID.Get(id))
                .filter((e): e is EntityInfo => e !== undefined && !viewOrderedIDs.has(e.ID));

            // Track per-batch success without short-circuiting. Historically,
            // any single batch failure here returned `false` immediately, which
            // skipped the cascade-regen batch and left those entities with no
            // SQL emitted at all. The post-run CRUD validator (in runCodeGen.ts)
            // is the authoritative ship-gate now, so we want every in-scope
            // batch to attempt its work and surface the complete picture of
            // what's missing — partial generation is strictly more useful than
            // nothing.
            let entityGenSuccess = true;

            // Build a UNION will-regenerate set across every batch we're about
            // to launch (main + cascade-regen). The PG view fallback's
            // restoreDependents path uses this to skip restoring captured
            // dependents that codegen will recreate later in the run.
            // Without the union, batch 1's fallback only sees batch 1's
            // entities — so a dependent like vwAIAgentRuns (which lives in
            // batch 2 cascade-regen) is "missing from willRegenerate", the
            // fallback tries to restore its stale captured definition, and
            // that definition references views (vwTestRuns, vwRecordChanges)
            // that no longer exist post-CASCADE → restore-view fails.
            // Empty BaseView fields are filtered so virtual/no-view entities
            // don't add `__mj.` (a malformed key) to the set.
            const allBatchEntities: EntityInfo[] = [
                ...entitiesWithoutCascadeRegeneration,
                ...entitiesForCascadeRegeneration,
                ...viewOrdered,
            ];
            const globalWillRegenerate = new Set(
                allBatchEntities
                    .filter(e => !!e.BaseView)
                    .map(e => `${e.SchemaName}.${e.BaseView}`)
            );

            // PostgreSQL executes entities in conflict-free waves via PartitionEntitiesIntoConflictFreeWaves,
            // bounded by MAX_PG_PHASED_WAVE_CONCURRENCY. Within each wave, entities run concurrently
            // across pooled clients, while RunExclusiveDropCascade serializes any 42P16 DROP VIEW ... CASCADE
            // fallback transactions to prevent catalog deadlocks on pg_depend.
            // When useProviderPhasedExecution is false, perEntityBatchSize is 1.
            // Note that cascadeGenResult below remains batchSize: 1.
            const configuredBatch = configInfo.fileEmit?.sqlEntityBatchSize ?? 8;
            const perEntityBatchSize = configInfo.dbPlatform === 'postgresql' ? 1 : configuredBatch;

            let entityWaves: EntityInfo[][] | undefined;
            if (useProviderPhasedExecution && configuredBatch > 1) {
                const maxWaveSize = Math.min(configuredBatch, MAX_PG_PHASED_WAVE_CONCURRENCY);
                entityWaves = PartitionEntitiesIntoConflictFreeWaves(entitiesWithoutCascadeRegeneration, maxWaveSize);
            }

            // Generate SQL for entities that don't need cascade delete regeneration
            const genResult = await this.GenerateAndExecuteEntitySQLToSeparateFiles({
                pool,
                entities: entitiesWithoutCascadeRegeneration,
                directory,
                onlyPermissions: false,
                // PG uses phased per-entity execution (with 42P16 fallback);
                // other dialects defer to the bulk step 2(e) below.
                skipExecution: perEntitySkipExecution,
                writeFiles: true,
                batchSize: perEntityBatchSize,
                waves: entityWaves,
                enableSQLLoggingForNewOrModifiedEntities: true,
                willRegenerate: globalWillRegenerate
            }); // enable sql logging for NEW entities....
            if (!genResult.Success) {
                logError('Main entity SQL generation batch had failures — continuing with cascade-regen; validator will report any missing routines.');
                entityGenSuccess = false;
            }

            // Generate SQL for cascade delete regenerations in dependency order (sequentially)
            if (entitiesForCascadeRegeneration.length > 0) {
                UpdateSpinner(`Regenerating ${entitiesForCascadeRegeneration.length} delete SPs in dependency order...`);
                const cascadeGenResult = await this.GenerateAndExecuteEntitySQLToSeparateFiles({
                    pool,
                    entities: entitiesForCascadeRegeneration,
                    directory,
                    onlyPermissions: false,
                    skipExecution: perEntitySkipExecution,
                    writeFiles: true,
                    batchSize: 1, // Process sequentially to maintain dependency order
                    enableSQLLoggingForNewOrModifiedEntities: true,
                    willRegenerate: globalWillRegenerate
                });
                if (!cascadeGenResult.Success) {
                    logError('Cascade-regen batch had failures — continuing; validator will report any missing routines.');
                    entityGenSuccess = false;
                }
                genResult.Files.push(...cascadeGenResult.Files);
            }

            if (viewOrdered.length > 0) {
                const orderedResult = await this.GenerateAndExecuteEntitySQLToSeparateFiles({
                    pool,
                    entities: viewOrdered,
                    directory,
                    onlyPermissions: false,
                    skipExecution: perEntitySkipExecution,
                    writeFiles: true,
                    batchSize: 1,
                    enableSQLLoggingForNewOrModifiedEntities: true,
                    willRegenerate: globalWillRegenerate
                });
                entityGenSuccess = orderedResult.Success && entityGenSuccess;
                genResult.Files.push(...orderedResult.Files);
            }

            // STEP 2(c) used to generate+apply GRANT files for excludeSchemas entities
            // ("we don't want to generate SQL, we do want to generate the permissions").
            // That is wrong once excludeSchemas means "not this CodeGen run":
            //
            //   - Open Apps exclude sibling schemas (__mj_BizAppsCommon, …) and __mj.
            //     GRANT SELECT ON [__mj_BizAppsCommon].[vwContactMethods] then runs from
            //     the orders (or other) repo, pollutes SQL Scripts/generated/<sibling>/,
            //     and fails the whole run (exit 1) when that object is missing or lives
            //     in a schema the executing login does not resolve.
            //   - Core (__mj) permissions already ship in MJ migrations. Refreshing them
            //     from an app CodeGen is not this app's job.
            //
            // Permissions are applied in STEP 4 for includedEntities only.
            if (entityGenSuccess) {
                SucceedSpinner(`Entity generation completed (${(new Date().getTime() - step2StartTime.getTime())/1000}s)`);
            } else {
                FailSpinner(`Entity generation completed with batch failures (${(new Date().getTime() - step2StartTime.getTime())/1000}s) — see post-run CRUD validator for the authoritative gap report`);
            }

            // STEP 2(d) now that we've generated the SQL, let's create a combined file in each schema sub-directory for convenience for a DBA
            StartSpinner('Creating combined SQL files...');
            const allEntityFiles = this.CreateCombinedEntitySQLFiles(directory, includedEntities);
            SucceedSpinner(`Created combined SQL files for ${allEntityFiles.length} file(s)`);

            // STEP 2(e) ---- FINALLY, we execute SQL in proper dependency order
            // Use temp batch files (which maintain CodeGen log order) if available, otherwise fall back to combined files
            StartSpinner('Executing entity SQL files...');
            const step2eStartTime: Date = new Date();

            let executionSuccess = false;
            if (useProviderPhasedExecution) {
                // Per-entity phased execution already ran during step 2(b).
                // Skip the bulk file re-execution — replaying the same SQL here
                // would re-trigger 42P16 without the phased recovery wrapper and
                // undo the work the phased executor just did.
                TempBatchFile.cleanup();
                executionSuccess = true;
                LogIf(configInfo?.verboseOutput ?? false, 'Skipping bulk SQL file execution — per-entity phased execution already ran');
            } else if (TempBatchFile.hasContent()) {
                // Execute temp batch files in dependency order (matches CodeGen run log)
                const tempFiles = TempBatchFile.getTempFilePaths();
                LogIf(configInfo?.verboseOutput ?? false, `Executing ${tempFiles.length} temp batch file(s) in dependency order`);
                executionSuccess = await this.ExecuteEntitySQLFiles(tempFiles, includedEntities);

                // Clean up temp files after execution
                TempBatchFile.cleanup();
            } else {
                // Fall back to combined files (for backward compatibility or if temp files weren't created)
                LogIf(configInfo?.verboseOutput ?? false, `Executing ${allEntityFiles.length} combined file(s)`);
                executionSuccess = await this.ExecuteEntitySQLFiles(allEntityFiles, includedEntities);
            }

            // Initialize from entityGenSuccess so any per-batch failures from
            // STEP 2(b)/(c) carry forward instead of being lost. Bug 2 fix.
            let overallSuccess = entityGenSuccess && beforeScriptsSucceeded;
            if (!executionSuccess) {
                FailSpinner('Failed to execute entity SQL files');
                TempBatchFile.cleanup(); // Cleanup on error
                overallSuccess = false;
                // Continue to manage entity fields metadata even after SQL execution failure.
                // This prevents virtual fields from being incorrectly dropped when sqlcmd fails
                // (e.g., SSL certificate errors) but the mssql connection still works.
            }
            else {
                const step2eEndTime: Date = new Date();
                SucceedSpinner(`SQL execution completed (${(step2eEndTime.getTime() - step2eStartTime.getTime())/1000}s)`);
            }
            this.reportDriftedRoutines();

            // STEP 2(f) - refresh every application-owned base view NOW, before STEP 3's field sync.
            // SQL Server freezes a non-schemabound view's column list at CREATE time, so recreating a
            // layered entity's inner view in STEP 2(e) does not update the outer view's sys.columns.
            // STEP 3 decides which EntityField rows are orphaned from that outer view, so a stale
            // outer view made it delete the rows for columns added this run (#4336). The same refresh
            // is written to the migration log here, ahead of any field-sync SQL, so a replay of the
            // migration runs in the same order. STEP 4.5 still emits its refresh as a safety net.
            // A layered entity whose inner view was logged already had its refresh executed in the
            // STEP 2(e) batch, between the inner view and its CRUD routines (#4927); this pass
            // re-runs it live and does not log it a second time.
            StartSpinner('Refreshing custom base views...');
            if (! await this.RefreshCustomBaseViewsLive(pool, includedEntities)) {
                FailSpinner('Failed to refresh one or more custom base views');
                this.customViewRefreshFailed = true;
                this.RecordSQLPassStepFailure('Refreshing custom base views', 'One or more custom base views failed to refresh');
                overallSuccess = false;
            }
            else {
                SucceedSpinner('Custom base views refreshed');
            }

            // Invalidate preloaded base view caches so late-phase regeneration reads fresh DB state
            this.existingBaseViewDefinitions = null;
            this.existingBaseViewColumnsPG = null;

            // STEP 2(g) - no view takes the moving columns from their tables now, so computed ones leave
            // or enter them, and the records that protect removed columns go. All must be done before
            // STEP 3, whose prune keeps the field of every column that still has a record.
            if (!await this.FinishColumnMoves(pool, directory, includedEntities)) {
                overallSuccess = false;
            }

            const manageMD = MJGlobal.Instance.ClassFactory.CreateInstance<ManageMetadataBase>(ManageMetadataBase)!;
            // STEP 3 - re-run the process to manage entity fields since the Step 1 and 2 above might have resulted in differences in base view columns compared to what we had at first
            // we CAN skip the entity field values part because that wouldn't change from the first time we ran it
            // Run advanced generation here in case new virtual fields added, so we do NOT run advanced geneartion in the main manageMetadata() call
            //
            // Pass 1 (in manage-metadata.ts) already discovered all changes and populated _newEntityList ∪ _modifiedEntityList.
            // Pass 2 (this call) only re-runs to pick up new virtual fields from regenerated views and to apply advanced
            // generation. Scoping to changed entities collapses the SP scans to seeks; an empty list means no schema-sync
            // work to do. The filter does NOT scope the orphan prune: Step 2 regenerated every included entity's base
            // view, so a view can LOSE columns on an entity that is on neither list, and by definition that entity is
            // outside the filter (#4050). manageEntityFields runs the prune unscoped, before its empty-filter fast exit,
            // and folds the entities it pruned into this pass's scope.
            // forceRegeneration override skips the scoping so all entities get reprocessed (used when prompts change, etc.).
            //
            // The two lists only ever contain entities something changed on during THIS run, so an
            // entity whose virtual-field row was missed once drops out of scope forever and its
            // record forms stay broken until someone runs forceRegeneration over the whole database.
            // The drift probe closes that: it asks the catalog which entities have a view-only
            // column with no EntityField and unions those in, so recovery is a normal run.
            // Layered entities whose inner view was rebuilt this run are added as well: STEP 2(f) just
            // refreshed their outer view, which can now expose columns that need EntityField rows.
            const driftProbe = configInfo.forceRegeneration?.enabled
                ? { entities: [], probeFailed: false }
                : await manageMD.FindPass2DriftEntities(pool, configInfo.excludeSchemas);
            // When the drift probe fails (e.g. unavailable catalog access), fall back to an unscoped
            // Pass 2 (`undefined`) rather than pretending zero entities drifted.
            const pass2EntityFilter: string[] | undefined =
                configInfo.forceRegeneration?.enabled || driftProbe.probeFailed
                    ? undefined
                    : [...new Set([
                        ...ManageMetadataBase.newEntityList,
                        ...ManageMetadataBase.modifiedEntityList,
                        ...driftProbe.entities,
                        ...this.layeredEntitiesWithLoggedInnerView,
                        ...(this.declaredColumns ? EntitiesWithFieldPlans(this.declaredColumns, includedEntities).map(e => e.Name) : []),
                    ])];
            StartSpinner('Managing entity fields metadata...');
            // An entity whose view failed, or may have, keeps its old view, so none of its field rows are pruned.
            ManageMetadataBase.FieldPruneExcludedEntityNames = this.EntitiesKeptFromFieldPrune(includedEntities);
            if (! await manageMD.manageEntityFields(pool, configInfo.excludeSchemas, true, true, currentUser, false, false, pass2EntityFilter)) {
                FailSpinner('Failed to manage entity fields');
                this.RecordSQLPassStepFailure('Managing entity fields', 'Entity field sync after SQL generation failed');
                overallSuccess = false;
            }
            else {
                SucceedSpinner('Entity fields metadata updated');
            }
            // no logStatus/timer for this because manageEntityFields() has its own internal logging for this including the total, so it is redundant to log it here

            // STEP 3.1 - stale One To Many relationships (#2071). Runs after Pass 2's unscoped field prune,
            // so the fields of dropped FK columns are gone. Report-only unless cleanupStaleRelationships is set.
            if (!await this.CleanupStaleRelationships(pool, manageMD)) {
                this.RecordSQLPassStepFailure('Cleaning up stale relationships', 'Stale One To Many relationship cleanup failed');
                overallSuccess = false;
            }

            // STEP 3.5 - Late-phase view regeneration
            // Some late-phase changes (e.g., SupportsGeoCoding toggled during advanced generation)
            // affect view structure but happen AFTER views were already generated in Step 2.
            // Regenerate ONLY those entities' views, then re-sync their fields to pick up new virtual columns.
            const regenList = ManageMetadataBase.EntitiesRequiringViewRegen;
            if (regenList.length > 0) {
                const uniqueEntityNames = [...new Set(regenList.map(e => e.EntityName))];
                StartSpinner(`Regenerating ${uniqueEntityNames.length} entities with late-phase view changes...`);

                // Refresh metadata to pick up DB changes from Step 3 (e.g., SupportsGeoCoding = 1)
                const regenMd = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
                await regenMd.Refresh();

                // Resolve entity names to EntityInfo objects from the refreshed metadata
                const entitiesToRegen = uniqueEntityNames
                    .map(name => { try { return regenMd.EntityByName(name); } catch { return null; } })
                    .filter((e): e is EntityInfo => e !== null);

                if (entitiesToRegen.length > 0) {
                    // Regenerate views + SPs for affected entities only
                    const regenResult = await this.GenerateAndExecuteEntitySQLToSeparateFiles({
                        pool,
                        entities: entitiesToRegen,
                        directory,
                        onlyPermissions: false,
                        skipExecution: false,
                        writeFiles: true,
                        batchSize: 1,
                        enableSQLLoggingForNewOrModifiedEntities: true
                    });

                    if (regenResult.Success) {
                        // Re-sync entity fields to pick up new virtual columns (e.g., __mj_Latitude, __mj_Longitude)
                        // No LLM needed — just detect new/changed fields from the regenerated views.
                        // Scope to the late-regen entities only — they're the only ones whose views just changed.
                        const lateRegenFilter = entitiesToRegen.map(e => e.Name);
                        await manageMD.manageEntityFields(pool, configInfo.excludeSchemas, true, true, currentUser, true, false, lateRegenFilter);

                        // Apply reason-specific fixups
                        await this.applyLatePhaseFixups(pool, regenList, entitiesToRegen);

                        SucceedSpinner(`Regenerated ${entitiesToRegen.length} late-phase entities`);
                    } else {
                        FailSpinner('Late-phase view regeneration failed');
                        overallSuccess = false;
                    }
                } else {
                    SucceedSpinner('No valid entities to regenerate');
                }
            }

            // STEP 3.6 - finish the fields of declared columns and of the names that copy them.
            if (!await this.SyncDeclaredFields(pool, includedEntities)) {
                overallSuccess = false;
            }

            // STEP 4- Apply permissions for THIS run's schemas only. Excluded-schema
            // GRANT files are not generated (see STEP 2(c) note) and must not be
            // executed: a missing sibling object would fail CodeGen with
            // "Cannot find the object 'vw…'" even though this app's work succeeded.
            StartSpinner('Applying permissions...');
            const step4StartTime: Date = new Date();
            if (! await this.ApplyPermissions(pool, directory, includedEntities)) {
                FailSpinner('Failed to apply permissions');
                this.RecordSQLPassStepFailure('Applying permissions', 'One or more permissions files failed');
                overallSuccess = false;
            }
            else {
                SucceedSpinner(`Permissions applied (${(new Date().getTime() - step4StartTime.getTime())/1000}s)`);
            }

            // STEP 4.5 - Emit sp_refreshview for modified custom base view entities into the
            // migration log file so other environments pick up schema changes automatically.
            this.emitCustomBaseViewRefreshes();
            await this.validateAlternateBaseViewsForEntities(pool, includedEntities);

            // STEP 5 - execute any custom SQL scripts that should run afterwards
            StartSpinner('Running post-generation SQL scripts...');
            const step5StartTime: Date = new Date();
            if (! await this.RunCustomSQLScripts(pool, 'after-sql')) {
                FailSpinner('Failed to run post-generation SQL scripts');
                this.RecordSQLPassStepFailure('after-sql scripts', 'One or more after-sql scripts failed');
                overallSuccess = false;
            }
            else {
                SucceedSpinner(`Post-generation scripts completed (${(new Date().getTime() - step5StartTime.getTime())/1000}s)`);
            }

            if (overallSuccess) {
                SucceedSpinner(`SQL CodeGen completed successfully (${((new Date().getTime() - startTime.getTime())/1000)}s total)`);
            }

            // now - we need to tell our metadata object to refresh itself
            const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
            await md.Refresh();

            // A failure that set overallSuccess without recording itself still needs an entry, or
            // the self-heal would find nothing left unrepaired and clear the pass's failure.
            if (!overallSuccess && this.sqlPassFailures.length === 0) {
                this.RecordSQLPassStepFailure('SQL pass', 'SQL generation/execution reported a failure');
            }

            // Advisory only: an out-of-scope IS-A child's view is another app's to regenerate.
            await this.WarnOnOutOfScopeISAChildDrift(pool, md.Entities, configInfo.excludeSchemas ?? []);

            // Validate IS-A hierarchy rules (one delete type per family warning, delete-permission
            // superset check, and SubtypeSelector.RequireResolvedSubtype metadata validation).
            const isaIssues = ValidateISAHierarchyRules(md.Entities);
            LogISAValidationIssues(isaIssues);
            for (const issue of isaIssues) {
                if (issue.Severity === 'error') {
                    this.RecordSQLPassStepFailure(`ISA validation (${issue.EntityName})`, issue.Message);
                    overallSuccess = false;
                }
            }

            return overallSuccess;
        }
        catch (err) {
            logError(err as string);
            this.RecordSQLPassStepFailure('SQL pass', `SQL generation/execution threw: ${err instanceof Error ? err.message : String(err)}`);
            // Clean up temp batch files on error
            TempBatchFile.cleanup();
            return false;
        }
    }

    /** @deprecated Use {@link ManageSQLScriptsAndExecution}. */
    public async manageSQLScriptsAndExecution(pool: CodeGenConnection, entities: EntityInfo[], directory: string, currentUser: UserInfo): Promise<boolean> {
      return this.ManageSQLScriptsAndExecution(pool, entities, directory, currentUser);
    }

    /**
     * Apply reason-specific fixups after late-phase view regeneration.
     * Each regen reason may require additional SQL to be executed and logged
     * to the migration output file.
     */
    protected async applyLatePhaseFixups(
        pool: CodeGenConnection,
        regenList: ViewRegenEntry[],
        regenEntities: EntityInfo[]
    ): Promise<void> {
        // Geocoding fixup: set ExtendedType on virtual __mj_Latitude / __mj_Longitude fields
        const geoEntities = regenEntities.filter(e =>
            regenList.some(r => r.EntityName === e.Name && r.Reason === 'Geocoding')
        );
        if (geoEntities.length > 0) {
            const qi = this._dbProvider.Dialect.QuoteIdentifier.bind(this._dbProvider.Dialect);
            const qs = this._dbProvider.Dialect.QuoteSchema.bind(this._dbProvider.Dialect);
            const entityIds = geoEntities.map(e => `'${e.ID}'`).join(',');

            const latSQL = `UPDATE ${qs(mjCoreSchema, 'EntityField')} SET ${qi('ExtendedType')} = 'GeoLatitude' WHERE ${qi('Name')} = '__mj_Latitude' AND ${qi('ExtendedType')} IS NULL AND ${qi('EntityID')} IN (${entityIds})`;
            const lngSQL = `UPDATE ${qs(mjCoreSchema, 'EntityField')} SET ${qi('ExtendedType')} = 'GeoLongitude' WHERE ${qi('Name')} = '__mj_Longitude' AND ${qi('ExtendedType')} IS NULL AND ${qi('EntityID')} IN (${entityIds})`;

            // Execute and log to migration output
            SQLLogging.appendToSQLLogFile(latSQL, 'Set ExtendedType=GeoLatitude on virtual geo fields');
            await pool.query(latSQL);
            SQLLogging.appendToSQLLogFile(lngSQL, 'Set ExtendedType=GeoLongitude on virtual geo fields');
            await pool.query(lngSQL);
        }
    }

    public async RunCustomSQLScripts(pool: CodeGenConnection, when: string): Promise<boolean> {
        try {
            const scripts = CustomSqlScripts(when);
            let bSuccess: boolean = true;

            if (scripts) {
                for (let i = 0; i < scripts.length; ++i) {
                    const s = scripts[i];
                    if (! await this.SQLUtilityObject.executeSQLFile(s.scriptFile)) {
                        logError(`Error executing custom '${when}' SQL script ${s.scriptFile}`);
                        bSuccess = false; // keep going if we have more scripts, but make sure we return false
                    }
                }
            }

            return bSuccess;
        }
        catch (e) {
            logError(e as string);
            return false;
        }
    }

    /** @deprecated Use {@link RunCustomSQLScripts}. */
    public async runCustomSQLScripts(pool: CodeGenConnection, when: string): Promise<boolean> {
      return this.RunCustomSQLScripts(pool, when);
    }


    /**
     * Builds the once-per-run {@link FieldSecurityRunContext} and hands it to the dialect
     * provider (whose permission emitters are synchronous string builders and cannot query).
     * Three inputs, all read here:
     *
     *  1. **Managed roles** — `MJ: Roles` metadata rows with a non-blank `SQLName`, EXCLUDING
     *     the standard UI/Developer/Integration roles: by decision D1a, field-security DENYs
     *     target custom (DBA-created) roles only, so standard roles never enter
     *     `RoleSQLNameByID` and Deny rows against them stay app-tier-enforced.
     *  2. **Service-protected roles** — roles any protected principal is a member of
     *     (`sys.database_role_members`). Protected principals default to the known service
     *     logins (`MJ_Connect`, `MJ_Connect_Dev`) plus the configured CodeGen login; a DENY
     *     to such a role would strip the column from the service login itself.
     *  3. **Catalog permission state** — every `sys.database_permissions` entry (object- and
     *     column-level) granted to a managed role, keyed by `<schema>.<object>`. This powers
     *     the wipe-and-reassert reconciliation (decision D7) that finally makes permission
     *     REMOVAL propagate: the historical model was assert-only, so a deleted
     *     `EntityPermission` / Deny row left its GRANT/DENY in the database until the view
     *     happened to be regenerated.
     *
     * SQL Server only (PostgreSQL emits no DB-tier field security, decision D2). Any failure
     * degrades to a null context — emitters fall back to the historical grants-only output —
     * with a prominent warning, never a failed run.
     */
    protected async prepareFieldSecurityRunContext(pool: CodeGenConnection): Promise<void> {
        if (this._dbProvider.PlatformKey !== 'sqlserver') {
            this._dbProvider.SetFieldSecurityRunContext(null);
            return;
        }
        try {
            const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
            const standardRoleNames = new Set(['ui', 'developer', 'integration']);
            const managedRoles = md.Roles.filter(r =>
                (r.SQLName ?? '').trim().length > 0 && !standardRoleNames.has((r.Name ?? '').trim().toLowerCase())
            );
            const roleSQLNameByID = new Map<string, string>();
            for (const role of managedRoles) {
                roleSQLNameByID.set((role.ID ?? '').trim().toLowerCase(), role.SQLName.trim());
            }
            // The reconciliation scope includes the STANDARD roles' grants too (their view
            // GRANTs / proc EXECUTEs are CodeGen-owned and must self-heal like any other),
            // so the catalog query spans every non-blank-SQLName role — only the DENY
            // emission path is restricted to the custom-role map above.
            const allManagedSQLNames = md.Roles
                .map(r => (r.SQLName ?? '').trim())
                .filter(n => n.length > 0);

            const escape = (name: string) => name.replace(/'/g, "''");
            const protectedPrincipals = [...new Set(['MJ_Connect', 'MJ_Connect_Dev', (configInfo.codeGenLogin ?? '').trim()].filter(p => p.length > 0))];

            const membershipResult = await pool.query(`
                SELECT DISTINCT r.name AS role_name
                FROM sys.database_role_members drm
                JOIN sys.database_principals r ON r.principal_id = drm.role_principal_id
                JOIN sys.database_principals m ON m.principal_id = drm.member_principal_id
                WHERE m.name IN (${protectedPrincipals.map(p => `N'${escape(p)}'`).join(', ')})
            `);
            const serviceProtected = new Set<string>(
                (membershipResult.recordset as Array<{ role_name: string }>).map(r => r.role_name.trim().toLowerCase())
            );

            const catalog = new Map<string, import('./codeGenDatabaseProvider').CatalogPermissionEntry[]>();
            if (allManagedSQLNames.length > 0) {
                const permissionResult = await pool.query(`
                    SELECT pr.name AS role_name, s.name AS schema_name, o.name AS object_name,
                           c.name AS column_name, p.state_desc, p.permission_name
                    FROM sys.database_permissions p
                    JOIN sys.database_principals pr ON pr.principal_id = p.grantee_principal_id
                    JOIN sys.objects o ON o.object_id = p.major_id
                    JOIN sys.schemas s ON s.schema_id = o.schema_id
                    LEFT JOIN sys.columns c ON c.object_id = p.major_id AND c.column_id = p.minor_id
                    WHERE p.class = 1
                      AND pr.name IN (${allManagedSQLNames.map(n => `N'${escape(n)}'`).join(', ')})
                `);
                for (const row of permissionResult.recordset as Array<{ role_name: string; schema_name: string; object_name: string; column_name: string | null; state_desc: string; permission_name: string }>) {
                    const key = `${row.schema_name}.${row.object_name}`.toLowerCase();
                    const entries = catalog.get(key) ?? [];
                    entries.push({
                        RoleName: row.role_name.trim(),
                        PermissionName: row.permission_name.trim(),
                        StateDesc: row.state_desc.trim(),
                        ColumnName: row.column_name ? row.column_name.trim() : null,
                    });
                    catalog.set(key, entries);
                }
            }

            this._dbProvider.SetFieldSecurityRunContext({
                ServiceProtectedRoleSQLNames: serviceProtected,
                CatalogPermissions: catalog,
                RoleSQLNameByID: roleSQLNameByID,
            });
            logStatus(`   Field-security run context ready: ${roleSQLNameByID.size} custom role(s), ${serviceProtected.size} service-protected role(s), ${catalog.size} object(s) with managed permissions`);
        } catch (e) {
            LogWarning(`   ⚠️  Could not build the field-security run context (${e instanceof Error ? e.message : String(e)}). ` +
                `Permission emission degrades to grants-only for this run: no field-security DENYs and no reconciliation REVOKEs.`);
            this._dbProvider.SetFieldSecurityRunContext(null);
        }
    }

    /**
     * Executes each entity's permissions files. An entity with a failure already recorded this pass
     * (its view or a CRUD routine failed to create) is skipped with one warning naming that first
     * failure: its GRANTs would only fail with `Cannot find the object`, burying the real cause.
     * On SQL Server the entity SQL files already ran each object's GRANT next to its CREATE, so
     * those GRANTs failed once there; the skip removes the second copy this step would add.
     * The recorded failure already fails the run, so a skip does not fail this step.
     */
    public async ApplyPermissions(pool: CodeGenConnection, directory: string, entities: EntityInfo[], batchSize: number = 5): Promise<boolean> {
        try {
            let bSuccess = true;
            const firstFailureByEntity = new Map<string, SQLPassFailure>();
            for (const f of this.sqlPassFailures) {
                if (f.EntityName && !firstFailureByEntity.has(f.EntityName)) firstFailureByEntity.set(f.EntityName, f);
            }

            for (let i = 0; i < entities.length; i += batchSize) {
                const batch = entities.slice(i, i + batchSize);
                const promises = batch.map(async (e) => {
                    const firstFailure = firstFailureByEntity.get(e.Name);
                    if (firstFailure) {
                        LogWarning(`Skipping permissions for entity ${e.Name}: its objects failed earlier in this run. First failure: ${DescribeSQLPassFailure(firstFailure)}`);
                        return true;
                    }
                    // generate the file names for the entity
                    const files = this.GetEntityPermissionFileNames(e);
                    let innerSuccess: boolean = true;
                    for (const f of files) {
                        const fullPath = path.join(directory, f);
                        if (fs.existsSync(fullPath)) {
                            const fileBuffer = fs.readFileSync(fullPath);
                            const fileContents = fileBuffer.toString();
                            try {
                                await pool.query(fileContents);
                            }
                            catch (sqlError) {
                                // Don't shadow the outer `e` (EntityInfo) — the inner `catch (e)`
                                // would otherwise rebind `e` to the SQL error, making
                                // `e.Name` resolve to the error's `.Name` (undefined for pg
                                // errors) instead of the entity's name. That's why downstream
                                // logs read `for entity undefined` and were impossible to
                                // pin to a specific entity.
                                const errorMessage = sqlError instanceof Error ? sqlError.message : String(sqlError);
                                logError(`Error executing permissions file ${fullPath} for entity ${e.Name}: ${errorMessage}`);
                                innerSuccess = false;
                            }
                        }
                        else {
                            // we don't have the file, so we can't execute it, but we should log it as an error
                            // and then keep going
                            logError(`Permissions file ${fullPath} does not exist for entity ${e.Name}`);
                        }
                    }
                    return innerSuccess;
                });

                const results = await Promise.all(promises);
                if (results.includes(false)) {
                    logError(`Error executing one or more permissions files in batch starting from index ${i}`);
                    bSuccess = false; // keep going, but will return false at the end
                }
            }

            return bSuccess;
        }
        catch (err) {
            logError(err as string);
            return false;
        }
    }

    /** @deprecated Use {@link ApplyPermissions}. */
    public async applyPermissions(pool: CodeGenConnection, directory: string, entities: EntityInfo[], batchSize: number = 5): Promise<boolean> {
      return this.ApplyPermissions(pool, directory, entities, batchSize);
    }


    /**
     * This function will handle the process of creating all of the generated objects like base view, stored procedures, etc. for all entities in the entities array. It will generate the SQL for each entity and then execute it.
     * @param ds The DataSource object to use to execute the SQL
     * @param entities The array of EntityInfo objects to generate SQL for
     * @param directory The directory to save the generated SQL files to
     * @param onlyPermissions If true, only the permissions files will be generated and executed, not the actual SQL files. Use this if you are simply setting permission changes but no actual changes to the entities have occured.
     */
    public async GenerateAndExecuteEntitySQLToSeparateFiles(options: {
        pool: CodeGenConnection,
        entities: EntityInfo[],
        directory: string,
        onlyPermissions: boolean,
        writeFiles: boolean,
        skipExecution: boolean,
        batchSize?: number,
        enableSQLLoggingForNewOrModifiedEntities?: boolean,
        /** Optional UNION of will-regenerate keys across ALL batches in the same
         *  codegen run. When provided, takes precedence over the per-batch set. */
        willRegenerate?: Set<string>,
        /**
         * Phase name for the per-batch progress line, e.g. 'Generating SQL'. Defaults from
         * `onlyPermissions`. See {@link reportEntityBatchProgress} for why the line exists.
         */
        progressLabel?: string,
        /**
         * Optional pre-partitioned conflict-free waves. When supplied, waves are executed sequentially,
         * with all entities within each wave running concurrently.
         */
        waves?: EntityInfo[][]
    }): Promise<{Success: boolean, Files: string[]}> {
        const batchSize = options.batchSize ?? 5;

        const files: string[] = [];
        try {
            const failedEntities: EntityInfo[] = [];
            const totalEntities = options.entities.length;

            // Prefer the caller-supplied union (across all batches in this run)
            // when available; fall back to a per-batch set for callers that
            // don't pass one. The per-batch set is too narrow when an earlier
            // batch's CASCADE drops a view owned by a later batch — the
            // captured-dependent-restore fails because it doesn't know that
            // dependent will be re-emitted in a subsequent batch.
            const willRegenerate = options.willRegenerate ?? new Set(
                options.entities.map(e => `${e.SchemaName}.${e.BaseView}`)
            );

            const phaseLabel = options.progressLabel ?? (options.onlyPermissions ? 'Applying permissions' : 'Generating SQL');
            const phaseStart = Date.now();
            const waves = options.waves && options.waves.length > 0 ? options.waves : null;
            let processedEntities = 0;
            const batchIterator: Array<{ batch: EntityInfo[]; offset: number }> = waves
                ? waves.map(w => {
                    const offset = processedEntities;
                    processedEntities += w.length;
                    return { batch: w, offset };
                })
                : Array.from({ length: Math.ceil(totalEntities / batchSize) }, (_, idx) => {
                    const offset = idx * batchSize;
                    return { batch: options.entities.slice(offset, offset + batchSize), offset };
                });

            for (const { batch, offset } of batchIterator) {
                if (batch.length === 0) continue;
                this.reportEntityBatchProgress(phaseLabel, offset, totalEntities, batch[0], phaseStart);

                const useBuffering = batch.length > 1;
                if (useBuffering) {
                    this._bufferedWaveLogEntries = new Map();
                    for (const e of batch) {
                        this._bufferedWaveLogEntries.set(e.ID, []);
                    }
                }

                try {
                    const promises = batch.map(async (e) => {
                        const pkeyField = e.Fields.find(f => f.IsPrimaryKey);
                        if (!pkeyField) {
                            logError(`SKIPPING SQL GENERATION: Entity ${e.Name} has no primary key field in metadata. If using soft primary keys, ensure metadata was refreshed after applySoftPKFKConfig().`);
                            return {entity: e, result: {Success: false, Files: []}};
                        }
                        const result = await this.GenerateAndExecuteSingleEntitySQLToSeparateFiles({
                            pool: options.pool,
                            entity: e,
                            directory: options.directory,
                            onlyPermissions: options.onlyPermissions,
                            writeFiles: options.writeFiles,
                            skipExecution: options.skipExecution,
                            enableSQLLoggingForNewOrModifiedEntities: options.enableSQLLoggingForNewOrModifiedEntities,
                            willRegenerate,
                        });
                        return {entity: e, result};
                    });

                    const results = await Promise.all(promises);
                    results.forEach(({entity, result}) => {
                        if (!result.Success)
                            failedEntities.push(entity);
                        files.push(...result.Files); // add the files to the main files array
                    });
                } finally {
                    if (useBuffering && this._bufferedWaveLogEntries) {
                        for (const e of batch) {
                            const entries = this._bufferedWaveLogEntries.get(e.ID) ?? [];
                            for (const entry of entries) {
                                SQLLogging.appendToSQLLogFile(entry.Sql, entry.Description);
                                TempBatchFile.appendToTempBatchFile(entry.Sql, entry.SchemaName);
                            }
                            this._bufferedWaveLogEntries.delete(e.ID);
                        }
                        this._bufferedWaveLogEntries = null;
                    }
                }
            }

            // Batch summary — makes the full failure scope visible in one pass instead of
            // forcing the operator to bisect across individually-logged per-entity errors.
            // Per-entity error detail is already emitted inside generateAndExecuteSingleEntitySQLToSeparateFiles;
            // this just recaps WHO failed so it's easy to spot.
            if (failedEntities.length > 0) {
                const list = failedEntities
                    .map(e => `  - ${e.SchemaName}.${e.Name}`)
                    .join('\n');
                logError(`SQL generation/execution failed for ${failedEntities.length} of ${totalEntities} entity(ies):\n${list}`);
                for (const e of failedEntities) {
                    this.sqlPassFailures.push({ Step: phaseLabel, EntityName: e.Name, Message: `SQL generation/execution failed for ${e.SchemaName}.${e.Name}` });
                }
            }

            return {Success: failedEntities.length === 0, Files: files};
        }
        catch (err) {
            logError(err as string);
            this.viewOutcomeUnknown = true;
            this.RecordSQLPassStepFailure('Generating entity SQL', `Entity SQL generation threw: ${err instanceof Error ? err.message : String(err)}`);
            return {Success: false, Files: files};
        }
    }

    /** @deprecated Use {@link GenerateAndExecuteEntitySQLToSeparateFiles}. */
    public async generateAndExecuteEntitySQLToSeparateFiles(options: {
        pool: CodeGenConnection,
        entities: EntityInfo[],
        directory: string,
        onlyPermissions: boolean,
        writeFiles: boolean,
        skipExecution: boolean,
        batchSize?: number,
        enableSQLLoggingForNewOrModifiedEntities?: boolean,
        /** Optional UNION of will-regenerate keys across ALL batches in the same
         *  codegen run. When provided, takes precedence over the per-batch set. */
        willRegenerate?: Set<string>,
        waves?: EntityInfo[][]
    }): Promise<{Success: boolean, Files: string[]}> {
      return this.GenerateAndExecuteEntitySQLToSeparateFiles(options);
    }

    /**
     * Finds stale One To Many EntityRelationship rows among in-scope entities and, when the
     * `cleanupStaleRelationships` config option is set, deletes them; otherwise each one is logged as a
     * warning (#2071). Refreshes the global metadata only when rows were deleted, so the late-phase
     * regeneration that follows sees the current relationships.
     * @returns false when the cleanup failed
     */
    protected async CleanupStaleRelationships(pool: CodeGenConnection, manageMD: ManageMetadataBase): Promise<boolean> {
        const dryRun = configInfo.cleanupStaleRelationships !== true;
        if (!await manageMD.CleanupStaleEntityRelationships(pool, configInfo.excludeSchemas ?? [], { DryRun: dryRun })) {
            logError('Failed to check for stale entity relationships');
            return false;
        }
        if (manageMD.StaleRelationshipsRemoved > 0) {
            logStatus(`   Removed ${manageMD.StaleRelationshipsRemoved} stale entity relationship(s); refreshing metadata`);
            const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
            await md.Refresh();
        }
        return true;
    }

    public DeleteGeneratedEntityFiles(directory: string, entities: EntityInfo[]) {
        try {
            // for the schemas associated with the specified entities, clean out all the generated files
            const schemaNames = entities.map(e => e.SchemaName).filter((value, index, self) => self.indexOf(value) === index).sort();
            for (const s of schemaNames) {
                const fullPath = path.join(directory, s);
                // now, within each schema directory, clean out all the generated files
                // the generated files map this pattern: *.generated.sql or *.permissions.generated.sql
                let stats: fs.Stats | undefined;
                try {
                  stats = fs.statSync(fullPath)
                } catch (e) {
                    // this is NOT an error, so not doing this logging anymore as it makes it seem like we're having a problem, not needed
                    //logMessage(`      Directory '${fullPath}' does not exist so no need to delete previously generated SQL`, 'Info');
                }
                if (stats?.isDirectory()) {
                    const files = fs.readdirSync(fullPath).filter(f => f.endsWith('.generated.sql') || f.endsWith('.permissions.generated.sql'));
                    for (const f of files) {
                        const filePath = path.join(fullPath, f);
                        fs.unlinkSync(filePath);
                    }
                }
            }
        }
        catch (e) {
            logError(e as string);
        }
    }

    /** @deprecated Use {@link DeleteGeneratedEntityFiles}. */
    public deleteGeneratedEntityFiles(directory: string, entities: EntityInfo[]) {
      return this.DeleteGeneratedEntityFiles(directory, entities);
    }

    public CreateCombinedEntitySQLFiles(directory: string, entities: EntityInfo[]): string[] {
        // first, get a disinct list of schemanames from the entities
        const files: string[] = [];
        const schemaNames = entities.map(e => e.SchemaName).filter((value, index, self) => self.indexOf(value) === index).sort();
        for (const s of schemaNames) {
            // generate the all-entities.sql file and all-entities.permissions.sql file in each schema folder
            const fullPath = path.join(directory, s);
            if (fs.statSync(fullPath).isDirectory()) {
                CombineFiles(fullPath, '_all_entities.sql', '*.generated.sql', true);
                files.push(path.join(fullPath, '_all_entities.sql'));
                CombineFiles(fullPath, '_all_entities.permissions.sql', '*.permissions.generated.sql', true);
                files.push(path.join(fullPath, '_all_entities.permissions.sql'));
            }
        }
        return files;
    }

    /** @deprecated Use {@link CreateCombinedEntitySQLFiles}. */
    public createCombinedEntitySQLFiles(directory: string, entities: EntityInfo[]): string[] {
      return this.CreateCombinedEntitySQLFiles(directory, entities);
    }



    public async GenerateAndExecuteSingleEntitySQLToSeparateFiles(options: {
        pool: CodeGenConnection,
        entity: EntityInfo,
        directory: string,
        onlyPermissions: boolean,
        writeFiles: boolean,
        skipExecution: boolean,
        enableSQLLoggingForNewOrModifiedEntities?: boolean,
        /** Names of other entities regenerating in this run — passed to the PG
         *  phased executor's willRegenerate so stale captured dependents that
         *  will be rebuilt anyway aren't restored. */
        willRegenerate?: Set<string>
    }): Promise<{Success: boolean, Files: string[]}> {
        try {
            const {sql, permissionsSQL, files, phasedSQL} = await this.GenerateSingleEntitySQLToSeparateFiles(options); // this creates the files and returns a single string with all the SQL we can then execute
            if (options.skipExecution) {
                return {Success: true, Files: files};
            }

            // Dialect-specific phased execution path — providers that implement
            // executeEntityPhased run view → CRUD functions → permissions in
            // distinct phases so a view failure doesn't silently skip the
            // CREATE FUNCTIONs that follow (pg simple-query-protocol). Phase 2
            // is explicitly gated on phase 1 success so we never create fn_*
            // against a missing or stale view rowtype.
            if (!options.onlyPermissions && this._dbProvider.executeEntityPhased) {
                const phaseResult = await this.ExecuteEntityInPhases(
                    options.pool,
                    options.entity,
                    options.willRegenerate,
                    phasedSQL
                );
                if (!phaseResult.success) {
                    if (phaseResult.phase === 'view-probe' || phaseResult.phase === 'view') {
                        this.viewFailedEntityNames.add(options.entity.Name);
                    }
                    const where = phaseResult.phase ?? 'unknown';
                    logError(
                        `Phased execution for ${options.entity.SchemaName}.${options.entity.Name} failed in phase "${where}": ${
                            phaseResult.error?.message ?? '(no message)'
                        }`
                    );
                    return { Success: false, Files: files };
                }
                await this.validateAlternateBaseViews(options.pool, options.entity);
                return { Success: true, Files: files };
            }

            // Fallback: original monolithic path (SQL Server; also the path when
            // `onlyPermissions` is set — then we just want the permissions SQL).
            const execSuccess = await this.SQLUtilityObject.executeSQLScript(options.pool, sql + "\n\nGO\n\n" + permissionsSQL, true);
            if (execSuccess && !options.onlyPermissions) {
                await this.validateAlternateBaseViews(options.pool, options.entity);
            }
            return {
                Success: execSuccess,
                Files: files
            }
        }
        catch (err) {
            logError(err as string);
            return {Success: false, Files: []};
        }
    }

    /** @deprecated Use {@link GenerateAndExecuteSingleEntitySQLToSeparateFiles}. */
    public async generateAndExecuteSingleEntitySQLToSeparateFiles(options: {
        pool: CodeGenConnection,
        entity: EntityInfo,
        directory: string,
        onlyPermissions: boolean,
        writeFiles: boolean,
        skipExecution: boolean,
        enableSQLLoggingForNewOrModifiedEntities?: boolean,
        /** Names of other entities regenerating in this run — passed to the PG
         *  phased executor's willRegenerate so stale captured dependents that
         *  will be rebuilt anyway aren't restored. */
        willRegenerate?: Set<string>
    }): Promise<{Success: boolean, Files: string[]}> {
      return this.GenerateAndExecuteSingleEntitySQLToSeparateFiles(options);
    }

    /**
     * Generates the entity's per-phase SQL pieces (view, CRUD functions, view
     * permissions) and dispatches them to the provider's phased executor. Lives
     * here because it needs access to the internal generators; the provider
     * doesn't own context building for the view.
     */
    public async ExecuteEntityInPhases(
        pool: CodeGenConnection,
        entity: EntityInfo,
        willRegenerate: Set<string> | undefined,
        precomputed?: PrecomputedEntityPhasedSQL
    ): Promise<PhasedExecutionResult> {
        // External-data-source entities have no physical MJ table/view/sproc — their data is
        // proxied live. Skip all DDL generation/execution (mirrors the early-return in
        // generateSingleEntitySQLToSeparateFiles). Without this, the view phase would
        // CREATE VIEW against a non-existent base table and fail the entity on PostgreSQL,
        // since this method regenerates the SQL pieces itself rather than reusing that path's output.
        if (entity.ExternalDataSourceID) {
            return { success: true, phase: null };
        }

        const onDependentViewUnrestored = (schema: string, viewName: string) => {
            this.existingBaseViewColumnsPG?.delete(`${schema.toLowerCase()}.${viewName.toLowerCase()}`);
        };

        // Index DDL. Before this phase PostgreSQL CodeGen wrote the index file but never ran it,
        // so foreign-key and soft-PK indexes were missing from every PG database it built (#5217).
        const indexStatements = this.BuildEntityIndexStatements(pool, entity).filter(statement => statement.trim().length > 0);

        let phaseResult: PhasedExecutionResult;
        if (precomputed) {
            phaseResult = await this._dbProvider.executeEntityPhased!({
                entity,
                tvfSQL: precomputed.TvfSQL,
                viewSQL: precomputed.ViewSQL,
                crudCreateSQL: precomputed.CrudCreateSQL,
                crudUpdateSQL: precomputed.CrudUpdateSQL,
                crudDeleteSQL: precomputed.CrudDeleteSQL,
                ftsSQL: precomputed.FtsSQL,
                indexStatements,
                viewPermSQL: precomputed.ViewPermSQL,
                viewProbeSQL: precomputed.ViewProbeSQL,
                willRegenerate,
                OnDependentViewUnrestored: onDependentViewUnrestored,
            });
        } else {
            // Pieces needed for the phased executor. Empty string when the entity
            // doesn't warrant that phase's DDL (e.g. virtual entities don't have
            // views; entities with AllowCreateAPI=false don't get fn_create_*).

            // Root-ID TVFs — entities with self-referencing ParentID FKs need a
            // recursive helper function (fn_<table>_<field>_get_root_id) that the
            // base view references. These MUST exist before phase 1 (view) runs;
            // otherwise PG raises `function does not exist` and phase 2 (CRUD)
            // gets gated off.
            // A LAYERED entity still generates. `BaseViewGenerated = 0` means "do not write BaseView",
            // and when GeneratedBaseViewName is set that is exactly the intent — the application owns
            // BaseView while CodeGen keeps writing the inner view underneath it. Gating on
            // BaseViewGenerated alone would skip the inner view and leave the custom layer selecting
            // from an object that does not exist.
            // One pass: overlay already applied → Pass 1 sees extra BaseView columns and logs
            // EntityField INSERTs; Pass 2 DROPs/creates only GeneratedViewName, never the overlay.
            const generatesView = (entity.BaseViewGenerated || entity.HasLayeredBaseView) && !entity.VirtualEntity;

            const tvfSQL = generatesView ? this.generateRecursiveFKTVFs(entity) : '';

            const viewPieces = generatesView
                ? await this.GenerateBaseViewPieces(pool, entity)
                : { viewSQL: '', viewPermSQL: '', viewProbeSQL: null };

            const crudCreateSQL =
                entity.AllowCreateAPI && entity.spCreateGenerated && !entity.VirtualEntity
                    ? this.generateSPCreate(entity)
                    : '';
            const crudUpdateSQL =
                entity.AllowUpdateAPI && entity.spUpdateGenerated && !entity.VirtualEntity
                    ? this.generateSPUpdate(entity)
                    : '';
            const crudDeleteSQL =
                entity.AllowDeleteAPI && entity.spDeleteGenerated && !entity.VirtualEntity
                    ? await this.generateSPDelete(entity, pool)
                    : '';

            // Full-text search DDL. Without its own phase the generated
            // *.fulltext.generated.sql is written to disk and then never executed on
            // any provider that implements executeEntityPhased — nothing in the
            // phase list carried it. The search objects were therefore absent while
            // applyPermissions still GRANTed EXECUTE on the search function, and the
            // resulting `function does not exist` failed the whole CodeGen run.
            // Generated here (not in the provider) because building it needs the
            // internal generators and a pool round trip for the PK index name.
            let ftsSQL = '';
            if (entity.FullTextSearchEnabled && !entity.VirtualEntity) {
                try {
                    const ft = await this.GenerateEntityFullTextSearchSQL(pool, entity);
                    ftsSQL = ft.sql;
                } catch (e) {
                    return {
                        success: false,
                        phase: 'fulltext-generate',
                        error: e instanceof Error ? e : new Error(String(e)),
                    };
                }
            }

            phaseResult = await this._dbProvider.executeEntityPhased!({
                entity,
                tvfSQL,
                viewSQL: viewPieces.viewSQL,
                crudCreateSQL,
                crudUpdateSQL,
                crudDeleteSQL,
                ftsSQL,
                indexStatements,
                viewPermSQL: viewPieces.viewPermSQL,
                viewProbeSQL: viewPieces.viewProbeSQL,
                willRegenerate,
                OnDependentViewUnrestored: onDependentViewUnrestored,
            });
        }

        if (phaseResult.success && (entity.BaseViewGenerated || entity.HasLayeredBaseView) && !entity.VirtualEntity && this.existingBaseViewColumnsPG) {
            this.existingBaseViewColumnsPG.set(
                `${entity.SchemaName.toLowerCase()}.${entity.GeneratedViewName.toLowerCase()}`,
                new Set(entity.Fields.map(f => f.Name.toLowerCase()))
            );
        }

        return phaseResult;
    }

    /** @deprecated Use {@link ExecuteEntityInPhases}. */
    public async executeEntityInPhases(
        pool: CodeGenConnection,
        entity: EntityInfo,
        willRegenerate: Set<string> | undefined,
        precomputed?: PrecomputedEntityPhasedSQL
    ): Promise<PhasedExecutionResult> {
      return this.ExecuteEntityInPhases(pool, entity, willRegenerate, precomputed);
    }

    /**
     * Concatenates the hierarchy TVF SQL for every recursive ParentID-style FK
     * on this entity. Mirrors the inline TVF generation in
     * `generateSingleEntitySQLToSeparateFiles` so the phased executor can run
     * the same DDL ahead of the base view.
     */
    private generateRecursiveFKTVFs(entity: EntityInfo): string {
        const recursiveFKs = this.detectRecursiveForeignKeys(entity);
        if (recursiveFKs.length === 0) return '';
        let combined = '';
        for (const field of recursiveFKs) {
            const fns = this.getHierarchyFunctionsForField(entity, field);
            for (const fn of fns) {
                combined += fn.sql + '\n' + this._dbProvider.BatchSeparator + '\n';
            }
        }
        return combined;
    }

    /**
     * Writes a generated SQL file to disk only if the content has changed from the existing file.
     * Returns true if the file was written (content changed or file is new), false if unchanged.
     * This avoids false timestamp updates and unnecessary I/O.
     */
    protected writeFileIfChanged(filePath: string, newContent: string): boolean {
        return writeFileIfChangedShared(filePath, newContent);
    }

    /**
     * Fetches the current base view definition from SQL Server and compares it against newly generated SQL.
     * If the view body has changed (e.g., a virtual field was added to a joined table), the entity is
     * logged and executed. Unlike adding to modifiedEntityList (which would cause all SPs,
     * permissions, indexes, etc. to be logged too), this only logs the base view SQL itself.
     *
     * Comparison extracts the SELECT body from both the DB definition (CREATE VIEW ... AS <body>)
     * and the generated SQL, normalizing whitespace for a fair comparison.
     * @returns true if the base view changed, false otherwise
     */
    protected async checkBaseViewChangedInDB(pool: CodeGenConnection, entity: EntityInfo, generatedViewSQL: string): Promise<boolean> {
        // Skip if entity is already tracked as new or modified — those are handled by existing logic
        if (ManageMetadataBase.newEntityList.includes(entity.Name) ||
            ManageMetadataBase.modifiedEntityList.includes(entity.Name)) {
            return false;
        }

        if (SQLUtilityBase.RepairedBaseViewEntityNames.has(entity.Name)) {
            logStatus(`  Base view for ${entity.Name} was repaired during view refresh — logging view SQL`);
            return true;
        }

        try {
            const viewName = entity.GeneratedViewName;

            // PostgreSQL: pg_get_viewdef() returns a heavily reformatted definition (re-qualified
            // columns, normalized whitespace/casing, re-ordered expressions) that never byte-matches
            // our generated CREATE VIEW text — so the SELECT-body text comparison below falsely flags
            // nearly every view "changed", turning each PG CodeGen run into a full ~380-entity
            // regeneration. Instead compare the view's EXPOSED COLUMN SET against the entity's expected
            // fields: deterministic, immune to pg_get_viewdef reformatting, and it still catches a
            // stale view whose columns drifted from metadata (e.g. a migration that adds a column but
            // doesn't bake the view — the v5.46 OpenApp outage), including the missing-view self-heal.
            // SQL Server stores the view definition verbatim, so its text comparison stays valid.
            if (configInfo.dbPlatform === 'postgresql') {
                return await this.checkBaseViewColumnsChangedPG(pool, entity, viewName);
            }

            let dbDefinition: string | undefined;
            if (this.existingBaseViewDefinitions != null) {
                const key = `${entity.SchemaName.toLowerCase()}.${viewName.toLowerCase()}`;
                dbDefinition = this.existingBaseViewDefinitions.get(key);
            } else {
                const viewDefSQL = this._dbProvider.getViewDefinitionSQL(entity.SchemaName, viewName);
                const result = await pool.query(viewDefSQL);
                dbDefinition = (result.recordset?.[0] as { ViewDefinition?: string } | undefined)?.ViewDefinition;
            }
            if (!dbDefinition) {
                // View doesn't exist in the database. This happens when:
                // 1. The entity is brand new (handled by newEntityList — early return above)
                // 2. A previous CodeGen run dropped the view but CREATE VIEW failed
                // In case 2, we must return true to force-log the view (and its TVFs)
                // so they get recreated. Case 1 never reaches here due to the early return.
                return true;
            }

            // When the live base view is a View-layer RLS wrapper (emitted by ReconcileRLSEnforcement),
            // compare the generated base view against `${viewName}_Unfiltered` (the preserved unfiltered
            // base view) instead of the wrapper. Otherwise every warm CodeGen run sees the wrapper's
            // SELECT body as "changed", writes redundant CREATE VIEW SQL to CodeGen_Run_*.sql, and
            // briefly overwrites the RLS wrapper before ReconcileRLSEnforcement re-wraps it.
            if (dbDefinition.includes('@mj-rls-rule-hash:')) {
                const unfilteredViewName = `${viewName}_Unfiltered`;
                let unfilteredDefinition: string | undefined;
                if (this.existingBaseViewDefinitions != null) {
                    const unfilteredKey = `${entity.SchemaName.toLowerCase()}.${unfilteredViewName.toLowerCase()}`;
                    unfilteredDefinition = this.existingBaseViewDefinitions.get(unfilteredKey);
                } else {
                    const unfilteredDefSQL = this._dbProvider.getViewDefinitionSQL(entity.SchemaName, unfilteredViewName);
                    const unfilteredResult = await pool.query(unfilteredDefSQL);
                    unfilteredDefinition = (unfilteredResult.recordset?.[0] as { ViewDefinition?: string } | undefined)?.ViewDefinition;
                }
                if (unfilteredDefinition) {
                    dbDefinition = unfilteredDefinition;
                }
            }

            // Extract the SELECT body from both: everything after "AS\n" up to the trailing GO/permissions
            const generatedBody = this.extractViewSelectBody(generatedViewSQL);
            const dbBody = this.extractViewSelectBody(dbDefinition);

            if (generatedBody !== dbBody) {
                logStatus(`  Base view changed for ${entity.Name} — logging view SQL`);
                return true;
            }
            return false;
        }
        catch (e) {
            // Non-fatal — if we can't compare, the existing logic still runs
            LogIf(configInfo.verboseOutput, `Could not compare base view for ${entity.Name}: ${e}`);
            return false;
        }
    }

    /**
     * PostgreSQL base-view change detection by COLUMN SET rather than text.
     *
     * pg_get_viewdef() re-qualifies columns and normalizes whitespace/casing, so the SELECT-body
     * text comparison used on SQL Server never byte-matches on PG and false-flags nearly every view.
     * The base view exposes exactly the entity's fields, so comparing the view's live column set
     * (information_schema.columns) against the entity's expected field set is deterministic, immune
     * to that reformatting, and still catches the cases that matter:
     *   - a stale view missing a field that metadata now declares (the v5.46 OpenApp outage: a
     *     migration added the column + EntityField but never re-baked the view), and
     *   - a missing view entirely (empty column set → force-recreate; the documented self-heal for a
     *     view that a prior run dropped but failed to recreate).
     * A pure Sequence renumber does not change the column set, so it correctly does NOT flag.
     *
     * NOT caught (by design — a tradeoff vs. SQL Server's text comparison): a view-BODY change that
     * leaves the exposed column NAMES identical — e.g. a `RelatedEntityNameFieldMap` re-pointed to a
     * different source column under the same output alias, or a codegen view-template change that
     * rewrites the SELECT without renaming columns. Those alter the SELECT text but not the column set,
     * so they must be forced through the metadata-driven modifiedEntityList (or an explicit
     * EntitiesRequiringViewRegen entry), not this column-set check.
     * @returns true if the view's column set differs from the entity's fields (or the view is missing)
     */
    protected async checkBaseViewColumnsChangedPG(pool: CodeGenConnection, entity: EntityInfo, viewName: string): Promise<boolean> {
        let dbCols: Set<string>;
        if (this.existingBaseViewColumnsPG != null) {
            const key = `${entity.SchemaName.toLowerCase()}.${viewName.toLowerCase()}`;
            dbCols = this.existingBaseViewColumnsPG.get(key) ?? new Set<string>();
        } else {
            const sql = `SELECT column_name FROM information_schema.columns WHERE table_schema = '${entity.SchemaName}' AND table_name = '${viewName}'`;
            const result = await pool.query(sql);
            dbCols = new Set(((result.recordset ?? []) as Array<{ column_name?: string }>).map((r: { column_name?: string }) => String(r.column_name ?? '').toLowerCase()));
        }

        // Empty set = the view does not exist → force-recreate (missing-view self-heal).
        if (dbCols.size === 0) {
            return true;
        }

        // The base view exposes exactly the entity's fields; compare the two sets. An IS-A child gets
        // the field of a parent's new computed column only from its view, so that column counts too.
        const inherited = InheritedParentColumns(entity, p => this.computedMoves.GoneFromViews(p)).map(c => c.Field);
        const expectedCols = new Set([...entity.Fields, ...inherited].map(f => f.Name.toLowerCase()));
        const changed = expectedCols.size !== dbCols.size || [...expectedCols].some(c => !dbCols.has(c));
        if (changed) {
            logStatus(`  Base view columns changed for ${entity.Name} — logging view SQL`);
        }
        return changed;
    }

    /**
     * Extracts the SELECT body from a CREATE VIEW statement, normalizing whitespace for comparison.
     * Handles both DB-stored definitions (CREATE VIEW ... AS SELECT ...) and generated SQL
     * (which includes DROP VIEW, comment headers, GO, and permissions after the view body).
     */
    protected extractViewSelectBody(viewSQL: string): string {
        // Find the AS keyword that precedes the SELECT — match "AS" on its own line or followed by whitespace+SELECT
        // The newline is checked on the captured whitespace: asking the pattern for it rescans long blank runs.
        const asMatch = Array.from(viewSQL.matchAll(/\bAS(\s+)SELECT\b/gi)).find(match => match[1].includes('\n'));
        if (!asMatch) {
            return viewSQL.trim(); // fallback: compare the whole thing
        }

        // Start from the SELECT keyword
        let body = viewSQL.substring(asMatch.index + asMatch[0].length - 'SELECT'.length);

        // Trim trailing GO and anything after it (permissions, etc.)
        const batchSep = this._dbProvider.BatchSeparator;
        const goMatch = body.match(new RegExp(`\\r?\\n${batchSep}\\b`, 'i'));
        if (goMatch && goMatch.index !== undefined) {
            body = body.substring(0, goMatch.index);
        }

        // Normalize whitespace for fair comparison: collapse runs of whitespace to single space
        // and strip any trailing semicolon (e.g., `_Unfiltered` RLS views terminate with `;`).
        return body.replace(/\s+/g, ' ').replace(/;\s*$/, '').trim();
    }

    /**
     * Writes generated SQL to the migration log (and the temp batch executed on SQL Server) when the
     * entity is new/modified, a force-regeneration rule matches, or `forceLog` is set. Returns whether
     * the SQL was logged.
     */
    protected logSQLForNewOrModifiedEntity(entity: EntityInfo, sql: string, description: string, logSql: boolean = false, forceLog: boolean = false): boolean {
        // Check if we should log this SQL
        let shouldLog = forceLog;

        if (!shouldLog && logSql) {
            // Check if entity is in new or modified lists
            const isNewOrModified = !!ManageMetadataBase.newEntityList.find(e => e === entity.Name) ||
                                   !!ManageMetadataBase.modifiedEntityList.find(e => e === entity.Name);

            // Check if entity is being regenerated due to cascade dependencies
            const isCascadeDependencyRegeneration = description.toLowerCase().includes('spdelete') &&
                                                   this.entitiesNeedingDeleteSPRegeneration.has(entity.ID);

            // Check if force regeneration is enabled for relevant SQL types
            const isForceRegeneration = configInfo.forceRegeneration?.enabled && (
                (description.toLowerCase().includes('base view') && configInfo.forceRegeneration.baseViews) ||
                (description.toLowerCase().includes('root id function') && configInfo.forceRegeneration.baseViews) || // TVFs are part of base view infrastructure
                (description.toLowerCase().includes('spcreate') && configInfo.forceRegeneration.spCreate) ||
                (description.toLowerCase().includes('spupdate') && configInfo.forceRegeneration.spUpdate) ||
                (description.toLowerCase().includes('spdelete') && configInfo.forceRegeneration.spDelete) ||
                (description.toLowerCase().includes('index') && configInfo.forceRegeneration.indexes) ||
                (description.toLowerCase().includes('full text search') && configInfo.forceRegeneration.fullTextSearch) ||
                (configInfo.forceRegeneration.allStoredProcedures &&
                 (description.toLowerCase().includes('spcreate') ||
                  description.toLowerCase().includes('spupdate') ||
                  description.toLowerCase().includes('spdelete')))
            );

            // A metadata-only change to RelatedEntityJoinFields must still reach the log. Where view text
            // is compared, forceLog already carries it; elsewhere such a view is logged on every run.
            const hasRelatedEntityJoinFields = !this._dbProvider.ComparesViewText &&
                description.toLowerCase().includes('base view') &&
                entity.Fields.some(f => f.RelatedEntityJoinFieldsConfig !== null);

            // Determine if we should log based on entity state and force regeneration settings
            if (isNewOrModified) {
                // Always log new or modified entities
                shouldLog = true;
            } else if (hasRelatedEntityJoinFields) {
                // Always log base views for entities with RelatedEntityJoinFields configuration
                shouldLog = true;
            } else if (isCascadeDependencyRegeneration) {
                // Always log cascade dependency regenerations
                shouldLog = true;
            } else if (isForceRegeneration) {
                // For force regeneration, the specific type flags (spCreate, baseViews, etc.)
                // already filtered this - now we just need to check entity filtering
                if (this.filterEntitiesQualifiedForRegeneration) {
                    // Only log if entity is in the qualified list
                    shouldLog = this.entitiesQualifiedForForcedRegeneration.includes(entity.Name);
                } else {
                    // No entity filtering - regenerate this type for all entities
                    shouldLog = true;
                }
            }
        }

        if (shouldLog) {
            if (this._bufferedWaveLogEntries && this._bufferedWaveLogEntries.has(entity.ID)) {
                this._bufferedWaveLogEntries.get(entity.ID)!.push({
                    Sql: sql,
                    Description: description,
                    SchemaName: entity.SchemaName,
                });
            } else {
                SQLLogging.appendToSQLLogFile(sql, description);
                TempBatchFile.appendToTempBatchFile(sql, entity.SchemaName);
            }
        }

        LogIf(configInfo.verboseOutput, `SQL Generated for ${entity.Name}: ${description}`);
        return shouldLog;
    }

    /**
     * Emits sp_refreshview statements into the migration log file for modified custom base view
     * entities (BaseViewGenerated === false). This ensures that when the migration runs on other
     * environments, custom base views affected by schema changes get refreshed automatically.
     * Only entities in the modified or new entity lists are included.
     */
    protected emitCustomBaseViewRefreshes(): void {
        if (!this._dbProvider.NeedsViewRefresh) {
            return; // PostgreSQL doesn't need view refreshes
        }

        const qualifyingEntities = this.getModifiedCustomBaseViewEntities();
        if (qualifyingEntities.length === 0) {
            return;
        }

        const refreshSQL = this.buildCustomBaseViewRefreshSQL(qualifyingEntities);
        SQLLogging.appendToSQLLogFile(
            refreshSQL,
            'Refresh custom base views for modified entities so schema changes are picked up'
        );
    }

    /**
     * Executes the custom base view refresh ({@link buildCustomBaseViewRefreshSQL}: inner view, then
     * the guarded outer view, then its rebind and alternate views) against the live database for
     * EVERY included entity whose base view is application-owned, and writes the refresh for the
     * entities whose views changed this run into the migration log.
     *
     * Runs right after STEP 2(e), so the outer views expose the columns the regenerated inner views
     * now have before STEP 3 compares EntityField rows against them (#4336). Every entity is
     * attempted; failures are logged together and make the step return `false`.
     *
     * Only the entities on the new/modified lists, plus layered entities whose inner view was logged
     * this run, go into the migration log. Logging every custom view on every run would make a
     * capture non-empty when nothing changed.
     */
    public async RefreshCustomBaseViewsLive(pool: CodeGenConnection, includedEntities: EntityInfo[]): Promise<boolean> {
        if (!this._dbProvider.NeedsViewRefresh) {
            return true; // PostgreSQL rebinds layered views in its phased executor
        }
        const targets = this.getCustomBaseViewEntitiesForLiveRefresh(includedEntities);
        if (targets.length === 0) {
            return true;
        }

        const failures: string[] = [];
        for (const entity of targets) {
            const refreshSQL = this.buildCustomBaseViewRefreshSQL([entity]);
            if (refreshSQL.trim().length === 0) {
                continue;
            }
            try {
                await pool.query(refreshSQL);
            } catch (e) {
                failures.push(`${entity.SchemaName}.${entity.BaseView} (${entity.Name}): ${e instanceof Error ? e.message : String(e)}`);
            }
        }

        // A layered entity whose refresh already follows its inner view in the log is not logged again.
        const toLog = targets.filter(e => this.shouldLogCustomBaseViewRefresh(e) && !this.layeredEntitiesWithInlineRefresh.has(e.Name));
        if (toLog.length > 0) {
            await SQLLogging.AppendToSQLLogFile(
                this.buildCustomBaseViewRefreshSQL(toLog),
                'Refresh custom base views before entity field sync so new columns are not pruned'
            );
        }

        if (failures.length > 0) {
            logError(`Custom base view refresh failed for ${failures.length} of ${targets.length} view(s):\n${failures.map(f => `  - ${f}`).join('\n')}`);
            return false;
        }
        return true;
    }

    /**
     * Included entities whose base view is application-owned (fully custom or layered), that have a
     * base view, are not virtual or externally sourced, and are in the custom-view refresh scope.
     */
    protected getCustomBaseViewEntitiesForLiveRefresh(includedEntities: EntityInfo[]): EntityInfo[] {
        return includedEntities.filter(e =>
            !e.BaseViewGenerated &&
            e.IncludeInAPI &&
            !e.VirtualEntity &&
            !e.ExternalDataSourceID &&
            !!e.BaseView &&
            EntityInCustomBaseViewRefreshScope(
                e.SchemaName,
                configInfo.excludeSchemas ?? [],
                configInfo.includeSchemas,
            )
        );
    }

    /**
     * Writes the layered entity's view refresh ({@link buildCustomBaseViewRefreshSQL}: inner view,
     * then the guarded outer view, its rebind and alternate views) into the migration log AND the
     * temp batch STEP 2(e) executes, right after the inner view and before the entity's CRUD routines
     * (#4927). The application-owned outer view selects `g.*`, and SQL Server freezes that column list
     * when the view is created; when the inner view's columns change, the routines that read the
     * outer view fail to compile until it is refreshed. STEP 2(f) refreshes the outer view too, but
     * only after the batch has run, which is too late for the routines in it.
     *
     * Called only when the inner view was logged, whether or not the entity is on the new/modified
     * lists. No-op on platforms that rebind views themselves (PostgreSQL's phased executor).
     */
    protected logLayeredOuterViewRefresh(entity: EntityInfo): void {
        if (!this._dbProvider.NeedsViewRefresh || !entity.HasLayeredBaseView || !entity.BaseView ||
            entity.VirtualEntity || entity.ExternalDataSourceID) {
            return;
        }
        const refreshSQL = this.buildCustomBaseViewRefreshSQL([entity]);
        if (refreshSQL.trim().length === 0) {
            return;
        }
        // Closed with its own batch separator: the migration log appends units without one, and the
        // unit that follows may start with a statement that must open its batch.
        this.logSQLForNewOrModifiedEntity(entity, `${refreshSQL}\n${this._dbProvider.BatchSeparator}`, `Refresh layered base view for ${entity.Name} after its inner view changed`, true, true);
        this.layeredEntitiesWithInlineRefresh.add(entity.Name);
    }

    /** True when this run's migration log must carry the entity's custom base view refresh. */
    protected shouldLogCustomBaseViewRefresh(entity: EntityInfo): boolean {
        return ManageMetadataBase.newEntityList.includes(entity.Name) ||
            ManageMetadataBase.modifiedEntityList.includes(entity.Name) ||
            this.layeredEntitiesWithLoggedInnerView.has(entity.Name);
    }

    /**
     * Returns entities from the modified and new entity lists that have custom base views
     * (BaseViewGenerated === false), are included in the API, and are not virtual.
     */
    protected getModifiedCustomBaseViewEntities(): EntityInfo[] {
        const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
        const modifiedOrNewNames = [
            ...ManageMetadataBase.modifiedEntityList,
            ...ManageMetadataBase.newEntityList,
        ];

        return md.Entities.filter(e =>
            modifiedOrNewNames.includes(e.Name) &&
            !e.BaseViewGenerated &&
            e.IncludeInAPI &&
            !e.VirtualEntity &&
            EntityInCustomBaseViewRefreshScope(
                e.SchemaName,
                configInfo.excludeSchemas ?? [],
                configInfo.includeSchemas,
            )
        );
    }

    /**
     * Builds a combined SQL string of sp_refreshview statements for the given entities.
     *
     * For a LAYERED entity the outer refresh is guarded on the application-owned `BaseView`
     * existing, matching {@link generateCustomBaseViewRefreshAndPermissions}. On the first pass
     * after layering is enabled the outer view cannot exist yet — it selects from the inner view
     * that same pass creates — so an unguarded refresh here fails the documented setup procedure.
     *
     * The inner view is refreshed first, before the outer. That ordering is defensive rather than
     * load-bearing: every entity reaching this method is in the modified/new list (see
     * {@link getModifiedCustomBaseViewEntities}), and `logSQLForNewOrModifiedEntity` forces a
     * modified entity's base view DDL into the same migration regardless of whether its text
     * changed — so the inner view is already dropped and recreated in an earlier step, which
     * resets its cached column list more thoroughly than a refresh would. The ordering is kept
     * anyway so this path cannot become wrong if that coupling is ever loosened.
     */
    protected buildCustomBaseViewRefreshSQL(entities: EntityInfo[]): string {
        return entities
            .map(e => {
                const outer = this._dbProvider.generateViewRefreshSQL(e.SchemaName, e.BaseView);
                const altSteps = this.getAlternateBaseViewRefreshStatements(e);
                if (!e.HasLayeredBaseView) {
                    return [outer, ...altSteps].filter((s) => s && s.trim().length > 0).join('\n'); // fully custom — one view, and it is a standing prerequisite
                }
                const inner = this._dbProvider.generateViewRefreshSQL(e.SchemaName, e.GeneratedViewName);
                const rebind = this._dbProvider.generateLayeredOuterRebindSQL(e);
                const outerSql = outer.trim().length > 0
                    ? this.guardOnApplicationOwnedView(e, outer)
                    : '';
                const rebindSql = rebind.trim().length > 0
                    ? this.guardOnApplicationOwnedView(e, rebind.trim())
                    : '';
                return [inner, outerSql, rebindSql, ...altSteps].filter((s) => s && s.trim().length > 0).join('\n');
            })
            .join('\n');
    }

    public async GenerateSingleEntitySQLToSeparateFiles(options: {
        pool: CodeGenConnection, 
        entity: EntityInfo, 
        directory: string, 
        onlyPermissions: boolean, 
        writeFiles: boolean, 
        skipExecution: boolean, 
        enableSQLLoggingForNewOrModifiedEntities?: boolean
    }): Promise<{sql: string, permissionsSQL: string, files: string[], phasedSQL?: PrecomputedEntityPhasedSQL}> {
        const files: string[] = [];
        try {
            // External-data-source entities are backed by a remote system (Snowflake/MongoDB/
            // Postgres) and have NO table, view, stored proc, or index in the MJ database. Skip
            // all SQL object generation entirely — including the permissions-only pass, since
            // there is no view/sproc to grant on. (This is the total-skip analogue of the
            // per-object VirtualEntity guards below.)
            if (options.entity.ExternalDataSourceID) {
                return { sql: '', permissionsSQL: '', files };
            }

            // create the directory if it doesn't exist
            if (options.writeFiles && !fs.existsSync(options.directory))
                fs.mkdirSync(options.directory, { recursive: true });

            // now do the same thing for the /schema directory within the provided directory
            const schemaDirectory = path.join(options.directory, options.entity.SchemaName);
            if (options.writeFiles && !fs.existsSync(schemaDirectory))
                fs.mkdirSync(schemaDirectory, { recursive: true }); // create the directory if it doesn't exist

            let sRet: string = ''
            let permissionsSQL: string = ''
            let precomputedTVFSQL = '';
            let precomputedViewSQL = '';
            let precomputedViewPermSQL = '';
            let precomputedViewProbeSQL: string | null = null;
            let precomputedCrudCreateSQL = '';
            let precomputedCrudUpdateSQL = '';
            let precomputedCrudDeleteSQL = '';
            let precomputedFtsSQL = '';
            // Tracks whether the base view SQL differs from what's in the database.
            // When true, we force-log the view, its permissions, and all SPs (which compile the view in)
            // so the migration log script can fully update target databases.
            let baseViewChanged = false;
            // Indexes for Fkeys for the table (skip for virtual entities — views can't have indexes)
            if (!options.onlyPermissions && !options.entity.VirtualEntity){
                // The index file is never forced into the migration log by a base-view change:
                // indexes do not depend on the view, so they follow the same new/modified-entity,
                // missing-index, and forceRegeneration.indexes rules as every other generated object.
                const combinedIndexSQL = this.BuildEntityIndexStatements(options.pool, options.entity).join('\n\n');
                const indexForceLog = this.hasMissingGeneratedIndexes(options.entity, combinedIndexSQL);
                const s = this.GenerateSingleEntitySQLFileHeader(options.entity, 'Index for Foreign Keys')
                    + combinedIndexSQL;
                if (options.writeFiles) {
                    const filePath = path.join(options.directory, this.SQLUtilityObject.getDBObjectFileName('index', options.entity.SchemaName, options.entity.BaseTable, false, true));
                    this.writeFileIfChanged(filePath, s);
                    this.logSQLForNewOrModifiedEntity(
                        options.entity,
                        s,
                        'Index for Foreign Keys for ' + options.entity.BaseTable,
                        options.enableSQLLoggingForNewOrModifiedEntities,
                        indexForceLog
                    );
                    files.push(filePath);
                }
                sRet += s + '\n' + this._dbProvider.BatchSeparator + '\n';
            }

            // BASE VIEW AND RELATED TVFs
            // Generate when the entity has a view for CodeGen to write: either BaseViewGenerated
            // (the ordinary case, writing BaseView) or a LAYERED entity, where BaseViewGenerated is
            // false because the application owns BaseView while CodeGen still writes the inner view
            // underneath it. Gating on BaseViewGenerated alone would leave the custom layer selecting
            // from an object that was never created.
            // forceRegeneration.baseViews only forces regeneration of views CodeGen owns.
            if (!options.onlyPermissions &&
                (options.entity.BaseViewGenerated || options.entity.HasLayeredBaseView) &&
                !options.entity.VirtualEntity) {

                // HIERARCHY & ROOT ID FUNCTIONS (TVFs) + BASE VIEW
                // TVFs must be created BEFORE the view that references them.
                // We defer TVF logging until after baseViewChanged is computed so that
                // TVFs are force-logged to the TempBatchFile whenever the view changes.
                // This prevents "Invalid object name" errors when the view references
                // TVFs that haven't been executed yet (e.g., when soft FKs are newly added).
                const recursiveFKs = this.detectRecursiveForeignKeys(options.entity);
                const tvfEntries: Array<{sql: string, filePath: string, fieldName: string, description: string}> = [];
                if (recursiveFKs.length > 0) {
                    for (const field of recursiveFKs) {
                        const fns = this.getHierarchyFunctionsForField(options.entity, field);
                        for (const fn of fns) {
                            const tvfFilePath = path.join(options.directory, this.SQLUtilityObject.getDBObjectFileName('function', options.entity.SchemaName, fn.functionName, false, true));
                            tvfEntries.push({sql: fn.sql, filePath: tvfFilePath, fieldName: fn.fieldName, description: fn.description});
                            // Add function SQL to output BEFORE the view
                            const piece = fn.sql + '\n' + this._dbProvider.BatchSeparator + '\n';
                            sRet += piece;
                            precomputedTVFSQL += piece;
                        }
                    }
                }

                // Generate the base view (which may reference the TVFs created above)
                const viewPieces = await this.GenerateBaseViewPieces(options.pool, options.entity);
                precomputedViewSQL = viewPieces.viewSQL;
                precomputedViewPermSQL = viewPieces.viewPermSQL;
                precomputedViewProbeSQL = viewPieces.viewProbeSQL ?? null;
                const viewBaseSQL = viewPieces.viewSQL + viewPieces.viewPermSQL;
                const s = this.GenerateSingleEntitySQLFileHeader(options.entity, options.entity.GeneratedViewName) + viewBaseSQL;

                // Compare generated view SQL against what's currently in the database.
                // If the SELECT body differs, force-log just this base view via the forceLog flag
                // so logging stays centralized in logSQLForNewOrModifiedEntity.
                baseViewChanged = await this.checkBaseViewChangedInDB(options.pool, options.entity, s);
                // The alternate-view rebinds are appended after the comparison so they never count
                // as a view change; see appendAlternateBaseViewRebindsForLog.
                const sLogged = this.appendAlternateBaseViewRebindsForLog(options.entity, s);

                // Now log TVFs with baseViewChanged as forceLog, ensuring they're included
                // in TempBatchFile whenever the view that depends on them is also included
                if (options.writeFiles) {
                    for (const tvf of tvfEntries) {
                        this.writeFileIfChanged(tvf.filePath, tvf.sql);
                        this.logSQLForNewOrModifiedEntity(options.entity, tvf.sql, tvf.description, options.enableSQLLoggingForNewOrModifiedEntities, baseViewChanged);
                        files.push(tvf.filePath);
                    }
                }

                const filePath = path.join(options.directory, this.SQLUtilityObject.getDBObjectFileName('view', options.entity.SchemaName, options.entity.GeneratedViewName, false, true));
                if (options.writeFiles) {
                    this.writeFileIfChanged(filePath, sLogged);
                    const viewLogged = this.logSQLForNewOrModifiedEntity(options.entity, sLogged, `Base View SQL for ${options.entity.Name}`, options.enableSQLLoggingForNewOrModifiedEntities, baseViewChanged);
                    if (viewLogged && options.entity.HasLayeredBaseView) {
                        this.layeredEntitiesWithLoggedInnerView.add(options.entity.Name);
                        this.logLayeredOuterViewRefresh(options.entity);
                    }
                    files.push(filePath);
                }
                sRet += sLogged + '\n' + this._dbProvider.BatchSeparator + '\n';
            }
            // always generate permissions for the base view
            const permHeader = this.GenerateSingleEntitySQLFileHeader(options.entity, 'Permissions for ' + options.entity.BaseView);
            const rawPermBody = this.generateViewPermissions(options.entity);
            // Guarded for the same reason as in generateBaseViewPieces: these GRANTs target the
            // application-owned BaseView, which does not exist during a layered entity's bootstrap
            // pass. This copy is what gets written to the permissions FILE and logged into the
            // migration, so leaving it unguarded would fail on other environments even though the
            // executed copy (generateCustomBaseViewRefreshAndPermissions, below) is guarded.
            const altPermBody = this.generateAlternateBaseViewsPermissionsSQL(options.entity);
            const disabledCrudBody = this.generateDisabledCRUDPermissions(options.entity);
            const permBody = (options.entity.HasLayeredBaseView && rawPermBody.trim().length > 0
                ? '\n' + this.guardOnApplicationOwnedView(options.entity, rawPermBody.trim())
                : rawPermBody) + altPermBody + (disabledCrudBody.length > 0 ? '\n' + disabledCrudBody : '');
            const s = permHeader + permBody;
            if (s.length > 0)
                permissionsSQL += s + '\n' + this._dbProvider.BatchSeparator + '\n';
            if (options.writeFiles) {
                const filePath = path.join(options.directory, this.SQLUtilityObject.getDBObjectFileName('view', options.entity.SchemaName, options.entity.BaseView, true, true));
                this.writeFileIfChanged(filePath, s);
                this.logSQLForNewOrModifiedEntity(options.entity, s, `Base View Permissions SQL for ${options.entity.Name}`, options.enableSQLLoggingForNewOrModifiedEntities, baseViewChanged);
                files.push(filePath);
            }

            // now, append the permissions to the return string IF we did NOT generate the base view - because if we generated the base view, that
            // means we already generated the permissions for it above and it is part of sRet already, but we always save it to a file, (per above line)
            // Pass the RAW body: generateCustomBaseViewRefreshAndPermissions applies the layered-view
            // guard itself. Passing the already-guarded file copy wrapped the GRANTs twice — harmless
            // inside SQL Server's sp_executesql literal, but on PostgreSQL the inner
            // `DO $if_view_exists$` reuses the outer dollar-quote tag and the script fails to parse.
            if (!options.entity.BaseViewGenerated) {
                sRet += this.generateCustomBaseViewRefreshAndPermissions(options.entity, permHeader, rawPermBody);
            }

            // CREATE SP
            if (options.entity.AllowCreateAPI && !options.entity.VirtualEntity) {
                const spName: string = this.GetSPName(options.entity, SPType.Create);
                // Recomputed with the generated body below, so drift from the live definition counts too.
                let routineForceLog = this.forceLogForRoutine(options.entity, spName, baseViewChanged);
                // Only generate if spCreateGenerated is true (respects custom SPs where it's false)
                // forceRegeneration only forces regeneration of SPs where spCreateGenerated=true
                if (!options.onlyPermissions && options.entity.spCreateGenerated) {
                    // generate the create SP
                    precomputedCrudCreateSQL = this.generateSPCreate(options.entity);
                    const s = this.GenerateSingleEntitySQLFileHeader(options.entity, spName) + precomputedCrudCreateSQL;
                    if (options.writeFiles) {
                        const filePath = path.join(options.directory, this.SQLUtilityObject.getDBObjectFileName('sp', options.entity.SchemaName, spName, false, true))
                        this.writeFileIfChanged(filePath, s);
                        routineForceLog = this.forceLogForRoutine(options.entity, spName, baseViewChanged, s);
                        this.logSQLForNewOrModifiedEntity(options.entity, s, `spCreate SQL for ${options.entity.Name}`, options.enableSQLLoggingForNewOrModifiedEntities, routineForceLog);
                        files.push(filePath);
                    }
                    sRet += s + '\n' + this._dbProvider.BatchSeparator + '\n';
                }
                const s = this.generateSPPermissions(options.entity, spName, SPType.Create) + '\n\n';
                if (s.length > 0)
                    permissionsSQL += s + '\n' + this._dbProvider.BatchSeparator + '\n';
                if (options.writeFiles) {
                    const filePath = path.join(options.directory, this.SQLUtilityObject.getDBObjectFileName('sp', options.entity.SchemaName, spName, true, true))
                    this.writeFileIfChanged(filePath, s);
                    this.logSQLForNewOrModifiedEntity(options.entity, s, `spCreate Permissions for ${options.entity.Name}`, options.enableSQLLoggingForNewOrModifiedEntities, routineForceLog);
                    files.push(filePath);
                }

                // now, append the permissions to the return string IF we did NOT generate the proc - because if we generated the proc, that
                // means we already generated the permissions for it above and it is part of sRet already, but we always save it to a file, (per above line)
                if (!options.entity.spCreateGenerated)
                    sRet += s + '\n' + this._dbProvider.BatchSeparator + '\n';
            }

            // UPDATE SP
            if (options.entity.AllowUpdateAPI && !options.entity.VirtualEntity) {
                const spName: string = this.GetSPName(options.entity, SPType.Update);
                // Recomputed with the generated body below, so drift from the live definition counts too.
                let routineForceLog = this.forceLogForRoutine(options.entity, spName, baseViewChanged);
                // Only generate if spUpdateGenerated is true (respects custom SPs where it's false)
                // forceRegeneration only forces regeneration of SPs where spUpdateGenerated=true
                if (!options.onlyPermissions && options.entity.spUpdateGenerated) {
                    // generate the update SP
                    precomputedCrudUpdateSQL = this.generateSPUpdate(options.entity);
                    const s = this.GenerateSingleEntitySQLFileHeader(options.entity, spName) + precomputedCrudUpdateSQL;
                    if (options.writeFiles) {
                        const filePath = path.join(options.directory, this.SQLUtilityObject.getDBObjectFileName('sp', options.entity.SchemaName, spName, false, true))
                        this.writeFileIfChanged(filePath, s);
                        routineForceLog = this.forceLogForRoutine(options.entity, spName, baseViewChanged, s);
                        this.logSQLForNewOrModifiedEntity(options.entity, s, `spUpdate SQL for ${options.entity.Name}`, options.enableSQLLoggingForNewOrModifiedEntities, routineForceLog);
                        files.push(filePath);
                    }
                    sRet += s + '\n' + this._dbProvider.BatchSeparator + '\n';
                }
                const s = this.generateSPPermissions(options.entity, spName, SPType.Update) + '\n\n';
                if (s.length > 0)
                    permissionsSQL += s + '\n' + this._dbProvider.BatchSeparator + '\n';
                if (options.writeFiles) {
                    const filePath = path.join(options.directory, this.SQLUtilityObject.getDBObjectFileName('sp', options.entity.SchemaName, spName, true, true));
                    this.writeFileIfChanged(filePath, s);
                    this.logSQLForNewOrModifiedEntity(options.entity, s, `spUpdate Permissions for ${options.entity.Name}`, options.enableSQLLoggingForNewOrModifiedEntities, routineForceLog);
                    files.push(filePath);
                }

                // now, append the permissions to the return string IF we did NOT generate the proc - because if we generated the proc, that
                // means we already generated the permissions for it above and it is part of sRet already, but we always save it to a file, (per above line)
                if (!options.entity.spUpdateGenerated)
                    sRet += s + '\n' + this._dbProvider.BatchSeparator + '\n';
            }

            // DELETE SP
            if (options.entity.AllowDeleteAPI && !options.entity.VirtualEntity) {
                const spName: string = this.GetSPName(options.entity, SPType.Delete);
                // Recomputed with the generated body below, so drift from the live definition counts too.
                let routineForceLog = this.forceLogForRoutine(options.entity, spName, baseViewChanged);
                // Only generate if spDeleteGenerated is true (respects custom SPs where it's false)
                // OR if this entity has cascade delete dependencies that require regeneration
                // forceRegeneration only forces regeneration of SPs where spDeleteGenerated=true
                if (!options.onlyPermissions &&
                    (options.entity.spDeleteGenerated ||
                     this.entitiesNeedingDeleteSPRegeneration.has(options.entity.ID))) {
                    // generate the delete SP
                    if (this.entitiesNeedingDeleteSPRegeneration.has(options.entity.ID)) {
                        logStatus(`  Regenerating ${spName} due to cascade dependency changes`);
                    }
                    precomputedCrudDeleteSQL = await this.generateSPDelete(options.entity, options.pool);
                    const s = this.GenerateSingleEntitySQLFileHeader(options.entity, spName) + precomputedCrudDeleteSQL;
                    if (options.writeFiles) {
                        const filePath = path.join(options.directory, this.SQLUtilityObject.getDBObjectFileName('sp', options.entity.SchemaName, spName, false, true))
                        this.writeFileIfChanged(filePath, s);
                        routineForceLog = this.forceLogForRoutine(options.entity, spName, baseViewChanged, s);
                        this.logSQLForNewOrModifiedEntity(options.entity, s, `spDelete SQL for ${options.entity.Name}`, options.enableSQLLoggingForNewOrModifiedEntities, routineForceLog);
                        files.push(filePath);
                    }
                    sRet += s + '\n' + this._dbProvider.BatchSeparator + '\n';
                }
                const s = this.generateSPPermissions(options.entity, spName, SPType.Delete) + '\n\n';
                if (s.length > 0)
                    permissionsSQL += s + '\n' + this._dbProvider.BatchSeparator + '\n';
                if (options.writeFiles) {
                    const filePath = path.join(options.directory, this.SQLUtilityObject.getDBObjectFileName('sp', options.entity.SchemaName, spName, true, true));
                    this.writeFileIfChanged(filePath, s);
                    this.logSQLForNewOrModifiedEntity(options.entity, s, `spDelete Permissions for ${options.entity.Name}`, options.enableSQLLoggingForNewOrModifiedEntities, routineForceLog);
                    files.push(filePath);
                }

                // now, append the permissions to the return string IF we did NOT generate the proc - because if we generated the proc, that
                // means we already generated the permissions for it above and it is part of sRet already, but we always save it to a file, (per above line)
                if (!options.entity.spDeleteGenerated)
                    sRet += s + '\n' + this._dbProvider.BatchSeparator + '\n';
            }

            // check to see if the options.entity supports full text search or not
            if (options.entity.FullTextSearchEnabled || (configInfo.forceRegeneration?.enabled && configInfo.forceRegeneration?.fullTextSearch)) {
                // always generate the code so we can get the function name from the below function call
                const ft = await this.GenerateEntityFullTextSearchSQL(options.pool, options.entity);
                if (!options.onlyPermissions) {
                    if (options.entity.FullTextSearchEnabled && !options.entity.VirtualEntity) {
                        precomputedFtsSQL = ft.sql;
                    }
                    // only write the actual sql out if we're not only generating permissions
                    const filePath = path.join(options.directory, this.SQLUtilityObject.getDBObjectFileName('full_text_search_function', options.entity.SchemaName, options.entity.BaseTable, false, true));
                    if (options.writeFiles) {
                        this.writeFileIfChanged(filePath, ft.sql);
                        this.logSQLForNewOrModifiedEntity(options.entity, ft.sql, `Full Text Search SQL for ${options.entity.Name}`, options.enableSQLLoggingForNewOrModifiedEntities);
                        files.push(filePath);
                    }
                    sRet += ft.sql + '\n' + this._dbProvider.BatchSeparator + '\n';
                }

                const sP = this.generateFullTextSearchFunctionPermissions(options.entity, ft.functionName) + '\n\n';
                if (sP.length > 0)
                    permissionsSQL += sP + '\n' + this._dbProvider.BatchSeparator + '\n';

                const filePath = path.join(options.directory, this.SQLUtilityObject.getDBObjectFileName('full_text_search_function', options.entity.SchemaName, options.entity.BaseTable, true, true));
                if (options.writeFiles) {
                    this.writeFileIfChanged(filePath, sP);
                    this.logSQLForNewOrModifiedEntity(options.entity, sP, `Full Text Search Permissions for ${options.entity.Name}`, options.enableSQLLoggingForNewOrModifiedEntities);
                    files.push(filePath);
                }

                // now, append the permissions to the return string IF we did NOT generate the function - because if we generated the function, that
                // means we already generated the permissions for it above and it is part of sRet already, but we always save it to a file, (per above line)
                if (!options.entity.FullTextSearchFunctionGenerated)
                    sRet += sP + '\n' + this._dbProvider.BatchSeparator + '\n';
            }

            const phasedSQL: PrecomputedEntityPhasedSQL | undefined = options.onlyPermissions ? undefined : {
                TvfSQL: precomputedTVFSQL,
                ViewSQL: precomputedViewSQL,
                CrudCreateSQL: precomputedCrudCreateSQL,
                CrudUpdateSQL: precomputedCrudUpdateSQL,
                CrudDeleteSQL: options.entity.spDeleteGenerated ? precomputedCrudDeleteSQL : '',
                FtsSQL: precomputedFtsSQL,
                ViewPermSQL: precomputedViewPermSQL,
                ViewProbeSQL: precomputedViewProbeSQL,
            };

            return {sql: sRet, permissionsSQL: permissionsSQL, files: files, phasedSQL};
        }
        catch (err) {
            logError(err as string)
            return null!;
        }
    }

    /** @deprecated Use {@link GenerateSingleEntitySQLToSeparateFiles}. */
    public async generateSingleEntitySQLToSeparateFiles(options: {
        pool: CodeGenConnection, 
        entity: EntityInfo, 
        directory: string, 
        onlyPermissions: boolean, 
        writeFiles: boolean, 
        skipExecution: boolean, 
        enableSQLLoggingForNewOrModifiedEntities?: boolean
    }): Promise<{sql: string, permissionsSQL: string, files: string[], phasedSQL?: PrecomputedEntityPhasedSQL}> {
      return this.GenerateSingleEntitySQLToSeparateFiles(options);
    }

    public GetSPName(entity: EntityInfo, type: SPType): string {
        return this._dbProvider.getCRUDRoutineName(entity, type as 'Create' | 'Update' | 'Delete');
    }

    /** @deprecated Use {@link GetSPName}. */
    public getSPName(entity: EntityInfo, type: SPType): string {
      return this.GetSPName(entity, type);
    }

    /**
     * Snapshot every CRUD routine currently in the database (one query) so
     * generate-and-log can force-emit CREATE PROC for objects that vanished
     * without the entity landing on newEntityList/modifiedEntityList, or whose
     * return-row mode (`SaveReturnMode`) changed via `mj sync push`.
     */
    protected async loadExistingRoutines(pool: CodeGenConnection, entities: EntityInfo[]): Promise<void> {
        this.existingRoutines = new Set<string>();
        this.existingRoutineDefinitions = null;
        const schemas = [...new Set(entities.map((e) => e.SchemaName).filter((s) => !!s))];
        const sql = this._dbProvider.getRoutineNamesBySchemaSQL(schemas);
        if (!sql || !sql.trim()) {
            return;
        }
        try {
            const result = await pool.query(sql);
            for (const row of result.recordset ?? []) {
                const schemaName = String(row.schema_name ?? '').toLowerCase();
                const routineName = String(row.routine_name ?? '').toLowerCase();
                if (schemaName && routineName) {
                    this.existingRoutines.add(`${schemaName}.${routineName}`);
                }
            }

            if (this._dbProvider.PlatformKey === 'sqlserver' && schemas.length > 0) {
                const inList = schemas.map((s) => `'${s.replace(/'/g, "''")}'`).join(', ');
                const defResult = await pool.query(
                    `SELECT s.name AS schema_name, p.name AS routine_name, OBJECT_DEFINITION(p.object_id) AS routine_definition ` +
                    `FROM sys.procedures p INNER JOIN sys.schemas s ON s.schema_id = p.schema_id WHERE s.name IN (${inList})`
                );
                this.existingRoutineDefinitions = new Map<string, string>();
                for (const row of defResult.recordset ?? []) {
                    const schemaName = String(row.schema_name ?? '').toLowerCase();
                    const routineName = String(row.routine_name ?? '').toLowerCase();
                    const routineDef = row.routine_definition != null ? String(row.routine_definition) : '';
                    if (schemaName && routineName && routineDef) {
                        this.existingRoutineDefinitions.set(`${schemaName}.${routineName}`, routineDef);
                    }
                }
            }
        } catch (e) {
            LogWarning(`Could not load existing CRUD routines (missing-proc self-heal disabled this run): ${e instanceof Error ? e.message : String(e)}`);
            this.existingRoutines = null;
            this.existingRoutineDefinitions = null;
        }
    }

    /**
     * Snapshot base view definitions (SQL Server) or column sets (PostgreSQL) in one bulk query
     * so `checkBaseViewChangedInDB` / `checkBaseViewColumnsChangedPG` perform O(1) in-memory checks
     * without 400+ per-entity database queries.
     */
    protected async loadExistingBaseViews(pool: CodeGenConnection, entities: EntityInfo[]): Promise<void> {
        this.existingBaseViewDefinitions = null;
        this.existingBaseViewColumnsPG = null;

        const schemas = [...new Set(entities.map((e) => e.SchemaName).filter((s) => !!s))];
        if (schemas.length === 0) {
            return;
        }

        const inList = schemas.map((s) => `'${s.replace(/'/g, "''")}'`).join(', ');

        try {
            if (this._dbProvider.PlatformKey === 'postgresql' || configInfo.dbPlatform === 'postgresql') {
                const sql = `SELECT table_schema, table_name, column_name FROM information_schema.columns WHERE table_schema IN (${inList})`;
                const result = await pool.query(sql);
                const colsMap = new Map<string, Set<string>>();
                for (const row of (result.recordset ?? []) as Array<{ table_schema?: string; table_name?: string; column_name?: string }>) {
                    const schema = String(row.table_schema ?? '').toLowerCase();
                    const table = String(row.table_name ?? '').toLowerCase();
                    const col = String(row.column_name ?? '').toLowerCase();
                    if (schema && table && col) {
                        const key = `${schema}.${table}`;
                        let set = colsMap.get(key);
                        if (!set) {
                            set = new Set<string>();
                            colsMap.set(key, set);
                        }
                        set.add(col);
                    }
                }
                this.existingBaseViewColumnsPG = colsMap;
            } else if (this._dbProvider.PlatformKey === 'sqlserver') {
                const sql = `SELECT s.name AS schema_name, v.name AS view_name, OBJECT_DEFINITION(v.object_id) AS view_definition ` +
                            `FROM sys.views v INNER JOIN sys.schemas s ON s.schema_id = v.schema_id WHERE s.name IN (${inList})`;
                const result = await pool.query(sql);
                const defsMap = new Map<string, string>();
                for (const row of (result.recordset ?? []) as Array<{ schema_name?: string; view_name?: string; view_definition?: string | null }>) {
                    const schema = String(row.schema_name ?? '').toLowerCase();
                    const view = String(row.view_name ?? '').toLowerCase();
                    const def = row.view_definition != null ? String(row.view_definition) : '';
                    if (schema && view && def) {
                        defsMap.set(`${schema}.${view}`, def);
                    }
                }
                this.existingBaseViewDefinitions = defsMap;
            }
        } catch (e) {
            LogWarning(`Could not preload existing base view definitions: ${e instanceof Error ? e.message : String(e)}`);
            this.existingBaseViewDefinitions = null;
            this.existingBaseViewColumnsPG = null;
        }
    }

    /**
     * Snapshot existing indexes and their ordered key columns for all schemas in scope in one bulk
     * query so {@link hasMissingGeneratedIndexes} can detect auto-generated FK / soft-PK indexes
     * that do not yet exist in the database (for example, after `mj sync push` sets
     * `EntityIDFieldName` on an existing table) without falsely flagging indexes already covered
     * by an unfiltered, enabled, non-hypothetical index leading with the same key columns.
     */
    protected async loadExistingIndexes(pool: CodeGenConnection, entities: EntityInfo[]): Promise<void> {
        this.existingIndexes = null;
        this.existingIndexKeyColumns = null;
        const schemas = [...new Set(entities.map((e) => e.SchemaName).filter((s) => !!s))];
        const sql = this._dbProvider.GetIndexNamesBySchemaSQL(schemas);
        if (!sql || !sql.trim()) {
            return;
        }
        try {
            const result = await pool.query(sql);
            const rows = (result.recordset ?? []) as ExistingIndexCatalogRow[];
            const { indexNames, keyColumnsByTable } = this.parseExistingIndexCatalogRows(rows);
            this.existingIndexes = indexNames;
            this.existingIndexKeyColumns = keyColumnsByTable;
        } catch (e) {
            LogWarning(`Could not load existing index names (missing-index self-heal disabled this run): ${e instanceof Error ? e.message : String(e)}`);
            this.existingIndexes = null;
            this.existingIndexKeyColumns = null;
        }
    }

    /**
     * Groups catalog index rows into exact-name keys (`schema.table.index`) and per-table ordered
     * key-column lists for unfiltered, enabled, non-hypothetical indexes.
     */
    private parseExistingIndexCatalogRows(rows: ExistingIndexCatalogRow[]): {
        indexNames: Set<string>;
        keyColumnsByTable: Map<string, Array<Array<string | null>>>;
    } {
        const indexNames = new Set<string>();
        const perIndex = new Map<string, { tableKey: string; columnsByOrdinal: Map<number, string | null> }>();

        for (const row of rows) {
            const schemaName = String(row.schema_name ?? '').trim().toLowerCase();
            const tableName = String(row.table_name ?? '').trim().toLowerCase();
            const indexName = String(row.index_name ?? '').trim().toLowerCase();
            if (!schemaName || !tableName || !indexName) {
                continue;
            }
            const isHypothetical = this.toCatalogBoolean(row.is_hypothetical);
            const tableKey = `${schemaName}.${tableName}`;
            const indexKey = `${tableKey}.${indexName}`;
            if (!isHypothetical) {
                indexNames.add(indexKey);
            }
            const isCoveringCandidate = !isHypothetical
                && !this.toCatalogBoolean(row.has_filter)
                && !this.toCatalogBoolean(row.is_disabled);
            if (!isCoveringCandidate || row.key_ordinal == null) {
                continue;
            }
            const ordinal = Number(row.key_ordinal);
            if (!Number.isInteger(ordinal) || ordinal < 1) {
                continue;
            }
            let entry = perIndex.get(indexKey);
            if (!entry) {
                entry = { tableKey, columnsByOrdinal: new Map<number, string | null>() };
                perIndex.set(indexKey, entry);
            }
            const colName = row.column_name == null ? null : (String(row.column_name).trim().toLowerCase() || null);
            entry.columnsByOrdinal.set(ordinal, colName);
        }

        return { indexNames, keyColumnsByTable: this.buildKeyColumnsByTable(perIndex) };
    }

    /** Converts per-index ordinal maps into dense 0-based arrays grouped by `schema.table`. */
    private buildKeyColumnsByTable(
        perIndex: Map<string, { tableKey: string; columnsByOrdinal: Map<number, string | null> }>
    ): Map<string, Array<Array<string | null>>> {
        const keyColumnsByTable = new Map<string, Array<Array<string | null>>>();
        for (const { tableKey, columnsByOrdinal } of perIndex.values()) {
            if (columnsByOrdinal.size === 0) {
                continue;
            }
            let maxOrdinal = 0;
            for (const ord of columnsByOrdinal.keys()) {
                if (ord > maxOrdinal) {
                    maxOrdinal = ord;
                }
            }
            const ordered: Array<string | null> = [];
            for (let pos = 1; pos <= maxOrdinal; pos++) {
                ordered.push(columnsByOrdinal.get(pos) ?? null);
            }
            let tableList = keyColumnsByTable.get(tableKey);
            if (!tableList) {
                tableList = [];
                keyColumnsByTable.set(tableKey, tableList);
            }
            tableList.push(ordered);
        }
        return keyColumnsByTable;
    }

    private toCatalogBoolean(value: boolean | number | string | null | undefined): boolean {
        if (typeof value === 'boolean') return value;
        if (typeof value === 'number') return value !== 0;
        if (typeof value === 'string') return value === '1' || value.trim().toLowerCase() === 'true';
        return false;
    }

    /**
     * Returns true when `generatedIndexSQL` declares at least one `CREATE ... INDEX` that is
     * neither present by exact name in {@link existingIndexes} nor covered by an existing
     * unfiltered, enabled, non-hypothetical index on `entity`'s table whose leading key columns
     * match the generated index's key columns in exact ordinal order.
     */
    protected hasMissingGeneratedIndexes(entity: EntityInfo, generatedIndexSQL: string): boolean {
        if (!this.existingIndexes || !generatedIndexSQL || !generatedIndexSQL.trim()) {
            return false;
        }
        const indexSpecs = this.extractGeneratedIndexSpecs(generatedIndexSQL);
        if (indexSpecs.length === 0) {
            return false;
        }
        const tableKey = `${entity.SchemaName}.${entity.BaseTable}`.toLowerCase();
        return indexSpecs.some((spec) => !this.isGeneratedIndexSatisfied(tableKey, spec));
    }

    private isGeneratedIndexSatisfied(tableKey: string, spec: GeneratedIndexSpec): boolean {
        if (this.existingIndexes?.has(`${tableKey}.${spec.Name.toLowerCase()}`)) {
            return true;
        }
        if (spec.KeyColumns.length === 0) {
            return false;
        }
        const tableIndexes = this.existingIndexKeyColumns?.get(tableKey);
        if (!tableIndexes || tableIndexes.length === 0) {
            return false;
        }
        const required = spec.KeyColumns.map((col) => col.toLowerCase());
        return tableIndexes.some((existingCols) => this.indexCoversLeadingColumns(existingCols, required));
    }

    private indexCoversLeadingColumns(existingCols: ReadonlyArray<string | null>, requiredCols: ReadonlyArray<string>): boolean {
        if (existingCols.length < requiredCols.length) {
            return false;
        }
        for (let i = 0; i < requiredCols.length; i++) {
            if (existingCols[i] !== requiredCols[i]) {
                return false;
            }
        }
        return true;
    }

    /**
     * Extracts index names and ordered key columns from generated
     * `CREATE [UNIQUE] [CLUSTERED|NONCLUSTERED] INDEX [IF NOT EXISTS] <name> ON <table> (<cols>)`
     * statements.
     */
    protected extractGeneratedIndexSpecs(generatedIndexSQL: string): GeneratedIndexSpec[] {
        const specs: GeneratedIndexSpec[] = [];
        const stripped = generatedIndexSQL.replace(/^\s*--.*$/gm, '');
        const pattern = /\bCREATE\s+(?:UNIQUE\s+)?(?:(?:CLUSTERED|NONCLUSTERED)\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:\[((?:[^\]]|\]\])+)\]|"((?:[^"]|"")+)"|([A-Za-z0-9_$#]+))(?:\s+ON\s+[^(;]+?\(([^)]*)\))?/gi;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(stripped)) !== null) {
            const rawName = match[1]?.replace(/\]\]/g, ']') ?? match[2]?.replace(/""/g, '"') ?? match[3];
            if (rawName) {
                const keyColumns = match[4] ? this.parseIndexKeyColumns(match[4]) : [];
                specs.push({ Name: rawName, KeyColumns: keyColumns });
            }
        }
        return specs;
    }

    /** Parses a comma-separated index key column list into unquoted column names in ordinal order. */
    private parseIndexKeyColumns(columnListSQL: string): string[] {
        const columns: string[] = [];
        for (const rawPart of columnListSQL.split(',')) {
            const part = rawPart.trim();
            if (!part) {
                return [];
            }
            const colMatch = /^(?:\[((?:[^\]]|\]\])+)\]|"((?:[^"]|"")+)"|([A-Za-z_][A-Za-z0-9_$#]*))(?:\s+(?:ASC|DESC))?(?:\s+NULLS\s+(?:FIRST|LAST))?$/i.exec(part);
            if (!colMatch) {
                return [];
            }
            const colName = colMatch[1]?.replace(/\]\]/g, ']') ?? colMatch[2]?.replace(/""/g, '"') ?? colMatch[3];
            if (!colName) {
                return [];
            }
            columns.push(colName);
        }
        return columns;
    }

    /**
     * Extracts index names from generated `CREATE [UNIQUE] [CLUSTERED|NONCLUSTERED] INDEX [IF NOT EXISTS] <name>` statements.
     */
    protected extractGeneratedIndexNames(generatedIndexSQL: string): string[] {
        return this.extractGeneratedIndexSpecs(generatedIndexSQL).map((spec) => spec.Name);
    }

    protected isRoutineMissing(schema: string, routineName: string): boolean {
        if (!this.existingRoutines) {
            return false;
        }
        return !this.existingRoutines.has(`${schema}.${routineName}`.toLowerCase());
    }

    /**
     * Returns true when `spCreate` or `spUpdate` in the database was generated under a different
     * `SaveReturnMode` (`'full'` vs `'datestamps_only'`) than the entity's current metadata.
     * This ensures that when `Entity.Configuration.SaveReturnMode` is updated via `mj sync push`,
     * the subsequent `mj codegen` run automatically logs and executes the updated stored procedures.
     */
    protected isRoutineSaveReturnModeChanged(entity: EntityInfo, routineName: string): boolean {
        if (!this.existingRoutineDefinitions || !entity.BaseView) {
            return false;
        }
        const createSpName = this.GetSPName(entity, SPType.Create).toLowerCase();
        const updateSpName = this.GetSPName(entity, SPType.Update).toLowerCase();
        const lowerRoutine = routineName.toLowerCase();
        if (lowerRoutine !== createSpName && lowerRoutine !== updateSpName) {
            return false;
        }
        const def = this.existingRoutineDefinitions.get(`${entity.SchemaName}.${routineName}`.toLowerCase());
        if (!def) {
            return false;
        }
        const selectsFromBaseView = def.toLowerCase().includes(`[${entity.BaseView.toLowerCase()}]`);
        const isCreateRoutine = lowerRoutine === createSpName;
        if (IsDatestampsOnlyReturnMode(entity.SaveReturnMode, isCreateRoutine)) {
            return selectsFromBaseView;
        }
        return !selectsFromBaseView;
    }

    /**
     * Returns true when the live definition of the entity's spCreate / spUpdate / spDelete differs
     * from `generatedSQL`, the body CodeGen generated for it this run, after both are normalized by
     * the provider (comments, header, DROP batch, `GO` and whitespace removed).
     *
     * This catches drift that never reaches the new/modified entity lists: a column default or type
     * synced by `R__RefreshMetadata` before CodeGen ran (#5636), or a cascade target whose column a
     * migration dropped together with its EntityField row (#3343). Returns false when the live
     * definitions were not loaded (PostgreSQL, or the catalog query failed), when the routine is
     * missing (handled by {@link isRoutineMissing}), or when either side cannot be normalized.
     */
    protected isRoutineDefinitionDrifted(entity: EntityInfo, routineName: string, generatedSQL: string): boolean {
        if (!this.existingRoutineDefinitions || !generatedSQL) {
            return false;
        }
        const lowerRoutine = routineName.toLowerCase();
        const crudNames = [SPType.Create, SPType.Update, SPType.Delete].map(t => this.GetSPName(entity, t).toLowerCase());
        if (!crudNames.includes(lowerRoutine)) {
            return false;
        }
        const key = `${entity.SchemaName}.${routineName}`.toLowerCase();
        const liveDefinition = this.existingRoutineDefinitions.get(key);
        if (!liveDefinition) {
            return false;
        }
        const generated = this._dbProvider.NormalizeRoutineDefinitionForComparison(generatedSQL);
        const live = this._dbProvider.NormalizeRoutineDefinitionForComparison(liveDefinition);
        if (generated === null || live === null) {
            return false;
        }
        if (generated !== live) {
            this.driftedRoutines.add(key);
            return true;
        }
        return false;
    }

    /**
     * Whether a CRUD routine's SQL must be logged and executed regardless of the new/modified lists.
     * `generatedSQL`, when given, is the body generated this run and enables the live-definition drift
     * check ({@link isRoutineDefinitionDrifted}).
     */
    protected forceLogForRoutine(entity: EntityInfo, routineName: string, baseViewChanged: boolean, generatedSQL?: string): boolean {
        return baseViewChanged ||
               this.isRoutineMissing(entity.SchemaName, routineName) ||
               this.isRoutineSaveReturnModeChanged(entity, routineName) ||
               (generatedSQL !== undefined && this.isRoutineDefinitionDrifted(entity, routineName, generatedSQL));
    }

    /** Logs the CRUD routines that were regenerated because their live definition had drifted. */
    protected reportDriftedRoutines(): void {
        if (this.driftedRoutines.size === 0) {
            return;
        }
        const names = [...this.driftedRoutines].sort();
        const shown = names.slice(0, 20).map(n => `  - ${n}`).join('\n');
        const more = names.length > 20 ? `\n  … and ${names.length - 20} more` : '';
        logStatus(`Regenerated ${names.length} CRUD routine(s) whose live definition differed from the generated body:\n${shown}${more}`);
    }

    public GetEntityPermissionFileNames(entity: EntityInfo): string[] {
        const files = [];
        // all entities have a base view - and we always generate permissions for the base view even if not generated base view
        files.push(this.SQLUtilityObject.getDBObjectFileName('view', entity.SchemaName, entity.BaseView, true, true));

        // only add the SP files if the entity is not a virtual entity
        if (!entity.VirtualEntity) {
            // only add each SP file if the Allow flags are set to true, doesn't matter if the SPs are generated or not, we always generate permissions
            if (entity.AllowCreateAPI)
                files.push(this.SQLUtilityObject.getDBObjectFileName('sp', entity.SchemaName, this.GetSPName(entity, SPType.Create), true, true));
            if (entity.AllowUpdateAPI)
                files.push(this.SQLUtilityObject.getDBObjectFileName('sp', entity.SchemaName, this.GetSPName(entity, SPType.Update), true, true));
            if (entity.AllowDeleteAPI)
                files.push(this.SQLUtilityObject.getDBObjectFileName('sp', entity.SchemaName, this.GetSPName(entity, SPType.Delete), true, true));
        }
        if (entity.FullTextSearchEnabled)
            files.push(this.SQLUtilityObject.getDBObjectFileName('full_text_search_function', entity.SchemaName, entity.BaseTable, true, true));

        return files;
    }

    /** @deprecated Use {@link GetEntityPermissionFileNames}. */
    public getEntityPermissionFileNames(entity: EntityInfo): string[] {
      return this.GetEntityPermissionFileNames(entity);
    }


    /**
     * Deprecated - do not use
     * @deprecated
     * @param ds 
     * @param entity 
     * @returns 
     */
    public async generateEntitySQL(pool: CodeGenConnection, entity: EntityInfo): Promise<string> {
        let sOutput: string = ''
        if (entity.BaseViewGenerated && !entity.VirtualEntity)
            // generated the base view (GenerateBaseViewPieces already appends view + disabled-CRUD permissions)
            sOutput += await this.GenerateBaseView(pool, entity) + '\n\n';
        else {
            // still generate the permissions for the view even if a custom view
            const disabledCrud = this.generateDisabledCRUDPermissions(entity);
            sOutput += this.generateViewPermissions(entity) + (disabledCrud.length > 0 ? '\n' + disabledCrud : '') + '\n\n';
        }

        if (entity.AllowCreateAPI && !entity.VirtualEntity) {
            if (entity.spCreateGenerated)
                // generated SP, will include permissions
                sOutput += this.generateSPCreate(entity) + '\n\n';
            else
                // custom SP, still generate the permissions
                sOutput += this.generateSPPermissions(entity, entity.spCreate, SPType.Create) + '\n\n';
        }

        if (entity.AllowUpdateAPI && !entity.VirtualEntity) {
            if (entity.spUpdateGenerated)
                // generated SP, will include permissions
                sOutput += this.generateSPUpdate(entity) + '\n\n';
            else
                // custom SP, still generate the permissions
                sOutput += this.generateSPPermissions(entity, entity.spUpdate, SPType.Update) + '\n\n';
        }

        if (entity.AllowDeleteAPI && !entity.VirtualEntity) {
            if (entity.spDeleteGenerated)
                // generated SP, will include permissions
                sOutput += await this.generateSPDelete(entity, pool) + '\n\n';
            else
                // custom SP, still generate the permissions
                sOutput += this.generateSPPermissions(entity, entity.spDelete, SPType.Delete) + '\n\n';
        }

        // check to see if the entity supports full text search or not
        if (entity.FullTextSearchEnabled) {
            sOutput += await this.GenerateEntityFullTextSearchSQL(pool, entity) + '\n\n';
        }
        return sOutput
    }

    async GenerateEntityFullTextSearchSQL(pool: CodeGenConnection, entity: EntityInfo): Promise<{sql: string, functionName: string}> {
        const searchFields = entity.Fields.filter(f => f.FullTextSearchEnabled);
        
        // Validate search fields exist when needed
        if (entity.FullTextIndexGenerated && searchFields.length === 0)
            throw new Error(`FullTextIndexGenerated is true for entity ${entity.Name}, but no fields are marked as FullTextSearchEnabled`);
        if (entity.FullTextSearchFunctionGenerated && searchFields.length === 0)
            throw new Error(`FullTextSearchFunctionGenerated is true for entity ${entity.Name}, but no fields are marked as FullTextSearchEnabled`);

        // Get the primary key index name — but ONLY for a provider whose full-text DDL actually
        // embeds it. `GetEntityPrimaryKeyIndexName` THROWS when the table has no PRIMARY KEY
        // constraint, and on PostgreSQL that is a legitimate shape: MJ's primary key can be a soft
        // key declared in metadata only. Asking unconditionally turned a SQL-Server requirement
        // (`CREATE FULLTEXT INDEX … KEY INDEX <name>`) into a precondition that no such table can
        // satisfy, so full-text search could never be generated for it — on a platform that builds
        // a GIN index over a tsvector and never looks at the name.
        let primaryKeyIndexName = '';
        if (entity.FullTextIndexGenerated && this._dbProvider.FullTextIndexNeedsPrimaryKeyIndexName) {
            primaryKeyIndexName = await this.GetEntityPrimaryKeyIndexName(pool, entity);
        }

        // Say what enabling full-text search costs, at the one moment the person who enabled it is
        // still in the room. The objects below are charged on every write to the table from here on
        // and are not removed by turning the entity's flags back off.
        const costDisclosure = this._dbProvider.FullTextSearchCostDisclosure(entity, searchFields);
        if (costDisclosure) {
            LogWarning(`   > ${costDisclosure}`);
        }

        // Delegate SQL generation to the provider FIRST — the provider owns the
        // platform's naming scheme, and the name it used is what actually exists
        // in the database. PostgreSQL creates `fn_search_<snake(BaseTable)>`;
        // deriving the name here instead (the SQL Server `fnSearch<CodeName>`
        // form) recorded a function that never exists on PG, and runtime search
        // then called a name that was never created.
        const result = this._dbProvider.generateFullTextSearch(entity, searchFields, primaryKeyIndexName);

        const functionName = result.functionName && result.functionName.length > 0
            ? result.functionName
            : (entity.FullTextSearchFunction && entity.FullTextSearchFunction.length > 0
                ? entity.FullTextSearchFunction
                : `fnSearch${entity.CodeName}`);

        // Persist the provider-derived name whenever the stored one DIFFERS, not
        // only when it is empty. An empty-only condition can never correct a row
        // stamped with the wrong platform's scheme by an earlier run, because the
        // wrong name is still a non-empty one.
        if (entity.FullTextSearchFunctionGenerated && entity.FullTextSearchFunction !== functionName) {
            const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
            // Guard the ARRAY, not only its first element. An unrefreshed cache holds `[]` today, but
            // a holder carrying an older GenericDatabaseProvider leaves `_users` undefined, and
            // `.Users[0]` against that throws a bare `TypeError: Cannot read properties of undefined
            // (reading '0')` BEFORE the guard below can say anything at all. The declared type is
            // widened here because the runtime value is the thing being guarded.
            //
            // Fatal on purpose: the write-back is the ONLY thing that records the function name.
            // Skipping it would leave `Entity.FullTextSearchFunction` empty while the DDL still
            // creates the function, so CodeGen would report success and runtime search would look
            // for a name no row carries.
            const cachedUsers: UserInfo[] | undefined = UserCache.Instance.Users;
            const u: UserInfo | undefined = cachedUsers?.[0];
            if (!u)
                throw new Error(
                    `Cannot record the full-text search function name for entity ${entity.Name}: the CodeGen user cache holds no users, ` +
                    `so there is no user to write __mj.Entity.FullTextSearchFunction as. The cache is populated by the provider's ` +
                    `SetupDataSource via UserCache.Instance.Refresh() — verify that it ran for this connection and that __mj.User has ` +
                    `at least one row. To complete this run without the write-back, set FullTextSearchFunction to '${functionName}' on ` +
                    `entity ${entity.Name}; that is the name CodeGen is trying to record, so the write-back becomes unnecessary.`);

            const e = <MJEntityEntity>await md.GetEntityObject('MJ: Entities', u);
            await e.Load(entity.ID);
            e.FullTextSearchFunction = functionName;
            if (!await e.Save())
                throw new Error(`Could not update the FullTextSearchFunction for entity ${entity.Name}`);
        }

        // Add permissions if function was generated
        if (entity.FullTextSearchFunctionGenerated) {
            result.sql += this.generateFullTextSearchFunctionPermissions(entity, functionName) + '\n\n' + this._dbProvider.BatchSeparator + '\n';
        }

        return result;
    }

    /** @deprecated Use {@link GenerateEntityFullTextSearchSQL}. */
    async generateEntityFullTextSearchSQL(pool: CodeGenConnection, entity: EntityInfo): Promise<{sql: string, functionName: string}> {
      return this.GenerateEntityFullTextSearchSQL(pool, entity);
    }

    async GetEntityPrimaryKeyIndexName(pool: CodeGenConnection, entity: EntityInfo): Promise<string> {
        const sSQL = this._dbProvider.getPrimaryKeyIndexNameSQL(entity.SchemaName, entity.BaseTable);
        const resultResult = await pool.query(sSQL);
        const result = resultResult.recordset;
        if (result && result.length > 0)
            return result[0].IndexName;
        else
            throw new Error(`Could not find primary key index for entity ${entity.Name}`);
    }

    /** @deprecated Use {@link GetEntityPrimaryKeyIndexName}. */
    async getEntityPrimaryKeyIndexName(pool: CodeGenConnection, entity: EntityInfo): Promise<string> {
      return this.GetEntityPrimaryKeyIndexName(pool, entity);
    }

    public GenerateAllEntitiesSQLFileHeader(): string {
        return this._dbProvider.generateAllEntitiesSQLFileHeader();
    }

    /** @deprecated Use {@link GenerateAllEntitiesSQLFileHeader}. */
    public generateAllEntitiesSQLFileHeader(): string {
      return this.GenerateAllEntitiesSQLFileHeader();
    }

    /**
     * Emits the one live progress line for the entity generation/permissions loop: which phase, how
     * far through, which entity is being worked on, and how long the phase has been running.
     *
     * WHY. The spinner already re-renders an elapsed timer every 100 ms, so a long run is not silent
     * — but the message it re-renders was set ONCE before the loop ("Generating SQL for 1,200
     * entities…") and never changed again. A run that has been sitting on entity 3 for four minutes
     * and a run that is on entity 1,180 render identically, which makes a stall and normal progress
     * indistinguishable. `N/total` is the whole difference.
     *
     * Called per BATCH rather than per entity: the batch is the unit of concurrency (its members run
     * under one `Promise.all`), so a per-entity line would just interleave five entities' names at
     * random. The named entity is the batch's first, which is what the run is demonstrably on.
     *
     * `UpdateSpinner` covers both output modes by construction — in verbose mode it routes to
     * `logStatus`, so a verbose run gets the same information as a line per batch instead of a
     * re-rendered spinner.
     */
    protected reportEntityBatchProgress(
        phaseLabel: string,
        completed: number,
        total: number,
        currentEntity: EntityInfo | undefined,
        phaseStartMs: number
    ): void {
        if (total === 0) {
            return;
        }
        const elapsed = ((Date.now() - phaseStartMs) / 1000).toFixed(1);
        const where = currentEntity ? ` — ${currentEntity.SchemaName}.${currentEntity.Name}` : '';
        UpdateSpinner(`${phaseLabel}: ${completed}/${total} entities, ${elapsed}s elapsed${where}`);
    }

    public GenerateSingleEntitySQLFileHeader(entity: EntityInfo, itemName: string): string {
        return this._dbProvider.generateSQLFileHeader(entity, itemName);
    }

    /** @deprecated Use {@link GenerateSingleEntitySQLFileHeader}. */
    public generateSingleEntitySQLFileHeader(entity: EntityInfo, itemName: string): string {
      return this.GenerateSingleEntitySQLFileHeader(entity, itemName);
    }

    /**
     * The entity's automatic index statements, honoring the settings: foreign-key indexes when
     * `AutoIndexForeignKeys` is on, then the soft-PK index when `AutoIndexSoftPrimaryKeys` is on
     * (both when `forceRegeneration.indexes` is). Empty for a virtual entity. Shared by the index
     * file and the phased executor, so the SQL that is written is the SQL that runs.
     *
     * The soft-PK index is appended rather than prepended so the joined file content stays
     * byte-identical for every entity that has no soft PK, which is nearly all of them:
     * writeFileIfChanged compares content, and reordering would rewrite the whole tree.
     */
    public BuildEntityIndexStatements(_pool: CodeGenConnection, entity: EntityInfo): string[] {
        if (entity.VirtualEntity) {
            return [];
        }
        const forceIndexes = !!(configInfo.forceRegeneration?.enabled && configInfo.forceRegeneration?.indexes);
        const fkIndexes = AutoIndexForeignKeys() || forceIndexes ? this._dbProvider.GenerateForeignKeyIndexes(entity) : [];
        const softPKIndex = AutoIndexSoftPrimaryKeys() || forceIndexes ? this._dbProvider.GenerateSoftPrimaryKeyIndex(entity) : [];
        return [...fkIndexes, ...softPKIndex];
    }

    /**
     * Generates the SQL for creating indexes for the foreign keys in the entity.
     * Delegates to the database provider for platform-specific index DDL.
     */
    GenerateIndexesForForeignKeys(pool: CodeGenConnection, entity: EntityInfo): string {
        const indexStatements = this._dbProvider.generateForeignKeyIndexes(entity);
        return indexStatements.join('\n\n');
    }

    /** @deprecated Use {@link GenerateIndexesForForeignKeys}. */
    generateIndexesForForeignKeys(pool: CodeGenConnection, entity: EntityInfo): string {
      return this.GenerateIndexesForForeignKeys(pool, entity);
    }

    /**
     * Generates the composite index covering the entity's SOFT primary key. Empty for every
     * entity with a real `PRIMARY KEY` constraint, which is nearly all of them.
     *
     * Kept separate from {@link generateIndexesForForeignKeys} and gated by its own setting: a
     * soft-PK index serves MJ's own per-record existence check on the create path, which is a
     * different concern from indexing foreign keys for joins and filters, and an operator's
     * opinion about one is not an opinion about the other.
     */
    GenerateIndexForSoftPrimaryKey(entity: EntityInfo): string {
        const indexStatements = this._dbProvider.generateSoftPrimaryKeyIndex(entity);
        return indexStatements.join('\n\n');
    }

    /** @deprecated Use {@link GenerateIndexForSoftPrimaryKey}. */
    generateIndexForSoftPrimaryKey(entity: EntityInfo): string {
      return this.GenerateIndexForSoftPrimaryKey(entity);
    }

    /**
     * Detects self-referential foreign keys in an entity (e.g., ParentTaskID pointing back to Task table)
     * Returns array of field info objects representing recursive relationships
     *
     * A column that IS the entity's own primary key is excluded. It can carry a self-referencing
     * `RelatedEntityID` — FK auto-detection matches a `<prefix>_key`-style column to its own table
     * and does not exclude that table's own key — but "my parent is me" is not a hierarchy. The
     * generated recursive CTE then joins the key to itself and selects the same column three times,
     * which the database rejects outright: 15 entities on one Postgres instance failed to compile
     * with `column reference "tea_key" is ambiguous`. Nothing downstream can recover from that, and
     * a real hierarchy always parents on a DIFFERENT column, so excluding the key loses nothing.
     */
    protected detectRecursiveForeignKeys(entity: EntityInfo): EntityFieldInfo[] {
        const hierarchyFKs = entity.Fields.filter(field =>
            field.RelatedEntityID != null &&
            !field.IsPrimaryKey &&
            UUIDsEqual(field.RelatedEntityID, entity.ID) &&
            !field.IsVirtual &&
            field.IsHierarchy === true
        );
        if (hierarchyFKs.length === 0) {
            return [];
        }
        if (entity.PrimaryKeys.length !== 1) {
            LogWarning(
                `[Hierarchy] Entity '${entity.Name}' has ${hierarchyFKs.length} hierarchy foreign key(s) ` +
                `(${hierarchyFKs.map(f => f.Name).join(', ')}), but has ${entity.PrimaryKeys.length} primary key fields. ` +
                `MemberJunction hierarchy TVF generation and traversal require a single-column primary key. Skipping hierarchy generation for this entity.`
            );
            return [];
        }
        return hierarchyFKs;
    }

    /**
     * Helper to get the canonical hierarchy function definitions and metadata for an entity and recursive FK field.
     */
    protected getHierarchyFunctionsForField(entity: EntityInfo, field: EntityFieldInfo): Array<{functionName: string, sql: string, description: string, fieldName: string}> {
        const metaFnName = this._dbProvider.getHierarchyMetaFunctionName(entity, field);
        const descFnName = this._dbProvider.getDescendantsFunctionName(entity, field);
        const ancFnName = this._dbProvider.getAncestorsFunctionName(entity, field);
        const rootFnName = this._dbProvider.getRootIDFunctionName(entity, field);

        return [
            {
                functionName: metaFnName,
                sql: this.GenerateSingleEntitySQLFileHeader(entity, metaFnName) + this._dbProvider.generateHierarchyMetaFunction(entity, field),
                description: `Hierarchy Metadata Function SQL for ${entity.Name}.${field.Name}`,
                fieldName: field.Name
            },
            {
                functionName: descFnName,
                sql: this.GenerateSingleEntitySQLFileHeader(entity, descFnName) + this._dbProvider.generateDescendantsFunction(entity, field),
                description: `Descendants Traversal Function SQL for ${entity.Name}.${field.Name}`,
                fieldName: field.Name
            },
            {
                functionName: ancFnName,
                sql: this.GenerateSingleEntitySQLFileHeader(entity, ancFnName) + this._dbProvider.generateAncestorsFunction(entity, field),
                description: `Ancestors Traversal Function SQL for ${entity.Name}.${field.Name}`,
                fieldName: field.Name
            },
            {
                functionName: rootFnName,
                sql: this.GenerateSingleEntitySQLFileHeader(entity, rootFnName) + this._dbProvider.generateRootIDFunction(entity, field),
                description: `Root ID Function SQL for ${entity.Name}.${field.Name}`,
                fieldName: field.Name
            }
        ];
    }

    /**
     * Generates an inline Table Value Function for calculating root ID for a recursive FK field
     * The function takes both the record ID and parent ID for optimization
     * Returns SQL to create the function including DROP IF EXISTS
     */
    protected generateRootIDFunction(entity: EntityInfo, field: EntityFieldInfo): string {
        return this._dbProvider.generateRootIDFunction(entity, field);
    }

    /**
     * Generates all inline Table Value Functions for an entity's recursive foreign keys
     * Returns empty string if no recursive FKs exist
     */
    protected generateAllRootIDFunctions(entity: EntityInfo, recursiveFKs: EntityFieldInfo[]): string {
        if (recursiveFKs.length === 0) {
            return '';
        }

        return recursiveFKs
            .map(field => this.generateRootIDFunction(entity, field))
            .join('\n');
    }

    /**
     * Generates the SELECT clause additions for hierarchy metadata fields from TVFs
     * Projects: Root<Field>, <Field>Depth, <Field>Path, <Field>IsLeaf, <Field>ChildCount
     */
    protected generateHierarchyFieldSelects(entity: EntityInfo, recursiveFKs: EntityFieldInfo[], classNameFirstChar: string): string {
        if (recursiveFKs.length === 0) return '';
        let sOutput = '';
        for (let i = 0; i < recursiveFKs.length; i++) {
            const field = recursiveFKs[i];
            const alias = `hier_${field.Name}`;
            sOutput += `,\n    ${this._dbProvider.generateHierarchyFieldSelect(entity, field, alias)}`;
        }
        return sOutput;
    }

    /**
     * Generates JOIN clauses to inline Table Value Functions for hierarchy metadata calculation
     */
    protected generateHierarchyJoins(recursiveFKs: EntityFieldInfo[], classNameFirstChar: string, entity: EntityInfo): string {
        if (recursiveFKs.length === 0) return '';
        let sOutput = '';
        for (let i = 0; i < recursiveFKs.length; i++) {
            const field = recursiveFKs[i];
            const alias = `hier_${field.Name}`;
            if (sOutput.length > 0) sOutput += '\n';
            sOutput += this._dbProvider.generateHierarchyFieldJoin(entity, field, alias);
        }
        return '\n' + sOutput;
    }

    /**
     * Generates the SELECT clause additions for root and hierarchy fields from TVFs
     */
    protected generateRootFieldSelects(entity: EntityInfo, recursiveFKs: EntityFieldInfo[], classNameFirstChar: string): string {
        return this.generateHierarchyFieldSelects(entity, recursiveFKs, classNameFirstChar);
    }

    /**
     * Generates joins to inline Table Value Functions for hierarchy and root ID calculation
     */
    protected generateRootIDJoins(recursiveFKs: EntityFieldInfo[], classNameFirstChar: string, entity: EntityInfo): string {
        return this.generateHierarchyJoins(recursiveFKs, classNameFirstChar, entity);
    }

    /**
     * @deprecated Use generateRootIDJoins instead - kept for backward compatibility during migration
     * Generates LEFT OUTER JOINs to the recursive CTEs
     */
    protected generateRecursiveCTEJoins(recursiveFKs: EntityFieldInfo[], classNameFirstChar: string, entity: EntityInfo): string {
        return this.generateRootIDJoins(recursiveFKs, classNameFirstChar, entity);
    }

    /**
     * Generates SELECT field expressions for IS-A parent entity columns.
     * Walks the ParentID chain upward using {@link InheritedParentColumns}.
     * Returns a string starting with ',\n' if there are parent fields, or '' if none.
     */
    protected generateParentEntityFieldSelects(entity: EntityInfo): string {
        const fieldExpressions = InheritedParentColumns(entity, p => this.computedMoves.GoneFromViews(p)).map(c =>
            `    ${c.Alias}.${this._dbProvider.Dialect.QuoteIdentifier(c.Field.Name)}`
        );
        if (fieldExpressions.length === 0) return '';
        return ',\n' + fieldExpressions.join(',\n');
    }

    /**
     * Generates INNER JOIN clauses for IS-A parent entities by joining every ancestor's
     * base table directly (`__mj_isa_p1` = direct parent, `__mj_isa_p2` = grandparent, ...).
     * Soft-deleted ancestors are filtered in `buildSoftDeleteWhereClause` via explicit
     * `<alias>.__mj_DeletedAt IS NULL` predicates (#6805 PR 1).
     */
    protected generateParentEntityJoins(entity: EntityInfo, classNameFirstChar: string): string {
        if (!entity.IsChildType) return '';
        const chain = entity.ParentChain;
        if (!chain || chain.length === 0) return '';

        const qi = this._dbProvider.Dialect.QuoteIdentifier.bind(this._dbProvider.Dialect);
        const qs = this._dbProvider.Dialect.QuoteSchema.bind(this._dbProvider.Dialect);
        const joins: string[] = [];

        for (let i = 0; i < chain.length; i++) {
            const parent = chain[i];
            const alias = ISAParentJoinAlias(i);
            const sourceAlias = i === 0 ? classNameFirstChar : ISAParentJoinAlias(i - 1);
            const joinConditions = entity.PrimaryKeys.map(pk =>
                `${qi(sourceAlias)}.${qi(pk.Name)} = ${alias}.${qi(pk.Name)}`
            ).join(' AND ');

            joins.push(
                `INNER JOIN\n    ${qs(parent.SchemaName, parent.BaseTable)} AS ${alias}\n  ON\n    ${joinConditions}`
            );
        }

        return joins.join('\n');
    }

    /**
     * Generates the base view SQL including permissions.
     * Note: Subclasses should override {@link GenerateBaseViewPieces} instead of this method
     * so phased execution can run view creation and permissions in separate phases.
     */
    async GenerateBaseView(
        pool: CodeGenConnection,
        entity: EntityInfo,
        extraBaseTableColumns?: readonly string[]
    ): Promise<string> {
        const { viewSQL, viewPermSQL } = await this.GenerateBaseViewPieces(pool, entity, extraBaseTableColumns);
        return viewSQL + viewPermSQL;
    }

    /** @deprecated Use {@link GenerateBaseView}. */
    async generateBaseView(
        pool: CodeGenConnection,
        entity: EntityInfo,
        extraBaseTableColumns?: readonly string[]
    ): Promise<string> {
      return this.GenerateBaseView(pool, entity, extraBaseTableColumns);
    }

    /**
     * Same as `generateBaseView`, but returns the view DDL and the GRANT/permissions
     * DDL as separate strings rather than concatenating. Used by phased per-entity
     * execution paths (e.g. PG's phased executor) where the view must run under
     * 42P16 fallback recovery but the permissions must run afterwards in a later
     * phase — concatenating them would prevent the executor from detecting where
     * a failure actually occurred.
     */
    async GenerateBaseViewPieces(
        pool: CodeGenConnection,
        entity: EntityInfo,
        extraBaseTableColumns?: readonly string[]
    ): Promise<{ viewSQL: string; viewPermSQL: string; viewProbeSQL?: string | null }> {
        const classNameFirstChar: string = entity.BaseTableCodeName.charAt(0).toLowerCase();
        let relatedFieldsString: string = await this.GenerateBaseViewRelatedFieldsString(pool, entity.Fields);
        const relatedFieldsJoinString: string = this.generateBaseViewJoins(entity, entity.Fields);

        // Geo WRITE source: native lat/lng aliases, or RecordGeoCode JOIN when the entity
        // has writable Geo* fields and no native coords. Display-only entities (Person/Org
        // virtual PrimaryAddress*) do not get a RecordGeoCode join on their own ID.
        if (entity.SupportsGeoCoding && entity.Name.trim().toLowerCase() !== 'mj: record geo codes') {
            const qi = this._dbProvider.Dialect.QuoteIdentifier.bind(this._dbProvider.Dialect);
            const geoFieldsSelect = HasNativeLatLngFields(entity.Fields)
                ? this.generateNativeGeoFields(entity.Fields, classNameFirstChar, qi)
                : (ShouldJoinRecordGeoCodes(entity) ? this.generateRecordGeoCodeFields(qi) : '');
            if (geoFieldsSelect) {
                relatedFieldsString += (relatedFieldsString ? ',\n' : '') + geoFieldsSelect;
            }
        }
        const embeddedGeo = this.generateEmbeddedGeoSelect(entity, classNameFirstChar);
        if (embeddedGeo.select) {
            relatedFieldsString += (relatedFieldsString ? ',\n' : '') + embeddedGeo.select;
        }
        const declaredSelect = this.GenerateDeclaredColumnSelects(entity, classNameFirstChar);
        if (declaredSelect) {
            relatedFieldsString += (relatedFieldsString ? ',\n' : '') + declaredSelect;
        }
        // GRANTs target the PUBLIC view (BaseView), not the one this method generates. For a
        // LAYERED entity those are different objects, and the outer one may not exist yet: the
        // documented setup is "name the inner view -> run CodeGen -> then create BaseView", so the
        // bootstrap pass necessarily grants against a view that is not there. Unguarded, that pass
        // fails on the very step meant to enable the feature. Guarded here rather than at the call
        // sites because generateBaseView concatenates this onto the view DDL and the phased
        // executor consumes it separately — both need it.
        const rawPermissions: string = this.generateViewPermissions(entity);
        const altPermissions: string = this.generateAlternateBaseViewsPermissionsSQL(entity);
        const disabledCrudPermissions: string = this.generateDisabledCRUDPermissions(entity);
        // The leading newline must stay OUTSIDE the guard. `generateViewPermissions` returns
        // "\nGRANT ..." and the view DDL it is concatenated onto ends in `GO`; wrapping the string
        // verbatim pulls that newline inside the sp_executesql literal and emits `GOIF OBJECT_ID`,
        // fusing the batch separator to the next statement. Non-layered entities keep the raw
        // string byte-for-byte so this cannot churn every other entity's generated SQL.
        const permissions: string = (entity.HasLayeredBaseView && rawPermissions.trim().length > 0
            ? '\n' + this.guardOnApplicationOwnedView(entity, rawPermissions.trim())
            : rawPermissions) + altPermissions + (disabledCrudPermissions.length > 0 ? '\n' + disabledCrudPermissions : '');

        // Detect recursive foreign keys and generate TVF joins and root field selects
        const recursiveFKs = this.detectRecursiveForeignKeys(entity);
        const rootFields = recursiveFKs.length > 0 ? this.generateRootFieldSelects(entity, recursiveFKs, classNameFirstChar) : '';
        const rootJoins = recursiveFKs.length > 0 ? this.generateRootIDJoins(recursiveFKs, classNameFirstChar, entity) : '';

        // IS-A parent entity JOINs — join every ancestor's base table directly
        const parentFieldsString: string = this.generateParentEntityFieldSelects(entity);
        const parentJoinsString: string = this.generateParentEntityJoins(entity, classNameFirstChar);

        const context: BaseViewGenerationContext = {
            entity,
            relatedFieldsSelect: relatedFieldsString,
            relatedFieldsJoins: relatedFieldsJoinString,
            parentFieldsSelect: parentFieldsString,
            parentJoins: parentJoinsString,
            rootFieldsSelect: rootFields,
            rootJoins: rootJoins,
            EmbedsDeclaredSQL: this.EmbedsDeclaredSQL(entity),
            WithheldTableColumns: this.computedMoves.Withheld(entity),
            DroppedTableColumns: this.computedMoves.Dropped(entity),
            extraBaseTableColumns,
        };
        let viewSQL = this._dbProvider.generateBaseView(context);
        if (!entity.HasLayeredBaseView && this._dbProvider.NeedsViewRefresh) {
            const altRefreshStatements = this.getAlternateBaseViewRefreshStatements(entity);
            if (altRefreshStatements.length > 0) {
                const separator = '\n' + this._dbProvider.BatchSeparator + '\n';
                viewSQL += separator + altRefreshStatements.join(separator);
            }
        }
        return {
            viewSQL,
            viewPermSQL: permissions,
            viewProbeSQL: context.EmbedsDeclaredSQL ? this._dbProvider.GenerateDeclaredViewProbeSQL(context) : null,
        };
    }

    /**
     * Appends the alternate-base-view rebind statements to the base view SQL that is written to the
     * view file and logged into the migration / bake capture (#6539).
     *
     * On platforms that refresh views (SQL Server) {@link GenerateBaseViewPieces} already folds these
     * statements into `viewSQL`, so `viewSQL` is returned unchanged. On platforms that do not
     * (PostgreSQL) the phased executor rebinds alternate views live, but nothing put the rebinds in
     * the logged SQL, so every release file and migrate-only install kept each `vw*Active` view at
     * its old column list. Layered entities get their rebinds from the layered refresh path instead.
     * `viewSQL` itself is left alone so the phased executor does not run the rebinds twice.
     */
    protected appendAlternateBaseViewRebindsForLog(entity: EntityInfo, viewSQL: string): string {
        if (this._dbProvider.NeedsViewRefresh || entity.HasLayeredBaseView) {
            return viewSQL;
        }
        const rebinds = this.getAlternateBaseViewRefreshStatements(entity);
        if (rebinds.length === 0) {
            return viewSQL;
        }
        const separator = '\n' + this._dbProvider.BatchSeparator + '\n';
        return viewSQL + separator + rebinds.join(separator);
    }

    /** @deprecated Use {@link GenerateBaseViewPieces}. */
    async generateBaseViewPieces(
        pool: CodeGenConnection,
        entity: EntityInfo
    ): Promise<{ viewSQL: string; viewPermSQL: string }> {
      return this.GenerateBaseViewPieces(pool, entity);
    }

    protected generateViewPermissions(entity: EntityInfo): string {
        return this._dbProvider.generateViewPermissions(entity);
    }

    /**
     * Validates that an alternate base view's `EffectiveSchemaName` and `ViewName`
     * (and its `ParentView`'s when present) are valid SQL identifiers before splicing
     * into generated DDL or catalog queries.
     */
    protected hasValidAlternateViewIdentifiers(entity: EntityInfo, altView: EntityAlternateBaseViewInfo): boolean {
        if (!IsValidSQLIdentifier(altView.EffectiveSchemaName) || !IsValidSQLIdentifier(altView.ViewName)) {
            logError(
                `[AlternateBaseView] Skipping alternate view '${altView.Name}' on entity '${entity.Name}': invalid SQL identifier '${altView.EffectiveSchemaName}.${altView.ViewName}'.`
            );
            return false;
        }
        if (altView.ParentView && (!IsValidSQLIdentifier(altView.ParentView.EffectiveSchemaName) || !IsValidSQLIdentifier(altView.ParentView.ViewName))) {
            logError(
                `[AlternateBaseView] Skipping alternate view '${altView.Name}' on entity '${entity.Name}': parent view has invalid SQL identifier '${altView.ParentView.EffectiveSchemaName}.${altView.ParentView.ViewName}'.`
            );
            return false;
        }
        return true;
    }

    /**
     * Returns all registered alternate base views with valid SQL identifiers for `entity`
     * (including `Status === 'Disabled'`), ordered topologically by `ParentID`.
     */
    protected getOrderedAllAlternateBaseViews(entity: EntityInfo): EntityAlternateBaseViewInfo[] {
        const views = (entity.AlternateBaseViews ?? []).filter((v) => this.hasValidAlternateViewIdentifiers(entity, v));
        return OrderAlternateBaseViewsTopologically(views);
    }

    /**
     * Returns usable (`Status !== 'Disabled'`) alternate base views for `entity`,
     * ordered topologically by `ParentID` so parent views precede derived child views.
     */
    protected getOrderedAlternateBaseViews(entity: EntityInfo): EntityAlternateBaseViewInfo[] {
        return this.getOrderedAllAlternateBaseViews(entity).filter((v) => v.Status !== 'Disabled');
    }

    /**
     * Builds guarded refresh/rebind statements for each registered alternate base view on `entity`
     * (including `Disabled` views so `Active` children of a `Disabled` parent and re-enabled views
     * never hold stale column metadata) in topological `ParentID` order.
     */
    protected getAlternateBaseViewRefreshStatements(entity: EntityInfo): string[] {
        if (entity.VirtualEntity) {
            return [];
        }
        const ordered = this.getOrderedAllAlternateBaseViews(entity);
        if (ordered.length === 0) {
            return [];
        }
        const statements: string[] = [];
        for (const altView of ordered) {
            const schema = altView.EffectiveSchemaName;
            const viewName = altView.ViewName;
            if (this._dbProvider.NeedsViewRefresh) {
                const refresh = this._dbProvider.generateViewRefreshSQL(schema, viewName);
                if (refresh.trim().length > 0) {
                    statements.push(this._dbProvider.generateIfViewExistsSQL(schema, viewName, refresh.trim()));
                }
            }
            const innerViewName = altView.ParentView ? altView.ParentView.ViewName : entity.BaseView;
            const rebind = this._dbProvider.GenerateAlternateBaseViewRebindSQL(entity, schema, viewName, innerViewName);
            if (rebind.trim().length > 0) {
                statements.push(this._dbProvider.generateIfViewExistsSQL(schema, viewName, rebind.trim()));
            }
        }
        return statements;
    }

    /**
     * Generates guarded permission statements for each registered alternate base view on `entity`:
     *  - Usable (`Active` / `Deprecated`) views receive `GenerateViewPermissionsForTarget` (REVOKE + GRANT SELECT + FLS DENY SELECT).
     *  - `Disabled` views receive `GenerateDisabledViewRevokePermissionsForTarget` (REVOKE SELECT) so disabling a view revokes database read grants.
     */
    protected generateAlternateBaseViewsPermissionsSQL(entity: EntityInfo): string {
        const ordered = this.getOrderedAllAlternateBaseViews(entity);
        if (ordered.length === 0) {
            return '';
        }
        let sOutput = '';
        for (const altView of ordered) {
            const rawPerm = altView.Status === 'Disabled'
                ? this._dbProvider.GenerateDisabledViewRevokePermissionsForTarget(
                    entity,
                    altView.EffectiveSchemaName,
                    altView.ViewName
                )
                : this._dbProvider.GenerateViewPermissionsForTarget(
                    entity,
                    altView.EffectiveSchemaName,
                    altView.ViewName
                );
            if (rawPerm.trim().length > 0) {
                sOutput += '\n' + this._dbProvider.generateIfViewExistsSQL(
                    altView.EffectiveSchemaName,
                    altView.ViewName,
                    rawPerm.trim()
                );
            }
        }
        return sOutput;
    }

    /**
     * Warns about IS-A children outside this run's scope whose live view lacks a column their
     * in-scope parent's table now has (#4821). This run cannot regenerate those views: the child
     * belongs to another app, which must run CodeGen or ship a migration. Until it does, the child's
     * metadata (synced by that app's run) and its view disagree, and its saves fail.
     * Never fails the run; a failed catalog read is logged and ignored.
     */
    public async WarnOnOutOfScopeISAChildDrift(pool: CodeGenConnection, entities: EntityInfo[], excludeSchemas: string[]): Promise<OutOfScopeISAChildDrift[]> {
        const children = OutOfScopeISAChildrenWithInScopeParent(entities, excludeSchemas);
        const customViewSoftChildren = entities.filter(e =>
            e.IsChildType &&
            !e.BaseViewGenerated &&
            !IsSchemaExcludedByConfig(e.SchemaName ?? '', excludeSchemas) &&
            e.ParentChain.some(p => p.DeleteType === 'Soft')
        );
        if (children.length === 0) {
            if (customViewSoftChildren.length > 0) {
                await this.warnOnMissingSoftDeleteFilterInViews(pool, customViewSoftChildren, 'uses a custom base view (BaseViewGenerated = 0)');
            }
            return [];
        }
        try {
            const esc = (s: string) => s.replace(/'/g, "''");
            const predicates = children.map(c =>
                `(TABLE_SCHEMA = '${esc(c.SchemaName)}' AND TABLE_NAME = '${esc(c.GeneratedViewName)}')`
            );
            const sql = `SELECT TABLE_SCHEMA AS "TableSchema", TABLE_NAME AS "TableName", COLUMN_NAME AS "ColumnName"
                         FROM INFORMATION_SCHEMA.COLUMNS
                         WHERE ${predicates.join(' OR ')}`;
            const result = await pool.query(sql);
            const live = new Map<string, Set<string>>();
            for (const row of result.recordset as Array<{ TableSchema: string; TableName: string; ColumnName: string }>) {
                const key = `${row.TableSchema}.${row.TableName}`.toLowerCase();
                const cols = live.get(key) ?? new Set<string>();
                cols.add(row.ColumnName.toLowerCase());
                live.set(key, cols);
            }
            const drift = FindOutOfScopeISAChildDrift(entities, excludeSchemas, live);
            for (const d of drift) {
                LogWarning(
                    `IS-A child '${d.ChildName}' is outside this run's scope, and its view ${d.ChildSchema}.${d.ViewName} ` +
                    `lacks column(s) its parent now has: ${d.MissingColumns.join(', ')}. ` +
                    `Run CodeGen for schema '${d.ChildSchema}', or ship a migration there that regenerates the view; ` +
                    `once the child's EntityField rows list the column, saves fail until the view has it.`
                );
            }

            // Also warn when an out-of-scope IS-A child has a soft-delete ancestor but its live
            // base view does not filter on __mj_DeletedAt (#3607 Gap 3).
            const softParentChildren = children.filter(c => c.ParentChain.some(p => p.DeleteType === 'Soft'));
            if (softParentChildren.length > 0) {
                await this.warnOnMissingSoftDeleteFilterInViews(pool, softParentChildren, 'outside this run\'s scope');
            }

            // Also warn for in-scope IS-A children with custom (non-generated) base views whose
            // ancestor uses soft delete — CodeGen does not regenerate those views.
            if (customViewSoftChildren.length > 0) {
                await this.warnOnMissingSoftDeleteFilterInViews(pool, customViewSoftChildren, 'uses a custom base view (BaseViewGenerated = 0)');
            }

            return drift;
        } catch (e) {
            LogIf(configInfo.verboseOutput, `Could not check out-of-scope IS-A child views: ${e instanceof Error ? e.message : String(e)}`);
            return [];
        }
    }

    /**
     * Inspects live view definitions for IS-A child entities whose ancestor uses soft delete
     * and warns when the view does not reference `__mj_DeletedAt` (#3607 Gap 3).
     */
    private async warnOnMissingSoftDeleteFilterInViews(
        pool: CodeGenConnection,
        children: EntityInfo[],
        reason: string
    ): Promise<void> {
        try {
            const esc = (s: string) => s.replace(/'/g, "''");
            const isPG = this._dbProvider?.Dialect?.PlatformKey === 'postgresql';
            const predicates = children.map(c =>
                `(TABLE_SCHEMA = '${esc(c.SchemaName)}' AND TABLE_NAME = '${esc(c.GeneratedViewName)}')`
            );
            const sql = isPG
                ? `SELECT schemaname AS "TableSchema", viewname AS "TableName", definition AS "ViewDefinition"
                   FROM pg_views
                   WHERE ${children.map(c => `(schemaname = '${esc(c.SchemaName)}' AND viewname = '${esc(c.GeneratedViewName)}')`).join(' OR ')}`
                : `SELECT TABLE_SCHEMA AS "TableSchema", TABLE_NAME AS "TableName",
                          OBJECT_DEFINITION(OBJECT_ID(QUOTENAME(TABLE_SCHEMA) + '.' + QUOTENAME(TABLE_NAME))) AS "ViewDefinition"
                   FROM INFORMATION_SCHEMA.VIEWS
                   WHERE ${predicates.join(' OR ')}`;
            const res = await pool.query(sql);
            const defs = new Map<string, string>();
            for (const row of res.recordset as Array<{ TableSchema: string; TableName: string; ViewDefinition: string | null }>) {
                defs.set(`${row.TableSchema}.${row.TableName}`.toLowerCase(), row.ViewDefinition ?? '');
            }
            const deletedColLower = EntityInfo.DeletedAtFieldName.toLowerCase();
            for (const child of children) {
                const key = `${child.SchemaName}.${child.GeneratedViewName}`.toLowerCase();
                const def = defs.get(key);
                if (def === undefined) continue;

                const defLower = def.toLowerCase();
                // Count __mj_DeletedAt references so a Soft child filtering only its OWN __mj_DeletedAt
                // is still flagged when it omits soft-delete ancestor filter(s).
                const deletedRefs = (defLower.match(new RegExp(deletedColLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) ?? []).length;
                const requiredRefs = (child.DeleteType === 'Soft' ? 1 : 0) +
                    child.ParentChain.filter(p => p.DeleteType === 'Soft').length;
                if (deletedRefs < requiredRefs) {
                    const softAncestors = child.ParentChain.filter(p => p.DeleteType === 'Soft').map(p => p.Name).join(', ');
                    LogWarning(
                        `IS-A child '${child.Name}' (${reason}) has soft-delete ancestor(s) [${softAncestors}], ` +
                        `but its view ${child.SchemaName}.${child.GeneratedViewName} does not filter every soft-delete ancestor ` +
                        `on ${EntityInfo.DeletedAtFieldName}. ` +
                        `Soft-deleted ancestor rows will remain visible through this child view until the view is updated.`
                    );
                }
            }
        } catch (e) {
            LogIf(configInfo.verboseOutput, `Could not check IS-A soft-delete filter in child views: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    protected async validateAlternateBaseViewsForEntities(
        pool: CodeGenConnection | null | undefined,
        entities: readonly EntityInfo[],
    ): Promise<void> {
        if (!pool || typeof pool.query !== 'function') {
            return;
        }
        for (const entity of entities) {
            await this.validateAlternateBaseViews(pool, entity);
        }
    }

    /**
     * Audits each usable alternate base view on `entity` for column parity with `BaseView`,
     * catalog dependency on `BaseView` / `ParentView` (D10), and `CachePolicy = 'Default'`
     * safety (clock functions or external relation dependencies). Logs warnings via `LogWarning`.
     */
    protected async validateAlternateBaseViews(pool: CodeGenConnection | null | undefined, entity: EntityInfo): Promise<void> {
        if (!pool || typeof pool.query !== 'function') {
            return;
        }
        const ordered = this.getOrderedAlternateBaseViews(entity);
        if (ordered.length === 0) {
            return;
        }
        const baseViewColumns = entity.Fields.map((f) => f.Name);
        const registeredAltNames = new Set<string>(
            this.getOrderedAllAlternateBaseViews(entity).map(
                (v) => `${v.EffectiveSchemaName}.${v.ViewName}`.toLowerCase()
            )
        );
        for (const altView of ordered) {
            await this.auditSingleAlternateBaseView(pool, entity, altView, baseViewColumns, registeredAltNames);
        }
    }

    private async auditSingleAlternateBaseView(
        pool: CodeGenConnection,
        entity: EntityInfo,
        altView: EntityAlternateBaseViewInfo,
        baseViewColumns: readonly string[],
        registeredAltNames: ReadonlySet<string>,
    ): Promise<void> {
        try {
            const facts = await this.fetchAlternateViewCatalogFacts(pool, entity, altView);
            const parentView = altView.ParentView;
            const warnings = EvaluateAlternateBaseViewParityAndSafety({
                entityName: entity.Name,
                entitySchemaName: entity.SchemaName,
                baseViewName: entity.BaseView,
                baseViewColumns,
                registeredAlternateViewNames: registeredAltNames,
                alternateView: {
                    Name: altView.Name,
                    EffectiveSchemaName: altView.EffectiveSchemaName,
                    ViewName: altView.ViewName,
                    CachePolicy: altView.CachePolicy,
                    ParentView: parentView
                        ? {
                              Name: parentView.Name,
                              EffectiveSchemaName: parentView.EffectiveSchemaName,
                              ViewName: parentView.ViewName,
                          }
                        : undefined,
                },
                viewExists: facts.viewExists,
                viewColumns: facts.viewColumns,
                viewDefinition: facts.viewDefinition,
                dependencies: facts.dependencies,
            });
            for (const warning of warnings) {
                LogWarning(`   ⚠️  ${warning}`);
            }
        } catch (e) {
            LogIf(configInfo.verboseOutput, `Could not audit alternate base view ${altView.Name} on ${entity.Name}: ${e}`);
        }
    }

    private async fetchAlternateViewCatalogFacts(
        pool: CodeGenConnection,
        entity: EntityInfo,
        altView: EntityAlternateBaseViewInfo,
    ): Promise<{
        viewExists: boolean;
        viewColumns: string[];
        viewDefinition: string | null;
        dependencies: AlternateBaseViewDependencyEntry[];
    }> {
        const colSQL = this._dbProvider.getViewColumnsSQL(altView.EffectiveSchemaName, altView.ViewName);
        const colResult = await pool.query(colSQL);
        const viewColumns = (colResult.recordset ?? [])
            .map((r: Record<string, unknown>) => String(r.FieldName ?? r.fieldname ?? ''))
            .filter((n) => n.length > 0);
        const viewExists = viewColumns.length > 0;
        let viewDefinition: string | null = null;
        let dependencies: AlternateBaseViewDependencyEntry[] = [];
        if (viewExists) {
            try {
                const defSQL = this._dbProvider.getViewDefinitionSQL(altView.EffectiveSchemaName, altView.ViewName);
                const defRes = await pool.query(defSQL);
                viewDefinition = defRes.recordset?.[0]?.ViewDefinition ?? defRes.recordset?.[0]?.viewdefinition ?? null;
            } catch (err) {
                LogWarning(
                    `   ⚠️  [AlternateBaseView] Could not inspect view definition for ${altView.EffectiveSchemaName}.${altView.ViewName} on '${entity.Name}': ${err instanceof Error ? err.message : String(err)}`
                );
            }
            try {
                const depSQL = this._dbProvider.getViewDependenciesSQL(altView.EffectiveSchemaName, altView.ViewName);
                if (depSQL && depSQL.trim().length > 0) {
                    const depRes = await pool.query(depSQL);
                    dependencies = (depRes.recordset ?? [])
                        .map((r: Record<string, unknown>) => ({
                            ReferencedSchema: String(r.ReferencedSchema ?? r.referencedschema ?? ''),
                            ReferencedObject: String(r.ReferencedObject ?? r.referencedobject ?? ''),
                            ReferencedType: r.ReferencedType != null ? String(r.ReferencedType) : undefined,
                        }))
                        .filter((d) => d.ReferencedObject.length > 0);
                }
            } catch (err) {
                LogWarning(
                    `   ⚠️  [AlternateBaseView] Could not inspect catalog dependencies for ${altView.EffectiveSchemaName}.${altView.ViewName} on '${entity.Name}': ${err instanceof Error ? err.message : String(err)}`
                );
            }
        }
        return { viewExists, viewColumns, viewDefinition, dependencies };
    }

    /**
     * Emits the refresh + permission statements for an entity whose `BaseView` CodeGen does NOT
     * write — fully custom, or the application-owned outer half of a layered entity.
     *
     * The refresh runs before the grants so SQL Server picks up schema changes (new columns from
     * migrations) before permissions are applied; developers no longer add it by hand.
     *
     * Two things are specific to LAYERED entities:
     *
     * - **Inner before outer.** The custom view selects `g.*` from the generated one, and a view
     *   caches its column list. Refreshing the outer against a stale inner re-caches the OLD
     *   columns, so a newly added column stays missing — indistinguishable from never having been
     *   added at all, which is the exact failure layering exists to eliminate.
     * - **The outer view may not exist yet.** On the first pass after layering is enabled it cannot
     *   exist: it selects from the inner view that this very pass creates. Unguarded, the refresh
     *   and the `GRANT` both fail — and the step they fail on is the documented setup procedure, so
     *   there would be no way to adopt the feature at all. Guarding makes the bootstrap pass skip
     *   them and leaves every later pass identical to the unguarded form.
     */
    protected generateCustomBaseViewRefreshAndPermissions(entity: EntityInfo, permissionsHeader: string, permissionsBody: string): string {
        const separator: string = '\n' + this._dbProvider.BatchSeparator + '\n';
        let sOutput: string = '';

        if (this._dbProvider.NeedsViewRefresh && !entity.VirtualEntity) {
            if (entity.HasLayeredBaseView) {
                sOutput += this._dbProvider.generateViewRefreshSQL(entity.SchemaName, entity.GeneratedViewName) + separator;
            }
            const refreshSQL: string = this._dbProvider.generateViewRefreshSQL(entity.SchemaName, entity.BaseView);
            sOutput += this.guardOnApplicationOwnedView(entity, refreshSQL) + separator;
        }
        if (entity.HasLayeredBaseView && !entity.VirtualEntity) {
            const rebindSQL: string = this._dbProvider.generateLayeredOuterRebindSQL(entity);
            if (rebindSQL.trim().length > 0) {
                sOutput += this.guardOnApplicationOwnedView(entity, rebindSQL.trim()) + separator;
            }
        }
        for (const altRefresh of this.getAlternateBaseViewRefreshStatements(entity)) {
            sOutput += altRefresh + separator;
        }

        const altPermSQL = this.generateAlternateBaseViewsPermissionsSQL(entity);
        const disabledCrudSQL = this.generateDisabledCRUDPermissions(entity);
        const disabledSuffix = disabledCrudSQL.length > 0 ? '\n' + disabledCrudSQL : '';
        return sOutput + permissionsHeader + this.guardOnApplicationOwnedView(entity, permissionsBody) + altPermSQL + disabledSuffix + separator;
    }

    /**
     * Wraps SQL in an existence check on the application-owned `BaseView`, but only for a layered
     * entity — that is the one arrangement where the view legitimately may not exist yet. For a
     * fully custom base view the object is a standing prerequisite, so a missing one stays a loud
     * failure rather than becoming a silent skip.
     */
    private guardOnApplicationOwnedView(entity: EntityInfo, sql: string): string {
        if (!entity.HasLayeredBaseView || sql.trim().length === 0) {
            return sql;
        }
        return this._dbProvider.generateIfViewExistsSQL(entity.SchemaName, entity.BaseView, sql);
    }

    /**
     * Returns true when both the source entity and the related entity carry a non-virtual
     * `__mj_integration_InstanceCode` column and the related entity includes it in its primary key.
     */
    protected shouldScopeJoinByInstanceCode(entity: EntityInfo, relatedEntityID: string): boolean {
        const hasSourceCol = entity.Fields.some(
            f => !f.IsVirtual && f.Name.toLowerCase() === '__mj_integration_instancecode'
        );
        if (!hasSourceCol) {
            return false;
        }
        const provider = Metadata.Provider; // global-provider-ok: codegen runs offline against a single provider
        if (!provider) {
            return false;
        }
        const related =
            typeof provider.EntityByID === 'function'
                ? provider.EntityByID(relatedEntityID)
                : provider.Entities?.find(e => e.ID.toLowerCase() === relatedEntityID.toLowerCase());
        if (!related) {
            return false;
        }
        return related.PrimaryKeys.some(
            pk => !pk.IsVirtual && pk.Name.toLowerCase() === '__mj_integration_instancecode'
        );
    }

    protected generateBaseViewJoins(entity: EntityInfo, entityFields: EntityFieldInfo[]): string {
        let sOutput: string = '';
        const classNameFirstChar: string = entity.BaseTableCodeName.charAt(0).toLowerCase();
        for (let i: number = 0; i < entityFields.length; i++) {
            const ef: EntityFieldInfo = entityFields[i];
            // Generate SQL JOIN for related entities that have configured join fields
            // _RelatedEntityJoinFieldMappings is populated during field analysis if:
            // - IncludeRelatedEntityNameFieldInBaseView is true (legacy), OR
            // - RelatedEntityJoinFieldsConfig specifies fields to join
            // This generates the JOIN clause; the actual field aliases are added separately in generateBaseViewFields()
            if (ef.RelatedEntityID && ef._RelatedEntityJoinFieldMappings && ef._RelatedEntityJoinFieldMappings.length > 0 && ef._RelatedEntityTableAlias) {
                sOutput += sOutput == '' ? '' : '\n';
                const qi = this._dbProvider.Dialect.QuoteIdentifier.bind(this._dbProvider.Dialect);
                const qs = this._dbProvider.Dialect.QuoteSchema.bind(this._dbProvider.Dialect);
                // Computed/generated columns are physically present in the base table, so we
                // can join directly to the base table even when IsVirtual=1. Only route
                // through the view for genuinely view-only columns (IsVirtual=1, IsComputed=0).
                // Joining to the base table avoids unnecessary view materialization and
                // sidesteps the self-reference problem when the FK is a self-FK.
                const useView = ef._RelatedEntityNameFieldIsVirtual && !ef._RelatedEntityNameFieldIsComputed;
                const relatedTable = useView ? ef.RelatedEntityBaseView : ef.RelatedEntityBaseTable;
                const instanceScopeClause = this.shouldScopeJoinByInstanceCode(entity, ef.RelatedEntityID)
                    ? `\n    AND ${qi(classNameFirstChar)}.${qi('__mj_integration_InstanceCode')} = ${ef._RelatedEntityTableAlias}.${qi('__mj_integration_InstanceCode')}`
                    : '';
                // Always LEFT OUTER (#4533): this join only fetches a display label, so a
                // missing or unmatched related row must yield a NULL label, never drop the row.
                sOutput += `LEFT OUTER JOIN\n    ${qs(ef.RelatedEntitySchemaName, relatedTable)} AS ${ef._RelatedEntityTableAlias}\n  ON\n    ${qi(classNameFirstChar)}.${qi(ef.Name)} = ${ef._RelatedEntityTableAlias}.${qi(ef.RelatedEntityFieldName)}${instanceScopeClause}`;
            }
        }

        // Geo WRITE source: RecordGeoCode JOIN only when there are writable Geo* fields
        // and no native lat/lng. Display-only entities skip this join.
        if (ShouldJoinRecordGeoCodes(entity)) {
            const dialect = this._dbProvider.Dialect;
            const qi = dialect.QuoteIdentifier.bind(dialect);
            const qs = dialect.QuoteSchema.bind(dialect);
            sOutput += (sOutput === '' ? '' : '\n');

            // Build RecordID expression that handles both single and composite primary keys.
            // Dialect-aware: CastToBoundedString emits NVARCHAR(N) on SQL Server and VARCHAR(N)
            // on PostgreSQL, and ConcatOperator() is `+` on SQL Server / `||` on PostgreSQL.
            //   single PK    → CAST(e.ID AS <string(450)>)
            //   composite PK → CAST(e.F1 AS <string(200)>) <concat> '||' <concat> CAST(e.F2 AS <string(200)>)
            // This must match the format used by GeoCodeSyncService when storing RecordGeoCode rows.
            const pkFields = entity.PrimaryKeys;
            let recordIdExpr: string;
            if (pkFields.length === 1) {
                recordIdExpr = dialect.CastToBoundedString(`${qi(classNameFirstChar)}.${qi(pkFields[0].Name)}`, 450);
            } else {
                // Composite key: concatenate all PK values with a '||' separator literal
                const concat = dialect.ConcatOperator();
                const parts = pkFields.map(pk =>
                    dialect.CastToBoundedString(`${qi(classNameFirstChar)}.${qi(pk.Name)}`, 200)
                );
                recordIdExpr = parts.join(` ${concat} '||' ${concat} `);
            }

            sOutput += `LEFT OUTER JOIN\n    ${qs(mjCoreSchema, 'RecordGeoCode')} AS __mj_rgc\n  ON\n    __mj_rgc.${qi('EntityID')} = '${entity.ID}'\n    AND __mj_rgc.${qi('RecordID')} = ${recordIdExpr}\n    AND __mj_rgc.${qi('LocationType')} = 'Primary'`;
        }

        sOutput += this.generateEmbeddedGeoJoins(entity, classNameFirstChar);

        return sOutput;
    }

    /**
     * Check if an entity has native latitude/longitude fields marked with GeoLatitude/GeoLongitude ExtendedType.
     * If both exist, the view should alias them directly instead of joining to RecordGeoCode.
     *
     * MUST exclude virtual fields. The view-introspection pass creates virtual
     * EntityField rows for the `__mj_Latitude`/`__mj_Longitude` SELECT aliases
     * the JOIN path emits, then auto-assigns ExtendedType=GeoLatitude/Longitude
     * by name-pattern. Without this filter the next view regen flips to the
     * native path and tries to SELECT `e.__mj_Longitude` from the base table —
     * the column doesn't exist on the table, only on the view itself, so view
     * creation fails with "Invalid column name '__mj_Longitude'". This recurs
     * on any geo-eligible entity whose RecordGeoCode-based view ran once.
     */
    protected hasNativeGeoFields(entityFields: EntityFieldInfo[]): boolean {
        return HasNativeLatLngFields(entityFields);
    }

    /**
     * Generate SELECT aliases for native lat/lng fields → __mj_Latitude / __mj_Longitude.
     * Virtual fields are excluded — see hasNativeGeoFields for the rationale.
     */
    protected generateNativeGeoFields(
        entityFields: EntityFieldInfo[],
        classNameFirstChar: string,
        qi: (name: string) => string
    ): string {
        const latField = NativeLatitudeField(entityFields);
        const lngField = NativeLongitudeField(entityFields);
        if (!latField || !lngField) return '';
        return `    ${qi(classNameFirstChar)}.${qi(latField.Name)} AS ${qi('__mj_Latitude')},\n    ${qi(classNameFirstChar)}.${qi(lngField.Name)} AS ${qi('__mj_Longitude')}`;
    }

    /**
     * Bubble lat/lng from EmbeddedRecord peers as `__mj_Latitude_{FK}`.
     * Geocode lives on the Address (or other source); the parent only displays it.
     */
    protected generateEmbeddedGeoSelect(entity: EntityInfo, classNameFirstChar: string): { select: string; joins: string } {
        const specs = ListEmbeddedGeoSpecs(entity.Fields);
        if (specs.length === 0) return { select: '', joins: '' };
        const md = new Metadata(); // global-provider-ok: CodeGen is CLI tool
        const qi = this._dbProvider.Dialect.QuoteIdentifier.bind(this._dbProvider.Dialect);
        const qs = this._dbProvider.Dialect.QuoteSchema.bind(this._dbProvider.Dialect);
        const selects: string[] = [];
        const joins: string[] = [];
        for (const spec of specs) {
            const related = md.Entities.find(e => e.ID.toLowerCase() === spec.relatedEntityID.toLowerCase());
            if (!related) continue;
            const latF = NativeLatitudeField(related.Fields) ?? related.Fields.find(f => f.Name === '__mj_Latitude' || f.Name === 'PrimaryAddressLatitude');
            const lngF = NativeLongitudeField(related.Fields) ?? related.Fields.find(f => f.Name === '__mj_Longitude' || f.Name === 'PrimaryAddressLongitude');
            if (!latF || !lngF) continue;
            const alias = `__mj_emb_${spec.foreignKeyField}`;
            const schema = spec.relatedSchemaName || related.SchemaName;
            const table = spec.relatedBaseTable || related.BaseTable;
            const instanceScopeClause = this.shouldScopeJoinByInstanceCode(entity, related.ID)
                ? `\n    AND ${qi(classNameFirstChar)}.${qi('__mj_integration_InstanceCode')} = ${alias}.${qi('__mj_integration_InstanceCode')}`
                : '';
            const relatedPkField = related.PrimaryKeys.find(pk => pk.Name.toLowerCase() !== '__mj_integration_instancecode') ?? related.FirstPrimaryKey; // first-pk-ok: FK target entity has one natural PK column (+ optional instance code)
            // Display-only join: LEFT OUTER so an unmatched related row never drops the parent row (#4533).
            joins.push(`LEFT OUTER JOIN\n    ${qs(schema, table)} AS ${alias}\n  ON\n    ${qi(classNameFirstChar)}.${qi(spec.foreignKeyField)} = ${alias}.${qi(relatedPkField.Name)}${instanceScopeClause}`);
            selects.push(`    ${alias}.${qi(latF.Name)} AS ${qi(spec.lat)},\n    ${alias}.${qi(lngF.Name)} AS ${qi(spec.lng)}`);
        }
        return { select: selects.join(',\n'), joins: joins.join('\n') };
    }

    protected generateEmbeddedGeoJoins(entity: EntityInfo, classNameFirstChar: string): string {
        const { joins } = this.generateEmbeddedGeoSelect(entity, classNameFirstChar);
        return joins ? ((entity.Fields.length ? '\n' : '') + joins) : '';
    }

    /**
     * Generate SELECT aliases from the RecordGeoCode LEFT JOIN → __mj_Latitude / __mj_Longitude.
     */
    protected generateRecordGeoCodeFields(qi: (name: string) => string): string {
        return `    __mj_rgc.${qi('Latitude')} AS ${qi('__mj_Latitude')},\n    __mj_rgc.${qi('Longitude')} AS ${qi('__mj_Longitude')}`;
    }

    async GenerateBaseViewRelatedFieldsString(pool: CodeGenConnection, entityFields: EntityFieldInfo[]): Promise<string> {
        let sOutput: string = '';
        let fieldCount: number = 0;
        const manageMD = MJGlobal.Instance.ClassFactory.CreateInstance<ManageMetadataBase>(ManageMetadataBase)!;
        const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
        const allGeneratedAliases: string[] = [];

        // Get fields that are related entities with join field configuration.
        //
        // BACKWARD COMPATIBILITY LOGIC:
        // This handles two cases:
        // 1. Legacy behavior: IncludeRelatedEntityNameFieldInBaseView=true, no RelatedEntityJoinFieldsConfig
        //    → Automatically defaults to { mode: 'extend' } and joins the related entity's NameField (as before)
        // 2. New behavior: RelatedEntityJoinFieldsConfig specified
        //    → Can 'extend' the NameField with additional fields, 'override' it completely, or 'disable' joins
        //
        // Result: _RelatedEntityJoinFieldMappings is populated with all fields to be joined from the related entity.
        //         If both old and new configs are set, they work together (new fields extend or replace the NameField).
        const qualifyingFields = entityFields.filter(f => f.RelatedEntityID && (f.IncludeRelatedEntityNameFieldInBaseView || f.RelatedEntityJoinFieldsConfig));

        // PostgreSQL bootstrap fix: on a fresh PG install, vwEntityFields may be a simple
        // SELECT * without JOINs, so related entity properties (RelatedEntity, RelatedEntityClassName,
        // RelatedEntitySchemaName, RelatedEntityBaseTable, RelatedEntityBaseView, RelatedEntityCodeName)
        // are NULL even though ef.RelatedEntityID is populated. Resolve all of them from the loaded
        // entities list so the first CodeGen run can generate proper JOIN-based views.
        for (const ef of qualifyingFields) {
            if (ef.RelatedEntityID && (!ef.RelatedEntity || !ef.RelatedEntityClassName || !ef.RelatedEntitySchemaName || !ef.RelatedEntityBaseTable)) {
                const relatedEntity = md.Entities.find(e => e.ID.toLowerCase() === ef.RelatedEntityID!.toLowerCase());
                if (relatedEntity) {
                    if (!ef.RelatedEntity) ef.RelatedEntity = relatedEntity.Name;
                    if (!ef.RelatedEntityClassName) ef.RelatedEntityClassName = relatedEntity.ClassName || relatedEntity.BaseTable;
                    if (!ef.RelatedEntitySchemaName) ef.RelatedEntitySchemaName = relatedEntity.SchemaName;
                    if (!ef.RelatedEntityBaseTable) ef.RelatedEntityBaseTable = relatedEntity.BaseTable;
                    if (!ef.RelatedEntityBaseView) ef.RelatedEntityBaseView = relatedEntity.BaseView;
                    if (!ef.RelatedEntityCodeName) ef.RelatedEntityCodeName = relatedEntity.CodeName;
                }
            }
        }

        for (const ef of qualifyingFields) {
            const config = ef.RelatedEntityJoinFieldsConfig || { mode: 'extend' };
            if (config.mode === 'disable') {
                continue;
            }

            ef._RelatedEntityJoinFieldMappings = [];
            let anyFieldIsVirtual = false;
            let anyFieldIsComputed = false;

            // 1. Handle NameField (if not overridden)
            // In 'extend' mode: include the NameField (backward compatible with IncludeRelatedEntityNameFieldInBaseView)
            // In 'override' mode: skip the NameField, only use explicitly configured fields
            if (config.mode !== 'override' && ef.IncludeRelatedEntityNameFieldInBaseView) {
                const { nameField, nameFieldIsVirtual, nameFieldIsComputed } = this.getIsNameFieldForSingleEntity(ef.RelatedEntity);

                const selfLink = this.SelfLinkToDeclaredName(ef, nameField, nameFieldIsComputed);

                // Self-FK + view-only NameField + dialect that can't handle self-join → skip.
                // A view-only column (IsVirtual=1, IsComputed=0) can only be read from the
                // view, so the join must target the view; but PG's strict `CREATE OR REPLACE
                // VIEW` parser raises 42P01 on a body that LEFT-JOINs the view-being-created
                // to itself, and SQL Server's parse-time name resolution fails the same way
                // post-DROP. Skipping drops the virtual lookup column from the view.
                //
                // For computed/generated columns (IsVirtual=1, IsComputed=1), the column is
                // physically in the base table — the join target is the base table (not the
                // view) — so the self-reference issue doesn't apply and we DON'T skip.
                const isSelfFK = ef.RelatedEntityID && ef.EntityID && ef.RelatedEntityID.toLowerCase() === ef.EntityID.toLowerCase();
                if (selfLink === null && nameField !== '' && nameFieldIsVirtual && !nameFieldIsComputed && isSelfFK && !this._dbProvider.canSelfJoinViewForVirtualNameField()) {
                    const owningEntity = md.Entities.find(e => UUIDsEqual(e.ID, ef.EntityID));
                    logStatus(`  Skipping self-referential view-only NameField join for ${owningEntity?.Name ?? ef.EntityID}.${ef.Name} (dialect: ${this._dbProvider.PlatformKey})`);
                    continue;
                }

                // 'skip' drops the name only; the join fields configured below are still added.
                if (nameField !== '' && selfLink !== 'skip') {
                    // only add to the output, if we found a name field for the related entity.
                    ef._RelatedEntityTableAlias = ef.RelatedEntityClassName + '_' + ef.Name;

                    // This next section generates a field name for the new virtual field and makes sure it doesn't collide with a field in the base table
                    const candidateName = this.stripID(ef.Name);

                    // Skip if candidateName is empty (e.g., field named exactly "ID")
                    // This happens in table-per-type inheritance where child.ID is FK to parent.ID
                    // stripID("ID") returns "" which would generate invalid SQL: AS []
                    if (candidateName.trim().length === 0) {
                        logStatus(`  Skipping related entity name field for ${ef.Name} in entity - stripID returned empty string (likely inheritance pattern)`);
                    }
                    else {
                        // check to make sure candidateName is not already a field name in the base table (other than a virtual field of course, as that is what we're creating)
                        // because if it is, we need to change it to something else
                        const bFound = entityFields.find(f => f.IsVirtual === false && f.Name.trim().toLowerCase() === candidateName.trim().toLowerCase()) !== undefined ||
                            allGeneratedAliases.some(a => a.toLowerCase() === candidateName.trim().toLowerCase());
                        const safeAlias = bFound ? candidateName + '_Virtual' : candidateName;

                        ef._RelatedEntityNameFieldMap = safeAlias;
                        ef._RelatedEntityJoinFieldMappings.push({
                            sourceField: nameField,
                            alias: safeAlias,
                            // A self-link calculates the name from the base table, so it is not view-only.
                            isVirtual: nameFieldIsVirtual && selfLink === null,
                            isComputed: nameFieldIsComputed
                        });
                        allGeneratedAliases.push(safeAlias);
                        if (selfLink) this.selfLinkSelects.set(ef, selfLink);
                        if (nameFieldIsVirtual && selfLink === null) anyFieldIsVirtual = true;
                        if (nameFieldIsComputed) anyFieldIsComputed = true;

                        // check to see if the database already knows about the RelatedEntityNameFieldMap or not
                        if (ef.RelatedEntityNameFieldMap === null ||
                            ef.RelatedEntityNameFieldMap === undefined ||
                            ef.RelatedEntityNameFieldMap.trim().length === 0) {
                            // the database doesn't yet know about this RelatedEntityNameFieldMap, so we need to update it
                            // first update the actul field in the metadata object so it can be used from this point forward
                            // and it also reflects what the DB will hold
                            ef.RelatedEntityNameFieldMap = ef._RelatedEntityNameFieldMap;
                            // then update the database itself
                            await manageMD.updateEntityFieldRelatedEntityNameFieldMap(pool, ef.ID, ef.RelatedEntityNameFieldMap);
                        }
                    }
                }
            }

            // 2. Handle configured additional fields
            if (config.fields && config.fields.length > 0) {
                const currentEntity = md.Entities.find(e => UUIDsEqual(e.ID, ef.EntityID));
                for (const fieldConfig of config.fields) {
                    const fieldName = fieldConfig.field;
                    const alias = fieldConfig.alias || this.generateDefaultAlias(ef.Name, fieldName);

                    // Validate field exists on related entity, or is about to as a declared column
                    if (!this.validateFieldExists(ef.RelatedEntity, fieldName) && !this.declaredColumns?.ViewColumnNames(ef.RelatedEntity).has(fieldName.toLowerCase())) {
                        logError(`RelatedEntityJoinFields: Field '${fieldName}' not found on entity '${ef.RelatedEntity}' (FK: ${ef.Name})`);
                        continue;
                    }

                    // Check for alias collisions
                    if (currentEntity && this.hasAliasCollision(currentEntity, alias, allGeneratedAliases)) {
                        logError(`RelatedEntityJoinFields: Alias '${alias}' for field '${fieldName}' would collide with an existing field or alias in entity '${currentEntity.Name}'`);
                        continue;
                    }

                    // Get field metadata from related entity to check if virtual / computed
                    const relatedEntity = md.EntityByName(ef.RelatedEntity);
                    const relatedField = relatedEntity?.Fields.find(f => f.Name.toLowerCase() === fieldName.toLowerCase());
                    // A declared view column is only in the view, whatever its field says or lacks so far.
                    const declaredInView = this.declaredColumns?.ViewColumnNames(ef.RelatedEntity).has(fieldName.toLowerCase()) === true;
                    const isVirtual = declaredInView || relatedField?.IsVirtual || false;
                    const isComputed = !declaredInView && (relatedField?.IsComputed || false);

                    ef._RelatedEntityJoinFieldMappings.push({
                        sourceField: fieldName,
                        alias: alias,
                        isVirtual: isVirtual,
                        isComputed: isComputed
                    });
                    allGeneratedAliases.push(alias);
                    if (isVirtual) anyFieldIsVirtual = true;
                    if (isComputed) anyFieldIsComputed = true;
                }
            }

            // 3. Generate SQL for the mappings
            if (ef._RelatedEntityJoinFieldMappings.length > 0) {
                ef._RelatedEntityTableAlias = ef.RelatedEntityClassName + '_' + ef.Name;
                ef._RelatedEntityNameFieldIsVirtual = anyFieldIsVirtual;
                // The join target is one table or view for every mapping, and only the view has a view-only column.
                ef._RelatedEntityNameFieldIsComputed = anyFieldIsComputed && !ef._RelatedEntityJoinFieldMappings.some(m => m.isVirtual && !m.isComputed);

                this.RecordJoinedColumns(ef);
                for (const mapping of ef._RelatedEntityJoinFieldMappings) {
                    const qi = this._dbProvider.Dialect.QuoteIdentifier.bind(this._dbProvider.Dialect);
                    sOutput += `${fieldCount === 0 ? '' : ','}\n    ${this.JoinedColumnSQL(ef, mapping)} AS ${qi(mapping.alias)}`;
                    fieldCount++;
                }
            }
        }
        return sOutput;
    }

    /** @deprecated Use {@link GenerateBaseViewRelatedFieldsString}. */
    async generateBaseViewRelatedFieldsString(pool: CodeGenConnection, entityFields: EntityFieldInfo[]): Promise<string> {
      return this.GenerateBaseViewRelatedFieldsString(pool, entityFields);
    }

    /** The SQL a joined column selects: the joined table's column, or a self-link's calculation. */
    protected JoinedColumnSQL(ef: EntityFieldInfo, mapping: { sourceField: string; alias: string }): string {
        const selfLink = this.selfLinkSelects.get(ef);
        if (selfLink && mapping.sourceField === this.declaredSelfNameField(ef)) return selfLink;
        return `${ef._RelatedEntityTableAlias}.${this._dbProvider.Dialect.QuoteIdentifier(mapping.sourceField)}`;
    }

    private declaredSelfNameField(ef: EntityFieldInfo): string | undefined {
        const owner = new Metadata().Entities.find(e => UUIDsEqual(e.ID, ef.EntityID)); // global-provider-ok: codegen runs offline against a single provider
        return owner ? this.declaredColumns?.NameFieldOverride(owner)?.NameField : undefined;
    }

    /**
     * For a foreign key to the entity itself whose name is a declared view column, the expression
     * that calculates the name from the joined base table (design §4). Returns null when the usual
     * rules apply, and 'skip' when there is nothing to lose and no name can be selected.
     */
    protected SelfLinkToDeclaredName(ef: EntityFieldInfo, nameField: string, nameFieldIsComputed: boolean): string | null | 'skip' {
        this.selfLinkSelects.delete(ef);
        const run = this.declaredColumns;
        if (!run || nameFieldIsComputed || !UUIDsEqual(ef.RelatedEntityID, ef.EntityID)) return null;
        const owner = new Metadata().Entities.find(e => UUIDsEqual(e.ID, ef.EntityID)); // global-provider-ok: codegen runs offline against a single provider
        const column = owner ? run.For(owner.Name)?.Columns.find(c => c.Column.Name === nameField && !c.Column.Computed) : undefined;
        if (!owner || !column) return null;

        const alias = `${ef.RelatedEntityClassName}_${ef.Name}`;
        const errorsBefore = run.Errors.length;
        const composed = run.Compose(owner, column, this.TableViewColumns(owner, alias));
        if (composed?.OwnTableOnly) {
            const key = `${alias}.${this._dbProvider.Dialect.QuoteIdentifier(ef.RelatedEntityFieldName)}`;
            return `CASE WHEN ${key} IS NULL THEN NULL ELSE ${composed.SQL} END`;
        }
        // Whatever stopped the calculation is not an error of the declaration itself.
        run.Errors.splice(errorsBefore);
        const existing = owner.Fields.find(f => f.IsVirtual && f.Name.toLowerCase() === (ef.RelatedEntityNameFieldMap ?? '').toLowerCase());
        if (existing) {
            run.AddError(owner.Name, nameField, `the view's "${existing.Name}" column, the name behind ${ef.Name}, would be removed: ` +
                `the declared name reads other records, and a view cannot join itself. Turn off IncludeRelatedEntityNameFieldInBaseView on ${ef.Name} in "Fields" to accept the loss.`);
        }
        else {
            logStatus(`  No name column for ${owner.Name}.${ef.Name}: its declared name reads other records, and a view cannot join itself.`);
        }
        return 'skip';
    }

    /** Tells the run which view columns copy a column of a joined entity. */
    protected RecordJoinedColumns(ef: EntityFieldInfo): void {
        const run = this.declaredColumns;
        const owner = run ? new Metadata().Entities.find(e => UUIDsEqual(e.ID, ef.EntityID)) : undefined; // global-provider-ok: codegen runs offline against a single provider
        if (!run || !owner) return;
        const joinsView = ef._RelatedEntityNameFieldIsVirtual && !ef._RelatedEntityNameFieldIsComputed;
        for (const mapping of ef._RelatedEntityJoinFieldMappings) {
            run.AddJoinedColumn({ EntityName: owner.Name, Alias: mapping.alias, RelatedEntityName: ef.RelatedEntity, SourceField: mapping.sourceField, JoinsView: joinsView });
        }
    }

    /** The entity's own physical columns, selected from `alias`. */
    protected TableViewColumns(entity: EntityInfo, alias: string): Map<string, ViewColumn> {
        const excluded = ExcludedBaseViewFieldNames(entity.Name, configInfo?.baseViewExcludedFields ?? []);
        const gone = this.computedMoves.GoneFromViews(entity);
        const columns = OwnTableFields(entity).filter(f => !excluded.has(f.Name.toLowerCase()) && !gone.has(f.Name.toLowerCase()));
        return new Map(columns.map(f => [f.Name.toLowerCase(), {
            Name: f.Name,
            SQL: `${alias}.${this._dbProvider.Dialect.QuoteIdentifier(f.Name)}`,
            Kind: ColumnKindOf(f.Type),
            Sources: [{ Entity: entity.Name, Field: f.Name }],
        }]));
    }

    /** Every column the entity's base view selects that a declared expression may use. */
    protected DeclaredViewColumns(entity: EntityInfo, alias: string): Map<string, ViewColumn> {
        const qi = this._dbProvider.Dialect.QuoteIdentifier.bind(this._dbProvider.Dialect);
        const columns = this.TableViewColumns(entity, alias);
        for (const parent of InheritedParentColumns(entity, p => this.computedMoves.GoneFromViews(p))) {
            columns.set(parent.Field.Name.toLowerCase(), {
                Name: parent.Field.Name,
                SQL: `${parent.Alias}.${qi(parent.Field.Name)}`,
                Kind: ColumnKindOf(parent.Field.Type),
                Sources: [{ Entity: entity.Name, Field: parent.Field.Name }],
            });
        }
        const joined = entity.Fields.filter(f => f.RelatedEntityID && (f.IncludeRelatedEntityNameFieldInBaseView || f.RelatedEntityJoinFieldsConfig));
        for (const ef of joined) {
            for (const mapping of ef._RelatedEntityJoinFieldMappings ?? []) {
                const related = new Metadata().Entities.find(e => UUIDsEqual(e.ID, ef.RelatedEntityID)); // global-provider-ok: codegen runs offline against a single provider
                const source = related?.Fields.find(f => f.Name.toLowerCase() === mapping.sourceField.toLowerCase());
                const sql = this.JoinedColumnSQL(ef, mapping);
                columns.set(mapping.alias.toLowerCase(), {
                    Name: mapping.alias,
                    SQL: this.selfLinkSelects.has(ef) ? `(${sql})` : sql,
                    Kind: ColumnKindOf(source?.Type),
                    Sources: [
                        { Entity: entity.Name, Field: mapping.alias },
                        { Entity: entity.Name, Field: ef.Name },
                        { Entity: related?.Name ?? ef.RelatedEntity, Field: source?.Name ?? mapping.sourceField },
                    ],
                });
            }
        }
        return columns;
    }

    /** The select items of the entity's declared view columns. Failures are kept on the run. */
    protected GenerateDeclaredColumnSelects(entity: EntityInfo, alias: string): string {
        const run = this.declaredColumns;
        const declared = run?.For(entity.Name)?.Columns.filter(c => !c.Column.Computed) ?? [];
        if (!run || declared.length === 0) return '';
        const columns = this.DeclaredViewColumns(entity, alias);
        const selects: string[] = [];
        for (const column of declared) {
            const name = column.Column.Name;
            if (columns.has(name.toLowerCase())) {
                run.AddError(entity.Name, name, 'its name matches a column the view already has.');
                continue;
            }
            const composed = run.Compose(entity, column, columns);
            if (composed) selects.push(`    ${composed.SQL} AS ${this._dbProvider.Dialect.QuoteIdentifier(name)}`);
        }
        return selects.join(',\n');
    }

    /** True when the view holds declared SQL, joins a column that does, or loses a declared column. */
    protected EmbedsDeclaredSQL(entity: EntityInfo): boolean {
        const run = this.declaredColumns;
        if (!run) return false;
        if ((run.For(entity.Name)?.Removed.length ?? 0) > 0 || this.computedMoves.Affects(entity)) return true;
        return run.ViewColumnNames(entity.Name).size > 0 || run.CopiesOfDeclared().some(c => c.EntityName === entity.Name);
    }

    /**
     * Resolves and validates every declared column before any view is written, then saves the source
     * lists that must be in place first. Returns false, having changed no view, when a declaration
     * cannot work. `withoutViews` are the entities in scope whose views this pass does not write.
     */
    protected async PrepareDeclaredColumns(pool: CodeGenConnection, entities: EntityInfo[], withoutViews: EntityInfo[]): Promise<boolean> {
        this.entitiesWithoutViews = withoutViews;
        this.declaredColumns = null;
        this.computedMoves = new ComputedMoves();
        this.selfLinkSelects = new Map();
        const run = await this.createDeclaredColumnRun(pool, configInfo.excludeSchemas);
        if (!run) {
            this.RecordSQLPassStepFailure('Declared columns', 'The Configuration of one or more entities could not be read');
            return false;
        }
        if (run.IsEmpty) return true;
        this.declaredColumns = run;
        const problems = await this.PrepareComputedColumns(pool, run, entities);

        // Generating every view records which columns copy which, and composes each expression.
        for (const entity of entities.filter(e => !e.VirtualEntity && !e.ExternalDataSourceID && e.PrimaryKeys.length > 0)) {
            if (entity.BaseViewGenerated || entity.HasLayeredBaseView) await this.GenerateBaseViewPieces(pool, entity);
            this.ComposeComputedSources(run, entity);
        }
        problems.push(...run.Errors.map(e => e.message));
        if (problems.length === 0) {
            try {
                EntitiesNeedingViewOrder(entities, run.Dependencies());
            }
            catch (e) {
                problems.push(e instanceof Error ? e.message : String(e));
            }
        }
        if (problems.length > 0) {
            for (const problem of problems) {
                logError(problem);
                this.RecordSQLPassStepFailure('Declared columns', problem);
            }
            return false;
        }
        this.ReportDeclaredWarnings(run, entities);
        await this.SaveCombinedRecords(pool, run, entities);
        // The log must hold these views even when this database has them already: another one may not.
        ManageMetadataBase.AddNewEntitiesToModifiedList(entities.filter(e => (run.For(e.Name)?.Removed.length ?? 0) > 0 || this.computedMoves.Affects(e)).map(e => e.Name));
        return true;
    }

    /**
     * Reads the tables behind computed columns, and finds those that are leaving or entering. Returns
     * what stops the pass before any view is written: a column whose table change was refused, or
     * something other than a view this pass writes that depends on a column to drop.
     */
    protected async PrepareComputedColumns(pool: CodeGenConnection, run: DeclaredColumnRun, entities: EntityInfo[]): Promise<string[]> {
        const problems: string[] = [];
        const context = this.tableChangeContext(pool, run);
        for (const declared of EntitiesWithComputedColumns(run, entities)) {
            const table = await ReadTableState(context, declared);
            this.computedMoves.Add(declared, table);
            if (declared.Columns.some(c => IsMovingToTable(c.Column, RecordsOf(declared.Entity), table.Columns))) await this.prepareArrivals(pool, run, declared);
            problems.push(...UnappliedComputedColumns(declared, table).map(e => e.message));
        }
        for (const { Entity: entity, Removed } of EntitiesWithComputedColumns(run, this.entitiesWithoutViews)) {
            // A column that stays declared waits here: no view would calculate it once the table lost it.
            const removing: EntityColumns = { Entity: entity, Columns: [], Removed, Fields: [] };
            this.computedMoves.Add(removing, await ReadTableState(context, removing));
        }
        const written = entities.filter(e => run.WritesView(e.Name)).map(e => ({ Schema: e.SchemaName, Name: e.GeneratedViewName }));
        for (const removal of this.computedMoves.Leaving) {
            const { Entity: entity, Column } = removal;
            const blocker = await this._dbProvider.FindComputedColumnBlocker(pool, { Schema: entity.SchemaName, Table: entity.BaseTable, Column }, written);
            if (blocker === null) continue;
            const problem = `Computed column "${Column}" on ${entity.Name} cannot be removed from its table: ${blocker} depends on it. Take the column out of that first, or drop it and create it again afterwards.`;
            if (!this.entitiesWithoutViews.includes(entity)) {
                problems.push(problem);
                continue;
            }
            // Often the view from when the entity was in the API. That is no reason to stop the others.
            LogWarning(`   > ${problem}`);
            removal.Stage = 'Kept';
        }
        return problems;
    }

    /** Has the views calculate each column that is to enter the table of `declared`, until the table has it. */
    private async prepareArrivals(pool: CodeGenConnection, run: DeclaredColumnRun, declared: EntityColumns): Promise<void> {
        const changes = await PrepareTableChanges(this.tableChangeContext(pool, run), declared);
        for (const change of changes.filter(c => c.AfterViews)) {
            this.computedMoves.AddArrival(change);
            run.SetComputed(change.Entity.Name, change.Change.Column, false);
        }
    }

    private tableChangeContext(pool: CodeGenConnection, run: DeclaredColumnRun): DeclaredMetadataContext {
        return {
            Run: run,
            Schema: mjCoreSchema,
            Dialect: this._dbProvider.Dialect,
            Database: {
                Query: async sql => (await pool.query(sql)).recordset as FieldRow[],
                Execute: async (sql, description) => { await SQLLogging.LogSQLAndExecute(pool, sql, description); },
                ApplyColumnChange: change => this._dbProvider.ApplyComputedColumnChange(pool, change),
                StoredExpression: expression => this._dbProvider.StoredExpression(pool, expression),
            },
        };
    }

    private async loadColumnsOf(pool: CodeGenConnection, schema: string, tableOrView: string) {
        const query = async (sql: string): Promise<FieldRow[]> => (await pool.query(sql)).recordset as FieldRow[];
        return LoadTableColumns(query, schema, tableOrView, this._dbProvider.PlatformKey, this._dbProvider.Dialect);
    }

    /**
     * The last steps of a removal and of a move into the table (design §4): the tables change, the
     * views are written in their normal form, and the removed columns' protection ends.
     */
    protected async FinishColumnMoves(pool: CodeGenConnection, directory: string, entities: EntityInfo[]): Promise<boolean> {
        const run = this.declaredColumns;
        if (!run) return true;
        const rewrite = new Set<EntityInfo>();
        const dropped = await this.DropLeavingColumns(pool, entities, rewrite);
        const added = await this.AddArrivingColumns(pool, run, entities, rewrite);
        const written = await this.WriteViewsAgain(pool, directory, entities.filter(e => rewrite.has(e)));
        const cleared = await this.ClearRemovedRecords(pool, run, [...entities, ...this.entitiesWithoutViews]);
        return dropped && added && written && cleared;
    }

    /** False when the view of `entity` failed in this pass, or may have: it can still have its previous columns. */
    protected ViewWasWritten(entity: EntityInfo): boolean {
        if (this.viewOutcomeUnknown || (this.customViewRefreshFailed && !entity.BaseViewGenerated)) return false;
        return !this.FailedViewEntityNames().has(entity.Name);
    }

    /** The entities whose fields the prune must leave alone: their views can still have the columns. */
    protected EntitiesKeptFromFieldPrune(entities: EntityInfo[]): string[] {
        return [...entities, ...this.entitiesWithoutViews].filter(e => !this.ViewWasWritten(e)).map(e => e.Name);
    }

    /**
     * Drops each column that is leaving, once every view over its table was written without it, and
     * adds those views to `rewrite`. A column that has to stay is put back in the views, unless they
     * already calculate it because only `Computed` was turned off. A view that failed is left alone:
     * it still has its previous columns.
     */
    protected async DropLeavingColumns(pool: CodeGenConnection, entities: EntityInfo[], rewrite: Set<EntityInfo>): Promise<boolean> {
        let success = true;
        for (const removal of this.computedMoves.Leaving) {
            const views = ViewsWithTableOf(removal.Entity, entities);
            const dropped = await this.dropLeavingColumn(pool, removal, views);
            success = dropped && success;
            if (!dropped && removal.TurnedOff) continue;
            removal.Stage = dropped ? 'Dropped' : 'Kept';
            // Not ViewWasWritten: a view that only may have failed can also have lost the column, so it is written again.
            for (const entity of views.filter(e => !this.FailedViewEntityNames().has(e.Name))) rewrite.add(entity);
        }
        return success;
    }

    /**
     * Puts each column that is entering in its table, once every view over that table was written to
     * leave it out, and adds those views to `rewrite`, with those that join the entity to show the
     * column: they can join its table now. When it cannot, the view goes on calculating the column,
     * its record says so, and the next run tries again.
     */
    protected async AddArrivingColumns(pool: CodeGenConnection, run: DeclaredColumnRun, entities: EntityInfo[], rewrite: Set<EntityInfo>): Promise<boolean> {
        let success = true;
        for (const arrival of this.computedMoves.Arriving) {
            const views = ViewsWithTableOf(arrival.Entity, entities);
            if (!await this.addArrivingColumn(pool, run, arrival, views)) {
                success = false;
                continue;
            }
            this.markArrived(run, arrival);
            for (const entity of [...views, ...this.viewsJoiningColumn(arrival, entities)]) rewrite.add(entity);
        }
        return success;
    }

    /** Those of `entities` whose views, as this pass wrote them, show the column through a foreign key. */
    private viewsJoiningColumn(arrival: PreparedChange, entities: EntityInfo[]): EntityInfo[] {
        const column = arrival.Change.Column.toLowerCase();
        const id = NormalizeUUID(arrival.Entity.ID);
        return entities.filter(e => this.ViewWasWritten(e) && e.Fields.some(f => f.RelatedEntityID && NormalizeUUID(f.RelatedEntityID) === id
            && f._RelatedEntityJoinFieldMappings?.some(m => m.sourceField.toLowerCase() === column)));
    }

    private async addArrivingColumn(pool: CodeGenConnection, run: DeclaredColumnRun, arrival: PreparedChange, views: EntityInfo[]): Promise<boolean> {
        const { Entity: entity, Change: { Column } } = arrival;
        if (!this.viewsAllowMove(views, `Computed column "${Column}" on ${entity.Name} is not in its table yet`)) return false;
        try {
            const context = this.tableChangeContext(pool, run);
            const rows = await LoadFieldRows(context.Database.Query, [entity], mjCoreSchema, this._dbProvider.Dialect);
            const row = rows.get(NormalizeUUID(entity.ID))?.find(r => String(r.Name).toLowerCase() === Column.toLowerCase());
            await ApplyPreparedChange(context, arrival, row);
            return true;
        }
        catch (e) {
            const message = `Declared column "${Column}" on ${entity.Name}: ${e instanceof Error ? e.message : String(e)} ${DROP_COMPUTED_ADVICE}`;
            logError(message);
            this.RecordSQLPassStepFailure('Declared columns', message);
            return false;
        }
    }

    /** From here on the views select the column from the table, as they will once STEP 3 has updated its field. */
    private markArrived(run: DeclaredColumnRun, arrival: PreparedChange): void {
        const { Entity: entity, Change: { Column } } = arrival;
        this.computedMoves.Arrived(arrival);
        run.SetComputed(entity.Name, Column, true);
        for (const field of entity.Fields.filter(f => f.Name.toLowerCase() === Column.toLowerCase())) field.IsComputed = true;
        this.ComposeComputedSources(run, entity);
    }

    /** False, with a warning that starts with `state`, when one of `views` can still have its previous columns. */
    private viewsAllowMove(views: EntityInfo[], state: string): boolean {
        const failed = views.filter(e => !this.ViewWasWritten(e)).map(e => e.Name);
        if (failed.length === 0) return true;
        LogWarning(`   > ${state}, because these views were not written: ${failed.join(', ')}. The next run tries again.`);
        return false;
    }

    /** Writes the views of `entities` once more, now that their tables have changed. */
    protected async WriteViewsAgain(pool: CodeGenConnection, directory: string, entities: EntityInfo[]): Promise<boolean> {
        const composable = await this.composableViews(pool, entities);
        const success = composable.length === entities.length;
        if (composable.length === 0) return success;
        const result = await this.GenerateAndExecuteEntitySQLToSeparateFiles({
            pool,
            entities: composable,
            directory,
            onlyPermissions: false,
            skipExecution: false,
            writeFiles: true,
            batchSize: 1,
            enableSQLLoggingForNewOrModifiedEntities: true,
        });
        return result.Success && success;
    }

    /**
     * The entities whose declared columns still work with the columns their tables have now. Writing
     * the view of any other would leave the column out without an error, so it is reported instead.
     */
    private async composableViews(pool: CodeGenConnection, entities: EntityInfo[]): Promise<EntityInfo[]> {
        const errors = this.declaredColumns?.Errors ?? [];
        const composable: EntityInfo[] = [];
        for (const entity of entities) {
            const before = errors.length;
            if (entity.BaseViewGenerated || entity.HasLayeredBaseView) await this.GenerateBaseViewPieces(pool, entity);
            const problems = errors.splice(before);
            if (problems.length === 0) composable.push(entity);
            for (const { message } of problems) {
                logError(message);
                this.RecordSQLPassStepFailure('Declared columns', message);
            }
        }
        return composable;
    }

    private async dropLeavingColumn(pool: CodeGenConnection, removal: ComputedRemoval, views: EntityInfo[]): Promise<boolean> {
        const { Entity: entity, Column } = removal;
        if (!this.viewsAllowMove(views, `Computed column "${Column}" on ${entity.Name} stays in its table`)) return false;
        try {
            await this._dbProvider.ApplyComputedColumnChange(pool, { Schema: entity.SchemaName, Table: entity.BaseTable, Column, Drop: true });
            return true;
        }
        catch (e) {
            const message = `Computed column "${Column}" on ${entity.Name} stays in its table: ${e instanceof Error ? e.message : String(e)}`;
            logError(message);
            this.RecordSQLPassStepFailure('Declared columns', message);
            return false;
        }
    }

    /**
     * Clears the record of every removed column that no view and no table has any more. Until then
     * the record is what hides the column, and what tells the next run to finish.
     */
    protected async ClearRemovedRecords(pool: CodeGenConnection, run: DeclaredColumnRun, entities: EntityInfo[]): Promise<boolean> {
        const finished = new Map<EntityInfo, Set<string>>();
        for (const entity of entities) {
            const names = await this.finishedRemovals(pool, run, entity);
            if (names.length > 0) finished.set(entity, new Set(names));
        }
        const query = async (sql: string): Promise<FieldRow[]> => (await pool.query(sql)).recordset as FieldRow[];
        const rows = await LoadFieldRows(query, [...finished.keys()], mjCoreSchema, this._dbProvider.Dialect);
        let success = true;
        for (const [entity, names] of finished) {
            for (const row of (rows.get(NormalizeUUID(entity.ID)) ?? []).filter(r => names.has(String(r.Name).toLowerCase()))) {
                try {
                    const statement = ClearRecordSQL(row, mjCoreSchema, this._dbProvider.Dialect);
                    if (statement !== null) await SQLLogging.LogSQLAndExecute(pool, statement, `SQL text to clear the record of removed column ${entity.Name}.${row.Name}`);
                }
                catch (e) {
                    const message = `${entity.Name}.${row.Name}: the record of the removed column was not cleared: ${e instanceof Error ? e.message : String(e)}`;
                    logError(message);
                    this.RecordSQLPassStepFailure('Declared columns', message);
                    success = false;
                }
            }
        }
        return success;
    }

    /** Lower-case names of the entity's removed columns that are gone from its view and its table. */
    private async finishedRemovals(pool: CodeGenConnection, run: DeclaredColumnRun, entity: EntityInfo): Promise<string[]> {
        const inTable = this.computedMoves.StillInTable(entity);
        const names = (run.For(entity.Name)?.Removed ?? []).filter(n => !inTable.has(n.toLowerCase()));
        if (names.length === 0 || !this.ViewWasWritten(entity)) return [];
        if (run.WritesView(entity.Name) && !this.entitiesWithoutViews.includes(entity)) return names.map(n => n.toLowerCase());
        // This pass does not write the view, so what it has now decides.
        const inView = new Set((await this.loadColumnsOf(pool, entity.SchemaName, entity.BaseView)).map(c => c.Name.toLowerCase()));
        for (const name of names.filter(n => inView.has(n.toLowerCase()))) {
            LogWarning(`   > Removed column "${name}" on ${entity.Name} stays hidden, because CodeGen does not write the view ${entity.BaseView}, which still has it. Take it out of that view.`);
        }
        return names.map(n => n.toLowerCase()).filter(n => !inView.has(n));
    }

    /**
     * The SQL of one entity, for a caller that captures it outside a CodeGen run (the PostgreSQL
     * migration bake). Declarations and records are loaded first, as a full run does, so the
     * captured view has the entity's declared columns. Throws when a declaration cannot be applied.
     */
    public async CaptureEntitySQL(options: Parameters<SQLCodeGenBase['GenerateSingleEntitySQLToSeparateFiles']>[0]) {
        const run = await this.createDeclaredColumnRun(options.pool, this.CaptureExcludedSchemas(options.entity));
        if (!run) throw new Error('The Configuration of one or more entities could not be read');
        this.declaredColumns = run.IsEmpty ? null : run;
        this.computedMoves = new ComputedMoves();
        this.selfLinkSelects = new Map();
        const captured = await this.GenerateSingleEntitySQLToSeparateFiles(options);
        if (run.Errors.length > 0) throw new Error(run.Errors.map(e => e.message).join('\n'));
        return captured;
    }

    /**
     * Has {@link GenerateAppliedBaseView} write the declared columns this database already has, as
     * CodeGen's records state them. Declarations are left out: they are not validated yet when a run
     * recompiles its views, and a column must have its record before a view shows it.
     */
    public UseAppliedDeclaredColumns(excludeSchemas: readonly string[]): void {
        const run = new DeclaredColumnRun({
            Entities: new Metadata().Entities, // global-provider-ok: codegen runs offline against a single provider
            ExcludeSchemas: excludeSchemas,
            File: null,
            Platform: this._dbProvider.PlatformKey,
            RetractRemovedFileColumns: false,
            AppliedOnly: true,
        });
        this.declaredColumns = run.IsEmpty ? null : run;
        this.computedMoves = new ComputedMoves();
        this.selfLinkSelects = new Map();
    }

    /**
     * {@link GenerateBaseView} with the applied declared columns. Throws when one of them cannot be
     * written, or a record puts one in the table and the table does not have it, so the caller keeps
     * the view as it is instead of losing the column.
     */
    public async GenerateAppliedBaseView(pool: CodeGenConnection, entity: EntityInfo, extraBaseTableColumns?: readonly string[]): Promise<string> {
        const unreadable = entity.Fields.filter(f => f.DeclaredColumnRecord.Kind === 'Invalid').map(f => f.Name);
        if (unreadable.length > 0) {
            throw new Error(`CodeGen's declared-column record cannot be read on ${unreadable.join(', ')}, so the view is left as it is.`);
        }
        const gone = await this.computedColumnsGoneFromTable(pool, entity);
        if (gone.length > 0) {
            throw new Error(`The table of ${entity.Name} does not have the computed column ${gone.join(', ')} that CodeGen's record puts there, so the view is left as it is.`);
        }
        const viewSQL = await this.GenerateBaseView(pool, entity, extraBaseTableColumns);
        const problems = this.declaredColumns?.Errors.filter(e => e.EntityName === entity.Name) ?? [];
        if (problems.length > 0) throw new Error(problems.map(e => e.message).join('\n'));
        return viewSQL;
    }

    /** Columns recorded as `Computed` that the table lacks. A view takes these from the table, so it would lose them. */
    private async computedColumnsGoneFromTable(pool: CodeGenConnection, entity: EntityInfo): Promise<string[]> {
        const recorded = entity.Fields.filter(f => f.ConfigurationObject?.DeclaredColumn?.Declaration?.Computed).map(f => f.Name);
        if (recorded.length === 0) return [];
        const inTable = new Set((await this.loadColumnsOf(pool, entity.SchemaName, entity.BaseTable)).map(c => c.Name.toLowerCase()));
        return recorded.filter(name => !inTable.has(name.toLowerCase()));
    }

    /**
     * The schemas a capture leaves alone: those a run would, except the captured entity's own, whose
     * view the capture does write. `includeSchemas` is resolved here because no run has done it, and
     * without touching the configuration, which the caller reads too.
     */
    protected CaptureExcludedSchemas(entity: EntityInfo): string[] {
        const excluded = configInfo.excludeSchemas;
        const included = configInfo.includeSchemas ?? [];
        const all = new Metadata().Entities.map(e => e.SchemaName); // global-provider-ok: codegen runs offline against a single provider
        const outside = included.length > 0 ? ComputeSchemasToExcludeForIncludeList(all, included, excluded) : [];
        // Taking out a `%` pattern that matches the entity's schema would let in the others it matches.
        return ExpandWildcardExcludeSchemas([...excluded, ...outside], all).filter(schema => !SchemaNameInList(schema, [entity.SchemaName]));
    }

    /** The declared columns as the database and the file state them now, or null if unreadable. */
    protected async createDeclaredColumnRun(pool: CodeGenConnection, excludeSchemas: readonly string[]): Promise<DeclaredColumnRun | null> {
        const manageMD = MJGlobal.Instance.ClassFactory.CreateInstance<ManageMetadataBase>(ManageMetadataBase)!;
        if (!await manageMD.LoadEntityDeclarations(pool, excludeSchemas)) return null;
        const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
        return new DeclaredColumnRun({
            Entities: md.Entities,
            ExcludeSchemas: excludeSchemas,
            File: ManageMetadataBase.GetFileSchemaInfo(),
            Platform: this._dbProvider.PlatformKey,
            RetractRemovedFileColumns: configInfo.retractRemovedSoftKeys === true,
        });
    }

    /** Entities with a failed view, or a failed object in the SQL files that names them. */
    protected FailedViewEntityNames(): Set<string> {
        const fromFiles = this.sqlPassFailures.map(f => f.EntityName).filter((n): n is string => n !== null);
        return new Set([...this.viewFailedEntityNames, ...fromFiles]);
    }

    /** A computed column is already in the table; its sources are composed from the table's columns. */
    protected ComposeComputedSources(run: DeclaredColumnRun, entity: EntityInfo): void {
        for (const column of run.For(entity.Name)?.Columns.filter(c => c.Column.Computed) ?? []) {
            const columns = this.TableViewColumns(entity, entity.BaseTableCodeName.charAt(0).toLowerCase());
            columns.delete(column.Column.Name.toLowerCase());
            run.Compose(entity, column, columns);
        }
    }

    protected ReportDeclaredWarnings(run: DeclaredColumnRun, entities: EntityInfo[]): void {
        for (const warning of run.Warnings) LogWarning(`   > ${warning}`);
        for (const entity of entities) {
            const name = run.NameFieldOverride(entity)?.NameField;
            const named = run.For(entity.Name)?.Columns.some(c => c.Column.Name === name);
            if (named && entity.Permissions.some(p => p.ReadRLSFilterID)) {
                LogWarning(`   > ${entity.Name} has row filters and a declared name. Users with a row filter on it will not see that name, ` +
                    `or any column on other entities that copies it, even for records they can read.`);
            }
        }
    }

    private async loadDeclaredFieldRows(pool: CodeGenConnection, run: DeclaredColumnRun, entities: EntityInfo[]): Promise<Map<string, FieldRow[]>> {
        const query = async (sql: string): Promise<FieldRow[]> => (await pool.query(sql)).recordset as FieldRow[];
        return LoadFieldRows(query, EntitiesWithFieldPlans(run, entities), mjCoreSchema, this._dbProvider.Dialect);
    }

    protected async SaveCombinedRecords(pool: CodeGenConnection, run: DeclaredColumnRun, entities: EntityInfo[]): Promise<void> {
        const rows = await this.loadDeclaredFieldRows(pool, run, entities);
        const planned = EntitiesWithFieldPlans(run, entities);
        const created = NewDeclaredFields(run, planned, rows);
        // What is pending now are the fields of the computed columns this run already put in their tables.
        this.createdDeclaredFields = new Set([
            ...ManageMetadataBase.PendingDeclaredFields.keys(), ...created.map(f => ManageMetadataBase.DeclaredFieldKey(f.Entity.ID, f.Name)),
        ]);
        const statements = [
            ...CombinedRecordStatements(run, planned, rows, mjCoreSchema, this._dbProvider.Dialect),
            ...created.map(f => NewRecordSQL(f.Entity, f.Name, f.Configuration, mjCoreSchema, this._dbProvider.Dialect)),
        ];
        for (const statement of statements) {
            await SQLLogging.LogSQLAndExecute(pool, statement, 'SQL text to save declared column sources before the view changes');
        }
        ManageMetadataBase.AddNewEntitiesToModifiedList(EntitiesWithChangedRecords(run, planned, rows).map(e => e.Name));
        const pending = new Map<string, PendingDeclaredField>();
        for (const entity of planned) {
            const plan = FieldPlanFor(run, entity.Name);
            for (const [field, record] of plan.Records) {
                pending.set(ManageMetadataBase.DeclaredFieldKey(entity.ID, field), PendingFieldFor(plan, field, record));
            }
        }
        ManageMetadataBase.PendingDeclaredFields = pending;
    }

    /**
     * The columns whose move into the table did not finish in this pass, though the table has them or
     * may have. Their stored records must stay: the mark there says that the column is CodeGen's.
     */
    private async unrecordedArrivals(pool: CodeGenConnection, run: DeclaredColumnRun): Promise<PreparedChange[]> {
        const context = this.tableChangeContext(pool, run);
        const found: PreparedChange[] = [];
        for (const arrival of this.computedMoves.Arriving) {
            if (await MayBeInTable(context, arrival.Entity, arrival.Change.Column)) found.push(arrival);
        }
        return found;
    }

    /** Applies `Field` and `Fields`, and writes each record, for every entity whose view was written. */
    protected async SyncDeclaredFields(pool: CodeGenConnection, entities: EntityInfo[]): Promise<boolean> {
        const run = this.declaredColumns;
        ManageMetadataBase.PendingDeclaredFields = new Map();
        if (!run) return true;
        const rows = await this.loadDeclaredFieldRows(pool, run, entities);
        const arrived = await this.unrecordedArrivals(pool, run);
        const state: FieldSyncState = {
            ViewWasWritten: e => this.ViewWasWritten(e),
            Unfinished: e => new Set([...this.computedMoves.StillInTable(e), ...arrived.filter(a => UUIDsEqual(a.Entity.ID, e.ID)).map(a => a.Change.Column.toLowerCase())]),
            Created: e => new Set([...FieldPlanFor(run, e.Name).Records.keys()].filter(field => this.createdDeclaredFields.has(ManageMetadataBase.DeclaredFieldKey(e.ID, field)))),
        };
        const result = FieldSyncStatements(run, EntitiesWithFieldPlans(run, entities), state, rows, mjCoreSchema, this._dbProvider.Dialect);
        for (const statement of result.Statements) {
            await SQLLogging.LogSQLAndExecute(pool, statement, 'SQL text to apply declared column settings');
        }
        for (const failure of result.Failures) {
            logError(failure);
            this.RecordSQLPassStepFailure('Declared columns', failure);
        }
        return result.Failures.length === 0;
    }

    protected getIsNameFieldForSingleEntity(entityName: string): {nameField: string, nameFieldIsVirtual: boolean, nameFieldIsComputed: boolean} {
        const md: Metadata = new Metadata(); // use the full metadata entity list, not the filtered version that we receive // global-provider-ok: codegen runs offline against a single provider
        const e: EntityInfo = md.EntityByName(entityName)!;
        if (e) {
            // A declaration decides the name before the field row that will say so exists.
            const declaredName = this.declaredColumns?.NameFieldOverride(e);
            if (declaredName) return {nameField: declaredName.NameField, nameFieldIsVirtual: declaredName.IsVirtual, nameFieldIsComputed: declaredName.IsComputed};
            const ef: EntityFieldInfo = e.NameField!;
            if (e.NameField)
                return {nameField: ef.Name, nameFieldIsVirtual: ef.IsVirtual, nameFieldIsComputed: ef.IsComputed === true};
        }
        else
            logStatus(`ERROR: Could not find entity with name ${entityName}`);

        return {nameField: '', nameFieldIsVirtual: false, nameFieldIsComputed: false}
    }

    protected stripID(name: string): string {
        if (name.endsWith('ID'))
            return name.substring(0, name.length - 2);
        else
            return name;
    }

    protected generateDefaultAlias(fkFieldName: string, relatedFieldName: string): string {
        const baseName = this.stripID(fkFieldName);
        if (baseName.toLowerCase() === relatedFieldName.toLowerCase()) {
            return baseName;
        }
        return baseName + relatedFieldName;
    }

    protected validateFieldExists(entityName: string, fieldName: string): boolean {
        const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
        const entity = md.EntityByName(entityName);
        if (!entity) return false;
        return entity.Fields.some(f => f.Name.toLowerCase() === fieldName.toLowerCase());
    }

    protected hasAliasCollision(entity: EntityInfo, alias: string, generatedAliases: string[]): boolean {
        // Check against existing fields in the entity (non-virtual fields first)
        if (entity.Fields.some(f => !f.IsVirtual && f.Name.toLowerCase() === alias.toLowerCase())) return true;

        // Check against other generated aliases in this view
        if (generatedAliases.some(a => a.toLowerCase() === alias.toLowerCase())) return true;

        // Check against system fields
        const systemFields = [
            EntityInfo.CreatedAtFieldName,
            EntityInfo.UpdatedAtFieldName,
            EntityInfo.DeletedAtFieldName,
            EntityInfo.CreatedByUserIDFieldName,
            EntityInfo.UpdatedByUserIDFieldName,
        ];
        if (systemFields.some(sf => sf?.toLowerCase() === alias.toLowerCase())) return true;

        return false;
    }


    protected generateSPPermissions(entity: EntityInfo, spName: string, type: SPType): string {
        return this._dbProvider.generateCRUDPermissions(entity, spName, type as 'Create' | 'Update' | 'Delete');
    }

    /**
     * Emits base-table DML `REVOKE` SQL for any CRUD operation (`Create`, `Update`, `Delete`)
     * disabled via `AllowCreateAPI` / `AllowUpdateAPI` / `AllowDeleteAPI` on a non-virtual entity.
     */
    protected generateDisabledCRUDPermissions(entity: EntityInfo): string {
        if (entity.VirtualEntity) {
            return '';
        }
        const parts: string[] = [];
        if (!entity.AllowCreateAPI) {
            const sql = this._dbProvider.GenerateDisabledCRUDRevokePermissions(entity, CRUDType.Create);
            if (sql.trim().length > 0) parts.push(sql.trim());
        }
        if (!entity.AllowUpdateAPI) {
            const sql = this._dbProvider.GenerateDisabledCRUDRevokePermissions(entity, CRUDType.Update);
            if (sql.trim().length > 0) parts.push(sql.trim());
        }
        if (!entity.AllowDeleteAPI) {
            const sql = this._dbProvider.GenerateDisabledCRUDRevokePermissions(entity, CRUDType.Delete);
            if (sql.trim().length > 0) parts.push(sql.trim());
        }
        return parts.join('\n');
    }

    protected generateFullTextSearchFunctionPermissions(entity: EntityInfo, functionName: string): string {
        return this._dbProvider.generateFullTextSearchPermissions(entity, functionName);
    }


    protected generateSPCreate(entity: EntityInfo): string {
        return this._dbProvider.generateCRUDCreate(entity);
    }


    protected generateUpdatedAtTrigger(entity: EntityInfo): string {
        return this._dbProvider.generateTimestampTrigger(entity);
    }

    protected generateSPUpdate(entity: EntityInfo): string {
        return this._dbProvider.generateCRUDUpdate(entity);
    }

    /**
     * Formats a default value for use in SQL, handling special cases like SQL functions
     * @param defaultValue The default value from the database metadata
     * @param needsQuotes Whether the field type typically needs quotes
     * @returns Properly formatted default value for SQL
     */
    protected formatDefaultValue(defaultValue: string, needsQuotes: boolean): string {
        return this._dbProvider.formatDefaultValue(defaultValue, needsQuotes);
    }

    protected createEntityFieldsParamString(entityFields: EntityFieldInfo[], isUpdate: boolean): string {
        return this._dbProvider.generateCRUDParamString(entityFields, isUpdate);
    }

    protected createEntityFieldsInsertString(entity: EntityInfo, entityFields: EntityFieldInfo[], prefix: string, excludePrimaryKey: boolean = false): string {
        return this._dbProvider.generateInsertFieldString(entity, entityFields, prefix, excludePrimaryKey);
    }


    protected createEntityFieldsUpdateString(entityFields: EntityFieldInfo[], entity?: EntityInfo): string {
        return this._dbProvider.generateUpdateFieldString(entityFields, entity);
    }


    protected async generateSPDelete(entity: EntityInfo, pool: CodeGenConnection): Promise<string> {
        const cascadeSQL = await this.generateCascadeDeletes(entity, pool);
        return this._dbProvider.generateCRUDDelete(entity, cascadeSQL);
    }

    protected async generateCascadeDeletes(entity: EntityInfo, pool: CodeGenConnection): Promise<string> {
        let sOutput: string = '';
        if (entity.CascadeDeletes) {
            const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider

            // Find all fields in other entities that are foreign keys to this entity
            for (const e of md.Entities) {
                if (!ShouldEmitCascadeForRelatedEntity(
                    entity.SchemaName,
                    e.SchemaName,
                    configInfo.allowCrossSchemaCascadeDeletes === true,
                )) {
                    continue;
                }
                for (const ef of e.Fields) {
                    if (UUIDsEqual(ef.RelatedEntityID, entity.ID) && ef.IsVirtual === false) {
                        const cascadeSql = await this.generateSingleCascadeOperation(entity, e, ef, pool);

                        if (cascadeSql !== '') {
                            if (sOutput !== '')
                                sOutput += '\n    ';
                            sOutput += cascadeSql;
                        }
                    }
                }
            }
        }
        return sOutput === '' ? '' : `${sOutput}\n    `;
    }

    protected async generateSingleCascadeOperation(parentEntity: EntityInfo, relatedEntity: EntityInfo, fkField: EntityFieldInfo, pool: CodeGenConnection): Promise<string> {
        // Check if nullable FK is part of composite unique constraint
        // If so, we must DELETE instead of UPDATE to avoid unique constraint violations
        if (fkField.AllowsNull) {
            const isCompositeUnique = await this.isFieldInCompositeUniqueConstraint(
                pool,
                relatedEntity.SchemaName,
                relatedEntity.BaseTable,
                fkField.Name
            );

            if (isCompositeUnique) {
                if (relatedEntity.AllowDeleteAPI) {
                    // FK is part of composite unique - use DELETE instead of UPDATE
                    logStatus(`    ${relatedEntity.Name}.${fkField.Name} is part of composite unique constraint - using DELETE cascade`);
                    return this.generateCascadeCursorOperation(parentEntity, relatedEntity, fkField, 'delete');
                } else {
                    // Can't delete and can't safely update - warn
                    const msg = `${relatedEntity.Name}.${fkField.Name} is part of composite unique constraint but entity doesn't allow delete API`;
                    LogWarning(`WARNING in spDelete${parentEntity.BaseTableCodeName}: ${msg}`);
                    return `
    -- WARNING: ${msg} - cascade operation may fail due to unique constraint violation`;
                }
            }
        }

        if (fkField.AllowsNull === false && relatedEntity.AllowDeleteAPI) {
            // Non-nullable FK: generate cursor-based cascade delete
            return this.generateCascadeCursorOperation(parentEntity, relatedEntity, fkField, 'delete');
        }
        else if (fkField.AllowsNull && relatedEntity.AllowUpdateAPI) {
            // Nullable FK: generate cursor-based update to set FK to null
            return this.generateCascadeCursorOperation(parentEntity, relatedEntity, fkField, 'update');
        }
        else if (fkField.AllowsNull && !relatedEntity.AllowUpdateAPI) {
            // Nullable FK but no update API - this is a configuration error
            const sqlComment = `WARNING: ${relatedEntity.BaseTable} has nullable FK to ${parentEntity.BaseTable} but doesn't allow update API - cascade operation will fail`;
            const consoleMsg = `WARNING in spDelete${parentEntity.BaseTableCodeName} generation: ${relatedEntity.BaseTable} has nullable FK to ${parentEntity.BaseTable} but doesn't allow update API - cascade operation will fail`;
            LogWarning(consoleMsg);
            return `
    -- ${sqlComment}
    -- This will cause the delete operation to fail due to referential integrity`;
        }
        else if (!relatedEntity.AllowDeleteAPI) {
            // Entity doesn't allow delete API, so we can't cascade delete
            const sqlComment = `WARNING: ${relatedEntity.BaseTable} has non-nullable FK to ${parentEntity.BaseTable} but doesn't allow delete API - cascade operation will fail`;
            const consoleMsg = `WARNING in spDelete${parentEntity.BaseTableCodeName} generation: ${relatedEntity.BaseTable} has non-nullable FK to ${parentEntity.BaseTable} but doesn't allow delete API - cascade operation will fail`;
            LogWarning(consoleMsg);
            return `
    -- ${sqlComment}
    -- This will cause a referential integrity violation`;
        }

        return '';
    }

    protected generateCascadeCursorOperation(parentEntity: EntityInfo, relatedEntity: EntityInfo, fkField: EntityFieldInfo, operation: 'delete' | 'update'): string {
        return this._dbProvider.generateSingleCascadeOperation({
            parentEntity,
            relatedEntity,
            fkField,
            operation,
        });
    }

    protected buildPrimaryKeyComponents(entity: EntityInfo, prefix: string = ''): {
        varDeclarations: string,
        selectFields: string,
        fetchInto: string,
        spParams: string
    } {
        const result = this._dbProvider.buildPrimaryKeyComponents(entity, prefix || undefined);
        return {
            varDeclarations: result.varDeclarations,
            selectFields: result.selectFields,
            fetchInto: result.fetchInto,
            spParams: result.routineParams,
        };
    }

    protected buildUpdateCursorParameters(entity: EntityInfo, _fkField: EntityFieldInfo, prefix: string = ''): {
        declarations: string,
        selectFields: string,
        fetchInto: string,
        allParams: string
    } {
        // This method is now only called by generateCascadeCursorOperation which
        // delegates to the provider. Kept for backward compatibility.
        throw new Error('buildUpdateCursorParameters should be handled by the database provider');
    }

    /**
     * Checks if a field is part of a composite (multi-column) unique constraint.
     * Returns true if the field participates in a unique index with 2+ columns.
     * This is used to determine if a nullable FK should use DELETE instead of UPDATE
     * during cascade operations, since setting to NULL could violate uniqueness.
     */
    protected async isFieldInCompositeUniqueConstraint(
        pool: CodeGenConnection,
        schemaName: string,
        tableName: string,
        columnName: string
    ): Promise<boolean> {
        const query = this._dbProvider.getCompositeUniqueConstraintCheckSQL(schemaName, tableName, columnName);

        try {
            const result = await pool.query(query);
            return result.recordset.length > 0;
        } catch (error) {
            LogWarning(`Failed to check composite unique constraint for ${schemaName}.${tableName}.${columnName}: ${error}`);
            return false; // Fallback to existing UPDATE behavior
        }
    }

    /**
     * Analyzes cascade delete dependencies without generating SQL.
     * This method only tracks which entities depend on others for cascade operations.
     */
    protected analyzeCascadeDeleteDependencies(entity: EntityInfo): void {
        if (entity.CascadeDeletes) {
            const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider

            // Find all fields in other entities that are foreign keys to this entity
            for (const e of md.Entities) {
                if (!ShouldEmitCascadeForRelatedEntity(
                    entity.SchemaName,
                    e.SchemaName,
                    configInfo.allowCrossSchemaCascadeDeletes === true,
                )) {
                    continue;
                }
                for (const ef of e.Fields) {
                    if (UUIDsEqual(ef.RelatedEntityID, entity.ID) && ef.IsVirtual === false) {
                        // Skip self-referential foreign keys (e.g., ParentID pointing to same entity)
                        // These don't create inter-entity dependencies for ordering purposes
                        if (UUIDsEqual(e.ID, entity.ID)) {
                            continue;
                        }

                        // Check if this would generate a cascade operation
                        const wouldGenerateOperation =
                            (ef.AllowsNull === false && e.AllowDeleteAPI) || // Non-nullable FK: cascade delete
                            (ef.AllowsNull && e.AllowUpdateAPI); // Nullable FK: cascade update

                        if (wouldGenerateOperation) {
                            // Track the dependency: entity's delete SP depends on e's update/delete SP
                            if (ef.AllowsNull && e.AllowUpdateAPI) {
                                // entity's delete SP will call e's update SP
                                if (!this.cascadeDeleteDependencies.has(e.ID)) {
                                    this.cascadeDeleteDependencies.set(e.ID, new Set());
                                }
                                this.cascadeDeleteDependencies.get(e.ID)!.add(entity.ID);
                            } else if (!ef.AllowsNull && e.AllowDeleteAPI) {
                                // entity's delete SP will call e's delete SP
                                if (!this.cascadeDeleteDependencies.has(e.ID)) {
                                    this.cascadeDeleteDependencies.set(e.ID, new Set());
                                }
                                this.cascadeDeleteDependencies.get(e.ID)!.add(entity.ID);
                            }
                        }
                    }
                }
            }
        }
    }

    /**
     * Builds a complete map of cascade delete dependencies by analyzing all entities.
     * This method populates the cascadeDeleteDependencies map without generating SQL.
     */
    protected async buildCascadeDeleteDependencies(entities: EntityInfo[]): Promise<void> {
        // Clear existing dependencies
        this.cascadeDeleteDependencies.clear();

        logStatus(`Building cascade delete dependencies...`);
        
        // Analyze cascade deletes for each entity with CascadeDeletes=true
        // This will populate the cascadeDeleteDependencies map WITHOUT generating SQL
        let entitiesWithCascadeDeletes = 0;
        for (const entity of entities) {
            if (entity.CascadeDeletes) {
                entitiesWithCascadeDeletes++;
                if (entity.spDeleteGenerated) {
                    logStatus(`  Analyzing cascade deletes for ${entity.Name}...`);
                    this.analyzeCascadeDeleteDependencies(entity);
                } else {
                    logStatus(`  Skipping ${entity.Name} - has CascadeDeletes but spDeleteGenerated=false`);
                }
            }
        }
        logStatus(`Total entities with CascadeDeletes=true: ${entitiesWithCascadeDeletes}`)
        
        // Log the dependency map
        logStatus(`Cascade delete dependency map built:`);
        for (const [dependedOnEntityId, dependentEntityIds] of this.cascadeDeleteDependencies) {
            const dependedOnEntity = entities.find(e => UUIDsEqual(e.ID, dependedOnEntityId));
            const dependentNames = Array.from(dependentEntityIds)
                .map(id => entities.find(e => UUIDsEqual(e.ID, id))?.Name || id)
                .join(', ');
            logStatus(`  ${dependedOnEntity?.Name || dependedOnEntityId} is depended on by: ${dependentNames}`);
        }
    }

    /**
     * Gets entities that had schema changes from the ManageMetadataBase tracking.
     * Returns a map of entity names to their IDs for entities that had update-affecting changes.
     */
    protected async getModifiedEntitiesWithUpdateAPI(entities: EntityInfo[]): Promise<Map<string, string>> {
        const modifiedEntitiesMap = new Map<string, string>();

        // Get the list of modified entity names from the metadata management phase
        const modifiedEntityNames = ManageMetadataBase.modifiedEntityList;

        logStatus(`Modified entities from metadata phase: ${modifiedEntityNames.join(', ')}`);

        // Convert entity names to IDs and filter for those with update API
        for (const entityName of modifiedEntityNames) {
            const entity = entities.find(e =>
                e.Name === entityName &&
                e.AllowUpdateAPI &&
                e.spUpdateGenerated
            );

            if (entity) {
                modifiedEntitiesMap.set(entity.Name, entity.ID);
                logStatus(`  - ${entity.Name} (${entity.ID}) has update API and will be tracked`);
            } else {
                const nonUpdateEntity = entities.find(e => e.Name === entityName);
                if (nonUpdateEntity) {
                    logStatus(`  - ${entityName} found but AllowUpdateAPI=${nonUpdateEntity.AllowUpdateAPI}, spUpdateGenerated=${nonUpdateEntity.spUpdateGenerated}`);
                } else {
                    logStatus(`  - ${entityName} not found in entities list`);
                }
            }
        }

        return modifiedEntitiesMap;
    }

    /**
     * Identifies entities that need their delete stored procedures regenerated
     * due to cascade dependencies on entities that had schema changes.
     */
    protected async getEntitiesRequiringCascadeDeleteRegeneration(
        pool: CodeGenConnection,
        changedEntityIds: Set<string>
    ): Promise<Set<string>> {
        const entitiesNeedingRegeneration = new Set<string>();

        // For each changed entity, find all entities that depend on it
        for (const changedEntityId of changedEntityIds) {
            const dependentEntities = this.cascadeDeleteDependencies.get(changedEntityId);
            if (dependentEntities) {
                for (const dependentEntityId of dependentEntities) {
                    entitiesNeedingRegeneration.add(dependentEntityId);
                }
            }
        }

        return entitiesNeedingRegeneration;
    }

    /**
     * Marks entities for delete stored procedure regeneration based on cascade dependencies.
     * This should be called after metadata management and before SQL generation.
     */
    protected async markEntitiesForCascadeDeleteRegeneration(
        pool: CodeGenConnection,
        entities: EntityInfo[]
    ): Promise<void> {
        try {
            // Build the cascade delete dependency map
            await this.buildCascadeDeleteDependencies(entities);

            // Get entities that were modified during metadata management
            const modifiedEntitiesMap = await this.getModifiedEntitiesWithUpdateAPI(entities);
            
            if (modifiedEntitiesMap.size > 0) {
                logStatus(`Found ${modifiedEntitiesMap.size} entities with schema changes affecting update SPs`);

                // Convert map values to set of IDs
                const changedEntityIds = new Set(modifiedEntitiesMap.values());

                // Find entities that need delete SP regeneration
                const entitiesNeedingRegeneration = await this.getEntitiesRequiringCascadeDeleteRegeneration(pool, changedEntityIds);
                
                if (entitiesNeedingRegeneration.size > 0) {
                    logStatus(`Identified ${entitiesNeedingRegeneration.size} entities requiring delete SP regeneration due to cascade dependencies`);

                    // Store the entity IDs that need regeneration (only if spDeleteGenerated=true)
                    for (const entityId of entitiesNeedingRegeneration) {
                        const entity = entities.find(e => UUIDsEqual(e.ID, entityId));
                        if (entity && entity.spDeleteGenerated) {
                            this.entitiesNeedingDeleteSPRegeneration.add(entityId);
                            logStatus(`  - Marked ${entity.Name} for delete SP regeneration (cascade dependency)`);
                        } else if (entity && !entity.spDeleteGenerated) {
                            logStatus(`  - Skipping ${entity.Name} - has cascade dependency but spDeleteGenerated=false (custom SP)`);
                        }
                    }

                    // Order entities by dependencies for proper regeneration
                    this.orderedEntitiesForDeleteSPRegeneration = this.orderEntitiesByDependencies(
                        entities,
                        this.entitiesNeedingDeleteSPRegeneration
                    );

                    if (this.orderedEntitiesForDeleteSPRegeneration.length > 0) {
                        logStatus(`Ordered entities for delete SP regeneration:`);
                        this.orderedEntitiesForDeleteSPRegeneration.forEach((entityId, index) => {
                            const entity = entities.find(e => UUIDsEqual(e.ID, entityId));
                            logStatus(`  ${index + 1}. ${entity?.Name || entityId}`);
                        });
                    }
                }
            }
        } catch (error) {
            logError(`Error in cascade delete dependency analysis: ${error}`);
            // Continue with normal processing even if dependency analysis fails
        }
    }
    
    /**
     * Orders entities by their cascade delete dependencies using topological sort.
     * Ensures that if Entity A's delete SP calls Entity B's update/delete SP,
     * then Entity B is regenerated before Entity A.
     * 
     * @param entities All entities for name lookup
     * @param entityIdsToOrder Set of entity IDs that need ordering
     * @returns Array of entity IDs in dependency order
     */
    protected orderEntitiesByDependencies(entities: EntityInfo[], entityIdsToOrder: Set<string>): string[] {
        const ordered: string[] = [];
        const visited = new Set<string>();
        const visiting = new Set<string>();

        // Build reverse dependency map for entities we're ordering
        // If A depends on B, then reverseMap[A] contains B
        const reverseMap = new Map<string, Set<string>>();

        for (const entityId of entityIdsToOrder) {
            reverseMap.set(entityId, new Set<string>());
        }

        // For each entity in our set, find what it depends on
        for (const [dependedOnId, dependentIds] of this.cascadeDeleteDependencies) {
            for (const dependentId of dependentIds) {
                if (entityIdsToOrder.has(dependentId) && entityIdsToOrder.has(dependedOnId)) {
                    // dependentId depends on dependedOnId
                    reverseMap.get(dependentId)!.add(dependedOnId);
                }
            }
        }

        // Topological sort using DFS with circular dependency handling
        const circularDeps = new Set<string>();

        const visit = (entityId: string): boolean => {
            if (visited.has(entityId)) {
                return true;
            }

            if (visiting.has(entityId)) {
                // Circular dependency detected - mark it but don't fail
                const entity = entities.find(e => UUIDsEqual(e.ID, entityId));
                logStatus(`Warning: Circular cascade delete dependency detected involving ${entity?.Name || entityId}`);
                circularDeps.add(entityId);
                return false; // Signal circular dependency but continue processing
            }

            visiting.add(entityId);

            // Visit dependencies first
            const dependencies = reverseMap.get(entityId) || new Set();
            for (const depId of dependencies) {
                if (!visit(depId)) {
                    // If dependency visit failed (circular), skip this dependency edge
                    // but continue processing other dependencies
                    continue;
                }
            }

            visiting.delete(entityId);
            visited.add(entityId);
            ordered.push(entityId);

            return true;
        };

        // Visit all entities that need ordering
        for (const entityId of entityIdsToOrder) {
            if (!visited.has(entityId)) {
                const success = visit(entityId);
                if (!success && circularDeps.has(entityId)) {
                    // Entity is part of circular dependency - add it anyway in arbitrary order
                    // The SQL will still be generated, just not in perfect dependency order
                    logStatus(`  - Adding ${entities.find(e => UUIDsEqual(e.ID, entityId))?.Name || entityId} despite circular dependency`);
                    visited.add(entityId);
                    ordered.push(entityId);
                }
            }
        }

        if (circularDeps.size > 0) {
            logStatus(`Note: ${circularDeps.size} entities have circular cascade delete dependencies and will be regenerated in arbitrary order.`);
        }
        
        return ordered;
    }
}
