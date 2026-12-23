import { NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { SQLDialect } from '@memberjunction/sql-dialect';
import type { EntityFieldInfo, EntityInfo } from './entityInfo';
import { HasGuardedRecordReads, UserReadsEveryRecord } from './recordReadability';
import { RecordNameViewSources, type RecordNameRead, type RecordNameViewColumn } from './recordNameViewSources';
import type { UserInfo } from './securityInfo';
import { ImpersonationEntityPolicy } from './impersonationEntityPolicy';

/**
 * Error thrown when a record-name template string cannot be parsed according to the template grammar.
 * Carries the zero-based character {@link Index} where parsing failed.
 */
export class RecordNameTemplateParseError extends Error {
    /** Zero-based character index in the template string where the syntax error occurred. */
    public readonly Index: number;

    constructor(message: string, index: number) {
        super(message);
        this.name = 'RecordNameTemplateParseError';
        this.Index = index;
        Object.setPrototypeOf(this, RecordNameTemplateParseError.prototype);
    }
}

/**
 * Machine-readable classification of why a parsed record-name template failed metadata validation.
 */
export type RecordNameTemplateValidationReason =
    | 'EmptyTemplate'
    | 'UnknownField'
    | 'NonForeignKeyHop'
    | 'UnknownRelatedEntity'
    | 'TargetHasNoName'
    | 'SelfReference'
    | 'SelfReferenceVirtualColumn'
    | 'Cycle'
    | 'MaxDepthExceeded'
    | 'MaxPartsExceeded'
    | 'ReadsTemplateColumn'
    | 'UnsupportedColumnType';

/**
 * Error thrown when a syntactically valid record-name template violates metadata, cycle,
 * self-reference, or expansion-limit rules.
 */
export class RecordNameTemplateValidationError extends Error {
    /** Name of the entity whose template failed validation. */
    public readonly EntityName: string;
    /** Template path expression (without surrounding braces) that caused the failure. */
    public readonly Path: string;
    /** Structured validation failure reason. */
    public readonly Reason: RecordNameTemplateValidationReason;

    constructor(
        entityName: string,
        path: string,
        reason: RecordNameTemplateValidationReason,
        message: string
    ) {
        super(message);
        this.name = 'RecordNameTemplateValidationError';
        this.EntityName = entityName;
        this.Path = path;
        this.Reason = reason;
        Object.setPrototypeOf(this, RecordNameTemplateValidationError.prototype);
    }
}

/**
 * Lookup surface used by {@link RecordNameTemplate} to resolve related entities by ID or name.
 * Satisfied directly by {@link IMetadataProvider} as well as lightweight test/CodeGen maps.
 */
export interface RecordNameEntityLookup {
    EntityByID(entityID: string): EntityInfo | undefined;
    EntityByName?(entityName: string): EntityInfo | undefined;
    Entities?: readonly EntityInfo[];
    /**
     * The name fields a path ending on `entity`'s record name reads, when they differ from the
     * stored metadata ({@link RecordNameTemplate.RecordNameFieldsOf}). CodeGen supplies it to leave
     * out a template column whose template was just cleared: the view it is about to write no
     * longer has that column.
     */
    NameFieldsOf?(entity: EntityInfo): EntityFieldInfo[];
}

/**
 * Single `{path}` placeholder inside a parsed {@link RecordNameTemplate}.
 */
export interface RecordNameTemplatePart {
    /** Normalized dot-joined path inside the braces (trimmed segments). */
    readonly Path: string;
    /** Individual field segments from left to right. */
    readonly Segments: readonly string[];
    /** Zero-based character index of the opening `{` in the source template string. */
    readonly Index: number;
}

/**
 * One foreign-key traversal step from a source entity to its related {@link Target} entity.
 */
export interface RecordNameTemplateHop {
    readonly FKField: EntityFieldInfo;
    readonly Target: EntityInfo;
}

/**
 * Resolved value target at the end of a {@link RecordNameTemplatePart} path.
 */
export type RecordNameTemplateTerminal =
    | {
        readonly Kind: 'Column';
        readonly Target: EntityInfo;
        readonly Field: EntityFieldInfo;
    }
    | {
        readonly Kind: 'RecordName';
        readonly Target: EntityInfo;
        readonly Via: 'Template' | 'NameFields';
        readonly NameFields?: readonly EntityFieldInfo[];
        readonly InlinedTemplate?: ResolvedRecordNameTemplate;
    };

/**
 * A template placeholder together with its resolved foreign-key hops and terminal target.
 */
export interface ResolvedRecordNamePart {
    readonly Part: RecordNameTemplatePart;
    readonly Hops: readonly RecordNameTemplateHop[];
    readonly Terminal: RecordNameTemplateTerminal;
}

/**
 * Fully validated and recursively expanded record-name template for an {@link EntityInfo}.
 */
export interface ResolvedRecordNameTemplate {
    readonly Entity: EntityInfo;
    readonly Parsed: RecordNameTemplate;
    readonly Parts: readonly ResolvedRecordNamePart[];
    /** Total leaf parts after recursive template inlining (at most {@link RecordNameTemplate.MaxRecordNameTemplateParts}). */
    readonly ExpandedPartCount: number;
    /** Template nesting depth (1 for a standalone template, at most {@link RecordNameTemplate.MaxRecordNameTemplateDepth}). */
    readonly MaxTemplateDepth: number;
}

/**
 * Cycle detected across entity record-name templates by {@link RecordNameTemplate.FindCycles}.
 */
export interface RecordNameTemplateCycle {
    readonly EntityNames: readonly string[];
    readonly EntityIDs: readonly string[];
    readonly Paths: readonly string[];
    readonly Message: string;
}

/**
 * Target SQL relation kind requested from {@link RecordNameJoinAllocator.Allocate}.
 */
export type RecordNameJoinRelation = 'Table' | 'View' | 'FilteredView';

/**
 * Join descriptor emitted by {@link RecordNameTemplateSQLBuilder}.
 */
export interface RecordNameJoin {
    readonly Alias: string;
    readonly FromAlias: string;
    readonly FKField: EntityFieldInfo;
    readonly Target: EntityInfo;
    readonly Relation: RecordNameJoinRelation;
    readonly FilterSQL?: string;
}

/**
 * Allocates or reuses a SQL table/view alias for a foreign-key hop.
 */
export interface RecordNameJoinAllocator {
    Allocate(
        fromAlias: string,
        fkField: EntityFieldInfo,
        target: EntityInfo,
        relation: RecordNameJoinRelation,
        filterSQL?: string
    ): string;
}

/**
 * Optional security hooks passed to {@link RecordNameTemplateSQLBuilder} for query-time
 * record-name lookups under an acting user's permissions.
 */
export interface RecordNameSecurityContext {
    /** Returns true when `part` on `ownerEntity` must emit SQL NULL with no join. */
    IsPartWithheld?(part: ResolvedRecordNamePart, ownerEntity: EntityInfo): boolean;
    /** Returns the read row-filter SQL for `target` when building derived-table joins. */
    GetTargetReadFilter?(target: EntityInfo): string | null | undefined;
}

/**
 * Compiled SQL expression and required joins returned by {@link RecordNameTemplateSQLBuilder}.
 */
export interface RecordNameSQLResult {
    readonly Expression: string;
    readonly Joins: readonly RecordNameJoin[];
}

interface ParsedTokenState {
    readonly LeadingLiteral: string;
    readonly Parts: RecordNameTemplatePart[];
    readonly Separators: string[];
    readonly TrailingLiteral: string;
}

/**
 * Parses, validates, inspects, and checks security for an entity's `RecordNameTemplate`.
 */
export class RecordNameTemplate {
    /** Maximum template inlining depth. SQL Server allows at most 10 nested CASE levels (error 125) and expression size grows rapidly with nesting. */
    public static readonly MaxRecordNameTemplateDepth = 3;
    /** Maximum expanded leaf parts across inlined templates to bound SQL expression complexity and join/parameter counts. */
    public static readonly MaxRecordNameTemplateParts = 12;
    /** Maximum template string length, matching `__mj.Entity.RecordNameTemplate` NVARCHAR(1000). */
    public static readonly MaxRecordNameTemplateLength = 1000;
    /** Maximum character length of the compiled output expression, matching SQL Server's 450-char indexable string limit. */
    public static readonly MaxRecordNameOutputLength = 450;

    /** Original template text. */
    public readonly Text: string;
    /** Literal text preceding the first placeholder (`""` when none). */
    public readonly LeadingLiteral: string;
    /** Ordered `{path}` placeholders in the template. */
    public readonly Parts: readonly RecordNameTemplatePart[];
    /** Literal separator strings between adjacent parts (`Separators.length === Parts.length - 1`). */
    public readonly Separators: readonly string[];
    /** Literal text following the last placeholder (`""` when none). */
    public readonly TrailingLiteral: string;

    private constructor(text: string, state: ParsedTokenState) {
        this.Text = text;
        this.LeadingLiteral = state.LeadingLiteral;
        this.Parts = Object.freeze([...state.Parts]);
        this.Separators = Object.freeze([...state.Separators]);
        this.TrailingLiteral = state.TrailingLiteral;
    }

    /**
     * Parses a record-name template string into literals and `{path}` parts.
     * Throws {@link RecordNameTemplateParseError} with the failing character index on syntax errors.
     */
    public static Parse(text: string): RecordNameTemplate {
        if (typeof text !== 'string') {
            throw new RecordNameTemplateParseError('Record name template must be a string.', 0);
        }
        if (text.length > RecordNameTemplate.MaxRecordNameTemplateLength) {
            throw new RecordNameTemplateParseError(
                `Record name template exceeds maximum length of ${RecordNameTemplate.MaxRecordNameTemplateLength} characters.`,
                RecordNameTemplate.MaxRecordNameTemplateLength
            );
        }
        const state = RecordNameTemplate.ScanTemplate(text);
        if (state.Parts.length === 0) {
            throw new RecordNameTemplateParseError(
                'Record name template must contain at least one {path} placeholder.',
                0
            );
        }
        return new RecordNameTemplate(text, state);
    }

    /**
     * Scans `text` into literal and placeholder tokens.
     */
    protected static ScanTemplate(text: string): ParsedTokenState {
        const parts: RecordNameTemplatePart[] = [];
        const separators: string[] = [];
        let leadingLiteral = '';
        let literalBuffer = '';
        let i = 0;

        while (i < text.length) {
            const ch = text[i];
            if (ch === '{') {
                if (text[i + 1] === '{') {
                    literalBuffer += '{';
                    i += 2;
                    continue;
                }
                const closeIdx = RecordNameTemplate.FindClosingBrace(text, i);
                const part = RecordNameTemplate.ParsePlaceholder(text, i, closeIdx);
                if (parts.length === 0) {
                    leadingLiteral = literalBuffer;
                } else {
                    separators.push(literalBuffer);
                }
                literalBuffer = '';
                parts.push(part);
                i = closeIdx + 1;
            } else if (ch === '}') {
                if (text[i + 1] === '}') {
                    literalBuffer += '}';
                    i += 2;
                    continue;
                }
                throw new RecordNameTemplateParseError(`Unmatched '}' at index ${i}.`, i);
            } else {
                literalBuffer += ch;
                i += 1;
            }
        }

        return {
            LeadingLiteral: leadingLiteral,
            Parts: parts,
            Separators: separators,
            TrailingLiteral: literalBuffer,
        };
    }

    /**
     * Finds the matching `}` for an opening `{` at `openIdx`, rejecting nested `{` or EOF.
     */
    protected static FindClosingBrace(text: string, openIdx: number): number {
        for (let j = openIdx + 1; j < text.length; j++) {
            if (text[j] === '{') {
                throw new RecordNameTemplateParseError(`Unexpected '{' inside placeholder at index ${j}.`, j);
            }
            if (text[j] === '}') {
                return j;
            }
        }
        throw new RecordNameTemplateParseError(`Unclosed '{' at index ${openIdx}.`, openIdx);
    }

    /**
     * Parses and validates the path segments inside `{...}` between `openIdx` and `closeIdx`.
     */
    protected static ParsePlaceholder(text: string, openIdx: number, closeIdx: number): RecordNameTemplatePart {
        const rawPath = text.slice(openIdx + 1, closeIdx);
        if (rawPath.trim().length === 0) {
            throw new RecordNameTemplateParseError(`Empty placeholder '{}' at index ${openIdx}.`, openIdx + 1);
        }

        const rawSegments = rawPath.split('.');
        const segments: string[] = [];
        let offset = openIdx + 1;
        for (const rawSeg of rawSegments) {
            const trimmed = rawSeg.trim();
            if (trimmed.length === 0) {
                throw new RecordNameTemplateParseError(
                    `Empty path segment in placeholder '{${rawPath}}' at index ${offset}.`,
                    offset
                );
            }
            segments.push(trimmed);
            offset += rawSeg.length + 1;
        }

        return {
            Path: segments.join('.'),
            Segments: Object.freeze(segments),
            Index: openIdx,
        };
    }

    /**
     * Creates a {@link RecordNameEntityLookup} backed by `UUIDMap` and lowercased name map from `entities`.
     */
    public static CreateLookup(entities: readonly EntityInfo[]): RecordNameEntityLookup {
        const byID = new UUIDMap<EntityInfo>();
        const byName = new Map<string, EntityInfo>();
        for (const e of entities) {
            if (e.ID) {
                byID.Set(e.ID, e);
            }
            if (e.Name) {
                byName.set(e.Name.trim().toLowerCase(), e);
            }
        }
        return {
            Entities: entities,
            EntityByID: (id: string) => (id ? byID.Get(id) : undefined),
            EntityByName: (name: string) => (name ? byName.get(name.trim().toLowerCase()) : undefined),
        };
    }

    /**
     * Returns the ordered `IsNameField` fields for `entity` (by `Sequence`), falling back to
     * `entity.NameField` when none is flagged. Matches the API's record-name field rule.
     */
    public static RecordNameFieldsOf(entity: EntityInfo): EntityFieldInfo[] {
        const nameFields = entity.Fields
            .filter((f) => Boolean(f.IsNameField))
            .sort((a, b) => (a.Sequence ?? 9999) - (b.Sequence ?? 9999));
        if (nameFields.length === 0 && entity.NameField) {
            nameFields.push(entity.NameField);
        }
        return nameFields;
    }

    /**
     * Returns the virtual template column name for `entity` (`'RecordName'` or `'RecordName_Virtual'`),
     * ignoring existing virtual fields except FK name aliases (`RelatedEntityNameFieldMap`).
     */
    public static ColumnNameFor(entity: EntityInfo): 'RecordName' | 'RecordName_Virtual' {
        const hasPhysicalRecordName = entity.Fields.some(
            (f) => !f.IsVirtual && (f.Name ?? '').trim().toLowerCase() === 'recordname'
        );
        const hasFKAliasRecordName = entity.Fields.some(
            (f) => (f.RelatedEntityNameFieldMap ?? '').trim().toLowerCase() === 'recordname'
        );
        return hasPhysicalRecordName || hasFKAliasRecordName ? 'RecordName_Virtual' : 'RecordName';
    }

    /**
     * Parses and resolves `entity.RecordNameTemplate` against `lookup`, validating all hops,
     * terminals, self-references, template cycles, and expansion limits.
     */
    public static Resolve(entity: EntityInfo, lookup: RecordNameEntityLookup): ResolvedRecordNameTemplate {
        const text = entity.RecordNameTemplate;
        if (!text || text.trim().length === 0) {
            throw new RecordNameTemplateValidationError(
                entity.Name,
                '',
                'EmptyTemplate',
                `Entity "${entity.Name}" does not have a RecordNameTemplate.`
            );
        }
        const parsed = RecordNameTemplate.Parse(text);
        return parsed.ResolveTemplate(entity, lookup);
    }

    /**
     * Resolves this parsed template against `entity` and `lookup`.
     */
    public ResolveTemplate(entity: EntityInfo, lookup: RecordNameEntityLookup): ResolvedRecordNameTemplate {
        return RecordNameTemplate.ResolveWithStack(this, entity, lookup, [entity]);
    }

    /**
     * Recursive resolution engine tracking the active template expansion stack for cycle and depth checks.
     */
    protected static ResolveWithStack(
        parsed: RecordNameTemplate,
        entity: EntityInfo,
        lookup: RecordNameEntityLookup,
        templateStack: readonly EntityInfo[]
    ): ResolvedRecordNameTemplate {
        const resolvedParts: ResolvedRecordNamePart[] = [];
        let expandedPartCount = 0;
        let maxTemplateDepth = templateStack.length;

        for (const part of parsed.Parts) {
            const resolvedPart = RecordNameTemplate.ResolvePart(part, entity, lookup, templateStack);
            resolvedParts.push(resolvedPart);

            if (resolvedPart.Terminal.Kind === 'RecordName' && resolvedPart.Terminal.Via === 'Template' && resolvedPart.Terminal.InlinedTemplate) {
                expandedPartCount += resolvedPart.Terminal.InlinedTemplate.ExpandedPartCount;
                maxTemplateDepth = Math.max(maxTemplateDepth, resolvedPart.Terminal.InlinedTemplate.MaxTemplateDepth);
            } else {
                expandedPartCount += 1;
            }

            if (expandedPartCount > RecordNameTemplate.MaxRecordNameTemplateParts) {
                throw new RecordNameTemplateValidationError(
                    entity.Name,
                    part.Path,
                    'MaxPartsExceeded',
                    `Template for "${entity.Name}" exceeds MaxRecordNameTemplateParts (${RecordNameTemplate.MaxRecordNameTemplateParts}) at "${part.Path}".`
                );
            }
        }

        return {
            Entity: entity,
            Parsed: parsed,
            Parts: Object.freeze(resolvedParts),
            ExpandedPartCount: expandedPartCount,
            MaxTemplateDepth: maxTemplateDepth,
        };
    }

    /**
     * Resolves a single `{path}` part from `entity` through zero or more FK hops to its terminal.
     */
    protected static ResolvePart(
        part: RecordNameTemplatePart,
        entity: EntityInfo,
        lookup: RecordNameEntityLookup,
        templateStack: readonly EntityInfo[]
    ): ResolvedRecordNamePart {
        const hops: RecordNameTemplateHop[] = [];
        let currentEntity = entity;

        for (let idx = 0; idx < part.Segments.length; idx++) {
            const seg = part.Segments[idx];
            const isLast = idx === part.Segments.length - 1;
            const field = currentEntity.FieldByName(seg);
            if (!field) {
                throw new RecordNameTemplateValidationError(
                    entity.Name,
                    part.Path,
                    'UnknownField',
                    `Unknown field "${seg}" on entity "${currentEntity.Name}" in path "${part.Path}" of "${entity.Name}".`
                );
            }

            if (!isLast) {
                const target = RecordNameTemplate.ResolveHopTarget(entity.Name, part.Path, currentEntity, field, lookup);
                hops.push({ FKField: field, Target: target });
                currentEntity = target;
                continue;
            }

            const terminal = RecordNameTemplate.ResolveTerminal(entity, part, currentEntity, field, hops, lookup, templateStack);
            return { Part: part, Hops: Object.freeze(hops), Terminal: terminal };
        }

        // Unreachable because ParsePlaceholder guarantees at least one segment.
        throw new RecordNameTemplateValidationError(entity.Name, part.Path, 'UnknownField', `Invalid empty path "${part.Path}".`);
    }

    /**
     * Resolves an intermediate segment that must be a foreign key to another entity.
     */
    protected static ResolveHopTarget(
        rootEntityName: string,
        fullPath: string,
        sourceEntity: EntityInfo,
        field: EntityFieldInfo,
        lookup: RecordNameEntityLookup
    ): EntityInfo {
        if (!field.RelatedEntityID) {
            throw new RecordNameTemplateValidationError(
                rootEntityName,
                fullPath,
                'NonForeignKeyHop',
                `Field "${field.Name}" on "${sourceEntity.Name}" is not a foreign key in path "${fullPath}".`
            );
        }
        const target = RecordNameTemplate.LookupEntityByID(lookup, field.RelatedEntityID);
        if (!target) {
            throw new RecordNameTemplateValidationError(
                rootEntityName,
                fullPath,
                'UnknownRelatedEntity',
                `Related entity "${field.RelatedEntityID}" for "${sourceEntity.Name}.${field.Name}" was not found.`
            );
        }
        return target;
    }

    /**
     * Resolves the terminal segment of a path: either a column read or an FK target's record name.
     */
    protected static ResolveTerminal(
        rootEntity: EntityInfo,
        part: RecordNameTemplatePart,
        currentEntity: EntityInfo,
        field: EntityFieldInfo,
        hops: RecordNameTemplateHop[],
        lookup: RecordNameEntityLookup,
        templateStack: readonly EntityInfo[]
    ): RecordNameTemplateTerminal {
        if (field.RelatedEntityID) {
            const target = RecordNameTemplate.ResolveHopTarget(rootEntity.Name, part.Path, currentEntity, field, lookup);
            hops.push({ FKField: field, Target: target });
            return RecordNameTemplate.ResolveRecordNameTerminal(rootEntity, part, target, lookup, templateStack);
        }

        RecordNameTemplate.AssertColumnTerminalAllowed(rootEntity, part, currentEntity, field, hops.length > 0);
        RecordNameTemplate.AssertColumnHasText(rootEntity, part, currentEntity, field);
        return { Kind: 'Column', Target: currentEntity, Field: field };
    }

    /**
     * Validates that a column terminal neither reads a template column nor accesses a virtual column across a self-hop.
     */
    protected static AssertColumnTerminalAllowed(
        rootEntity: EntityInfo,
        part: RecordNameTemplatePart,
        ownerEntity: EntityInfo,
        field: EntityFieldInfo,
        hasHops: boolean
    ): void {
        if (ownerEntity.HasRecordNameTemplate && field.IsVirtual) {
            const templateCol = RecordNameTemplate.ColumnNameFor(ownerEntity);
            if (field.Name.trim().toLowerCase() === templateCol.toLowerCase()) {
                throw new RecordNameTemplateValidationError(
                    rootEntity.Name,
                    part.Path,
                    'ReadsTemplateColumn',
                    `Path "${part.Path}" on "${rootEntity.Name}" reads template column "${ownerEntity.Name}.${field.Name}". Reference the foreign key directly instead.`
                );
            }
        }

        const isSelfHop = hasHops && UUIDsEqual(ownerEntity.ID, rootEntity.ID);
        if (isSelfHop && field.IsVirtual && !field.IsComputed) {
            throw new RecordNameTemplateValidationError(
                rootEntity.Name,
                part.Path,
                'SelfReferenceVirtualColumn',
                `Self-referencing path "${part.Path}" on "${rootEntity.Name}" cannot read virtual column "${field.Name}".`
            );
        }
    }

    /**
     * Refuses a column that has no text form: binary columns, and SQL Server row versions. SQL
     * Server cannot convert `image` or `timestamp` to text at all, so the generated view would fail.
     */
    protected static AssertColumnHasText(rootEntity: EntityInfo, part: RecordNameTemplatePart, ownerEntity: EntityInfo, field: EntityFieldInfo): void {
        const type = field.Type?.trim().toLowerCase();
        if (type && (field.IsBinaryFieldType || type === 'timestamp' || type === 'rowversion')) {
            throw new RecordNameTemplateValidationError(
                rootEntity.Name,
                part.Path,
                'UnsupportedColumnType',
                `Path "${part.Path}" on "${rootEntity.Name}" reads "${ownerEntity.Name}.${field.Name}", a ${type} column, which cannot be shown as text. Use another column.`
            );
        }
    }

    /**
     * Resolves an FK terminal's record name via the target's template (inlined) or its name fields.
     */
    protected static ResolveRecordNameTerminal(
        rootEntity: EntityInfo,
        part: RecordNameTemplatePart,
        target: EntityInfo,
        lookup: RecordNameEntityLookup,
        templateStack: readonly EntityInfo[]
    ): RecordNameTemplateTerminal {
        // An entity on the stack closes a cycle even when its metadata has no template yet: a
        // template being validated before it is saved (ResolveTemplate) puts its entity on the
        // stack while that entity's stored template is still blank or the old one.
        if (templateStack.some((e) => UUIDsEqual(e.ID, target.ID))) {
            RecordNameTemplate.AssertNoCycleOrDepthOverflow(rootEntity, part, target, templateStack);
        }
        if (target.HasRecordNameTemplate) {
            RecordNameTemplate.AssertNoCycleOrDepthOverflow(rootEntity, part, target, templateStack);
            const targetText = target.RecordNameTemplate as string;
            const parsedTarget = RecordNameTemplate.Parse(targetText);
            const inlined = RecordNameTemplate.ResolveWithStack(parsedTarget, target, lookup, [...templateStack, target]);
            return { Kind: 'RecordName', Target: target, Via: 'Template', InlinedTemplate: inlined };
        }

        const nameFields = lookup.NameFieldsOf ? lookup.NameFieldsOf(target) : RecordNameTemplate.RecordNameFieldsOf(target);
        if (nameFields.length === 0) {
            throw new RecordNameTemplateValidationError(
                rootEntity.Name,
                part.Path,
                'TargetHasNoName',
                `Path "${part.Path}" on "${rootEntity.Name}" targets "${target.Name}", which has neither a RecordNameTemplate nor a name field.`
            );
        }
        for (const nameField of nameFields) {
            RecordNameTemplate.AssertColumnHasText(rootEntity, part, target, nameField);
        }
        return { Kind: 'RecordName', Target: target, Via: 'NameFields', NameFields: Object.freeze(nameFields) };
    }

    /**
     * Checks self-reference, template cycle, and `MaxRecordNameTemplateDepth` before recursing into `target`.
     */
    protected static AssertNoCycleOrDepthOverflow(
        rootEntity: EntityInfo,
        part: RecordNameTemplatePart,
        target: EntityInfo,
        templateStack: readonly EntityInfo[]
    ): void {
        const cycleIdx = templateStack.findIndex((e) => UUIDsEqual(e.ID, target.ID));
        if (cycleIdx >= 0) {
            if (templateStack.length === 1 && cycleIdx === 0) {
                throw new RecordNameTemplateValidationError(
                    rootEntity.Name,
                    part.Path,
                    'SelfReference',
                    `Template for "${rootEntity.Name}" cannot reference its own record name via "${part.Path}".`
                );
            }
            const cycleNames = [...templateStack.slice(cycleIdx).map((e) => e.Name), target.Name];
            throw new RecordNameTemplateValidationError(
                rootEntity.Name,
                part.Path,
                'Cycle',
                `Record-name template cycle detected: ${cycleNames.join(' -> ')}. Break the cycle by updating one of those templates (path "${part.Path}" on "${rootEntity.Name}").`
            );
        }

        const nextDepth = templateStack.length + 1;
        if (nextDepth > RecordNameTemplate.MaxRecordNameTemplateDepth) {
            throw new RecordNameTemplateValidationError(
                rootEntity.Name,
                part.Path,
                'MaxDepthExceeded',
                `Template for "${rootEntity.Name}" exceeds MaxRecordNameTemplateDepth (${RecordNameTemplate.MaxRecordNameTemplateDepth}) at "${part.Path}".`
            );
        }
    }

    /**
     * Finds all template-expansion cycles across `entities`. Plain-column reads inside a cycle
     * do not create template edges and are allowed.
     */
    public static FindCycles(
        entities: readonly EntityInfo[],
        lookup?: RecordNameEntityLookup
    ): RecordNameTemplateCycle[] {
        const effectiveLookup = lookup ?? RecordNameTemplate.CreateLookup(entities);
        const edgesByEntity = RecordNameTemplate.BuildTemplateGraph(entities, effectiveLookup);
        const cycles: RecordNameTemplateCycle[] = [];
        const seenSignatures = new Set<string>();
        const state = new UUIDMap<'visiting' | 'visited'>();
        const stack: Array<{ entity: EntityInfo; pathFromHere: string }> = [];

        const stackIndexByID = new UUIDMap<number>();

        for (const entity of entities) {
            if (edgesByEntity.Has(entity.ID) && !state.Has(entity.ID)) {
                RecordNameTemplate.DfsCycleWalk(entity, edgesByEntity, state, stack, stackIndexByID, cycles, seenSignatures);
            }
        }
        return cycles;
    }

    /**
     * Builds adjacency lists of direct `Via: 'Template'` edges without recursing into target templates.
     */
    protected static BuildTemplateGraph(
        entities: readonly EntityInfo[],
        lookup: RecordNameEntityLookup
    ): UUIDMap<Array<{ Target: EntityInfo; Path: string }>> {
        const graph = new UUIDMap<Array<{ Target: EntityInfo; Path: string }>>();
        for (const entity of entities) {
            if (!entity.HasRecordNameTemplate) continue;
            let parsed: RecordNameTemplate;
            try {
                parsed = RecordNameTemplate.Parse(entity.RecordNameTemplate as string);
            } catch {
                continue;
            }
            const edges: Array<{ Target: EntityInfo; Path: string }> = [];
            for (const part of parsed.Parts) {
                const target = RecordNameTemplate.DirectTemplateTargetOfPart(entity, part, lookup);
                if (target) {
                    edges.push({ Target: target, Path: part.Path });
                }
            }
            if (edges.length > 0) {
                graph.Set(entity.ID, edges);
            }
        }
        return graph;
    }

    /**
     * Returns the direct target entity when `part` terminates in a `RecordName` on an entity with its own template.
     */
    protected static DirectTemplateTargetOfPart(
        entity: EntityInfo,
        part: RecordNameTemplatePart,
        lookup: RecordNameEntityLookup
    ): EntityInfo | null {
        let current = entity;
        for (let i = 0; i < part.Segments.length; i++) {
            const field = current.FieldByName(part.Segments[i]);
            if (!field || !field.RelatedEntityID) {
                return null;
            }
            const next = RecordNameTemplate.LookupEntityByID(lookup, field.RelatedEntityID);
            if (!next) {
                return null;
            }
            current = next;
        }
        return current.HasRecordNameTemplate ? current : null;
    }

    /**
     * Depth-first search collecting elementary cycles in {@link BuildTemplateGraph}.
     */
    protected static DfsCycleWalk(
        current: EntityInfo,
        graph: UUIDMap<Array<{ Target: EntityInfo; Path: string }>>,
        state: UUIDMap<'visiting' | 'visited'>,
        stack: Array<{ entity: EntityInfo; pathFromHere: string }>,
        stackIndexByID: UUIDMap<number>,
        cycles: RecordNameTemplateCycle[],
        seenSignatures: Set<string>
    ): void {
        state.Set(current.ID, 'visiting');
        const edges = graph.Get(current.ID) ?? [];

        for (const edge of edges) {
            const targetState = state.Get(edge.Target.ID);
            if (targetState === 'visiting') {
                const startIdx = stackIndexByID.Get(edge.Target.ID);
                if (startIdx !== undefined) {
                    RecordNameTemplate.RecordCycle(stack.slice(startIdx), current, edge.Path, edge.Target, cycles, seenSignatures);
                } else if (UUIDsEqual(edge.Target.ID, current.ID)) {
                    RecordNameTemplate.RecordCycle([], current, edge.Path, edge.Target, cycles, seenSignatures);
                }
            } else if (targetState !== 'visited' && graph.Has(edge.Target.ID)) {
                stackIndexByID.Set(current.ID, stack.length);
                stack.push({ entity: current, pathFromHere: edge.Path });
                RecordNameTemplate.DfsCycleWalk(edge.Target, graph, state, stack, stackIndexByID, cycles, seenSignatures);
                stack.pop();
                stackIndexByID.Delete(current.ID);
            }
        }

        state.Set(current.ID, 'visited');
    }

    /**
     * Normalizes and records a detected cycle once per canonical rotation.
     */
    protected static RecordCycle(
        prefix: Array<{ entity: EntityInfo; pathFromHere: string }>,
        closingSource: EntityInfo,
        closingPath: string,
        closingTarget: EntityInfo,
        cycles: RecordNameTemplateCycle[],
        seenSignatures: Set<string>
    ): void {
        const nodes = [...prefix.map((p) => p.entity), closingSource];
        const paths = [...prefix.map((p) => p.pathFromHere), closingPath];
        const minNorm = nodes.map((n) => NormalizeUUID(n.ID)).sort()[0];
        const rotIdx = nodes.findIndex((n) => NormalizeUUID(n.ID) === minNorm);
        const signature = [...nodes.slice(rotIdx), ...nodes.slice(0, rotIdx)]
            .map((n) => NormalizeUUID(n.ID))
            .join('->');
        if (seenSignatures.has(signature)) {
            return;
        }
        seenSignatures.add(signature);

        const entityNames = [...nodes.map((n) => n.Name), closingTarget.Name];
        const entityIDs = [...nodes.map((n) => n.ID), closingTarget.ID];
        cycles.push({
            EntityNames: Object.freeze(entityNames),
            EntityIDs: Object.freeze(entityIDs),
            Paths: Object.freeze(paths),
            Message: `Record-name template cycle: ${entityNames.join(' -> ')} (update template on "${closingSource.Name}" path "${closingPath}").`,
        });
    }

    /**
     * True when `entity`'s template-derived column must be withheld from `user` (D-11):
     * invalid template, missing user, any hop target failing {@link UserMayJoinUnfiltered},
     * any source field denied to `user`, or any virtual-column provenance edge failing the same checks.
     */
    public static IsWithheldFor(
        entity: EntityInfo,
        user: UserInfo | null | undefined,
        lookup: RecordNameEntityLookup
    ): boolean {
        if (!entity.HasRecordNameTemplate) {
            return false;
        }
        if (!user) {
            return true;
        }
        let resolved: ResolvedRecordNameTemplate;
        try {
            resolved = RecordNameTemplate.Resolve(entity, lookup);
        } catch {
            return true;
        }
        const walk = new RecordNameReadWalk(lookup, true);
        walk.AddTemplate(resolved);
        return walk.IsWithheldFor(user);
    }

    /**
     * True when a view column CodeGen recorded ({@link RecordNameViewSources}) reads anything `user`
     * may not, judged as {@link IsWithheldFor} judges a template. A recorded entity or field that no
     * longer exists withholds the column from everyone: what the view holds can no longer be checked.
     */
    public static IsViewColumnWithheldFor(
        column: RecordNameViewColumn,
        user: UserInfo | null | undefined,
        lookup: RecordNameEntityLookup
    ): boolean {
        if (!user) {
            return true;
        }
        const walk = new RecordNameReadWalk(lookup, true);
        walk.AddRecordedReads(column);
        return walk.IsWithheldFor(user);
    }

    /**
     * Everything the SQL of `entity`'s template reads, through every nested template and foreign-key
     * name column. Empty when the entity has no template; throws when the template does not resolve.
     */
    public static CollectReads(entity: EntityInfo, lookup: RecordNameEntityLookup): RecordNameRead[] {
        if (!entity.HasRecordNameTemplate) {
            return [];
        }
        const walk = new RecordNameReadWalk(lookup, false);
        walk.AddTemplate(RecordNameTemplate.Resolve(entity, lookup));
        if (walk.Unresolved) {
            throw new RecordNameTemplateValidationError(entity.Name, '', 'UnknownField', `The template of "${entity.Name}" reads an entity that is not in metadata.`);
        }
        return walk.Reads;
    }

    /**
     * Whether the record-name API (D-12) must answer `part` as NULL, without a join, for `user`.
     *
     * Unlike {@link IsWithheldFor}, a row filter on a hop target does not withhold the part: the
     * lookup joins each hop target through a derived table that applies the target's read row
     * filter, so a hidden target row empties only its own part. The part is withheld when, along
     * its path:
     * - a foreign-key field or the terminal source field is denied to the user by field-level
     *   security (any field on an entity with field security applying, when there is no user);
     * - the user cannot read a hop target, or an IS-A ancestor of one, or an impersonation session
     *   keeps them out of it;
     * - a hop target's reads are decided by server code ({@link HasGuardedRecordReads}) and the
     *   caller is not the system user;
     * - the terminal column is a foreign-key name column whose provenance the user may not read
     *   ({@link RecordNameReadWalk}): the view column reads its target without that target's
     *   row filter, so a row filter there withholds it too.
     *
     * A template terminal is judged by its own parts: the SQL builder asks again for each of them.
     *
     * @param isSystemUser whether `user` is the system user, which reads guarded entities
     */
    public static IsPartWithheldForLookup(
        part: ResolvedRecordNamePart,
        ownerEntity: EntityInfo,
        user: UserInfo | null | undefined,
        isSystemUser: boolean,
        lookup: RecordNameEntityLookup
    ): boolean {
        return RecordNameTemplate.IsPartClosedForLookup(part, ownerEntity, user, isSystemUser, lookup, new UUIDSet());
    }

    /** {@link IsPartWithheldForLookup}, carrying the templates already walked so a provenance cycle ends. */
    protected static IsPartClosedForLookup(
        part: ResolvedRecordNamePart,
        ownerEntity: EntityInfo,
        user: UserInfo | null | undefined,
        isSystemUser: boolean,
        lookup: RecordNameEntityLookup,
        visitedTemplateIDs: UUIDSet
    ): boolean {
        let current = ownerEntity;
        for (const hop of part.Hops) {
            if (RecordNameTemplate.IsFieldClosedForLookup(current, hop.FKField.Name, user)) {
                return true;
            }
            if (RecordNameTemplate.IsTargetClosedForLookup(hop.Target, user, isSystemUser)) {
                return true;
            }
            current = hop.Target;
        }
        const terminal = part.Terminal;
        if (terminal.Kind === 'Column') {
            if (RecordNameTemplate.IsFieldClosedForLookup(terminal.Target, terminal.Field.Name, user)) {
                return true;
            }
            return RecordNameTemplate.IsProvenanceClosedForLookup(terminal.Target, terminal.Field, user, isSystemUser, lookup, visitedTemplateIDs);
        }
        if (terminal.Via === 'Template') {
            return false;
        }
        const nameFields = terminal.NameFields ?? RecordNameTemplate.RecordNameFieldsOf(terminal.Target);
        return nameFields.some((nf) =>
            RecordNameTemplate.IsFieldClosedForLookup(terminal.Target, nf.Name, user)
            || RecordNameTemplate.IsProvenanceClosedForLookup(terminal.Target, nf, user, isSystemUser, lookup, visitedTemplateIDs)
        );
    }

    /** Field-security check for the record-name API: with no user, any field of an entity under field security is closed. */
    protected static IsFieldClosedForLookup(entity: EntityInfo, fieldName: string, user: UserInfo | null | undefined): boolean {
        if (!entity.FieldLevelSecurityApplies) {
            return false;
        }
        return !user || RecordNameTemplate.IsFieldDeniedForRead(entity, fieldName, user);
    }

    /**
     * Whether `user` may see values a view reads from `entity` with no row filter: they can read
     * every record of it, and no impersonation session keeps them out of it.
     */
    public static UserMayJoinUnfiltered(entity: EntityInfo, user: UserInfo): boolean {
        return UserReadsEveryRecord(entity, user) && !RecordNameTemplate.isForbiddenWhileImpersonating(entity, user);
    }

    private static isForbiddenWhileImpersonating(entity: EntityInfo, user: UserInfo): boolean {
        return [entity, ...(entity.ParentChain ?? [])].some((e) => ImpersonationEntityPolicy.Instance.IsForbidden(e, user));
    }

    /** Whether the record-name API may not join `target` at all for this caller (see {@link IsPartWithheldForLookup}). */
    protected static IsTargetClosedForLookup(target: EntityInfo, user: UserInfo | null | undefined, isSystemUser: boolean): boolean {
        if (!isSystemUser && HasGuardedRecordReads(target)) {
            return true;
        }
        if (!user) {
            return false;
        }
        return RecordNameTemplate.isForbiddenWhileImpersonating(target, user)
            || [target, ...(target.ParentChain ?? [])].some((e) => !e.GetUserPermisions(user).CanRead);
    }

    /**
     * The provenance check of {@link IsPartWithheldForLookup}. With a user it is
     * {@link RecordNameReadWalk}; with none (trusted server code) the edge is closed only by
     * field security, guarded reads, or a closed part of the target's own template.
     */
    protected static IsProvenanceClosedForLookup(
        ownerEntity: EntityInfo,
        field: EntityFieldInfo,
        user: UserInfo | null | undefined,
        isSystemUser: boolean,
        lookup: RecordNameEntityLookup,
        visitedTemplateIDs: UUIDSet
    ): boolean {
        if (user) {
            const walk = new RecordNameReadWalk(lookup, true);
            walk.AddField(ownerEntity, field.Name);
            return walk.IsWithheldFor(user);
        }
        const fk = RecordNameTemplate.FindProvenanceFK(ownerEntity, field.Name);
        if (!fk || !fk.RelatedEntityID) {
            return false;
        }
        const target = RecordNameTemplate.LookupEntityByID(lookup, fk.RelatedEntityID);
        if (!target || ownerEntity.FieldLevelSecurityApplies || RecordNameTemplate.IsTargetClosedForLookup(target, null, isSystemUser)) {
            return true;
        }
        if (!target.HasRecordNameTemplate) {
            return RecordNameTemplate.RecordNameFieldsOf(target).some((nf) => RecordNameTemplate.IsFieldClosedForLookup(target, nf.Name, null));
        }
        if (visitedTemplateIDs.Has(target.ID)) {
            return false;
        }
        visitedTemplateIDs.Add(target.ID);
        try {
            const resolved = RecordNameTemplate.Resolve(target, lookup);
            return resolved.Parts.some((p) => RecordNameTemplate.IsPartClosedWithoutUser(p, resolved.Entity, isSystemUser, lookup, visitedTemplateIDs));
        } catch {
            return true;
        }
    }

    /** {@link IsPartWithheldForLookup} with no user, recursing into inlined templates (which a view column reads unjoined). */
    protected static IsPartClosedWithoutUser(
        part: ResolvedRecordNamePart,
        ownerEntity: EntityInfo,
        isSystemUser: boolean,
        lookup: RecordNameEntityLookup,
        visitedTemplateIDs: UUIDSet
    ): boolean {
        if (RecordNameTemplate.IsPartClosedForLookup(part, ownerEntity, null, isSystemUser, lookup, visitedTemplateIDs)) {
            return true;
        }
        const inlined = part.Terminal.Kind === 'RecordName' ? part.Terminal.InlinedTemplate : undefined;
        return inlined
            ? inlined.Parts.some((p) => RecordNameTemplate.IsPartClosedWithoutUser(p, inlined.Entity, isSystemUser, lookup, visitedTemplateIDs))
            : false;
    }

    /**
     * Transitive source entities depended on by `entity`'s template, including FK-name-alias
     * provenance targets (e.g. `{EntityFieldID.Entity}` adds `MJ: Entities`).
     */
    public static CollectSourceEntities(entity: EntityInfo, lookup: RecordNameEntityLookup): EntityInfo[] {
        if (!entity.HasRecordNameTemplate) {
            return [];
        }
        const resolved = RecordNameTemplate.Resolve(entity, lookup);
        const sources: EntityInfo[] = [];
        const collectedIDs = new UUIDSet();
        const visitedTemplateIDs = new UUIDSet();
        RecordNameTemplate.CollectFromResolved(entity, resolved, lookup, sources, collectedIDs, visitedTemplateIDs);
        return sources;
    }

    /**
     * Recursive collector for {@link CollectSourceEntities}.
     */
    protected static CollectFromResolved(
        rootEntity: EntityInfo,
        resolved: ResolvedRecordNameTemplate,
        lookup: RecordNameEntityLookup,
        sources: EntityInfo[],
        collectedIDs: UUIDSet,
        visitedTemplateIDs: UUIDSet
    ): void {
        if (visitedTemplateIDs.Has(resolved.Entity.ID)) {
            return;
        }
        visitedTemplateIDs.Add(resolved.Entity.ID);

        for (const part of resolved.Parts) {
            for (const hop of part.Hops) {
                RecordNameTemplate.AddSourceEntity(rootEntity, hop.Target, sources, collectedIDs);
            }
            if (part.Terminal.Kind === 'Column') {
                RecordNameTemplate.CollectProvenanceSources(
                    rootEntity,
                    part.Terminal.Target,
                    part.Terminal.Field.Name,
                    lookup,
                    sources,
                    collectedIDs,
                    visitedTemplateIDs
                );
            } else if (part.Terminal.Via === 'Template' && part.Terminal.InlinedTemplate) {
                RecordNameTemplate.CollectFromResolved(
                    rootEntity,
                    part.Terminal.InlinedTemplate,
                    lookup,
                    sources,
                    collectedIDs,
                    visitedTemplateIDs
                );
            }
        }
    }

    /**
     * Follows an FK `RelatedEntityNameFieldMap` provenance edge from a virtual column terminal.
     */
    protected static CollectProvenanceSources(
        rootEntity: EntityInfo,
        ownerEntity: EntityInfo,
        fieldName: string,
        lookup: RecordNameEntityLookup,
        sources: EntityInfo[],
        collectedIDs: UUIDSet,
        visitedTemplateIDs: UUIDSet
    ): void {
        const fk = RecordNameTemplate.FindProvenanceFK(ownerEntity, fieldName);
        if (!fk || !fk.RelatedEntityID) {
            return;
        }
        const provTarget = RecordNameTemplate.LookupEntityByID(lookup, fk.RelatedEntityID);
        if (!provTarget) {
            return;
        }
        RecordNameTemplate.AddSourceEntity(rootEntity, provTarget, sources, collectedIDs);
        if (provTarget.HasRecordNameTemplate && !visitedTemplateIDs.Has(provTarget.ID)) {
            try {
                const provResolved = RecordNameTemplate.Resolve(provTarget, lookup);
                RecordNameTemplate.CollectFromResolved(
                    rootEntity,
                    provResolved,
                    lookup,
                    sources,
                    collectedIDs,
                    visitedTemplateIDs
                );
            } catch {
                // Invalid transitive template contributes no further edges.
            }
        } else {
            for (const nf of RecordNameTemplate.RecordNameFieldsOf(provTarget)) {
                if (nf.Name.trim().toLowerCase() !== fieldName.trim().toLowerCase() || !UUIDsEqual(provTarget.ID, ownerEntity.ID)) {
                    RecordNameTemplate.CollectProvenanceSources(
                        rootEntity,
                        provTarget,
                        nf.Name,
                        lookup,
                        sources,
                        collectedIDs,
                        visitedTemplateIDs
                    );
                }
            }
        }
    }

    /**
     * Returns the first FK field in `entity`'s resolved template (used as drawer subject per D-20),
     * or `null` when the template has no FK part or fails validation.
     */
    public static GetSubjectField(entity: EntityInfo, lookup: RecordNameEntityLookup): EntityFieldInfo | null {
        if (!entity.HasRecordNameTemplate) {
            return null;
        }
        const resolved = RecordNameTemplate.Resolve(entity, lookup);
        const firstFKPart = resolved.Parts.find((p) => p.Hops.length > 0);
        return firstFKPart ? firstFKPart.Hops[0].FKField : null;
    }

    /**
     * Finds the FK field on `ownerEntity` whose `RelatedEntityNameFieldMap` equals `fieldName`.
     */
    public static FindProvenanceFK(ownerEntity: EntityInfo, fieldName: string): EntityFieldInfo | undefined {
        const norm = fieldName.trim().toLowerCase();
        return ownerEntity.ForeignKeys.find(
            (fk) => (fk.RelatedEntityNameFieldMap ?? '').trim().toLowerCase() === norm
        );
    }

    /**
     * Checks whether `fieldName` is in `entity.GetDeniedReadFields(user)` (case-insensitive).
     */
    public static IsFieldDeniedForRead(entity: EntityInfo, fieldName: string, user: UserInfo): boolean {
        if (!entity.FieldLevelSecurityApplies) {
            return false;
        }
        return entity.GetDeniedReadFields(user).has(fieldName.trim().toLowerCase());
    }

    /**
     * Adds `candidate` to `sources` when it is not `rootEntity` and not already recorded.
     */
    protected static AddSourceEntity(
        rootEntity: EntityInfo,
        candidate: EntityInfo,
        sources: EntityInfo[],
        collectedIDs: UUIDSet
    ): void {
        if (UUIDsEqual(candidate.ID, rootEntity.ID) || collectedIDs.Has(candidate.ID)) {
            return;
        }
        collectedIDs.Add(candidate.ID);
        sources.push(candidate);
    }

    /**
     * Resolves an entity by ID using `lookup.EntityByID` with a fallback scan of `lookup.Entities`.
     */
    public static LookupEntityByID(lookup: RecordNameEntityLookup, entityID: string): EntityInfo | undefined {
        const direct = lookup.EntityByID(entityID);
        if (direct) {
            return direct;
        }
        return lookup.Entities?.find((e) => UUIDsEqual(e.ID, entityID));
    }
}

/**
 * Collects everything record-name SQL reads: the fields, and the entities it joins, through every
 * nested template and foreign-key name column. One walk serves both the check of what a user may see
 * and the record CodeGen keeps of a generated view, so the two cannot disagree.
 */
class RecordNameReadWalk {
    /** True when the walk reached something it could not identify; the value is then withheld from everyone. */
    public Unresolved = false;
    private readonly byEntity = new UUIDMap<{ Entity: EntityInfo; EveryRecord: boolean; Fields: Set<string> }>();
    private readonly templates = new UUIDSet();

    /**
     * @param useViewRecords also follow what CodeGen recorded about each view column on the way
     *        ({@link RecordNameViewSources}), which can differ from the current templates
     */
    constructor(
        private readonly lookup: RecordNameEntityLookup,
        private readonly useViewRecords: boolean
    ) {}

    /** The reads found so far, in the order they were reached. */
    public get Reads(): RecordNameRead[] {
        return [...this.byEntity.Values()].map((r) => ({ Entity: r.Entity.Name, EveryRecord: r.EveryRecord, Fields: [...r.Fields] }));
    }

    public AddTemplate(resolved: ResolvedRecordNameTemplate): void {
        if (this.templates.Has(resolved.Entity.ID)) {
            return;
        }
        this.templates.Add(resolved.Entity.ID);
        for (const part of resolved.Parts) {
            let current = resolved.Entity;
            for (const hop of part.Hops) {
                this.AddField(current, hop.FKField.Name);
                this.addJoinedEntity(hop.Target);
                current = hop.Target;
            }
            const terminal = part.Terminal;
            if (terminal.Kind === 'Column') {
                this.AddField(terminal.Target, terminal.Field.Name);
            } else if (terminal.Via === 'Template' && terminal.InlinedTemplate) {
                this.AddTemplate(terminal.InlinedTemplate);
            } else {
                this.addNameFields(terminal.Target, terminal.NameFields);
            }
        }
    }

    /** Adds one field and, when it is a foreign key's name column, everything that column's own SQL reads. */
    public AddField(entity: EntityInfo, fieldName: string): void {
        const fields = this.readOf(entity).Fields;
        if (fields.has(fieldName)) {
            return;
        }
        fields.add(fieldName);
        if (this.useViewRecords) {
            this.addViewRecord(entity, fieldName);
        }
        const fk = RecordNameTemplate.FindProvenanceFK(entity, fieldName);
        if (!fk?.RelatedEntityID) {
            return;
        }
        this.AddField(entity, fk.Name);
        const target = RecordNameTemplate.LookupEntityByID(this.lookup, fk.RelatedEntityID);
        if (!target) {
            this.Unresolved = true;
            return;
        }
        this.addJoinedEntity(target);
        if (!target.HasRecordNameTemplate) {
            this.addNameFields(target);
            return;
        }
        try {
            this.AddTemplate(RecordNameTemplate.Resolve(target, this.lookup));
        } catch {
            this.Unresolved = true;
        }
    }

    /** Adds the reads CodeGen recorded for a generated view column. */
    public AddRecordedReads(column: RecordNameViewColumn): void {
        for (const read of column.Reads) {
            const entity = this.entityByName(read.Entity);
            if (!entity) {
                this.Unresolved = true;
                continue;
            }
            if (read.EveryRecord) {
                this.addJoinedEntity(entity);
            }
            for (const field of read.Fields) {
                if (entity.FieldByName(field)) {
                    this.AddField(entity, field);
                } else {
                    this.Unresolved = true;
                }
            }
        }
    }

    /** True when `user` may not read something the walk reached, or the walk could not identify something. */
    public IsWithheldFor(user: UserInfo): boolean {
        return this.Unresolved || [...this.byEntity.Values()].some((r) =>
            (r.EveryRecord && !RecordNameTemplate.UserMayJoinUnfiltered(r.Entity, user))
            || [...r.Fields].some((f) => RecordNameTemplate.IsFieldDeniedForRead(r.Entity, f, user))
        );
    }

    private addViewRecord(entity: EntityInfo, fieldName: string): void {
        const columns = RecordNameViewSources.For(entity);
        if (columns === null) {
            this.Unresolved ||= RecordNameViewSources.PossibleColumnNames(entity).some((n) => sameName(n, fieldName));
            return;
        }
        columns.filter((c) => sameName(c.Name, fieldName)).forEach((c) => this.AddRecordedReads(c));
    }

    private addNameFields(target: EntityInfo, nameFields?: readonly EntityFieldInfo[]): void {
        const fields = nameFields ?? this.lookup.NameFieldsOf?.(target) ?? RecordNameTemplate.RecordNameFieldsOf(target);
        fields.forEach((f) => this.AddField(target, f.Name));
    }

    private addJoinedEntity(entity: EntityInfo): void {
        this.readOf(entity).EveryRecord = true;
    }

    private readOf(entity: EntityInfo): { Entity: EntityInfo; EveryRecord: boolean; Fields: Set<string> } {
        let read = this.byEntity.Get(entity.ID);
        if (!read) {
            read = { Entity: entity, EveryRecord: false, Fields: new Set<string>() };
            this.byEntity.Set(entity.ID, read);
        }
        return read;
    }

    private entityByName(name: string): EntityInfo | undefined {
        return this.lookup.EntityByName?.(name) ?? this.lookup.Entities?.find((e) => sameName(e.Name, name));
    }
}

function sameName(a: string, b: string): boolean {
    return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * Simple counter-based {@link RecordNameJoinAllocator} emitting aliases `${prefix}1`, `${prefix}2`, ...
 */
export class DefaultRecordNameJoinAllocator implements RecordNameJoinAllocator {
    private counter = 0;
    private readonly prefix: string;

    constructor(prefix: string = 'h') {
        this.prefix = prefix;
    }

    public Allocate(
        _fromAlias: string,
        _fkField: EntityFieldInfo,
        _target: EntityInfo,
        _relation: RecordNameJoinRelation
    ): string {
        this.counter += 1;
        return `${this.prefix}${this.counter}`;
    }
}

/**
 * Compiles a resolved {@link RecordNameTemplate} into a dialect-neutral SQL expression and join list
 * per D-7, D-12, D-17, and D-24.
 */
export class RecordNameTemplateSQLBuilder {
    private readonly dialect: SQLDialect;

    constructor(dialect: SQLDialect) {
        this.dialect = dialect;
    }

    /**
     * Convenience static entry point creating a builder for `dialect` and compiling `resolved`.
     */
    public static BuildSQL(
        dialect: SQLDialect,
        resolved: ResolvedRecordNameTemplate,
        startingAlias: string,
        allocator: RecordNameJoinAllocator,
        securityContext?: RecordNameSecurityContext
    ): RecordNameSQLResult {
        return new RecordNameTemplateSQLBuilder(dialect).Build(resolved, startingAlias, allocator, securityContext);
    }

    /**
     * Compiles `resolved` starting at `startingAlias` using `allocator` and optional `securityContext`.
     */
    public Build(
        resolved: ResolvedRecordNameTemplate,
        startingAlias: string,
        allocator: RecordNameJoinAllocator,
        securityContext?: RecordNameSecurityContext
    ): RecordNameSQLResult {
        const joins: RecordNameJoin[] = [];
        const joinAliases = new Map<string, string>();
        const recordedAliases = new Set<string>();

        const allocateHop = (
            fromAlias: string,
            fkField: EntityFieldInfo,
            target: EntityInfo,
            relation: RecordNameJoinRelation,
            filterSQL?: string
        ): string => {
            const key = `${fromAlias}|${fkField.Name.trim().toLowerCase()}|${NormalizeUUID(target.ID)}|${relation}|${filterSQL ?? ''}`;
            const existing = joinAliases.get(key);
            if (existing !== undefined) {
                return existing;
            }
            const alias = allocator.Allocate(fromAlias, fkField, target, relation, filterSQL);
            joinAliases.set(key, alias);
            if (!recordedAliases.has(alias)) {
                recordedAliases.add(alias);
                joins.push(filterSQL
                    ? { Alias: alias, FromAlias: fromAlias, FKField: fkField, Target: target, Relation: relation, FilterSQL: filterSQL }
                    : { Alias: alias, FromAlias: fromAlias, FKField: fkField, Target: target, Relation: relation });
            }
            return alias;
        };

        const expression = this.BuildResolvedExpression(resolved, startingAlias, allocateHop, securityContext);
        return { Expression: expression, Joins: Object.freeze(joins) };
    }

    /**
     * Builds the D-7 CASE/CONCAT expression for one resolved template level.
     */
    protected BuildResolvedExpression(
        resolved: ResolvedRecordNameTemplate,
        startingAlias: string,
        allocateHop: (
            fromAlias: string,
            fkField: EntityFieldInfo,
            target: EntityInfo,
            relation: RecordNameJoinRelation,
            filterSQL?: string
        ) => string,
        securityContext?: RecordNameSecurityContext
    ): string {
        const normalizedParts = resolved.Parts.map((part) =>
            this.BuildPartExpression(part, resolved.Entity, startingAlias, allocateHop, securityContext)
        );
        return this.BuildCompositeExpression(
            normalizedParts,
            resolved.Parsed.Separators,
            resolved.Parsed.LeadingLiteral,
            resolved.Parsed.TrailingLiteral
        );
    }

    /**
     * Builds the normalized SQL expression (`NULLIF(TRIM(CastToText(x)), '')` or `NULL` when withheld) for one part.
     */
    protected BuildPartExpression(
        part: ResolvedRecordNamePart,
        ownerEntity: EntityInfo,
        startingAlias: string,
        allocateHop: (
            fromAlias: string,
            fkField: EntityFieldInfo,
            target: EntityInfo,
            relation: RecordNameJoinRelation,
            filterSQL?: string
        ) => string,
        securityContext?: RecordNameSecurityContext
    ): string {
        if (securityContext?.IsPartWithheld?.(part, ownerEntity)) {
            return this.dialect.NullLiteral;
        }

        let currentAlias = startingAlias;
        for (let i = 0; i < part.Hops.length; i++) {
            const hop = part.Hops[i];
            const isLast = i === part.Hops.length - 1;
            const { relation, filterSQL } = this.ResolveHopRelation(hop.Target, isLast, part.Terminal, securityContext);
            currentAlias = allocateHop(currentAlias, hop.FKField, hop.Target, relation, filterSQL);
        }

        if (part.Terminal.Kind === 'Column') {
            return this.NormalizeExpression(`${currentAlias}.${this.dialect.QuoteIdentifier(part.Terminal.Field.Name)}`);
        }

        if (part.Terminal.Via === 'Template' && part.Terminal.InlinedTemplate) {
            const inlined = this.BuildResolvedExpression(
                part.Terminal.InlinedTemplate,
                currentAlias,
                allocateHop,
                securityContext
            );
            return this.NormalizeExpression(inlined);
        }

        const nameFields = part.Terminal.NameFields ?? RecordNameTemplate.RecordNameFieldsOf(part.Terminal.Target);
        if (nameFields.length === 1) {
            return this.NormalizeExpression(`${currentAlias}.${this.dialect.QuoteIdentifier(nameFields[0].Name)}`);
        }
        const fieldExprs = nameFields.map((nf) =>
            this.NormalizeExpression(`${currentAlias}.${this.dialect.QuoteIdentifier(nf.Name)}`)
        );
        const spaceSeps = new Array<string>(fieldExprs.length - 1).fill(' ');
        const combined = this.BuildCompositeExpression(fieldExprs, spaceSeps, '', '');
        return this.NormalizeExpression(combined);
    }

    /**
     * Determines the join relation (`Table` / `View` / `FilteredView`) and optional read filter for a hop.
     */
    protected ResolveHopRelation(
        target: EntityInfo,
        isLastHop: boolean,
        terminal: RecordNameTemplateTerminal,
        securityContext?: RecordNameSecurityContext
    ): { relation: RecordNameJoinRelation; filterSQL?: string } {
        if (securityContext?.GetTargetReadFilter) {
            const rawFilter = securityContext.GetTargetReadFilter(target);
            const filterSQL = rawFilter && rawFilter.trim().length > 0 ? rawFilter : undefined;
            return { relation: filterSQL ? 'FilteredView' : 'View', filterSQL };
        }
        if (!isLastHop) {
            return { relation: 'Table' };
        }
        if (terminal.Kind === 'Column') {
            const isViewOnly = Boolean(terminal.Field.IsVirtual && !terminal.Field.IsComputed);
            return { relation: isViewOnly ? 'View' : 'Table' };
        }
        if (terminal.Via === 'Template') {
            return { relation: 'Table' };
        }
        const nameFields = terminal.NameFields ?? RecordNameTemplate.RecordNameFieldsOf(terminal.Target);
        const anyViewOnly = nameFields.some((f) => Boolean(f.IsVirtual && !f.IsComputed));
        return { relation: anyViewOnly ? 'View' : 'Table' };
    }

    /**
     * Wraps `expr` in `NULLIF(TRIM(CastToText(expr)), '')`.
     */
    protected NormalizeExpression(expr: string): string {
        const emptyLiteral = this.dialect.QuoteStringLiteral('');
        return `NULLIF(TRIM(${this.dialect.CastToText(expr)}), ${emptyLiteral})`;
    }

    /**
     * Quotes `literal` through the dialect, prepending `StringLiteralPrefix` (e.g. `N` on SQL Server
     * when non-ASCII characters such as `·` or `→` are present).
     */
    protected FormatStringLiteral(literal: string): string {
        return `${this.dialect.StringLiteralPrefix(literal)}${this.dialect.QuoteStringLiteral(literal)}`;
    }

    /**
     * Assembles the D-7 `CASE WHEN <some part IS NOT NULL> THEN CastToBoundedString(CONCAT(...), 450) END`.
     * Uses `CastToBoundedString` directly when only one argument exists (SQL Server CONCAT requires >= 2 args).
     */
    protected BuildCompositeExpression(
        normalizedParts: readonly string[],
        separators: readonly string[],
        leadingLiteral: string,
        trailingLiteral: string
    ): string {
        const anyNotNull = normalizedParts.map((p) => `${p} IS NOT NULL`).join(' OR ');
        const concatArgs: string[] = [];

        if (leadingLiteral.length > 0) {
            concatArgs.push(this.FormatStringLiteral(leadingLiteral));
        }

        for (let i = 0; i < normalizedParts.length; i++) {
            if (i > 0 && separators[i - 1].length > 0) {
                const earlierCond = i === 1
                    ? `${normalizedParts[0]} IS NOT NULL`
                    : `(${normalizedParts.slice(0, i).map((p) => `${p} IS NOT NULL`).join(' OR ')})`;
                const sepLiteral = this.FormatStringLiteral(separators[i - 1]);
                concatArgs.push(`CASE WHEN ${normalizedParts[i]} IS NOT NULL AND ${earlierCond} THEN ${sepLiteral} END`);
            }
            concatArgs.push(normalizedParts[i]);
        }

        if (trailingLiteral.length > 0) {
            concatArgs.push(this.FormatStringLiteral(trailingLiteral));
        }

        const innerValue = concatArgs.length === 1
            ? concatArgs[0]
            : `CONCAT(${concatArgs.join(', ')})`;
        const bounded = this.dialect.CastToBoundedString(innerValue, RecordNameTemplate.MaxRecordNameOutputLength);
        return `CASE WHEN ${anyNotNull} THEN ${bounded} END`;
    }
}
