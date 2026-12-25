/**
 * @fileoverview Metadata-aware field rules for MemberJunction entities — the higher-order sibling of
 * the pure field-rules engine in `@memberjunction/global`.
 *
 * Layers entity metadata validation, full Field-Level Security (FLS) enforcement, type coercion,
 * provider-scoped entity lookups, and `BaseEntity.Save()` persistence (with automatic Record Changes
 * audit history) on top of `@memberjunction/global`'s AST-sandboxed {@link FieldRulesEvaluator}.
 */
import {
    EscapeSQLString,
    FieldRulesEvaluator,
    FieldTransformEngine,
    SafeExpressionEvaluator,
} from '@memberjunction/global';
import type {
    EntityDocumentResolver,
    FieldChange,
    FieldRule,
    FieldRuleSet,
    FieldRuleValueSource,
    LookupResolver,
    PromptResolver,
    ResolvedLookup,
} from '@memberjunction/global';
import { BaseEntity } from './baseEntity';
import { EntityFieldTSType, EntityInfo } from './entityInfo';
import { Metadata } from './metadata';
import { IMetadataProvider } from './interfaces';
import { UserInfo } from './securityInfo';
import { GetDialect } from '@memberjunction/sql-dialect';
import { ResolvePlatformKey } from './platformSQL';
import { RunView } from '../views/runView';

const SAFE_LOOKUP_IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_ ]*$/;
const SHARED_TRANSFORM_VALIDATOR = new FieldTransformEngine();
const SHARED_CONDITION_VALIDATOR = new SafeExpressionEvaluator();

/** Result of {@link EntityFieldRules.Validate} — a pre-flight check of a rule set against entity metadata and FLS. */
export interface EntityFieldRulesValidation {
    /** True when every rule targets an existing, writable field and all source/lookup/formula checks pass. */
    Valid: boolean;
    /** Human-readable problems, one per offending rule (empty when Valid). */
    Errors: string[];
}

/** Options controlling a compute/apply pass. */
export interface EntityFieldRulesOptions {
    /**
     * Extra data the rules may reference beyond the entity's own fields (merged on top of the entity's
     * field map — a `formula` can read `fields.SomeContextKey`, a `condition` can read `SomeContextKey`).
     */
    Context?: Record<string, unknown>;
    /** When true, compute the diff but DO NOT write — the returned changes are the preview. */
    DryRun?: boolean;
}

/** Outcome of {@link EntityFieldRules.ApplyToEntity}. */
export interface EntityFieldRulesResult {
    /** The per-field diff (old → new) for every rule — the dry-run preview AND the applied record. */
    Changes: FieldChange[];
    /** Names of the fields that were (or, in dry-run, would be) written. */
    AppliedFields: string[];
    /** True when the entity was saved (always false in dry-run, on error, or when nothing changed). */
    Saved: boolean;
    /** True when this was a dry-run (no write attempted). */
    DryRun: boolean;
    /** Per-rule evaluation errors (condition/source/transform/FLS), if any. No write happens when present. */
    Errors: string[];
    /** Save error detail, when a real apply failed to persist. */
    SaveError?: string;
}

/**
 * Metadata-aware application of a {@link FieldRuleSet} to MJ entity records. Instantiate once per bulk
 * run and reuse across records so the underlying expression cache is shared. Holds an acting user and
 * optional metadata provider for the built-in FLS checks and lookup resolver.
 */
export class EntityFieldRules {
    private readonly evaluator: FieldRulesEvaluator;

    /**
     * @param contextUser - The acting user, used by FLS enforcement and the built-in `RunView`-backed
     *   lookup resolver (required server-side; client-side may omit it).
     * @param promptResolver - Optional resolver for `prompt` rule sources.
     * @param entityDocumentResolver - Optional resolver for `entityDocument` rule sources.
     * @param provider - Optional owning metadata provider (recommended in multi-provider & server paths).
     */
    constructor(
        private readonly contextUser?: UserInfo,
        promptResolver?: PromptResolver,
        entityDocumentResolver?: EntityDocumentResolver,
        private readonly provider?: IMetadataProvider,
    ) {
        this.evaluator = new FieldRulesEvaluator({
            LookupResolver: this.buildLookupResolver(),
            PromptResolver: promptResolver,
            EntityDocumentResolver: entityDocumentResolver,
        });
    }

    /**
     * Pre-flight validation of a rule set against an entity's metadata and caller Field-Level Security (FLS).
     * Pure + synchronous — safe to run in a UX on every edit and server-side before execution.
     *
     * @param entityName - The target entity.
     * @param ruleSet - The rules to validate.
     * @param provider - Metadata provider to resolve the entity (defaults to the global provider).
     * @param user - Optional acting user whose Entity Permissions & FLS rules are enforced.
     */
    public static Validate(
        entityName: string,
        ruleSet: FieldRuleSet,
        provider?: IMetadataProvider,
        user?: UserInfo,
    ): EntityFieldRulesValidation {
        const md = provider ?? Metadata.Provider;
        const entity = md?.EntityByName(entityName);
        if (!entity) {
            return { Valid: false, Errors: [`entity '${entityName}' not found in metadata`] };
        }

        const errors: string[] = [];
        if (entity.AllowUpdateAPI === false) {
            errors.push(`entity '${entity.Name}' does not allow API updates`);
        }
        if (user && !entity.GetUserPermisions(user).CanUpdate) {
            errors.push(`user does not have update permission on '${entity.Name}'`);
        }

        const deniedRead = user ? EntityFieldRules.getLowercaseDeniedRead(entity, user) : new Set<string>();
        const deniedUpdate = user ? EntityFieldRules.getLowercaseDeniedUpdate(entity, user) : new Set<string>();

        ruleSet.Rules.forEach((rule, index) => {
            EntityFieldRules.validateRule(entity, rule, index + 1, md, user, deniedRead, deniedUpdate, errors);
        });

        return { Valid: errors.length === 0, Errors: errors };
    }

    /**
     * Computes the per-field changes for a loaded entity — WITHOUT mutating it — coercing each new value
     * to the target field's type. Strips FLS read-denied fields from the record snapshot BEFORE evaluating
     * formulas, conditions, or AI prompts, and rejects writes to non-writable or FLS update-denied fields.
     */
    public async ComputeForEntity(
        entity: BaseEntity,
        ruleSet: FieldRuleSet,
        context?: Record<string, unknown>,
    ): Promise<FieldChange[]> {
        const effectiveUser = this.contextUser ?? entity.ContextCurrentUser;
        const sanitizedRecord = this.buildSanitizedRecordSnapshot(entity, effectiveUser, context);
        const changes = await this.evaluator.ComputeChanges(sanitizedRecord, ruleSet);

        const deniedRead = effectiveUser
            ? EntityFieldRules.getLowercaseDeniedRead(entity.EntityInfo, effectiveUser)
            : new Set<string>();
        const deniedUpdate = effectiveUser
            ? EntityFieldRules.getLowercaseDeniedUpdate(entity.EntityInfo, effectiveUser)
            : new Set<string>();

        return changes.map((change) => {
            const targetError = EntityFieldRules.checkTargetFieldWritable(
                entity.EntityInfo,
                change.Field,
                deniedRead,
                deniedUpdate,
            );
            if (targetError) {
                return {
                    ...change,
                    NewValue: change.OldValue,
                    Changed: false,
                    Applied: false,
                    Error: targetError,
                };
            }
            return this.coerceChange(change, entity);
        });
    }

    /**
     * Computes and (unless `DryRun`) writes the rule results onto the entity, then `Save()`s it — so MJ
     * Record Changes versioning captures the before/after. No write occurs if any rule errored or nothing
     * changed.
     */
    public async ApplyToEntity(
        entity: BaseEntity,
        ruleSet: FieldRuleSet,
        options?: EntityFieldRulesOptions,
    ): Promise<EntityFieldRulesResult> {
        const changes = await this.ComputeForEntity(entity, ruleSet, options?.Context);
        const errors = changes.filter((c) => c.Error).map((c) => `${c.Field}: ${c.Error}`);
        const toApply = changes.filter((c) => c.Applied && c.Changed && !c.Error);
        const base: EntityFieldRulesResult = {
            Changes: changes,
            AppliedFields: toApply.map((c) => c.Field),
            Saved: false,
            DryRun: !!options?.DryRun,
            Errors: errors,
        };

        if (options?.DryRun || errors.length > 0 || toApply.length === 0) {
            return base;
        }
        for (const change of toApply) {
            // Dynamic, rule-driven field names — the legitimate use of Set() (no compile-time property).
            entity.Set(change.Field, change.NewValue);
        }
        const saved = await entity.Save();
        return {
            ...base,
            Saved: saved,
            SaveError: saved ? undefined : (entity.LatestResult?.CompleteMessage ?? 'save failed'),
        };
    }

    private buildSanitizedRecordSnapshot(
        entity: BaseEntity,
        effectiveUser: UserInfo | null | undefined,
        context?: Record<string, unknown>,
    ): Record<string, unknown> {
        // fls-guard: read-denied fields are stripped below for effectiveUser before rule evaluation
        const raw = entity.GetAll();
        const sanitized: Record<string, unknown> = {};
        const deniedRead = effectiveUser
            ? EntityFieldRules.getLowercaseDeniedRead(entity.EntityInfo, effectiveUser)
            : new Set<string>();

        for (const [key, value] of Object.entries(raw)) {
            if (!deniedRead.has(key.toLowerCase())) {
                sanitized[key] = value;
            }
        }
        if (context) {
            for (const [key, value] of Object.entries(context)) {
                if (!deniedRead.has(key.toLowerCase())) {
                    sanitized[key] = value;
                }
            }
        }
        return sanitized;
    }

    private static validateRule(
        entity: EntityInfo,
        rule: FieldRule,
        ruleNum: number,
        md: IMetadataProvider | undefined,
        user: UserInfo | undefined,
        deniedRead: ReadonlySet<string>,
        deniedUpdate: ReadonlySet<string>,
        errors: string[],
    ): void {
        const targetErr = EntityFieldRules.checkTargetFieldWritable(entity, rule.TargetField, deniedRead, deniedUpdate);
        if (targetErr) {
            errors.push(`rule ${ruleNum}: ${targetErr}`);
        }
        if (rule.Condition && rule.Condition.trim().length > 0) {
            EntityFieldRules.validateConditionExpression(rule.Condition, ruleNum, deniedRead, errors);
        }
        EntityFieldRules.validateSource(entity, rule.Source, ruleNum, md, user, deniedRead, errors);
    }

    private static checkTargetFieldWritable(
        entity: EntityInfo,
        fieldName: string,
        deniedRead: ReadonlySet<string>,
        deniedUpdate: ReadonlySet<string>,
    ): string | null {
        const target = entity.FieldByName(fieldName);
        const lower = fieldName.trim().toLowerCase();
        if (!target || deniedRead.has(lower) || (target.CodeName && deniedRead.has(target.CodeName.toLowerCase()))) {
            return `target field '${fieldName}' does not exist or is not accessible on '${entity.Name}'`;
        }
        if (target.IsPrimaryKey) {
            return `target field '${target.Name}' is a primary key and cannot be updated`;
        }
        if (target.AutoIncrement) {
            return `target field '${target.Name}' is auto-increment and cannot be updated`;
        }
        if (target.IsVirtual) {
            return `target field '${target.Name}' is virtual and cannot be updated`;
        }
        if (target.Encrypt) {
            return `target field '${target.Name}' is encrypted and cannot be bulk-updated`;
        }
        if (target.ReadOnly) {
            return `target field '${target.Name}' is read-only and cannot be set`;
        }
        if (target.AllowUpdateAPI === false) {
            return `target field '${target.Name}' does not allow API updates`;
        }
        if (deniedUpdate.has(target.Name.toLowerCase()) || (target.CodeName && deniedUpdate.has(target.CodeName.toLowerCase()))) {
            return `target field '${target.Name}' is not updatable for the current user (FLS)`;
        }
        return null;
    }

    private static validateConditionExpression(
        condition: string,
        ruleNum: number,
        deniedRead: ReadonlySet<string>,
        errors: string[],
    ): void {
        const syntax = SHARED_CONDITION_VALIDATOR.ValidateSyntax(condition);
        if (!syntax.Valid) {
            errors.push(`rule ${ruleNum}: invalid condition syntax: ${syntax.Error ?? 'unknown error'}`);
            return;
        }
        const leakedField = EntityFieldRules.findReferencedDeniedField(condition, deniedRead);
        if (leakedField) {
            errors.push(`rule ${ruleNum}: condition references inaccessible field '${leakedField}'`);
        }
    }

    private static validateSource(
        entity: EntityInfo,
        source: FieldRuleValueSource,
        ruleNum: number,
        md: IMetadataProvider | undefined,
        user: UserInfo | undefined,
        deniedRead: ReadonlySet<string>,
        errors: string[],
    ): void {
        switch (source.Kind) {
            case 'static':
                return;
            case 'field': {
                const srcField = entity.FieldByName(source.Field);
                const lower = source.Field.trim().toLowerCase();
                if (!srcField || deniedRead.has(lower) || (srcField.CodeName && deniedRead.has(srcField.CodeName.toLowerCase()))) {
                    errors.push(`rule ${ruleNum}: source field '${source.Field}' does not exist or is not accessible on '${entity.Name}'`);
                }
                return;
            }
            case 'formula': {
                const compiled = SHARED_TRANSFORM_VALIDATOR.Compile(source.Expression);
                if (compiled instanceof Error) {
                    errors.push(`rule ${ruleNum}: invalid formula: ${compiled.message}`);
                    return;
                }
                const leakedField = EntityFieldRules.findReferencedDeniedField(source.Expression, deniedRead);
                if (leakedField) {
                    errors.push(`rule ${ruleNum}: formula references inaccessible field '${leakedField}'`);
                }
                return;
            }
            case 'lookup': {
                EntityFieldRules.validateLookupSource(entity, source, ruleNum, md, user, deniedRead, errors);
                return;
            }
            case 'prompt': {
                if (!source.Prompt?.PromptID || source.Prompt.PromptID.trim().length === 0) {
                    errors.push(`rule ${ruleNum}: prompt source requires a PromptID`);
                }
                if (source.Prompt?.Data) {
                    for (const subSource of Object.values(source.Prompt.Data)) {
                        EntityFieldRules.validateSource(entity, subSource, ruleNum, md, user, deniedRead, errors);
                    }
                }
                return;
            }
            case 'entityDocument': {
                if (!source.EntityDocument?.EntityDocumentID || source.EntityDocument.EntityDocumentID.trim().length === 0) {
                    errors.push(`rule ${ruleNum}: entityDocument source requires an EntityDocumentID`);
                }
                return;
            }
        }
    }

    private static validateLookupSource(
        entity: EntityInfo,
        source: Extract<FieldRuleValueSource, { Kind: 'lookup' }>,
        ruleNum: number,
        md: IMetadataProvider | undefined,
        user: UserInfo | undefined,
        deniedRead: ReadonlySet<string>,
        errors: string[],
    ): void {
        const lookup = source.Lookup;
        if (!lookup) {
            errors.push(`rule ${ruleNum}: lookup source is missing Lookup configuration`);
            return;
        }
        const lookupEntity = md?.EntityByName(lookup.Entity);
        if (!lookupEntity) {
            errors.push(`rule ${ruleNum}: lookup entity '${lookup.Entity}' does not exist in metadata`);
            return;
        }
        if (user && !lookupEntity.GetUserPermisions(user).CanRead) {
            errors.push(`rule ${ruleNum}: lookup entity '${lookupEntity.Name}' is not readable by the current user`);
            return;
        }
        const lookupDeniedRead = user
            ? EntityFieldRules.getLowercaseDeniedRead(lookupEntity, user)
            : new Set<string>();

        const matchField = lookupEntity.FieldByName(lookup.MatchField);
        if (
            !matchField ||
            !SAFE_LOOKUP_IDENTIFIER_PATTERN.test(matchField.Name) ||
            lookupDeniedRead.has(matchField.Name.toLowerCase())
        ) {
            errors.push(`rule ${ruleNum}: lookup MatchField '${lookup.MatchField}' is invalid or inaccessible on '${lookupEntity.Name}'`);
        }

        const returnField = lookupEntity.FieldByName(lookup.ReturnField);
        if (
            !returnField ||
            !SAFE_LOOKUP_IDENTIFIER_PATTERN.test(returnField.Name) ||
            lookupDeniedRead.has(returnField.Name.toLowerCase())
        ) {
            errors.push(`rule ${ruleNum}: lookup ReturnField '${lookup.ReturnField}' is invalid or inaccessible on '${lookupEntity.Name}'`);
        }

        EntityFieldRules.validateSource(entity, lookup.MatchValue, ruleNum, md, user, deniedRead, errors);
    }

    private static findReferencedDeniedField(expression: string, deniedRead: ReadonlySet<string>): string | null {
        if (deniedRead.size === 0) return null;
        const propertyRegex = /fields\s*(?:\.\s*([A-Za-z_][A-Za-z0-9_]*)|\[\s*['"]([^'"]+)['"]\s*\])/g;
        let match: RegExpExecArray | null;
        while ((match = propertyRegex.exec(expression)) !== null) {
            const candidate = (match[1] ?? match[2] ?? '').trim();
            if (candidate && deniedRead.has(candidate.toLowerCase())) {
                return candidate;
            }
        }
        const identifierRegex = /\b([A-Za-z_][A-Za-z0-9_]*)\b/g;
        while ((match = identifierRegex.exec(expression)) !== null) {
            const token = match[1];
            if (token && deniedRead.has(token.toLowerCase())) {
                return token;
            }
        }
        return null;
    }

    private static getLowercaseDeniedRead(entity: EntityInfo, user: UserInfo): Set<string> {
        const raw = typeof entity.GetDeniedReadFields === 'function' ? entity.GetDeniedReadFields(user) : new Set<string>();
        const normalized = new Set<string>();
        for (const name of raw) {
            normalized.add(name.toLowerCase());
        }
        return normalized;
    }

    private static getLowercaseDeniedUpdate(entity: EntityInfo, user: UserInfo): Set<string> {
        const raw = typeof entity.GetDeniedUpdateFields === 'function' ? entity.GetDeniedUpdateFields(user) : new Set<string>();
        const normalized = new Set<string>();
        for (const name of raw) {
            normalized.add(name.toLowerCase());
        }
        return normalized;
    }

    /** Coerces a computed change's NewValue to the target field's TS type (no-op for un-applied/errored). */
    private coerceChange(change: FieldChange, entity: BaseEntity): FieldChange {
        if (!change.Applied || change.Error || change.NewValue == null) {
            return change;
        }
        const field = entity.EntityInfo.FieldByName(change.Field);
        if (!field) {
            return change;
        }
        const coerced = EntityFieldRules.coerceToType(change.NewValue, field.TSType);
        return coerced === change.NewValue
            ? change
            : { ...change, NewValue: coerced, Changed: !EntityFieldRules.equal(change.OldValue, coerced) };
    }

    /** Aligns a raw value to an entity field's TS type. Leaves the value untouched when it can't convert. */
    private static coerceToType(value: unknown, tsType: EntityFieldTSType): unknown {
        switch (tsType) {
            case EntityFieldTSType.Number: {
                const n = Number(value);
                return Number.isFinite(n) ? n : value;
            }
            case EntityFieldTSType.Boolean: {
                if (typeof value === 'boolean') return value;
                if (typeof value === 'number') return value !== 0;
                const s = String(value).toLowerCase().trim();
                if (s === 'true' || s === '1' || s === 'yes') return true;
                if (s === 'false' || s === '0' || s === 'no') return false;
                return value;
            }
            case EntityFieldTSType.Date: {
                const d = value instanceof Date ? value : new Date(String(value));
                return isNaN(d.getTime()) ? value : d;
            }
            case EntityFieldTSType.String:
                return typeof value === 'string' ? value : String(value);
            default:
                return value;
        }
    }

    private static equal(a: unknown, b: unknown): boolean {
        if (a === b) return true;
        if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
        return a == null && b == null;
    }

    /** A provider-scoped, FLS-validated `RunView`-backed resolver for `lookup` rule sources. */
    private buildLookupResolver(): LookupResolver {
        return async (lookup: ResolvedLookup): Promise<unknown> => {
            const md = this.provider ?? Metadata.Provider;
            const lookupEntity = md?.EntityByName(lookup.Entity);
            if (!lookupEntity) {
                throw new Error(`Lookup entity '${lookup.Entity}' not found in metadata`);
            }
            if (this.contextUser && !lookupEntity.GetUserPermisions(this.contextUser).CanRead) {
                throw new Error(`Read permission denied on lookup entity '${lookupEntity.Name}'`);
            }

            const matchField = lookupEntity.FieldByName(lookup.MatchField);
            if (!matchField || !SAFE_LOOKUP_IDENTIFIER_PATTERN.test(matchField.Name)) {
                throw new Error(`Invalid lookup MatchField '${lookup.MatchField}' on '${lookupEntity.Name}'`);
            }
            const returnField = lookupEntity.FieldByName(lookup.ReturnField);
            if (!returnField || !SAFE_LOOKUP_IDENTIFIER_PATTERN.test(returnField.Name)) {
                throw new Error(`Invalid lookup ReturnField '${lookup.ReturnField}' on '${lookupEntity.Name}'`);
            }

            if (this.contextUser) {
                const deniedRead = EntityFieldRules.getLowercaseDeniedRead(lookupEntity, this.contextUser);
                if (deniedRead.has(matchField.Name.toLowerCase()) || deniedRead.has(returnField.Name.toLowerCase())) {
                    throw new Error(`Lookup field access denied on '${lookupEntity.Name}'`);
                }
            }

            const dialect = GetDialect(ResolvePlatformKey(md));
            const quotedMatchField = dialect.QuoteIdentifier(matchField.Name);
            const extraFilter =
                lookup.MatchValue === null || lookup.MatchValue === undefined
                    ? `${quotedMatchField} IS NULL`
                    : `${quotedMatchField} = ${EntityFieldRules.sqlLiteral(lookup.MatchValue, dialect.BooleanLiteral.bind(dialect))}`;

            const rv = RunView.FromMetadataProvider(md);
            const result = await rv.RunView(
                {
                    EntityName: lookupEntity.Name,
                    ExtraFilter: extraFilter,
                    Fields: [returnField.Name],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                this.contextUser,
            );
            if (!result.Success) {
                throw new Error(`Lookup on '${lookupEntity.Name}' failed: ${result.ErrorMessage ?? 'unknown error'}`);
            }
            if (!result.Results?.length) {
                return undefined;
            }
            return (result.Results[0] as Record<string, unknown>)[returnField.Name];
        };
    }

    /** Platform-aware SQL literal rendering using dialect BooleanLiteral and centralized `EscapeSQLString`. */
    private static sqlLiteral(value: unknown, formatBoolean: (b: boolean) => string): string {
        if (typeof value === 'number' || typeof value === 'bigint') return String(value);
        if (typeof value === 'boolean') return formatBoolean(value);
        return `'${EscapeSQLString(String(value))}'`;
    }
}
