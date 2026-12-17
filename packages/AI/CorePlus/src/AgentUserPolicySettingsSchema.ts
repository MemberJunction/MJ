/**
 * @fileoverview Strongly-typed schema, parser, inheritance resolver, merger, and validator
 * for base-agent-declared `UserPolicySettingsSchema` (inside `AIAgent.Configuration` JSON)
 * and user-scoped values persisted in `AIAgentUserPolicy.Settings.UserPolicySettings`.
 *
 * Pure L0 runtime module (zero Angular or server-only imports) shared across MJAPI,
 * `@memberjunction/ai-agents`, `@memberjunction/core-entities-server`, and MJExplorer.
 *
 * @module @memberjunction/ai-core-plus
 */

import type { MJAIAgentUserPolicyEntity } from '@memberjunction/core-entities';
import { IsPlainObject } from '@memberjunction/global';
import type { IAgentConfiguration } from './JSONType-interfaces/IAgentConfiguration';
import type { IAgentUserPolicySettings } from './JSONType-interfaces/IAgentUserPolicySettings';

export type { IAgentUserPolicySettings } from './JSONType-interfaces/IAgentUserPolicySettings';

/** Allowed value types for an agent-declared user policy setting. */
export type AgentUserPolicySettingType = 'boolean' | 'enum' | 'number' | 'string';

/** Primitive value stored for one agent-specific user policy setting. */
export type AgentUserPolicySettingValue = boolean | number | string | null;

/** Choice entry for an `'enum'` setting definition. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface AgentUserPolicySettingOption {
    value: string;
    label: string;
    description?: string;
}

/** Single agent-declared user policy setting definition. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface AgentUserPolicySettingDefinition {
    key: string;
    label: string;
    description?: string;
    type: AgentUserPolicySettingType;
    defaultValue?: AgentUserPolicySettingValue;
    options?: AgentUserPolicySettingOption[];
    group?: string;
    order?: number;
    min?: number;
    max?: number;
    step?: number;
    placeholder?: string;
    maxLength?: number;
    required?: boolean;
}

/** Standard `MJ: AI Agent User Policies` fields that a base agent may hide in Governance UI. */
export type AgentUserPolicyStandardFieldKey =
    | 'DefaultDataAccessMode'
    | 'EmailChannelMode'
    | 'CalendarChannelMode'
    | 'PhoneChannelMode'
    | 'MessagingChannelMode'
    | 'AllowInterAgentCoordination'
    | 'RequireApprovalForExternalComms'
    | 'RequireApprovalForFinancials'
    | 'RequireApprovalForDestructiveActions'
    | 'AutoApproveAmountThreshold'
    | 'InstructionsOverride';

/**
 * Per-base-agent default values for standard `MJ: AI Agent User Policies` columns,
 * applied when `ApplyDefaultAgentUserPolicyValues` initializes a new user policy.
 */
export interface AgentUserPolicyStandardDefaults {
    Status?: MJAIAgentUserPolicyEntity['Status'];
    OnboardingStatus?: MJAIAgentUserPolicyEntity['OnboardingStatus'];
    CoordinationMode?: MJAIAgentUserPolicyEntity['CoordinationMode'];
    DefaultDataAccessMode?: MJAIAgentUserPolicyEntity['DefaultDataAccessMode'];
    EmailChannelMode?: MJAIAgentUserPolicyEntity['EmailChannelMode'];
    CalendarChannelMode?: MJAIAgentUserPolicyEntity['CalendarChannelMode'];
    PhoneChannelMode?: MJAIAgentUserPolicyEntity['PhoneChannelMode'];
    MessagingChannelMode?: MJAIAgentUserPolicyEntity['MessagingChannelMode'];
    AllowInterAgentCoordination?: MJAIAgentUserPolicyEntity['AllowInterAgentCoordination'];
    RequireApprovalForExternalComms?: MJAIAgentUserPolicyEntity['RequireApprovalForExternalComms'];
    RequireApprovalForFinancials?: MJAIAgentUserPolicyEntity['RequireApprovalForFinancials'];
    RequireApprovalForDestructiveActions?: MJAIAgentUserPolicyEntity['RequireApprovalForDestructiveActions'];
    AutoApproveAmountThreshold?: MJAIAgentUserPolicyEntity['AutoApproveAmountThreshold'];
}

/**
 * Base-agent-declared schema stored at `AIAgent.Configuration.UserPolicySettingsSchema`.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface AgentUserPolicySettingsSchema {
    version?: number;
    settings: AgentUserPolicySettingDefinition[];
    standardDefaults?: AgentUserPolicyStandardDefaults;
    hiddenStandardFields?: AgentUserPolicyStandardFieldKey[];
}

/** Structured validation error returned when validating user policy setting updates. */
export interface AgentUserPolicySettingsValidationError {
    Key: string;
    Message: string;
}

/** Result of validating an incoming `UserPolicySettings` value map against a schema. */
export interface AgentUserPolicySettingsValidationResult {
    Valid: boolean;
    Errors: AgentUserPolicySettingsValidationError[];
    NormalizedValues: Record<string, AgentUserPolicySettingValue>;
}

/** Options controlling {@link ResolveEffectiveAgentUserPolicySettings}. */
export interface ResolveEffectiveAgentUserPolicySettingsOptions {
    /**
     * When `true` (default), strips keys not declared in `schema.settings` and falls back to
     * each setting's `defaultValue` when a persisted value fails type/range/enum validation.
     */
    Strict?: boolean;
}

/** Visual group of setting definitions sorted by `order` then original declaration order. */
export interface AgentUserPolicySettingsGroup {
    GroupName: string;
    Settings: AgentUserPolicySettingDefinition[];
}

/** Minimal agent projection accepted by {@link ResolveAgentUserPolicySettingsSchemaFromChain}. */
export interface AgentConfigurationCarrier {
    Configuration?: string | null;
    ConfigurationObject?: IAgentConfiguration | null;
}

/** Default group label assigned to settings that omit `group`. */
export const DEFAULT_USER_POLICY_SETTINGS_GROUP = 'General';

/** Maximum character length permitted for a setting `key` identifier (contract spec). */
export const MAX_USER_POLICY_SETTING_KEY_LENGTH = 64; // Schema contract ceiling for setting key identifiers

/** Safe setting key identifier regex (`[a-zA-Z][a-zA-Z0-9_.-]*`, bounded to 64 chars). */
export const USER_POLICY_SETTING_KEY_REGEX = /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/;

const FORBIDDEN_SETTING_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

const VALID_SETTING_TYPES: ReadonlySet<AgentUserPolicySettingType> = new Set([
    'boolean',
    'enum',
    'number',
    'string',
]);

const VALID_HIDDEN_STANDARD_FIELDS: ReadonlySet<AgentUserPolicyStandardFieldKey> = new Set([
    'DefaultDataAccessMode',
    'EmailChannelMode',
    'CalendarChannelMode',
    'PhoneChannelMode',
    'MessagingChannelMode',
    'AllowInterAgentCoordination',
    'RequireApprovalForExternalComms',
    'RequireApprovalForFinancials',
    'RequireApprovalForDestructiveActions',
    'AutoApproveAmountThreshold',
    'InstructionsOverride',
]);

const VALID_STATUS_VALUES: ReadonlySet<string> = new Set(['Active', 'Disabled', 'Paused']);
const VALID_ONBOARDING_VALUES: ReadonlySet<string> = new Set(['Completed', 'InProgress', 'NotStarted']);
const VALID_COORDINATION_VALUES: ReadonlySet<string> = new Set(['Autonomous', 'Coordinator', 'Observer']);
const VALID_DATA_ACCESS_VALUES: ReadonlySet<string> = new Set(['AllowListOnly', 'ReadOnly', 'UserCeiling']);
const VALID_EMAIL_MODES: ReadonlySet<string> = new Set(['Disabled', 'DraftOnly', 'ReadOnly', 'SendAsAgent', 'SendAsUser']);
const VALID_CALENDAR_MODES: ReadonlySet<string> = new Set(['Disabled', 'ReadOnly', 'ProposeWithApproval', 'Autonomous']);
const VALID_PHONE_MODES: ReadonlySet<string> = new Set(['Disabled', 'InboundOnly', 'OutboundWithApproval', 'OutboundAutonomous']);
const VALID_MESSAGING_MODES: ReadonlySet<string> = new Set(['Disabled', 'Enabled']);

/** Returns an empty {@link AgentUserPolicySettingsSchema}. */
export function CreateEmptyAgentUserPolicySettingsSchema(): AgentUserPolicySettingsSchema {
    return { settings: [] };
}

/** Validates that a setting key is a safe identifier (`[a-zA-Z][a-zA-Z0-9_.-]*`, max 64 chars) and not a prototype key. */
export function IsValidAgentUserPolicySettingKey(key: unknown): key is string {
    if (typeof key !== 'string') {
        return false;
    }
    if (key.length === 0 || key.length > MAX_USER_POLICY_SETTING_KEY_LENGTH) {
        return false;
    }
    if (FORBIDDEN_SETTING_KEYS.has(key)) {
        return false;
    }
    return USER_POLICY_SETTING_KEY_REGEX.test(key);
}

/**
 * Safely parses `UserPolicySettingsSchema` from an agent's `Configuration` JSON string,
 * an `IAgentConfiguration` object, or a direct schema object.
 * Fails safely to an empty schema (`{ settings: [] }`) on null, invalid JSON, or malformed structure.
 */
export function ParseAgentUserPolicySettingsSchema(
    agentConfigOrSchema: string | IAgentConfiguration | AgentUserPolicySettingsSchema | null | undefined
): AgentUserPolicySettingsSchema {
    const rawSchema = extractRawSchemaObject(agentConfigOrSchema);
    if (!rawSchema) {
        return CreateEmptyAgentUserPolicySettingsSchema();
    }
    const settings = parseSettingDefinitions(rawSchema.settings);
    const standardDefaults = parseStandardDefaults(rawSchema.standardDefaults);
    const hiddenStandardFields = parseHiddenStandardFields(rawSchema.hiddenStandardFields);
    const version =
        typeof rawSchema.version === 'number' && Number.isFinite(rawSchema.version) && rawSchema.version >= 0
            ? rawSchema.version
            : undefined;

    const result: AgentUserPolicySettingsSchema = { settings };
    if (version !== undefined) {
        result.version = version;
    }
    if (standardDefaults && Object.keys(standardDefaults).length > 0) {
        result.standardDefaults = standardDefaults;
    }
    if (hiddenStandardFields !== undefined) {
        result.hiddenStandardFields = hiddenStandardFields;
    }
    return result;
}

/**
 * Returns `true` when `schema` declares at least one custom setting, `standardDefaults` entry,
 * or `hiddenStandardFields` entry.
 */
export function HasAgentUserPolicySettingsSchemaContent(
    schema: AgentUserPolicySettingsSchema | null | undefined
): boolean {
    if (!schema) {
        return false;
    }
    if (schema.settings.length > 0) {
        return true;
    }
    if (schema.standardDefaults && Object.keys(schema.standardDefaults).length > 0) {
        return true;
    }
    return Array.isArray(schema.hiddenStandardFields) && schema.hiddenStandardFields.length > 0;
}

/**
 * Merges two {@link AgentUserPolicySettingsSchema} objects (`base` -> `override`) without mutating either:
 * - `settings`: overrides matching `key` in place, appends new keys in order.
 * - `standardDefaults`: shallow-merges per field (`override` wins).
 * - `hiddenStandardFields`: `override.hiddenStandardFields` replaces when explicitly provided (including `[]`),
 *   otherwise inherits `base.hiddenStandardFields`.
 */
export function MergeAgentUserPolicySettingsSchemas(
    base: AgentUserPolicySettingsSchema,
    override: AgentUserPolicySettingsSchema
): AgentUserPolicySettingsSchema {
    const mergedSettings = base.settings.map((s) => cloneSettingDefinition(s));
    const indexByKey = new Map<string, number>();
    for (let i = 0; i < mergedSettings.length; i++) {
        indexByKey.set(mergedSettings[i].key, i);
    }
    for (const def of override.settings) {
        const cloned = cloneSettingDefinition(def);
        const existingIdx = indexByKey.get(cloned.key);
        if (existingIdx !== undefined) {
            mergedSettings[existingIdx] = cloned;
        } else {
            indexByKey.set(cloned.key, mergedSettings.length);
            mergedSettings.push(cloned);
        }
    }

    const mergedDefaults: AgentUserPolicyStandardDefaults = {
        ...(base.standardDefaults ?? {}),
        ...(override.standardDefaults ?? {}),
    };
    const mergedHidden =
        override.hiddenStandardFields !== undefined
            ? [...override.hiddenStandardFields]
            : base.hiddenStandardFields !== undefined
                ? [...base.hiddenStandardFields]
                : undefined;

    const result: AgentUserPolicySettingsSchema = { settings: mergedSettings };
    const version = override.version ?? base.version;
    if (version !== undefined) {
        result.version = version;
    }
    if (Object.keys(mergedDefaults).length > 0) {
        result.standardDefaults = mergedDefaults;
    }
    if (mergedHidden !== undefined) {
        result.hiddenStandardFields = mergedHidden;
    }
    return result;
}

/**
 * Resolves the effective {@link AgentUserPolicySettingsSchema} across an ordered
 * `[rootAgent, ..., leafAgent]` chain. Explicit `UserPolicySettingsSchema: null` on a node
 * clears inherited schema from ancestors above it; absent/undefined inherits cleanly.
 * Returns `null` when no node in the chain declares a schema.
 */
export function ResolveAgentUserPolicySettingsSchemaFromChain(
    agentChain: readonly AgentConfigurationCarrier[]
): AgentUserPolicySettingsSchema | null {
    let accumulated: AgentUserPolicySettingsSchema | null = null;
    for (const node of agentChain) {
        const rawConfig = extractAgentConfigRecord(node);
        if (!rawConfig || !Object.prototype.hasOwnProperty.call(rawConfig, 'UserPolicySettingsSchema')) {
            continue;
        }
        const rawSchema = rawConfig.UserPolicySettingsSchema;
        if (rawSchema === null) {
            accumulated = null;
            continue;
        }
        if (rawSchema === undefined) {
            continue;
        }
        const parsed = ParseAgentUserPolicySettingsSchema(rawSchema as AgentUserPolicySettingsSchema);
        accumulated = accumulated ? MergeAgentUserPolicySettingsSchemas(accumulated, parsed) : parsed;
    }
    return accumulated && HasAgentUserPolicySettingsSchemaContent(accumulated) ? accumulated : null;
}

/**
 * Validates raw `UserPolicySettingsSchema` structure inside `AIAgent.Configuration` JSON.
 * Returns an array of human-readable error strings (empty when absent, null, or valid).
 */
export function ValidateAgentUserPolicySettingsSchema(
    rawSchema: unknown,
    fieldPath: string = 'Configuration.UserPolicySettingsSchema'
): string[] {
    if (rawSchema === undefined || rawSchema === null) {
        return [];
    }
    if (!IsPlainObject(rawSchema)) {
        return [`${fieldPath} must be a JSON object or null.`];
    }
    const obj = rawSchema as Record<string, unknown>;
    const errors: string[] = [];

    if (obj.version !== undefined && (typeof obj.version !== 'number' || !Number.isInteger(obj.version) || obj.version < 0)) {
        errors.push(`${fieldPath}.version must be a non-negative integer.`);
    }
    if (!Array.isArray(obj.settings)) {
        errors.push(`${fieldPath}.settings must be an array.`);
    } else {
        validateSettingDefinitionsArray(obj.settings, `${fieldPath}.settings`, errors);
    }
    if (obj.standardDefaults !== undefined) {
        validateStandardDefaultsObject(obj.standardDefaults, `${fieldPath}.standardDefaults`, errors);
    }
    if (obj.hiddenStandardFields !== undefined) {
        validateHiddenStandardFieldsArray(obj.hiddenStandardFields, `${fieldPath}.hiddenStandardFields`, errors);
    }
    return errors;
}

/**
 * Safely parses an `AIAgentUserPolicy.Settings` JSON string or typed object into
 * {@link IAgentUserPolicySettings}, returning `{}` on null/invalid JSON.
 */
export function ParseAgentUserPolicySettingsBag(
    rawSettings: string | IAgentUserPolicySettings | null | undefined
): IAgentUserPolicySettings {
    if (!rawSettings) {
        return {};
    }
    let parsed: unknown = rawSettings;
    if (typeof rawSettings === 'string') {
        const trimmed = rawSettings.trim();
        if (trimmed.length === 0) {
            return {};
        }
        try {
            parsed = JSON.parse(trimmed);
        } catch {
            return {};
        }
    }
    if (!IsPlainObject(parsed)) {
        return {};
    }
    const bag = parsed as Record<string, unknown>;
    const out: IAgentUserPolicySettings = {};
    if (IsPlainObject(bag.UserPolicySettings)) {
        const values: Record<string, AgentUserPolicySettingValue> = {};
        const src = bag.UserPolicySettings as Record<string, unknown>;
        for (const key of Object.keys(src)) {
            if (!IsValidAgentUserPolicySettingKey(key)) {
                continue;
            }
            const val = src[key];
            if (isPrimitiveSettingValue(val)) {
                values[key] = val;
            }
        }
        out.UserPolicySettings = values;
    }
    return out;
}

/** Result of raw `AIAgentUserPolicy.Settings` JSON hygiene validation (independent of schema). */
export interface AgentUserPolicySettingsRawValidationResult {
    Valid: boolean;
    Errors: AgentUserPolicySettingsValidationError[];
    Bag: Record<string, unknown> | null;
}

/**
 * Validates raw `AIAgentUserPolicy.Settings` JSON hygiene even when no `UserPolicySettingsSchema`
 * is declared on the agent:
 * - Rejects malformed JSON or non-plain-object roots.
 * - Rejects prototype-pollution keys (`__proto__`, `constructor`, `prototype`) at root or nested inside `UserPolicySettings`.
 * - Ensures `UserPolicySettings`, when non-null, is a plain object whose keys satisfy
 *   {@link IsValidAgentUserPolicySettingKey} and whose values are primitives (`null | boolean | string | finite number`).
 */
export function ValidateAgentUserPolicySettingsRawJson(
    rawSettings: string | null | undefined
): AgentUserPolicySettingsRawValidationResult {
    if (rawSettings === null || rawSettings === undefined || rawSettings.trim().length === 0) {
        return { Valid: true, Errors: [], Bag: null };
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawSettings);
    } catch (err) {
        return {
            Valid: false,
            Errors: [
                {
                    Key: '',
                    Message: `Settings must be valid JSON: ${err instanceof Error ? err.message : String(err)}`,
                },
            ],
            Bag: null,
        };
    }
    if (!IsPlainObject(parsed)) {
        return {
            Valid: false,
            Errors: [{ Key: '', Message: 'Settings must be a JSON object.' }],
            Bag: null,
        };
    }
    const bag = parsed as Record<string, unknown>;
    const errors: AgentUserPolicySettingsValidationError[] = [];
    for (const rootKey of Object.getOwnPropertyNames(bag)) {
        if (FORBIDDEN_SETTING_KEYS.has(rootKey)) {
            errors.push({ Key: rootKey, Message: `Top-level Settings key '${rootKey}' is forbidden.` });
        }
    }
    if (bag.UserPolicySettings !== undefined && bag.UserPolicySettings !== null) {
        if (!IsPlainObject(bag.UserPolicySettings)) {
            errors.push({ Key: 'UserPolicySettings', Message: 'Settings.UserPolicySettings must be a JSON object.' });
        } else {
            const ups = bag.UserPolicySettings as Record<string, unknown>;
            for (const key of Object.getOwnPropertyNames(ups)) {
                if (FORBIDDEN_SETTING_KEYS.has(key)) {
                    errors.push({ Key: key, Message: `Setting key '${key}' is forbidden.` });
                    continue;
                }
                if (!IsValidAgentUserPolicySettingKey(key)) {
                    errors.push({
                        Key: key,
                        Message: `Setting key '${key}' must match [a-zA-Z][a-zA-Z0-9_.-]* and be at most 64 characters.`,
                    });
                    continue;
                }
                if (!isPrimitiveSettingValue(ups[key])) {
                    errors.push({
                        Key: key,
                        Message: `Setting '${key}' must be a boolean, finite number, string, or null.`,
                    });
                }
            }
        }
    }
    return {
        Valid: errors.length === 0,
        Errors: errors,
        Bag: errors.length === 0 ? bag : null,
    };
}

/**
 * Returns whether a raw `AIAgent.Configuration` JSON string explicitly declares the
 * `UserPolicySettingsSchema` own property (including explicit `null`).
 */
export function JsonHasUserPolicySettingsSchemaKey(raw: string | null | undefined): boolean {
    return ExtractRawUserPolicySettingsSchemaProperty(raw).Present;
}

/**
 * Extracts the raw own property `UserPolicySettingsSchema` from an `AIAgent.Configuration` JSON
 * string so server-side sandbox guards can detect additions, edits, or explicit clears (`null`).
 */
export function ExtractRawUserPolicySettingsSchemaProperty(
    raw: string | null | undefined
): { Present: boolean; Value: unknown } {
    if (!raw || raw.trim().length === 0) {
        return { Present: false, Value: undefined };
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (IsPlainObject(parsed) && Object.prototype.hasOwnProperty.call(parsed, 'UserPolicySettingsSchema')) {
            return { Present: true, Value: (parsed as Record<string, unknown>)['UserPolicySettingsSchema'] };
        }
    } catch {
        return { Present: false, Value: undefined };
    }
    return { Present: false, Value: undefined };
}

/**
 * Merges `schema.settings[*].defaultValue` with persisted `policySettings?.UserPolicySettings`.
 *
 * - Under `Strict: true` (default): only schema-declared keys are returned, and any persisted value
 *   that fails type/range/enum/maxLength validation safely falls back to the setting's `defaultValue`.
 * - Under `Strict: false`: valid schema-declared values are normalized/merged and extra primitive
 *   keys from `policySettings.UserPolicySettings` are preserved without prototype-pollution keys.
 */
export function ResolveEffectiveAgentUserPolicySettings(
    schema: AgentUserPolicySettingsSchema | null | undefined,
    policySettings: string | IAgentUserPolicySettings | null | undefined,
    options?: ResolveEffectiveAgentUserPolicySettingsOptions
): Record<string, AgentUserPolicySettingValue> {
    const strict = options?.Strict !== false;
    const bag = ParseAgentUserPolicySettingsBag(policySettings);
    const stored = bag.UserPolicySettings ?? {};
    const defs = schema?.settings ?? [];
    const resolved: Record<string, AgentUserPolicySettingValue> = {};
    const declaredKeys = new Set<string>();

    for (const def of defs) {
        declaredKeys.add(def.key);
        const defaultVal = resolveFallbackDefault(def);
        if (Object.prototype.hasOwnProperty.call(stored, def.key)) {
            const coerced = validateAndCoerceSingleValue(def, stored[def.key]);
            resolved[def.key] = coerced.Valid ? coerced.Value : defaultVal;
        } else {
            resolved[def.key] = defaultVal;
        }
    }

    if (!strict) {
        for (const key of Object.keys(stored)) {
            if (!declaredKeys.has(key) && IsValidAgentUserPolicySettingKey(key)) {
                resolved[key] = stored[key];
            }
        }
    }
    return resolved;
}

/**
 * Validates an incoming `UserPolicySettings` update map against `schema`.
 * Rejects unknown keys, forbidden keys, missing required values, wrong types, out-of-range
 * numbers, invalid enum options, and strings exceeding `maxLength`.
 */
export function ValidateAgentUserPolicySettingsUpdate(
    schema: AgentUserPolicySettingsSchema | null | undefined,
    incomingValues: Record<string, unknown> | null | undefined
): AgentUserPolicySettingsValidationResult {
    const errors: AgentUserPolicySettingsValidationError[] = [];
    const normalized: Record<string, AgentUserPolicySettingValue> = {};
    if (incomingValues !== null && incomingValues !== undefined && !IsPlainObject(incomingValues)) {
        return {
            Valid: false,
            Errors: [{ Key: '', Message: 'UserPolicySettings must be a plain JSON object.' }],
            NormalizedValues: normalized,
        };
    }

    const srcObj: Record<string, unknown> = incomingValues ?? {};
    const defByKey = new Map<string, AgentUserPolicySettingDefinition>();
    for (const def of schema?.settings ?? []) {
        defByKey.set(def.key, def);
    }

    for (const key of Object.getOwnPropertyNames(srcObj)) {
        if (FORBIDDEN_SETTING_KEYS.has(key)) {
            errors.push({ Key: key, Message: `Setting key '${key}' is forbidden.` });
            continue;
        }
        if (!IsValidAgentUserPolicySettingKey(key)) {
            errors.push({
                Key: key,
                Message: `Setting key '${key}' must match [a-zA-Z][a-zA-Z0-9_.-]* and be at most 64 characters.`,
            });
            continue;
        }
        const def = defByKey.get(key);
        if (!def) {
            errors.push({ Key: key, Message: `Unknown policy setting '${key}' is not declared by this agent's schema.` });
            continue;
        }
        const check = validateAndCoerceSingleValue(def, srcObj[key]);
        if (check.Valid) {
            normalized[key] = check.Value;
        } else if ('ErrorMessage' in check) {
            errors.push({ Key: key, Message: check.ErrorMessage });
        }
    }

    // Reject omitted `required: true` settings unless a non-empty defaultValue covers them.
    for (const def of schema?.settings ?? []) {
        if (!def.required || Object.prototype.hasOwnProperty.call(srcObj, def.key)) {
            continue;
        }
        const hasDefault =
            def.defaultValue !== undefined &&
            def.defaultValue !== null &&
            !(def.type === 'string' && typeof def.defaultValue === 'string' && def.defaultValue.trim().length === 0);
        if (!hasDefault) {
            errors.push({ Key: def.key, Message: `Setting '${def.label}' is required.` });
        }
    }

    return {
        Valid: errors.length === 0,
        Errors: errors,
        NormalizedValues: normalized,
    };
}

/**
 * Groups and sorts `schema.settings` by `def.group` (default `'General'`) and ascending `def.order`
 * so Governance UI and prompt formatters present a clean, deterministic layout.
 */
export function GroupAgentUserPolicySettings(
    schema: AgentUserPolicySettingsSchema | null | undefined
): AgentUserPolicySettingsGroup[] {
    const defs = schema?.settings ?? [];
    if (defs.length === 0) {
        return [];
    }
    const groupOrder: string[] = [];
    const bucketMap = new Map<string, Array<{ Def: AgentUserPolicySettingDefinition; Index: number }>>();

    for (let i = 0; i < defs.length; i++) {
        const def = defs[i];
        const groupName = def.group?.trim() || DEFAULT_USER_POLICY_SETTINGS_GROUP;
        let bucket = bucketMap.get(groupName);
        if (!bucket) {
            bucket = [];
            bucketMap.set(groupName, bucket);
            groupOrder.push(groupName);
        }
        bucket.push({ Def: def, Index: i });
    }

    return groupOrder.map((groupName) => {
        const items = bucketMap.get(groupName) ?? [];
        items.sort((a, b) => {
            const ao = a.Def.order ?? Number.MAX_SAFE_INTEGER;
            const bo = b.Def.order ?? Number.MAX_SAFE_INTEGER;
            return ao !== bo ? ao - bo : a.Index - b.Index;
        });
        return {
            GroupName: groupName,
            Settings: items.map((item) => item.Def),
        };
    });
}

/**
 * Returns `true` when `currentValue` differs from `def`'s declared `defaultValue`.
 */
export function IsAgentUserPolicySettingCustomized(
    def: AgentUserPolicySettingDefinition,
    currentValue: AgentUserPolicySettingValue | undefined
): boolean {
    const fallback = resolveFallbackDefault(def);
    const effective = currentValue === undefined ? fallback : currentValue;
    return effective !== fallback;
}

/**
 * Builds the next `IAgentUserPolicySettings` object preserving any other top-level properties
 * on `existingSettings` while updating `UserPolicySettings`.
 */
export function BuildUpdatedAgentUserPolicySettingsBag(
    existingSettings: string | IAgentUserPolicySettings | null | undefined,
    userPolicySettings: Record<string, AgentUserPolicySettingValue>
): IAgentUserPolicySettings | null {
    const baseObj = parseRawPlainSettingsObject(existingSettings);
    const cleanedValues: Record<string, AgentUserPolicySettingValue> = {};
    for (const key of Object.keys(userPolicySettings)) {
        if (IsValidAgentUserPolicySettingKey(key) && isPrimitiveSettingValue(userPolicySettings[key])) {
            cleanedValues[key] = userPolicySettings[key];
        }
    }
    const nextBag: Record<string, unknown> = { ...baseObj };
    if (Object.keys(cleanedValues).length > 0) {
        nextBag.UserPolicySettings = cleanedValues;
    } else {
        delete nextBag.UserPolicySettings;
    }
    return Object.keys(nextBag).length > 0 ? (nextBag as IAgentUserPolicySettings) : null;
}

/**
 * Builds concise Markdown bullet lines describing effective `UserPolicySettings` for prompt context.
 */
export function FormatAgentUserPolicySettingsForPrompt(
    schema: AgentUserPolicySettingsSchema | null | undefined,
    policySettings: string | IAgentUserPolicySettings | null | undefined
): string[] {
    const defs = schema?.settings ?? [];
    if (defs.length > 0) {
        const effective = ResolveEffectiveAgentUserPolicySettings(schema, policySettings, { Strict: true });
        return defs.map((def) => {
            const val = effective[def.key];
            const safeLabel = sanitizePromptLabel(def.label);
            const displayVal = formatPromptValue(def, val);
            return `  - **${safeLabel}** (\`${def.key}\`): ${displayVal}`;
        });
    }
    const bag = ParseAgentUserPolicySettingsBag(policySettings);
    const entries = Object.entries(bag.UserPolicySettings ?? {});
    return entries.map(([key, val]) => {
        const safeVal = val === null ? 'unset' : sanitizePromptInlineText(String(val));
        return `  - \`${key}\`: \`${safeVal}\``;
    });
}

// ---------------------------------------------------------------------------
// Internal helpers (decomposed for readability and single responsibility)
// ---------------------------------------------------------------------------

function extractRawSchemaObject(
    input: string | IAgentConfiguration | AgentUserPolicySettingsSchema | null | undefined
): Record<string, unknown> | null {
    if (!input) {
        return null;
    }
    let obj: unknown = input;
    if (typeof input === 'string') {
        const trimmed = input.trim();
        if (trimmed.length === 0) {
            return null;
        }
        try {
            obj = JSON.parse(trimmed);
        } catch {
            return null;
        }
    }
    if (!IsPlainObject(obj)) {
        return null;
    }
    const rec = obj as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(rec, 'UserPolicySettingsSchema')) {
        return IsPlainObject(rec.UserPolicySettingsSchema)
            ? (rec.UserPolicySettingsSchema as Record<string, unknown>)
            : null;
    }
    if (Array.isArray(rec.settings) || IsPlainObject(rec.standardDefaults) || Array.isArray(rec.hiddenStandardFields)) {
        return rec;
    }
    return null;
}

function extractAgentConfigRecord(carrier: AgentConfigurationCarrier): Record<string, unknown> | null {
    try {
        const configObj = carrier.ConfigurationObject;
        if (configObj && IsPlainObject(configObj)) {
            return configObj as unknown as Record<string, unknown>;
        }
    } catch {
        // Prototype-stub entities in unit tests may define Configuration as an own property
        // without initializing BaseEntity._fieldsMap for ConfigurationObject.
    }
    try {
        const rawConfig = carrier.Configuration;
        if (typeof rawConfig === 'string' && rawConfig.trim().length > 0) {
            const parsed: unknown = JSON.parse(rawConfig);
            if (IsPlainObject(parsed)) {
                return parsed as Record<string, unknown>;
            }
        }
    } catch {
        return null;
    }
    return null;
}

function parseSettingDefinitions(raw: unknown): AgentUserPolicySettingDefinition[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const seenKeys = new Set<string>();
    const results: AgentUserPolicySettingDefinition[] = [];
    for (const item of raw) {
        const parsed = parseSingleSettingDefinition(item);
        if (!parsed || seenKeys.has(parsed.key)) {
            continue;
        }
        seenKeys.add(parsed.key);
        results.push(parsed);
    }
    return results;
}

function parseSingleSettingDefinition(item: unknown): AgentUserPolicySettingDefinition | null {
    if (!IsPlainObject(item)) {
        return null;
    }
    const rec = item as Record<string, unknown>;
    if (!IsValidAgentUserPolicySettingKey(rec.key)) {
        return null;
    }
    if (typeof rec.label !== 'string' || rec.label.trim().length === 0) {
        return null;
    }
    if (typeof rec.type !== 'string' || !VALID_SETTING_TYPES.has(rec.type as AgentUserPolicySettingType)) {
        return null;
    }
    const type = rec.type as AgentUserPolicySettingType;
    const options = parseSettingOptions(rec.options);
    if (type === 'enum' && (!options || options.length === 0)) {
        return null;
    }

    const def: AgentUserPolicySettingDefinition = {
        key: rec.key,
        label: rec.label.trim(),
        type,
    };
    if (typeof rec.description === 'string' && rec.description.trim().length > 0) {
        def.description = rec.description.trim();
    }
    if (options && options.length > 0) {
        def.options = options;
    }
    if (typeof rec.group === 'string' && rec.group.trim().length > 0) {
        def.group = rec.group.trim();
    }
    if (typeof rec.order === 'number' && Number.isFinite(rec.order)) {
        def.order = rec.order;
    }
    if (typeof rec.min === 'number' && Number.isFinite(rec.min)) {
        def.min = rec.min;
    }
    if (typeof rec.max === 'number' && Number.isFinite(rec.max)) {
        def.max = rec.max;
    }
    if (typeof rec.step === 'number' && Number.isFinite(rec.step) && rec.step > 0) {
        def.step = rec.step;
    }
    if (typeof rec.placeholder === 'string') {
        def.placeholder = rec.placeholder;
    }
    if (typeof rec.maxLength === 'number' && Number.isInteger(rec.maxLength) && rec.maxLength > 0) {
        def.maxLength = rec.maxLength;
    }
    if (typeof rec.required === 'boolean') {
        def.required = rec.required;
    }
    if (rec.defaultValue !== undefined) {
        const checked = validateAndCoerceSingleValue(def, rec.defaultValue);
        if (checked.Valid) {
            def.defaultValue = checked.Value;
        }
    }
    return def;
}

function parseSettingOptions(raw: unknown): AgentUserPolicySettingOption[] | undefined {
    if (!Array.isArray(raw)) {
        return undefined;
    }
    const seen = new Set<string>();
    const options: AgentUserPolicySettingOption[] = [];
    for (const entry of raw) {
        if (!IsPlainObject(entry)) {
            continue;
        }
        const rec = entry as Record<string, unknown>;
        if (typeof rec.value !== 'string' || typeof rec.label !== 'string') {
            continue;
        }
        if (seen.has(rec.value)) {
            continue;
        }
        seen.add(rec.value);
        const opt: AgentUserPolicySettingOption = {
            value: rec.value,
            label: rec.label.trim() || rec.value,
        };
        if (typeof rec.description === 'string' && rec.description.trim().length > 0) {
            opt.description = rec.description.trim();
        }
        options.push(opt);
    }
    return options;
}

function parseStandardDefaults(raw: unknown): AgentUserPolicyStandardDefaults | undefined {
    if (!IsPlainObject(raw)) {
        return undefined;
    }
    const rec = raw as Record<string, unknown>;
    const out: AgentUserPolicyStandardDefaults = {};

    if (typeof rec.Status === 'string' && VALID_STATUS_VALUES.has(rec.Status)) {
        out.Status = rec.Status as MJAIAgentUserPolicyEntity['Status'];
    }
    if (typeof rec.OnboardingStatus === 'string' && VALID_ONBOARDING_VALUES.has(rec.OnboardingStatus)) {
        out.OnboardingStatus = rec.OnboardingStatus as MJAIAgentUserPolicyEntity['OnboardingStatus'];
    }
    if (typeof rec.CoordinationMode === 'string' && VALID_COORDINATION_VALUES.has(rec.CoordinationMode)) {
        out.CoordinationMode = rec.CoordinationMode as MJAIAgentUserPolicyEntity['CoordinationMode'];
    }
    if (typeof rec.DefaultDataAccessMode === 'string' && VALID_DATA_ACCESS_VALUES.has(rec.DefaultDataAccessMode)) {
        out.DefaultDataAccessMode = rec.DefaultDataAccessMode as MJAIAgentUserPolicyEntity['DefaultDataAccessMode'];
    }
    if (typeof rec.EmailChannelMode === 'string' && VALID_EMAIL_MODES.has(rec.EmailChannelMode)) {
        out.EmailChannelMode = rec.EmailChannelMode as MJAIAgentUserPolicyEntity['EmailChannelMode'];
    }
    if (typeof rec.CalendarChannelMode === 'string' && VALID_CALENDAR_MODES.has(rec.CalendarChannelMode)) {
        out.CalendarChannelMode = rec.CalendarChannelMode as MJAIAgentUserPolicyEntity['CalendarChannelMode'];
    }
    if (typeof rec.PhoneChannelMode === 'string' && VALID_PHONE_MODES.has(rec.PhoneChannelMode)) {
        out.PhoneChannelMode = rec.PhoneChannelMode as MJAIAgentUserPolicyEntity['PhoneChannelMode'];
    }
    if (typeof rec.MessagingChannelMode === 'string' && VALID_MESSAGING_MODES.has(rec.MessagingChannelMode)) {
        out.MessagingChannelMode = rec.MessagingChannelMode as MJAIAgentUserPolicyEntity['MessagingChannelMode'];
    }
    if (typeof rec.AllowInterAgentCoordination === 'boolean') {
        out.AllowInterAgentCoordination = rec.AllowInterAgentCoordination;
    }
    if (typeof rec.RequireApprovalForExternalComms === 'boolean') {
        out.RequireApprovalForExternalComms = rec.RequireApprovalForExternalComms;
    }
    if (typeof rec.RequireApprovalForFinancials === 'boolean') {
        out.RequireApprovalForFinancials = rec.RequireApprovalForFinancials;
    }
    if (typeof rec.RequireApprovalForDestructiveActions === 'boolean') {
        out.RequireApprovalForDestructiveActions = rec.RequireApprovalForDestructiveActions;
    }
    if (rec.AutoApproveAmountThreshold === null) {
        out.AutoApproveAmountThreshold = null;
    } else if (typeof rec.AutoApproveAmountThreshold === 'number' && Number.isFinite(rec.AutoApproveAmountThreshold) && rec.AutoApproveAmountThreshold >= 0) {
        out.AutoApproveAmountThreshold = rec.AutoApproveAmountThreshold;
    }
    return out;
}

function parseHiddenStandardFields(raw: unknown): AgentUserPolicyStandardFieldKey[] | undefined {
    if (!Array.isArray(raw)) {
        return undefined;
    }
    const seen = new Set<AgentUserPolicyStandardFieldKey>();
    const out: AgentUserPolicyStandardFieldKey[] = [];
    for (const item of raw) {
        if (typeof item === 'string' && VALID_HIDDEN_STANDARD_FIELDS.has(item as AgentUserPolicyStandardFieldKey)) {
            const key = item as AgentUserPolicyStandardFieldKey;
            if (!seen.has(key)) {
                seen.add(key);
                out.push(key);
            }
        }
    }
    return out;
}

function validateSettingDefinitionsArray(raw: unknown[], fieldPath: string, errors: string[]): void {
    const seenKeys = new Set<string>();
    for (let i = 0; i < raw.length; i++) {
        const entry = raw[i];
        const itemPath = `${fieldPath}[${i}]`;
        if (!IsPlainObject(entry)) {
            errors.push(`${itemPath} must be an object.`);
            continue;
        }
        validateSingleSettingDefinitionObject(entry as Record<string, unknown>, itemPath, seenKeys, errors);
    }
}

function validateSingleSettingDefinitionObject(
    rec: Record<string, unknown>,
    itemPath: string,
    seenKeys: Set<string>,
    errors: string[]
): void {
    if (!IsValidAgentUserPolicySettingKey(rec.key)) {
        errors.push(`${itemPath}.key must match [a-zA-Z][a-zA-Z0-9_.-]* (max ${MAX_USER_POLICY_SETTING_KEY_LENGTH} chars).`);
    } else if (seenKeys.has(rec.key)) {
        errors.push(`${itemPath}.key '${rec.key}' is duplicated.`);
    } else {
        seenKeys.add(rec.key);
    }

    if (typeof rec.label !== 'string' || rec.label.trim().length === 0) {
        errors.push(`${itemPath}.label must be a non-empty string.`);
    }
    if (typeof rec.type !== 'string' || !VALID_SETTING_TYPES.has(rec.type as AgentUserPolicySettingType)) {
        errors.push(`${itemPath}.type must be one of [boolean, enum, number, string].`);
        return;
    }
    if (rec.type === 'enum') {
        validateEnumOptionsField(rec.options, `${itemPath}.options`, errors);
    }
    if (typeof rec.min === 'number' && typeof rec.max === 'number' && Number.isFinite(rec.min) && Number.isFinite(rec.max) && rec.min > rec.max) {
        errors.push(`${itemPath}.min (${rec.min}) must be <= max (${rec.max}).`);
    }
    if (rec.maxLength !== undefined && (typeof rec.maxLength !== 'number' || !Number.isInteger(rec.maxLength) || rec.maxLength < 1)) {
        errors.push(`${itemPath}.maxLength must be a positive integer.`);
    }
    if (rec.step !== undefined && (typeof rec.step !== 'number' || !Number.isFinite(rec.step) || rec.step <= 0)) {
        errors.push(`${itemPath}.step must be a positive finite number.`);
    }
}

function validateEnumOptionsField(raw: unknown, fieldPath: string, errors: string[]): void {
    if (!Array.isArray(raw) || raw.length === 0) {
        errors.push(`${fieldPath} must be a non-empty array when type is 'enum'.`);
        return;
    }
    for (let i = 0; i < raw.length; i++) {
        const opt = raw[i];
        if (!IsPlainObject(opt)) {
            errors.push(`${fieldPath}[${i}] must be an object.`);
            continue;
        }
        const rec = opt as Record<string, unknown>;
        if (typeof rec.value !== 'string' || typeof rec.label !== 'string') {
            errors.push(`${fieldPath}[${i}] must have string value and label.`);
        }
    }
}

function validateStandardDefaultsObject(raw: unknown, fieldPath: string, errors: string[]): void {
    if (!IsPlainObject(raw)) {
        errors.push(`${fieldPath} must be a JSON object.`);
        return;
    }
    const rec = raw as Record<string, unknown>;
    const checkSet = (key: string, allowed: ReadonlySet<string>): void => {
        if (rec[key] !== undefined && (typeof rec[key] !== 'string' || !allowed.has(rec[key] as string))) {
            errors.push(`${fieldPath}.${key} has unsupported value '${String(rec[key])}'.`);
        }
    };
    const checkBool = (key: string): void => {
        if (rec[key] !== undefined && typeof rec[key] !== 'boolean') {
            errors.push(`${fieldPath}.${key} must be a boolean.`);
        }
    };
    checkSet('Status', VALID_STATUS_VALUES);
    checkSet('OnboardingStatus', VALID_ONBOARDING_VALUES);
    checkSet('CoordinationMode', VALID_COORDINATION_VALUES);
    checkSet('DefaultDataAccessMode', VALID_DATA_ACCESS_VALUES);
    checkSet('EmailChannelMode', VALID_EMAIL_MODES);
    checkSet('CalendarChannelMode', VALID_CALENDAR_MODES);
    checkSet('PhoneChannelMode', VALID_PHONE_MODES);
    checkSet('MessagingChannelMode', VALID_MESSAGING_MODES);
    checkBool('AllowInterAgentCoordination');
    checkBool('RequireApprovalForExternalComms');
    checkBool('RequireApprovalForFinancials');
    checkBool('RequireApprovalForDestructiveActions');
    if (
        rec.AutoApproveAmountThreshold !== undefined &&
        rec.AutoApproveAmountThreshold !== null &&
        (typeof rec.AutoApproveAmountThreshold !== 'number' || !Number.isFinite(rec.AutoApproveAmountThreshold) || rec.AutoApproveAmountThreshold < 0)
    ) {
        errors.push(`${fieldPath}.AutoApproveAmountThreshold must be a non-negative finite number or null.`);
    }
}

function validateHiddenStandardFieldsArray(raw: unknown, fieldPath: string, errors: string[]): void {
    if (!Array.isArray(raw)) {
        errors.push(`${fieldPath} must be an array.`);
        return;
    }
    for (let i = 0; i < raw.length; i++) {
        const entry = raw[i];
        if (typeof entry !== 'string' || !VALID_HIDDEN_STANDARD_FIELDS.has(entry as AgentUserPolicyStandardFieldKey)) {
            errors.push(`${fieldPath}[${i}] ('${String(entry)}') is not a recognized standard policy field.`);
        }
    }
}

type SingleValueCheckResult =
    | { Valid: true; Value: AgentUserPolicySettingValue }
    | { Valid: false; ErrorMessage: string };

function validateAndCoerceSingleValue(
    def: AgentUserPolicySettingDefinition,
    raw: unknown
): SingleValueCheckResult {
    if (raw === null || raw === undefined) {
        if (def.required) {
            return { Valid: false, ErrorMessage: `'${def.label}' is required.` };
        }
        return { Valid: true, Value: null };
    }
    switch (def.type) {
        case 'boolean':
            return validateBooleanValue(def, raw);
        case 'number':
            return validateNumberValue(def, raw);
        case 'enum':
            return validateEnumValue(def, raw);
        case 'string':
            return validateStringValue(def, raw);
    }
}

function validateBooleanValue(def: AgentUserPolicySettingDefinition, raw: unknown): SingleValueCheckResult {
    if (typeof raw === 'boolean') {
        return { Valid: true, Value: raw };
    }
    return { Valid: false, ErrorMessage: `'${def.label}' must be a boolean (true or false).` };
}

function validateNumberValue(def: AgentUserPolicySettingDefinition, raw: unknown): SingleValueCheckResult {
    let num: number;
    if (typeof raw === 'number') {
        num = raw;
    } else if (typeof raw === 'string' && raw.trim().length > 0) {
        num = Number(raw.trim());
    } else {
        return { Valid: false, ErrorMessage: `'${def.label}' must be a valid number.` };
    }
    if (!Number.isFinite(num)) {
        return { Valid: false, ErrorMessage: `'${def.label}' must be a finite number.` };
    }
    if (def.min !== undefined && num < def.min) {
        return { Valid: false, ErrorMessage: `'${def.label}' must be at least ${def.min}.` };
    }
    if (def.max !== undefined && num > def.max) {
        return { Valid: false, ErrorMessage: `'${def.label}' must be at most ${def.max}.` };
    }
    return { Valid: true, Value: num };
}

function validateEnumValue(def: AgentUserPolicySettingDefinition, raw: unknown): SingleValueCheckResult {
    if (typeof raw !== 'string') {
        return { Valid: false, ErrorMessage: `'${def.label}' must be one of the configured options.` };
    }
    const allowed = def.options ?? [];
    if (!allowed.some((opt) => opt.value === raw)) {
        const labels = allowed.map((opt) => opt.value).join(', ');
        return { Valid: false, ErrorMessage: `'${def.label}' must be one of [${labels}].` };
    }
    return { Valid: true, Value: raw };
}

function validateStringValue(def: AgentUserPolicySettingDefinition, raw: unknown): SingleValueCheckResult {
    if (typeof raw !== 'string') {
        return { Valid: false, ErrorMessage: `'${def.label}' must be a string.` };
    }
    if (def.required && raw.trim().length === 0) {
        return { Valid: false, ErrorMessage: `'${def.label}' is required.` };
    }
    if (def.maxLength !== undefined && raw.length > def.maxLength) {
        return { Valid: false, ErrorMessage: `'${def.label}' exceeds maximum length of ${def.maxLength} characters.` };
    }
    return { Valid: true, Value: raw };
}

function resolveFallbackDefault(def: AgentUserPolicySettingDefinition): AgentUserPolicySettingValue {
    if (def.defaultValue !== undefined) {
        return def.defaultValue;
    }
    switch (def.type) {
        case 'boolean':
            return false;
        case 'enum':
            return def.options?.[0]?.value ?? null;
        case 'number':
            return null;
        case 'string':
            return '';
    }
}

function cloneSettingDefinition(def: AgentUserPolicySettingDefinition): AgentUserPolicySettingDefinition {
    return {
        ...def,
        ...(def.options ? { options: def.options.map((o) => ({ ...o })) } : {}),
    };
}

function isPrimitiveSettingValue(val: unknown): val is AgentUserPolicySettingValue {
    return (
        val === null ||
        typeof val === 'boolean' ||
        typeof val === 'string' ||
        (typeof val === 'number' && Number.isFinite(val))
    );
}

function parseRawPlainSettingsObject(
    existingSettings: string | IAgentUserPolicySettings | null | undefined
): Record<string, unknown> {
    if (!existingSettings) {
        return {};
    }
    let parsed: unknown = existingSettings;
    if (typeof existingSettings === 'string') {
        const trimmed = existingSettings.trim();
        if (trimmed.length === 0) {
            return {};
        }
        try {
            parsed = JSON.parse(trimmed);
        } catch {
            return {};
        }
    }
    if (!IsPlainObject(parsed)) {
        return {};
    }
    const out: Record<string, unknown> = {};
    const rec = parsed as Record<string, unknown>;
    for (const key of Object.keys(rec)) {
        if (!FORBIDDEN_SETTING_KEYS.has(key)) {
            out[key] = rec[key];
        }
    }
    return out;
}

/** Cap per-setting prompt text length so a single setting cannot bloat or hijack system prompts. */
const MAX_PROMPT_SETTING_TEXT_LENGTH = 240;

function sanitizePromptInlineText(raw: string): string {
    // Strip ASCII control characters, collapse newlines/tabs to single spaces, and replace backticks
    // so user-supplied values cannot break out of inline code spans or inject Markdown headings/blocks.
    const singleLine = raw
        .replace(/[\u0000-\u001F\u007F]+/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/`/g, "'")
        .trim();
    if (singleLine.length <= MAX_PROMPT_SETTING_TEXT_LENGTH) {
        return singleLine;
    }
    return `${singleLine.slice(0, MAX_PROMPT_SETTING_TEXT_LENGTH - 1)}…`;
}

function sanitizePromptLabel(raw: string): string {
    return sanitizePromptInlineText(raw)
        .replace(/[*_~#]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function formatPromptValue(def: AgentUserPolicySettingDefinition, value: AgentUserPolicySettingValue): string {
    if (value === null || value === '') {
        return '`unset`';
    }
    if (def.type === 'boolean') {
        return value ? '`Enabled`' : '`Disabled`';
    }
    if (def.type === 'enum' && typeof value === 'string') {
        const safeVal = sanitizePromptInlineText(value);
        const match = def.options?.find((o) => o.value === value);
        const safeLabel = match ? sanitizePromptLabel(match.label) : '';
        return match && safeLabel && safeLabel !== safeVal ? `\`${safeVal}\` (${safeLabel})` : `\`${safeVal}\``;
    }
    const safeText = sanitizePromptInlineText(String(value));
    return safeText.length > 0 ? `\`${safeText}\`` : '`unset`';
}
