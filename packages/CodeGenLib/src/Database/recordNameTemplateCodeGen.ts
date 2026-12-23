import {
    EntityFieldInfo,
    EntityInfo,
    RecordNameTemplate,
    RecordNameTemplateParseError,
    RecordNameTemplateValidationError,
    type RecordNameViewColumn,
    type RecordNameEntityLookup,
    type RecordNameJoinAllocator,
    type RecordNameJoinRelation,
    type ResolvedRecordNamePart,
    type ResolvedRecordNameTemplate,
} from '@memberjunction/core';
import { NormalizeUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';

/**
 * Where a foreign-key name join reads the related entity's name from (D-24).
 *
 * - `None`: the target has no name CodeGen can read (no name field, or a template on an entity whose
 *   view CodeGen does not own), so no name join is emitted.
 * - `NameField`: the target's name field, as before templates existed.
 * - `TemplateColumn`: a target in ANOTHER schema with a template; the referrer reads the column from
 *   the target's view, exactly as it reads any other virtual name field.
 * - `Template`: a target in the SAME schema with a template; the referrer inlines the template over
 *   base tables, so no view of this schema reads another view's template column.
 */
export type RecordNameSource =
    | { readonly Kind: 'None' }
    | { readonly Kind: 'NameField'; readonly Field: EntityFieldInfo }
    | { readonly Kind: 'TemplateColumn'; readonly ColumnName: 'RecordName' | 'RecordName_Virtual' }
    | { readonly Kind: 'Template'; readonly Resolved: ResolvedRecordNameTemplate };

/** One reason an entity's template cannot be compiled, found by the pre-flight validation (D-23). */
export interface RecordNameTemplateProblem {
    /** The entity whose template (or configuration entry) is wrong. */
    readonly EntityName: string;
    /** The template path at fault, or `''` when the problem is not tied to one path. */
    readonly Path: string;
    /** Machine-readable cause. */
    readonly Reason: RecordNameTemplateProblemReason;
    /** What is wrong and what to change. */
    readonly Message: string;
}

/**
 * Why a template failed the pre-flight validation. The template-model reasons come from
 * `RecordNameTemplateValidationError.Reason`; the others are CodeGen-only rules.
 */
export type RecordNameTemplateProblemReason =
    | RecordNameTemplateValidationError['Reason']
    | 'ParseError'
    | 'PinConflict'
    | 'Placement'
    | 'RootViewOnlyColumn';

/** A template failure recorded after the pre-flight passed (D-23): a failed probe, a failed view, a missing column. */
export interface RecordNameTemplateFailure {
    /** The entity whose view or field sync failed. */
    readonly EntityName: string;
    /** What failed. */
    readonly Cause: string;
}

/**
 * Thrown by the pre-flight validation when any template is invalid. Lists every bad entity, path and
 * reason, so one run reports them all. Thrown before any view is written.
 */
export class RecordNameTemplatePreflightError extends Error {
    /** Every problem found. */
    public readonly Problems: ReadonlyArray<RecordNameTemplateProblem>;

    constructor(problems: ReadonlyArray<RecordNameTemplateProblem>) {
        super(RecordNameTemplatePreflightError.FormatMessage(problems));
        this.name = 'RecordNameTemplatePreflightError';
        this.Problems = problems;
        Object.setPrototypeOf(this, RecordNameTemplatePreflightError.prototype);
    }

    /** One line per problem, under a header that names the count. */
    public static FormatMessage(problems: ReadonlyArray<RecordNameTemplateProblem>): string {
        const lines = problems.map((p) => `  - ${p.EntityName}${p.Path ? ` {${p.Path}}` : ''} [${p.Reason}]: ${p.Message}`);
        return `RecordNameTemplate validation failed for ${problems.length} problem${problems.length === 1 ? '' : 's'}; no view was written:\n${lines.join('\n')}`;
    }
}

/**
 * One foreign-key `LEFT OUTER JOIN`, as handed to the per-FK join builder in `SQLCodeGenBase`
 * (`BuildForeignKeyJoinSQL`), which both the base view's FK joins and the template join allocator use.
 */
export interface ForeignKeyJoinSQLSpec {
    /** The entity the FK field belongs to. */
    readonly SourceEntity: EntityInfo;
    /** The already-formatted alias of the relation the FK column is read from. */
    readonly FromAliasSQL: string;
    /** The FK column on the source relation. */
    readonly FKFieldName: string;
    /** The related entity's ID. */
    readonly TargetEntityID: string;
    /** Schema of the joined relation. */
    readonly TargetSchemaName: string;
    /** Base table or view name of the joined relation. */
    readonly TargetObjectName: string;
    /** Alias the joined relation gets. */
    readonly TargetAlias: string;
    /** The related column the FK points at. */
    readonly TargetKeyFieldName: string;
}

/** Builds one `LEFT OUTER JOIN` for a foreign key. Supplied by `SQLCodeGenBase` so normal FK joins and template joins share one builder. */
export type ForeignKeyJoinSQLBuilder = (spec: ForeignKeyJoinSQLSpec) => string;

/** A foreign-key join the base view already has, which a template hop over the same FK and relation reuses. */
export interface ExistingForeignKeyJoin {
    readonly Alias: string;
    readonly Relation: RecordNameJoinRelation;
}

/**
 * The D-17 join allocator for one base view. A hop from the view's root over an FK that already has a
 * base-view join to the same relation kind reuses that join's alias; any other hop gets a new
 * `LEFT OUTER JOIN`, built by the same per-FK join builder the normal FK joins use. Hops are
 * de-duplicated across every template compiled into the view.
 */
export class RecordNameViewJoinAllocator implements RecordNameJoinAllocator {
    /** Prefix of the aliases this allocator creates; the `__mj_` prefix keeps them clear of entity-derived aliases. */
    public static readonly AliasPrefix = '__mj_rn_';

    private readonly rootAlias: string;
    private readonly rootAliasSQL: string;
    private readonly resolveLookup: () => RecordNameEntityLookup;
    private readonly buildJoin: ForeignKeyJoinSQLBuilder;
    private readonly existingJoins = new Map<string, ExistingForeignKeyJoin>();
    private readonly allocated = new Map<string, string>();
    private readonly joins: string[] = [];
    private reusedCount = 0;
    private embedsTemplateSQL = false;

    /**
     * @param resolveLookup returns the entity lookup; called only when a join is added, so a view
     *        with no template reads no metadata
     */
    constructor(rootAlias: string, rootAliasSQL: string, resolveLookup: () => RecordNameEntityLookup, buildJoin: ForeignKeyJoinSQLBuilder) {
        this.rootAlias = rootAlias;
        this.rootAliasSQL = rootAliasSQL;
        this.resolveLookup = resolveLookup;
        this.buildJoin = buildJoin;
    }

    /** The view root's alias, which every own-template part starts from. */
    public get RootAlias(): string {
        return this.rootAlias;
    }

    /** The `LEFT OUTER JOIN`s this allocator added, in allocation order. */
    public get JoinsSQL(): string {
        return this.joins.join('\n');
    }

    /** Joins added so far. */
    public get AddedCount(): number {
        return this.joins.length;
    }

    /** Hops that reused an existing base-view FK join. */
    public get ReusedCount(): number {
        return this.reusedCount;
    }

    /** True once any template expression was compiled into this view. */
    public get EmbedsTemplateSQL(): boolean {
        return this.embedsTemplateSQL;
    }

    /** Records that a template expression was compiled into this view. */
    public NoteTemplateExpression(): void {
        this.embedsTemplateSQL = true;
    }

    /** Registers the root-level FK joins the base view already has, so template hops can reuse them. */
    public RegisterExistingJoins(fields: readonly EntityFieldInfo[]): void {
        for (const ef of fields) {
            if (!ef.RelatedEntityID || !ef._RelatedEntityTableAlias || !ef._RelatedEntityJoinFieldMappings || ef._RelatedEntityJoinFieldMappings.length === 0) {
                continue;
            }
            const viewOnly = Boolean(ef._RelatedEntityNameFieldIsVirtual && !ef._RelatedEntityNameFieldIsComputed);
            this.existingJoins.set(ef.Name.trim().toLowerCase(), { Alias: ef._RelatedEntityTableAlias, Relation: viewOnly ? 'View' : 'Table' });
        }
    }

    /** @inheritdoc */
    public Allocate(fromAlias: string, fkField: EntityFieldInfo, target: EntityInfo, relation: RecordNameJoinRelation): string {
        const existing = fromAlias === this.rootAlias ? this.existingJoins.get(fkField.Name.trim().toLowerCase()) : undefined;
        if (existing && existing.Relation === relation) {
            this.reusedCount++;
            return existing.Alias;
        }
        const key = `${fromAlias}|${fkField.Name.trim().toLowerCase()}|${NormalizeUUID(target.ID)}|${relation}`;
        const prior = this.allocated.get(key);
        if (prior !== undefined) {
            return prior;
        }
        const alias = `${RecordNameViewJoinAllocator.AliasPrefix}${this.joins.length + 1}`;
        this.allocated.set(key, alias);
        this.joins.push(this.buildJoin(this.joinSpec(fromAlias, fkField, target, relation, alias)));
        return alias;
    }

    private joinSpec(fromAlias: string, fkField: EntityFieldInfo, target: EntityInfo, relation: RecordNameJoinRelation, alias: string): ForeignKeyJoinSQLSpec {
        const source = this.resolveLookup().EntityByID(fkField.EntityID);
        if (!source) {
            throw new Error(`RecordNameTemplate join: entity "${fkField.EntityID}" owning field "${fkField.Name}" was not found in metadata.`);
        }
        return {
            SourceEntity: source,
            FromAliasSQL: fromAlias === this.rootAlias ? this.rootAliasSQL : fromAlias,
            FKFieldName: fkField.Name,
            TargetEntityID: target.ID,
            TargetSchemaName: target.SchemaName,
            TargetObjectName: relation === 'Table' ? target.BaseTable : target.BaseView,
            TargetAlias: alias,
            TargetKeyFieldName: fkField.RelatedEntityFieldName,
        };
    }
}

/** One `EntityField` row as the D-25 field sync reads it from the database. */
export interface RecordNameFieldRow {
    readonly ID: string;
    readonly Name: string;
    readonly IsVirtual: boolean;
    readonly IsNameField: boolean;
    readonly AutoUpdateIsNameField: boolean;
    readonly AllowUpdateAPI: boolean;
    readonly IncludeInUserSearchAPI: boolean;
    readonly AutoUpdateDescription: boolean;
    readonly Description: string | null;
}

/** What the D-25 field sync knows about one entity. */
export interface RecordNameFieldSyncInput {
    readonly Entity: EntityInfo;
    /** The entity's current `EntityField` rows. */
    readonly Fields: readonly RecordNameFieldRow[];
    /** Lowercased column names of the entity's generated view, as the catalog reports them now. */
    readonly ViewColumns: ReadonlySet<string>;
    /** True when the entity's view failed to execute this run: nothing is changed or deleted. */
    readonly ViewFailed: boolean;
}

/** One `EntityField` column assignment the field sync writes. */
export interface RecordNameFieldAssignment {
    readonly Column: 'IsNameField' | 'AutoUpdateIsNameField' | 'AllowUpdateAPI' | 'IncludeInUserSearchAPI' | 'Description' | 'AutoUpdateDescription';
    readonly Value: boolean | string;
}

/** The writes the D-25 field sync makes, computed compare-first. */
export interface RecordNameFieldSyncPlan {
    /** Field updates, each a set of differing columns on one row. */
    readonly Updates: ReadonlyArray<{ readonly EntityName: string; readonly FieldID: string; readonly FieldName: string; readonly Assignments: ReadonlyArray<RecordNameFieldAssignment> }>;
    /** Entities whose template is empty, whose leftover column is gone from the view, and whose field must be deleted. */
    readonly DeleteLeftoverFieldEntityIDs: ReadonlyArray<string>;
    /** Entities whose view emits the column but which have no field for it yet. */
    readonly MissingFieldEntityNames: ReadonlyArray<string>;
    /** Template entities whose view lacks the column: a failed generation; nothing is deleted. */
    readonly Failures: ReadonlyArray<RecordNameTemplateFailure>;
}

/**
 * CodeGen's side of record-name templates: the effective name source of each entity (D-24), the
 * pre-flight validation (D-23), the field sync plan (D-25) and the PostgreSQL wave edges.
 * Template parsing, resolution and SQL building live in `@memberjunction/core`; this class only
 * applies them to base-view generation.
 */
export class RecordNameTemplateCodeGen {
    /** Suffix appended to the generated `Description` of the template column. */
    public static readonly DescriptionSuffix = "Built by CodeGen from this entity's RecordNameTemplate.";

    /** True when CodeGen writes the entity's base view (D-16: not for virtual entities or `BaseViewGenerated=0`). */
    public static IsViewOwnedByCodeGen(entity: EntityInfo): boolean {
        return !entity.VirtualEntity && Boolean(entity.BaseViewGenerated);
    }

    /** True when the entity's generated view carries the template column. */
    public static EmitsTemplateColumn(entity: EntityInfo): boolean {
        return entity.HasRecordNameTemplate && RecordNameTemplateCodeGen.IsViewOwnedByCodeGen(entity);
    }

    /** True when `field` is a template column left from an earlier run while the template is now empty. */
    public static IsLeftoverTemplateField(entity: EntityInfo, field: { Name: string; IsVirtual: boolean }): boolean {
        if (entity.HasRecordNameTemplate || !field.IsVirtual) {
            return false;
        }
        return field.Name.trim().toLowerCase() === RecordNameTemplate.ColumnNameFor(entity).toLowerCase();
    }

    /**
     * The name source a foreign-key name join in `referrerSchemaName` uses for `target` (D-24).
     * Resolves the target's template; a template that does not resolve throws, which the pre-flight
     * validation rules out for every entity in the run.
     */
    public static NameSourceFor(target: EntityInfo, referrerSchemaName: string, lookup: RecordNameEntityLookup): RecordNameSource {
        if (target.HasRecordNameTemplate) {
            if (!RecordNameTemplateCodeGen.IsViewOwnedByCodeGen(target)) {
                return { Kind: 'None' };
            }
            if (target.SchemaName.trim().toLowerCase() !== referrerSchemaName.trim().toLowerCase()) {
                return { Kind: 'TemplateColumn', ColumnName: RecordNameTemplate.ColumnNameFor(target) };
            }
            return { Kind: 'Template', Resolved: RecordNameTemplate.Resolve(target, lookup) };
        }
        const field = RecordNameTemplateCodeGen.NameFieldExcludingLeftover(target);
        return field ? { Kind: 'NameField', Field: field } : { Kind: 'None' };
    }

    /**
     * The columns of `entity`'s generated view that carry record-name template SQL, with everything
     * each reads, in the form {@link RecordNameViewSources} stores: the entity's own template column
     * and every foreign-key name column whose target has one. Throws when a template does not resolve.
     */
    public static ViewSourceColumns(entity: EntityInfo, lookup: RecordNameEntityLookup): RecordNameViewColumn[] {
        const columns: RecordNameViewColumn[] = [];
        if (RecordNameTemplateCodeGen.EmitsTemplateColumn(entity)) {
            columns.push({ Name: RecordNameTemplate.ColumnNameFor(entity), Reads: RecordNameTemplate.CollectReads(entity, lookup) });
        }
        for (const fk of entity.ForeignKeys) {
            const name = (fk._RelatedEntityNameFieldMap || fk.RelatedEntityNameFieldMap)?.trim();
            const target = name && fk.IncludeRelatedEntityNameFieldInBaseView ? lookup.EntityByID(fk.RelatedEntityID) : undefined;
            if (!name || !target || !RecordNameTemplateCodeGen.EmitsTemplateColumn(target)) {
                continue;
            }
            // The name join reads the target's rows unfiltered, so the reader must see all of them.
            const reads = RecordNameTemplate.CollectReads(target, lookup).map((r) => (r.Entity === target.Name ? { ...r, EveryRecord: true } : r));
            columns.push({ Name: name, Reads: reads.some((r) => r.Entity === target.Name) ? reads : [{ Entity: target.Name, EveryRecord: true, Fields: [] }, ...reads] });
        }
        return columns;
    }

    /**
     * The record-name lookup CodeGen resolves every template against: `entities`, with a target's
     * name fields read without a leftover template column (D-24). Pre-flight validation, view
     * generation and the field sync must agree on this, or a template that depends on a target whose
     * own template was just cleared passes pre-flight, is compiled against a column the same run
     * drops, and leaves the dependent view broken.
     */
    public static CreateLookup(entities: readonly EntityInfo[]): RecordNameEntityLookup {
        return {
            ...RecordNameTemplate.CreateLookup(entities),
            NameFieldsOf: (entity: EntityInfo) => RecordNameTemplateCodeGen.NameFieldsExcludingLeftover(entity),
        };
    }

    /** {@link RecordNameTemplate.RecordNameFieldsOf} without a leftover template column. */
    public static NameFieldsExcludingLeftover(entity: EntityInfo): EntityFieldInfo[] {
        const flagged = RecordNameTemplate.RecordNameFieldsOf(entity).filter((f) => !RecordNameTemplateCodeGen.IsLeftoverTemplateField(entity, f));
        if (flagged.length > 0) {
            return flagged;
        }
        const nameField = RecordNameTemplateCodeGen.NameFieldExcludingLeftover(entity);
        return nameField ? [nameField] : [];
    }

    /** The target's name field, skipping a leftover template column that this run's view no longer emits. */
    protected static NameFieldExcludingLeftover(target: EntityInfo): EntityFieldInfo | null {
        const nameField = target.NameField;
        if (!nameField || !RecordNameTemplateCodeGen.IsLeftoverTemplateField(target, nameField)) {
            return nameField;
        }
        return target.Fields.find((f) => f.IsNameField && !RecordNameTemplateCodeGen.IsLeftoverTemplateField(target, f)) ?? null;
    }

    /**
     * Runs every pre-flight check (D-23) over `entities` and returns the problems found:
     * parse, resolve (unknown fields, non-FK hops, targets with no name, self-references, cycles,
     * the depth and part limits), template cycles over the whole graph, CodeGen-only rules (a part
     * reading a view-only column of the relation it starts from; a conflicting pinned name field)
     * and misplaced configuration (`placementProblems`, from `processEntityConfigs`).
     */
    public static Validate(
        entities: readonly EntityInfo[],
        lookup: RecordNameEntityLookup,
        placementProblems: readonly RecordNameTemplateProblem[]
    ): RecordNameTemplateProblem[] {
        const problems: RecordNameTemplateProblem[] = [...placementProblems];
        const templated = entities.filter((e) => e.HasRecordNameTemplate);
        for (const entity of templated) {
            problems.push(...RecordNameTemplateCodeGen.ValidateEntity(entity, lookup));
        }
        for (const cycle of RecordNameTemplate.FindCycles(templated, lookup)) {
            problems.push({ EntityName: cycle.EntityNames[0], Path: cycle.Paths[0] ?? '', Reason: 'Cycle', Message: cycle.Message });
        }
        return problems;
    }

    /** Throws {@link RecordNameTemplatePreflightError} when {@link Validate} finds any problem. */
    public static AssertValid(
        entities: readonly EntityInfo[],
        lookup: RecordNameEntityLookup,
        placementProblems: readonly RecordNameTemplateProblem[]
    ): void {
        const problems = RecordNameTemplateCodeGen.Validate(entities, lookup, placementProblems);
        if (problems.length > 0) {
            throw new RecordNameTemplatePreflightError(problems);
        }
    }

    /** Parse, resolve and CodeGen-only checks for one entity's template. */
    protected static ValidateEntity(entity: EntityInfo, lookup: RecordNameEntityLookup): RecordNameTemplateProblem[] {
        let resolved: ResolvedRecordNameTemplate;
        try {
            resolved = RecordNameTemplate.Resolve(entity, lookup);
        } catch (err) {
            return [RecordNameTemplateCodeGen.ProblemFromError(entity, err)];
        }
        const problems: RecordNameTemplateProblem[] = [];
        if (RecordNameTemplateCodeGen.IsViewOwnedByCodeGen(entity)) {
            problems.push(...RecordNameTemplateCodeGen.FindStartRelationViewOnlyColumns(entity, resolved));
            problems.push(...RecordNameTemplateCodeGen.FindPinConflicts(entity));
        }
        return problems;
    }

    /** Converts a template-model error into a problem; anything else is rethrown, as it is not a template defect. */
    protected static ProblemFromError(entity: EntityInfo, err: unknown): RecordNameTemplateProblem {
        if (err instanceof RecordNameTemplateValidationError) {
            return { EntityName: entity.Name, Path: err.Path, Reason: err.Reason, Message: err.message };
        }
        if (err instanceof RecordNameTemplateParseError) {
            return { EntityName: entity.Name, Path: '', Reason: 'ParseError', Message: `${err.message} (at index ${err.Index})` };
        }
        throw err;
    }

    /**
     * CodeGen compiles a template over BASE TABLES, starting from the base table of the entity (or,
     * for an inlined template, of its target). A part with no hops that reads a view-only column of
     * that relation (an FK display column, an IS-A parent column) has no base-table column to read,
     * so it is refused here, at every inlined level. Reference the foreign key instead.
     */
    protected static FindStartRelationViewOnlyColumns(root: EntityInfo, resolved: ResolvedRecordNameTemplate): RecordNameTemplateProblem[] {
        const problems: RecordNameTemplateProblem[] = [];
        for (const part of resolved.Parts) {
            const terminal = part.Terminal;
            if (part.Hops.length === 0 && terminal.Kind === 'Column' && terminal.Field.IsVirtual && !terminal.Field.IsComputed) {
                problems.push({
                    EntityName: root.Name,
                    Path: part.Part.Path,
                    Reason: 'RootViewOnlyColumn',
                    Message: `"${terminal.Field.Name}" is a view-only column of "${resolved.Entity.Name}", which CodeGen cannot read from the base table. Reference the foreign key it comes from instead.`,
                });
            }
            if (terminal.Kind === 'RecordName' && terminal.Via === 'Template' && terminal.InlinedTemplate) {
                problems.push(...RecordNameTemplateCodeGen.FindStartRelationViewOnlyColumns(root, terminal.InlinedTemplate));
            }
        }
        return problems;
    }

    /** D-9: another field already pinned as the name field conflicts with the template column. */
    protected static FindPinConflicts(entity: EntityInfo): RecordNameTemplateProblem[] {
        const column = RecordNameTemplate.ColumnNameFor(entity).toLowerCase();
        return entity.Fields
            .filter((f) => f.IsNameField && !f.AutoUpdateIsNameField && f.Name.trim().toLowerCase() !== column)
            .map((f) => ({
                EntityName: entity.Name,
                Path: '',
                Reason: 'PinConflict' as const,
                Message: `Field "${f.Name}" is pinned as the name field (IsNameField=1, AutoUpdateIsNameField=0), which conflicts with the RecordNameTemplate column. Unpin it or remove the template.`,
            }));
    }

    /**
     * Entities a view of `entity` reads through a template path, for the PostgreSQL wave edges:
     * every hop target of the entity's own template, and of every same-schema FK target whose
     * template the view inlines, at every inlined level. A template that does not resolve adds no edges.
     */
    public static ViewDependencies(entity: EntityInfo, lookup: RecordNameEntityLookup): EntityInfo[] {
        const out: EntityInfo[] = [];
        const seen = new UUIDSet();
        if (RecordNameTemplateCodeGen.EmitsTemplateColumn(entity)) {
            RecordNameTemplateCodeGen.collectHopTargets(RecordNameTemplateCodeGen.tryResolve(entity, lookup), out, seen);
        }
        for (const fk of entity.Fields) {
            if (!fk.RelatedEntityID) {
                continue;
            }
            const target = lookup.EntityByID(fk.RelatedEntityID);
            if (!target || !RecordNameTemplateCodeGen.EmitsTemplateColumn(target) || target.SchemaName.toLowerCase() !== entity.SchemaName.toLowerCase()) {
                continue;
            }
            RecordNameTemplateCodeGen.collectHopTargets(RecordNameTemplateCodeGen.tryResolve(target, lookup), out, seen);
        }
        return out.filter((e) => !UUIDsEqual(e.ID, entity.ID));
    }

    private static tryResolve(entity: EntityInfo, lookup: RecordNameEntityLookup): ResolvedRecordNameTemplate | null {
        try {
            return RecordNameTemplate.Resolve(entity, lookup);
        } catch {
            return null;
        }
    }

    private static collectHopTargets(resolved: ResolvedRecordNameTemplate | null, out: EntityInfo[], seen: UUIDSet): void {
        if (!resolved) {
            return;
        }
        for (const part of resolved.Parts) {
            for (const hop of part.Hops) {
                if (!seen.Has(hop.Target.ID)) {
                    seen.Add(hop.Target.ID);
                    out.push(hop.Target);
                }
            }
            if (part.Terminal.Kind === 'RecordName' && part.Terminal.Via === 'Template') {
                RecordNameTemplateCodeGen.collectHopTargets(part.Terminal.InlinedTemplate ?? null, out, seen);
            }
        }
    }

    /**
     * The generated description of the template column, e.g.
     * "Record name: the application's name, then the role's name. Built by CodeGen from this entity's RecordNameTemplate."
     */
    public static DescribeTemplate(resolved: ResolvedRecordNameTemplate): string {
        const phrases = resolved.Parts.map((p) => RecordNameTemplateCodeGen.DescribePart(p));
        return `Record name: ${phrases.join(', then ')}. ${RecordNameTemplateCodeGen.DescriptionSuffix}`;
    }

    /** "the role's name" for an FK part, "the entity field's entity" for a column through a hop, "the code" for a plain column. */
    protected static DescribePart(part: ResolvedRecordNamePart): string {
        const words = part.Part.Segments.map((s) => RecordNameTemplateCodeGen.Humanize(s));
        const phrase = `the ${words.join("'s ")}`;
        return part.Terminal.Kind === 'RecordName' ? `${phrase}'s name` : phrase;
    }

    /** `EntityFieldID` → `entity field`; `DependsOnTaskID` → `depends on task`. */
    public static Humanize(segment: string): string {
        const stem = segment.length > 2 && segment.endsWith('ID') ? segment.slice(0, -2) : segment;
        return stem
            .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
            .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
            .replace(/_/g, ' ')
            .trim()
            .toLowerCase();
    }

    /**
     * Plans the D-25 field sync for the given entities, compare-first. For an entity whose view emits
     * the template column: the column's field is pinned as the name field (`IsNameField=1`,
     * `AutoUpdateIsNameField=0`), read-only (`AllowUpdateAPI=0`), out of user search
     * (`IncludeInUserSearchAPI=0`), with a generated description while CodeGen owns it
     * ({@link IsDescriptionCodeGenOwned});
     * every other auto-managed name field is cleared. An entity with an empty template whose leftover
     * column is gone from the view has the field deleted. A template entity whose view lacks the column
     * is a failure and nothing is deleted. Entities whose view failed this run are skipped entirely.
     */
    public static PlanFieldSync(inputs: readonly RecordNameFieldSyncInput[], lookup: RecordNameEntityLookup): RecordNameFieldSyncPlan {
        const updates: Array<RecordNameFieldSyncPlan['Updates'][number]> = [];
        const deletions: string[] = [];
        const missing: string[] = [];
        const failures: RecordNameTemplateFailure[] = [];
        for (const input of inputs) {
            if (input.ViewFailed) {
                continue;
            }
            const column = RecordNameTemplate.ColumnNameFor(input.Entity);
            const viewHasColumn = input.ViewColumns.has(column.toLowerCase());
            if (!RecordNameTemplateCodeGen.EmitsTemplateColumn(input.Entity)) {
                RecordNameTemplateCodeGen.planLeftoverDeletion(input, column, viewHasColumn, deletions);
                continue;
            }
            if (!viewHasColumn) {
                failures.push({ EntityName: input.Entity.Name, Cause: `the generated view has no "${column}" column although the entity has a RecordNameTemplate; no field was changed or deleted` });
                continue;
            }
            const columnRow = input.Fields.find((f) => f.Name.trim().toLowerCase() === column.toLowerCase());
            if (!columnRow) {
                missing.push(input.Entity.Name);
                continue;
            }
            updates.push(...RecordNameTemplateCodeGen.PlanEntityUpdates(input, columnRow, RecordNameTemplate.Resolve(input.Entity, lookup)));
        }
        return { Updates: updates, DeleteLeftoverFieldEntityIDs: deletions, MissingFieldEntityNames: missing, Failures: failures };
    }

    private static planLeftoverDeletion(input: RecordNameFieldSyncInput, column: string, viewHasColumn: boolean, deletions: string[]): void {
        if (input.Entity.HasRecordNameTemplate || viewHasColumn) {
            return;
        }
        const leftover = input.Fields.some((f) => RecordNameTemplateCodeGen.IsLeftoverTemplateField(input.Entity, f) && f.Name.trim().toLowerCase() === column.toLowerCase());
        if (leftover) {
            deletions.push(input.Entity.ID);
        }
    }

    /**
     * True when CodeGen owns the template column's description: `AutoUpdateDescription=1`, or a
     * description CodeGen wrote earlier (it ends with {@link DescriptionSuffix}). A description a person
     * wrote, with `AutoUpdateDescription=0`, is theirs.
     */
    public static IsDescriptionCodeGenOwned(row: RecordNameFieldRow): boolean {
        return row.AutoUpdateDescription || (row.Description ?? '').trimEnd().endsWith(RecordNameTemplateCodeGen.DescriptionSuffix);
    }

    /**
     * The description writes for the template column. The column is view-only, so the schema sync
     * (`spUpdateExistingEntityFieldsFromSchema`) would reset an auto-updated description to the
     * column's empty SQL description on every run. Like CodeGen's other generated descriptions, it is
     * written with `AutoUpdateDescription=0`; the suffix keeps it CodeGen-owned, so a change to the
     * template text alone still rewrites it.
     */
    private static planDescription(columnRow: RecordNameFieldRow, description: string): RecordNameFieldAssignment[] {
        if (!RecordNameTemplateCodeGen.IsDescriptionCodeGenOwned(columnRow)) {
            return [];
        }
        const out: RecordNameFieldAssignment[] = [];
        if (columnRow.Description !== description) out.push({ Column: 'Description', Value: description });
        if (columnRow.AutoUpdateDescription) out.push({ Column: 'AutoUpdateDescription', Value: false });
        return out;
    }

    /** The compare-first updates for one entity: the template column's settings, then the cleared auto name fields. */
    protected static PlanEntityUpdates(
        input: RecordNameFieldSyncInput,
        columnRow: RecordNameFieldRow,
        resolved: ResolvedRecordNameTemplate
    ): Array<RecordNameFieldSyncPlan['Updates'][number]> {
        const out: Array<RecordNameFieldSyncPlan['Updates'][number]> = [];
        const wanted: RecordNameFieldAssignment[] = [];
        if (!columnRow.IsNameField) wanted.push({ Column: 'IsNameField', Value: true });
        if (columnRow.AutoUpdateIsNameField) wanted.push({ Column: 'AutoUpdateIsNameField', Value: false });
        if (columnRow.AllowUpdateAPI) wanted.push({ Column: 'AllowUpdateAPI', Value: false });
        if (columnRow.IncludeInUserSearchAPI) wanted.push({ Column: 'IncludeInUserSearchAPI', Value: false });
        wanted.push(...RecordNameTemplateCodeGen.planDescription(columnRow, RecordNameTemplateCodeGen.DescribeTemplate(resolved)));
        if (wanted.length > 0) {
            out.push({ EntityName: input.Entity.Name, FieldID: columnRow.ID, FieldName: columnRow.Name, Assignments: wanted });
        }
        for (const other of input.Fields) {
            if (!UUIDsEqual(other.ID, columnRow.ID) && other.IsNameField && other.AutoUpdateIsNameField) {
                out.push({ EntityName: input.Entity.Name, FieldID: other.ID, FieldName: other.Name, Assignments: [{ Column: 'IsNameField', Value: false }] });
            }
        }
        return out;
    }
}
