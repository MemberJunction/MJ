/**
 * @file CloneConfigValidator.ts
 * Pure validation engine for IEntityCloneConfiguration bags.
 * Enforces metadata referential integrity, field existence, writability,
 * relationship resolution, and strict-mode drift guard.
 * @see plans/record-cloning/README.md §4.5, §13.3
 */

import { FieldMappingFieldMeta, IsRenameField } from './CloneFieldMapper';

/**
 * Diagnostic entry emitted by {@link CloneConfigValidator.Validate}.
 */
export interface CloneConfigValidationError {
    EntityName: string;
    PropertyPath: string;
    Message: string;
    Severity: 'Error' | 'Warning';
}

/**
 * Minimal relationship metadata required by {@link CloneConfigValidator}.
 */
export interface CloneConfigRelationshipMeta {
    ID?: string;
    Name?: string;
    RelatedEntity: string;
    RelatedEntityJoinField: string;
}

/**
 * Entity metadata and clone configuration bag validated by {@link CloneConfigValidator}.
 */
export interface CloneConfigEntityMeta {
    Name: string;
    Fields: FieldMappingFieldMeta[];
    Relationships?: CloneConfigRelationshipMeta[];
    CloneConfiguration?: {
        Enabled?: boolean;
        MaxDepth?: number;
        MaxRecords?: number;
        Fields?: {
            Strict?: boolean;
            Copy?: string[];
            Exclude?: string[];
            Reset?: Record<string, unknown>;
            Ownership?: string[];
            ServerAllocated?: string[];
            PromptFor?: string[];
            ClearTogether?: string[][];
            JsonRemap?: Array<{
                Field: string;
                Rules?: Array<{ Path: string; Mode: string }>;
                Preset?: string;
            }>;
            UniqueKeys?: Array<{
                Fields: string[];
                Scope: 'Global' | 'Parent' | 'LiveState';
                ScopeField?: string;
            }>;
            Rules?: {
                Rules?: Array<{ TargetField?: string; Field?: string }>;
            };
        };
        Relationships?: Record<string, {
            Policy?: string;
            Locked?: boolean;
            ExcludeRows?: Array<{ Field?: string }>;
        }>;
        Descendants?: Record<string, {
            Policy?: string;
            Fields?: { PromptFor?: string[] };
        }>;
        Naming?: { Strategy?: string; Template?: string };
        Hooks?: {
            ServerGeneratedChildren?: string[];
        };
        Presets?: Array<{
            Key: string;
            Label: string;
            Options?: Record<string, unknown>;
            Relationships?: Record<string, { Policy?: string }>;
            TemplateSourceField?: string;
        }>;
        Derivation?: {
            Field?: string;
        };
    } | null;
}

type CloneConfig = NonNullable<CloneConfigEntityMeta['CloneConfiguration']>;
type FieldsConfig = NonNullable<CloneConfig['Fields']>;
type JsonRemapEntry = NonNullable<FieldsConfig['JsonRemap']>[number];
type PresetConfig = NonNullable<CloneConfig['Presets']>[number];

interface ValidationContext {
    entity: CloneConfigEntityMeta;
    config: CloneConfig;
    entityFields: Map<string, FieldMappingFieldMeta>;
    allEntities?: CloneConfigEntityMeta[];
    errors: CloneConfigValidationError[];
}

const VALID_POLICIES = new Set(['Deep', 'Reference', 'Skip']);

function pushDiagnostic(
    ctx: ValidationContext,
    propertyPath: string,
    message: string,
    severity: CloneConfigValidationError['Severity'] = 'Error'
): void {
    ctx.errors.push({
        EntityName: ctx.entity.Name,
        PropertyPath: propertyPath,
        Message: message,
        Severity: severity,
    });
}

function collectLowercaseSet(lists: Array<string[] | undefined>): Set<string> {
    const result = new Set<string>();
    for (const list of lists) {
        for (const item of list ?? []) {
            if (item) result.add(item.toLowerCase());
        }
    }
    return result;
}

function validateCaps(ctx: ValidationContext): void {
    for (const cap of ['MaxDepth', 'MaxRecords'] as const) {
        const value = ctx.config[cap];
        if (value !== undefined && (!Number.isInteger(value) || value <= 0)) {
            pushDiagnostic(ctx, cap, `${cap} must be a positive integer, received: ${String(value)}`);
        }
    }
}

function validatePolicyEntries(
    ctx: ValidationContext,
    entries: Record<string, { Policy?: string }> | undefined,
    prefix: string
): void {
    for (const [key, entry] of Object.entries(entries ?? {})) {
        const policy = entry?.Policy;
        if (policy !== undefined && !VALID_POLICIES.has(String(policy))) {
            pushDiagnostic(ctx, `${prefix}[${key}].Policy`, `Policy must be Deep, Reference or Skip, received: ${String(policy)}`);
        }
    }
}

function validateTemplateSourceField(ctx: ValidationContext, preset: PresetConfig): void {
    if (preset?.TemplateSourceField === undefined) return;
    const fieldName = String(preset.TemplateSourceField);
    const flag = ctx.entityFields.get(fieldName.toLowerCase());
    const path = `Presets[${preset.Key}].TemplateSourceField`;
    if (!flag) {
        pushDiagnostic(ctx, path, `TemplateSourceField '${fieldName}' does not exist on entity '${ctx.entity.Name}'.`);
        return;
    }
    const typeLower = flag.Type?.toLowerCase();
    if (typeLower !== undefined && typeLower !== 'bit' && typeLower !== 'boolean') {
        pushDiagnostic(ctx, path, `TemplateSourceField '${fieldName}' must be a yes/no (bit) field; it is '${flag.Type}'.`);
    }
}

function validatePoliciesAndPresets(ctx: ValidationContext): void {
    validatePolicyEntries(ctx, ctx.config.Relationships, 'Relationships');
    validatePolicyEntries(ctx, ctx.config.Descendants, 'Descendants');
    for (const preset of ctx.config.Presets ?? []) {
        if (!preset) continue;
        validatePolicyEntries(ctx, preset.Relationships, `Presets[${preset.Key}].Relationships`);
        validateTemplateSourceField(ctx, preset);
    }
}

function checkFieldList(
    ctx: ValidationContext,
    fieldNames: string[] | undefined,
    section: string,
    requireWritable = false
): void {
    for (const fieldName of fieldNames ?? []) {
        const path = `Fields.${section}[${fieldName}]`;
        const field = ctx.entityFields.get(fieldName.toLowerCase());
        if (!field) {
            pushDiagnostic(ctx, path, `Field '${fieldName}' does not exist on entity '${ctx.entity.Name}'.`);
        } else if (requireWritable && field.IsSPParameter && field.IsSPParameter(false) === false) {
            pushDiagnostic(ctx, path, `Field '${fieldName}' is computed or not writable on insert, cannot be used in ${path}.`);
        }
    }
}

function validateJsonRemapRules(
    ctx: ValidationContext,
    fieldName: string,
    rules: JsonRemapEntry['Rules']
): void {
    for (const rule of rules ?? []) {
        if (!rule?.Path || !rule?.Mode) {
            pushDiagnostic(ctx, `Fields.JsonRemap[${fieldName}].Rules`, `Each JsonRemap rule for '${fieldName}' needs a Path and a Mode.`);
        }
    }
}

function validateJsonRemapEntry(ctx: ValidationContext, remap: JsonRemapEntry): void {
    if (!remap?.Field) {
        pushDiagnostic(ctx, 'Fields.JsonRemap', 'Each JsonRemap entry needs a Field naming the JSON column.');
        return;
    }
    const path = `Fields.JsonRemap[${remap.Field}]`;
    const field = ctx.entityFields.get(remap.Field.toLowerCase());
    if (!field) {
        pushDiagnostic(ctx, path, `Field '${remap.Field}' does not exist on entity '${ctx.entity.Name}'.`);
    }
    if (!remap.Preset && !remap.Rules?.length) {
        pushDiagnostic(ctx, path, `JsonRemap for '${remap.Field}' has neither Rules nor a Preset, so it would rewrite nothing.`);
    }
    validateJsonRemapRules(ctx, remap.Field, remap.Rules);
    const typeLower = field?.Type?.toLowerCase();
    if (typeLower && !['varchar', 'text', 'json'].some((t) => typeLower.includes(t))) {
        pushDiagnostic(ctx, path, `Field '${remap.Field}' is of type '${field?.Type}', but JsonRemap requires a string or JSON column.`);
    }
}

function isAutoClassifiedField(field: FieldMappingFieldMeta): boolean {
    return Boolean(
        field.IsPrimaryKey ||
            field.IsCreatedAtField ||
            field.IsUpdatedAtField ||
            field.IsSoftDeleteField ||
            (field.IsSPParameter && field.IsSPParameter(false) === false)
    );
}

function validateStrictDrift(ctx: ValidationContext, fieldsConfig: FieldsConfig): void {
    const classified = collectLowercaseSet([
        fieldsConfig.Copy,
        fieldsConfig.Exclude,
        Object.keys(fieldsConfig.Reset ?? {}),
        fieldsConfig.Ownership,
        fieldsConfig.ServerAllocated,
        fieldsConfig.PromptFor,
        fieldsConfig.JsonRemap?.map((r) => r?.Field ?? ''),
        fieldsConfig.Rules?.Rules?.map((r) => r.TargetField || r.Field || ''),
    ]);
    const unclassified = ctx.entity.Fields
        .filter((f) => !isAutoClassifiedField(f) && !classified.has(f.Name.toLowerCase()))
        .map((f) => f.Name);
    if (unclassified.length > 0) {
        pushDiagnostic(
            ctx,
            'Fields.Strict',
            `Strict mode enabled: unclassified fields detected on entity '${ctx.entity.Name}': [${unclassified.join(', ')}]. Every field must be classified in Copy, Exclude, Reset, Ownership, ServerAllocated, PromptFor, or JsonRemap.`
        );
    }
}

function validateFieldsSection(ctx: ValidationContext): void {
    const fieldsConfig = ctx.config.Fields;
    if (!fieldsConfig) return;

    const lists: Array<[string[] | undefined, string, boolean?]> = [
        [fieldsConfig.Exclude, 'Exclude'],
        [Object.keys(fieldsConfig.Reset ?? {}), 'Reset'],
        [fieldsConfig.Ownership, 'Ownership'],
        [fieldsConfig.ServerAllocated, 'ServerAllocated', true],
        [fieldsConfig.PromptFor, 'PromptFor', true],
        [fieldsConfig.ClearTogether?.flat(), 'ClearTogether'],
    ];
    for (const [fieldNames, section, requireWritable] of lists) {
        checkFieldList(ctx, fieldNames, section, requireWritable);
    }
    for (const remap of fieldsConfig.JsonRemap ?? []) {
        validateJsonRemapEntry(ctx, remap);
    }
    if (fieldsConfig.Strict) {
        validateStrictDrift(ctx, fieldsConfig);
    }
}

function buildRelationshipKeys(entity: CloneConfigEntityMeta): Set<string> {
    const relStrings = (entity.Relationships ?? []).flatMap((r) => [
        r.ID,
        r.Name,
        r.RelatedEntity,
        r.RelatedEntity && r.RelatedEntityJoinField ? `${r.RelatedEntity}.${r.RelatedEntityJoinField}` : undefined,
    ]);
    const fieldEntities = entity.Fields.map((f) => f.RelatedEntity ?? undefined);
    return collectLowercaseSet([
        relStrings.filter((s): s is string => Boolean(s)),
        fieldEntities.filter((s): s is string => Boolean(s)),
    ]);
}

function pushRelationshipKeyDiagnostic(
    ctx: ValidationContext,
    relKey: string,
    knownEntities: Set<string> | null
): void {
    const entityPart = relKey.includes('.') && knownEntities && !knownEntities.has(relKey.toLowerCase())
        ? relKey.slice(0, relKey.lastIndexOf('.'))
        : relKey;
    const exists = Boolean(knownEntities?.has(entityPart.toLowerCase()));
    const qualified = entityPart !== relKey;
    if (!exists) {
        pushDiagnostic(ctx, `Relationships[${relKey}]`, `Relationship key '${relKey}' does not match any known relationship or related entity on '${ctx.entity.Name}'.`);
        return;
    }
    if (qualified) {
        pushDiagnostic(ctx, `Relationships[${relKey}]`, `'${relKey}' is not a direct relationship of '${ctx.entity.Name}'; it applies only where the clone reaches it through a descendant.`, 'Warning');
        return;
    }
    pushDiagnostic(
        ctx,
        `Relationships[${relKey}]`,
        `'${relKey}' is not a relationship of '${ctx.entity.Name}', and a bare entity name applies only to the root's own relationships. Name the join column ('${relKey}.<JoinField>') for rows reached through a descendant.`
    );
}

function validateRelationshipsSection(ctx: ValidationContext): void {
    if (!ctx.config.Relationships) return;
    const relMap = buildRelationshipKeys(ctx.entity);
    const knownEntities = ctx.allEntities ? new Set(ctx.allEntities.map((e) => e.Name.toLowerCase())) : null;

    for (const relKey of Object.keys(ctx.config.Relationships)) {
        if (!relMap.has(relKey.toLowerCase())) {
            pushRelationshipKeyDiagnostic(ctx, relKey, knownEntities);
        }
    }
}

function validateServerGeneratedChildren(ctx: ValidationContext): void {
    const children = ctx.config.Hooks?.ServerGeneratedChildren;
    if (!children || !ctx.allEntities) return;
    const allEntityNames = new Set(ctx.allEntities.map((e) => e.Name.toLowerCase()));
    for (const childEntity of children) {
        if (!allEntityNames.has(childEntity.toLowerCase())) {
            pushDiagnostic(
                ctx,
                `Hooks.ServerGeneratedChildren[${childEntity}]`,
                `ServerGeneratedChild entity '${childEntity}' is not recognized in entity metadata.`
            );
        }
    }
}

function validateDerivation(ctx: ValidationContext): void {
    const fieldName = ctx.config.Derivation?.Field;
    if (!fieldName) return;
    const derField = ctx.entityFields.get(fieldName.toLowerCase());
    if (!derField) {
        pushDiagnostic(ctx, 'Derivation.Field', `Derivation field '${fieldName}' does not exist on entity '${ctx.entity.Name}'.`);
    } else if (derField.RelatedEntity?.toLowerCase() !== ctx.entity.Name.toLowerCase()) {
        pushDiagnostic(
            ctx,
            'Derivation.Field',
            `Derivation field '${fieldName}' must be a self-FK pointing to '${ctx.entity.Name}', points to '${derField.RelatedEntity}'.`
        );
    }
}

function validatePromptNaming(ctx: ValidationContext): void {
    if (ctx.config.Naming?.Strategy !== 'prompt') return;
    const fields = ctx.config.Fields;
    const covered = collectLowercaseSet([
        fields?.PromptFor,
        fields?.Rules?.Rules?.map((r) => r.TargetField || r.Field || ''),
        Object.keys(fields?.Reset ?? {}),
        fields?.Exclude,
        fields?.ServerAllocated,
    ]);
    for (const field of ctx.entity.Fields) {
        if (!field.IsPrimaryKey && IsRenameField(field) && !covered.has(field.Name.toLowerCase())) {
            pushDiagnostic(
                ctx,
                'Naming.Strategy',
                `Naming.Strategy 'prompt' needs '${field.Name}' in Fields.PromptFor or set by a rule: otherwise the copy keeps the source's value.`
            );
        }
    }
}

function validateDescendantPromptFor(ctx: ValidationContext): void {
    for (const [name, desc] of Object.entries(ctx.config.Descendants ?? {})) {
        if (desc?.Fields?.PromptFor?.length) {
            pushDiagnostic(
                ctx,
                `Descendants[${name}].Fields.PromptFor`,
                `PromptFor under Descendants is not prompted: only the root's PromptFor fields are asked for.`,
                'Warning'
            );
        }
    }
}

function readProp(value: unknown, key: string): unknown {
    return value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
}

function scanRelationshipUnhonoredKeys(bag: unknown, prefix: string, found: string[]): void {
    for (const [name, policy] of Object.entries((bag as Record<string, unknown> | undefined) ?? {})) {
        for (const key of ['PreserveSequence', 'IncludeWhen']) {
            if (readProp(policy, key) !== undefined) found.push(`${prefix}[${name}].${key}`);
        }
    }
}

function collectUnhonoredKeys(ctx: ValidationContext): void {
    const raw = ctx.config as Record<string, unknown>;
    const found: string[] = [];
    if (raw.CreationPath !== undefined) found.push('CreationPath');
    if (raw.Embeddings === 'regenerate') found.push('Embeddings');
    const nestedChecks: Array<[unknown, string, string]> = [
        [raw.Naming, 'Fields', 'Naming.Fields'],
        [raw.Hooks, 'PreSaveOverrides', 'Hooks.PreSaveOverrides'],
        [raw.Hooks, 'RestoreAfterSave', 'Hooks.RestoreAfterSave'],
        [raw.Hooks, 'PostCloneAction', 'Hooks.PostCloneAction'],
        [raw.Fields, 'ClearTogether', 'Fields.ClearTogether'],
    ];
    for (const [obj, key, path] of nestedChecks) {
        if (readProp(obj, key) !== undefined) found.push(path);
    }
    scanRelationshipUnhonoredKeys(raw.Relationships, 'Relationships', found);
    for (const [i, preset] of (Array.isArray(raw.Presets) ? raw.Presets : []).entries()) {
        scanRelationshipUnhonoredKeys(readProp(preset, 'Relationships'), `Presets[${String(readProp(preset, 'Key') ?? i)}].Relationships`, found);
    }
    for (const path of found) {
        pushDiagnostic(ctx, path, `'${path}' is not honored in this release of record cloning; it has no effect.`, 'Warning');
    }
}

/**
 * Pure validator for entity clone configuration metadata.
 */
export class CloneConfigValidator {
    /**
     * Validates an entity's clone configuration bag against its metadata.
     */
    public static Validate(
        entity: CloneConfigEntityMeta,
        allEntities?: CloneConfigEntityMeta[]
    ): CloneConfigValidationError[] {
        const config = entity.CloneConfiguration;
        if (!config || config.Enabled === false) {
            return [];
        }

        const ctx: ValidationContext = {
            entity,
            config,
            entityFields: new Map(entity.Fields.map((f) => [f.Name.toLowerCase(), f])),
            allEntities,
            errors: [],
        };

        validateCaps(ctx);
        validatePoliciesAndPresets(ctx);
        validateFieldsSection(ctx);
        validateRelationshipsSection(ctx);
        validateServerGeneratedChildren(ctx);
        validateDerivation(ctx);
        collectUnhonoredKeys(ctx);
        validatePromptNaming(ctx);
        validateDescendantPromptFor(ctx);
        return ctx.errors;
    }
}
