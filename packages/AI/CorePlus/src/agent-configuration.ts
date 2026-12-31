/**
 * @fileoverview Runtime helpers for `IAgentConfiguration`: tolerant parser, recursive 3-table
 * cascade merger, and bidirectional legacy-column <-> JSON sync helpers
 * (`AIAgent.Configuration`, `AIAgentCategory.DefaultConfiguration`, `AIAgentType.DefaultAgentConfiguration`).
 *
 * **Single source of truth:** {@link IAgentConfiguration} is authored in
 * `metadata/entities/JSONType-interfaces/IAgentConfiguration.ts` and auto-copied into
 * `./JSONType-interfaces/IAgentConfiguration.ts` by `scripts/sync-json-types.mjs` during
 * `prebuild` (matching `@memberjunction/core`'s JSONType sync pattern).
 *
 * @module @memberjunction/ai-core-plus
 */

import type { MJAIAgentEntity, MJAIAgentTypeEntity } from '@memberjunction/core-entities';
import { IsPlainObject } from '@memberjunction/global';
import {
    IsForbiddenMetadataHelperSeam,
    ParseAgentInstantiationConfig,
    VALID_AGENT_HELPER_SEAMS,
    type AgentConfigJsonObject,
    type IAgentInstantiationConfig,
} from './agent-instantiation';
import { ValidateAgentUserPolicySettingsSchema } from './AgentUserPolicySettingsSchema';
import type { IAgentConfiguration } from './JSONType-interfaces/IAgentConfiguration';

export * from './JSONType-interfaces/IAgentConfiguration';

/** The 49 deprecated legacy columns on `MJAIAgentEntity` + 2 optional FK mirrors. */
export type LegacyAIAgentConfigColumns = Pick<
    MJAIAgentEntity,
    | 'ModelSelectionMode'
    | 'DefaultPromptEffortLevel'
    | 'ChatHandlingOption'
    | 'SupportsPlanMode'
    | 'RequirePlanMode'
    | 'DeclareActionsAsNativeTools'
    | 'EnableContextCompression'
    | 'ContextCompressionMessageThreshold'
    | 'ContextCompressionPromptID'
    | 'ContextCompressionMessageRetentionCount'
    | 'ContextWindowMaxTokens'
    | 'CompactionTriggerPercent'
    | 'CompactionTargetPercent'
    | 'ConversationSummaryPromptID'
    | 'InjectNotes'
    | 'MaxNotesToInject'
    | 'NoteInjectionStrategy'
    | 'InjectExamples'
    | 'MaxExamplesToInject'
    | 'ExampleInjectionStrategy'
    | 'NoteRetentionDays'
    | 'ExampleRetentionDays'
    | 'AutoArchiveEnabled'
    | 'AllowMemoryWrite'
    | 'RerankerConfiguration'
    | 'PayloadDownstreamPaths'
    | 'PayloadUpstreamPaths'
    | 'PayloadSelfReadPaths'
    | 'PayloadSelfWritePaths'
    | 'PayloadScope'
    | 'StartingPayloadValidation'
    | 'StartingPayloadValidationMode'
    | 'FinalPayloadValidation'
    | 'FinalPayloadValidationMode'
    | 'FinalPayloadValidationMaxRetries'
    | 'ExecutionMode'
    | 'MinExecutionsPerRun'
    | 'MaxExecutionsPerRun'
    | 'MaxSubAgentConsultRounds'
    | 'MessageMode'
    | 'MaxMessages'
    | 'AttachmentRootPath'
    | 'InlineStorageThresholdBytes'
    | 'AcceptUnregisteredFiles'
    | 'ArtifactCreationMode'
    | 'DefaultArtifactTypeID'
    | 'SearchScopeAccess'
    | 'ScopeConfig'
    | 'SkillActivationMode'
    | 'AllowEphemeralClientTools'
    | 'RecordingDefault'
>;

/** The 7 deprecated context-window legacy columns on `MJAIAgentTypeEntity`. */
export type LegacyAIAgentTypeConfigColumns = Pick<
    MJAIAgentTypeEntity,
    | 'ContextCompressionMessageThreshold'
    | 'ContextCompressionPromptID'
    | 'ContextCompressionMessageRetentionCount'
    | 'ContextWindowMaxTokens'
    | 'CompactionTriggerPercent'
    | 'CompactionTargetPercent'
    | 'ConversationSummaryPromptID'
>;

/**
 * Exact SQL column defaults for all 51 columns in {@link LegacyAIAgentConfigColumns}
 * (matching `spCreateAIAgent` and `V202611271804` `NULLIF` backfill semantics).
 * Used on `MJAIAgentEntityServer` creates so GraphQL `NewRecord() + SetMany(defaults)` payloads
 * do not freeze untouched SQL defaults into `AIAgent.Configuration` or block base/category/type cascade.
 */
export const LEGACY_AI_AGENT_CONFIG_SQL_DEFAULTS: Readonly<LegacyAIAgentConfigColumns> = {
    ModelSelectionMode: 'Agent Type',
    DefaultPromptEffortLevel: null,
    ChatHandlingOption: null,
    SupportsPlanMode: true,
    RequirePlanMode: false,
    DeclareActionsAsNativeTools: true,
    EnableContextCompression: false,
    ContextCompressionMessageThreshold: null,
    ContextCompressionPromptID: null,
    ContextCompressionMessageRetentionCount: null,
    ContextWindowMaxTokens: null,
    CompactionTriggerPercent: null,
    CompactionTargetPercent: null,
    ConversationSummaryPromptID: null,
    InjectNotes: true,
    MaxNotesToInject: 5, // SQL schema default DF_AIAgent_MaxNotesToInject
    NoteInjectionStrategy: 'Relevant',
    InjectExamples: false,
    MaxExamplesToInject: 3, // SQL schema default DF_AIAgent_MaxExamplesToInject
    ExampleInjectionStrategy: 'Semantic',
    NoteRetentionDays: 90, // SQL schema default DF_AIAgent_NoteRetentionDays
    ExampleRetentionDays: 180, // SQL schema default DF_AIAgent_ExampleRetentionDays
    AutoArchiveEnabled: true,
    AllowMemoryWrite: true,
    RerankerConfiguration: null,
    PayloadDownstreamPaths: '["*"]',
    PayloadUpstreamPaths: '["*"]',
    PayloadSelfReadPaths: null,
    PayloadSelfWritePaths: null,
    PayloadScope: null,
    StartingPayloadValidation: null,
    StartingPayloadValidationMode: 'Fail',
    FinalPayloadValidation: null,
    FinalPayloadValidationMode: 'Retry',
    FinalPayloadValidationMaxRetries: 3, // SQL schema default DF_AIAgent_FinalPayloadValidationMaxRetries
    ExecutionMode: 'Sequential',
    MinExecutionsPerRun: null,
    MaxExecutionsPerRun: null,
    MaxSubAgentConsultRounds: null,
    MessageMode: 'None',
    MaxMessages: null,
    AttachmentRootPath: null,
    InlineStorageThresholdBytes: null,
    AcceptUnregisteredFiles: false,
    ArtifactCreationMode: 'Always',
    DefaultArtifactTypeID: null,
    SearchScopeAccess: 'None',
    ScopeConfig: null,
    SkillActivationMode: 'RequestedOnly',
    AllowEphemeralClientTools: true,
    RecordingDefault: null,
};

/**
 * Returns `true` when `value` equals the SQL column default for `fieldName` (or is `undefined`),
 * handling SQL bit `0`/`1` representations equivalently to `false`/`true`.
 */
export function IsLegacyAIAgentConfigSqlDefault<K extends keyof LegacyAIAgentConfigColumns>(
    fieldName: K,
    value: LegacyAIAgentConfigColumns[K] | undefined
): boolean {
    if (value === undefined) {
        return true;
    }
    const sqlDefault = LEGACY_AI_AGENT_CONFIG_SQL_DEFAULTS[fieldName];
    if (typeof sqlDefault === 'boolean') {
        if (typeof value === 'boolean') {
            return value === sqlDefault;
        }
        const numericOrOther: unknown = value;
        if (numericOrOther === 0 || numericOrOther === 1) {
            return Boolean(numericOrOther) === sqlDefault;
        }
        return false;
    }
    return value === sqlDefault;
}

/**
 * Exact SQL column defaults for all 7 columns in {@link LegacyAIAgentTypeConfigColumns}
 * (matching `spCreateAIAgentType` defaults). Used on `MJAIAgentTypeEntityServer` creates so
 * GraphQL `NewRecord() + SetMany(defaults)` payloads do not clobber `DefaultAgentConfiguration`
 * or pollute `null` creates with default keys (C-R2-1).
 */
export const LEGACY_AI_AGENT_TYPE_CONFIG_SQL_DEFAULTS: Readonly<LegacyAIAgentTypeConfigColumns> = {
    ContextCompressionMessageThreshold: null,
    ContextCompressionPromptID: null,
    ContextCompressionMessageRetentionCount: null,
    ContextWindowMaxTokens: null,
    CompactionTriggerPercent: 75, // SQL schema default DF_AIAgentType_CompactionTriggerPercent
    CompactionTargetPercent: 30, // SQL schema default DF_AIAgentType_CompactionTargetPercent
    ConversationSummaryPromptID: null,
};

/**
 * Returns `true` when `value` equals the SQL column default for `fieldName` on `AIAgentType`
 * (or is `undefined`).
 */
export function IsLegacyAIAgentTypeConfigSqlDefault<K extends keyof LegacyAIAgentTypeConfigColumns>(
    fieldName: K,
    value: LegacyAIAgentTypeConfigColumns[K] | undefined
): boolean {
    if (value === undefined) {
        return true;
    }
    return value === LEGACY_AI_AGENT_TYPE_CONFIG_SQL_DEFAULTS[fieldName];
}

function parseInstantiationFromAgentConfig(
    configuration: IAgentConfiguration | string | null | undefined
): IAgentInstantiationConfig | null {
    const parsedConfig =
        typeof configuration === 'string'
            ? ParseAgentConfiguration(configuration)
            : configuration && IsPlainObject(configuration)
                ? configuration
                : null;
    return parsedConfig?.instantiation
        ? ParseAgentInstantiationConfig(JSON.stringify({ instantiation: parsedConfig.instantiation }))
        : null;
}

function parseInstantiationFromTypeConfig(
    typeConfiguration: AgentConfigJsonObject | string | null | undefined
): IAgentInstantiationConfig | null {
    if (typeof typeConfiguration === 'string') {
        return ParseAgentInstantiationConfig(typeConfiguration);
    }
    if (typeConfiguration && IsPlainObject(typeConfiguration)) {
        return ParseAgentInstantiationConfig(JSON.stringify(typeConfiguration));
    }
    return null;
}

/**
 * Resolves canonical agent instantiation config (`IAgentConfiguration.instantiation`) with
 * fallback to legacy `TypeConfiguration.instantiation` (canonical keys take precedence per key).
 */
export function ResolveAgentInstantiationConfig(
    configuration: IAgentConfiguration | string | null | undefined,
    typeConfiguration?: AgentConfigJsonObject | string | null | undefined
): IAgentInstantiationConfig | null {
    const fromConfig = parseInstantiationFromAgentConfig(configuration);
    const fromTypeConfig = parseInstantiationFromTypeConfig(typeConfiguration);

    if (!fromConfig) {
        return fromTypeConfig;
    }
    if (!fromTypeConfig) {
        return fromConfig;
    }
    return {
        ...fromTypeConfig,
        ...fromConfig,
    };
}

function validateRawJsonObjectColumn(
    colName: 'RerankerConfiguration' | 'ScopeConfig',
    raw: string | null | undefined,
    errors: string[]
): void {
    if (raw === undefined || raw === null || raw.trim().length === 0) {
        return;
    }
    const parsed = parseJsonWithError(raw);
    if (parsed.errorMessage !== undefined) {
        errors.push(`${colName} is not valid JSON: ${parsed.errorMessage}`);
        return;
    }
    if (!IsPlainObject(parsed.value)) {
        errors.push(`${colName} must be a JSON object or null.`);
        return;
    }
    collectForbiddenKeys(parsed.value, colName, errors);
}

/**
 * Validates ONLY the caller-dirty legacy `AIAgent` column subset (including raw JSON object columns
 * `RerankerConfiguration` and `ScopeConfig`, plus mapped `IAgentConfiguration` range/enum checks)
 * without re-validating untouched pre-existing sections of `AIAgent.Configuration`.
 */
export function ValidateLegacyAgentConfigFields(
    dirtyValues: Partial<LegacyAIAgentConfigColumns>
): string[] {
    const errors: string[] = [];
    for (const colName of ['RerankerConfiguration', 'ScopeConfig'] as const) {
        if (Object.prototype.hasOwnProperty.call(dirtyValues, colName)) {
            validateRawJsonObjectColumn(colName, dirtyValues[colName], errors);
        }
    }

    const patch = BuildAgentConfigurationFromLegacyFields(dirtyValues);
    if (Object.keys(patch).length > 0) {
        errors.push(...ValidateAgentConfigurationJson(JSON.stringify(patch), 'Configuration'));
    }
    return errors;
}

/**
 * Validates ONLY the caller-dirty legacy `AIAgentType` column subset against
 * `ValidateAgentConfigurationJson` without re-validating untouched sections of `DefaultAgentConfiguration`.
 */
export function ValidateLegacyAgentTypeConfigFields(
    dirtyValues: Partial<LegacyAIAgentTypeConfigColumns>
): string[] {
    const patch = BuildAgentTypeConfigurationFromLegacyFields(dirtyValues);
    if (Object.keys(patch).length === 0) {
        return [];
    }
    return ValidateAgentConfigurationJson(JSON.stringify(patch), 'DefaultAgentConfiguration');
}

type ConfigSectionName =
    | 'execution'
    | 'contextWindow'
    | 'memory'
    | 'payload'
    | 'subAgentExecution'
    | 'attachments'
    | 'artifacts'
    | 'scope'
    | 'skills'
    | 'clientTools'
    | 'recording';

const OBJECT_SECTION_KEYS: ReadonlyArray<keyof IAgentConfiguration> = [
    'execution',
    'contextWindow',
    'memory',
    'payload',
    'subAgentExecution',
    'attachments',
    'artifacts',
    'scope',
    'skills',
    'clientTools',
    'recording',
    'instantiation',
    'promptDefaults',
    'UserPolicySettingsSchema',
];

function tryParseNonEmptyJson(raw: string | null | undefined): unknown | undefined {
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return undefined;
    }
    try {
        return JSON.parse(raw) as unknown;
    } catch {
        return undefined;
    }
}

function parseJsonWithError(raw: string): { value?: unknown; errorMessage?: string } {
    try {
        return { value: JSON.parse(raw) as unknown };
    } catch (error) {
        return { errorMessage: error instanceof Error ? error.message : String(error) };
    }
}

function parseJsonStringArray(raw: string | null | undefined): string[] | null {
    const parsed = tryParseNonEmptyJson(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : null;
}

function assignLegacyJsonStringArrayToRecord(
    target: Record<string, unknown>,
    key: string,
    raw: string | null | undefined
): void {
    if (raw === undefined) {
        return;
    }
    if (raw === null || raw.trim().length === 0) {
        target[key] = null;
        return;
    }
    // Malformed legacy path JSON is omitted rather than split on commas so sub-agents retain the ["*"] default.
    const parsed = parseJsonStringArray(raw);
    if (parsed !== null) {
        target[key] = parsed;
    }
}

function parseJsonRecord(raw: string | null | undefined): { [key: string]: unknown } | null {
    const parsed = tryParseNonEmptyJson(raw);
    return IsPlainObject(parsed) ? { ...parsed } : null;
}

const FORBIDDEN_CONFIG_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizePlainRecord(rec: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(rec)) {
        if (!FORBIDDEN_CONFIG_KEYS.has(key)) {
            out[key] = sanitizePlainValue(rec[key]);
        }
    }
    return out;
}

function sanitizePlainValue(val: unknown): unknown {
    if (Array.isArray(val)) {
        return val.map((item) => sanitizePlainValue(item));
    }
    if (IsPlainObject(val)) {
        return sanitizePlainRecord(val);
    }
    return val;
}

function collectForbiddenKeys(val: unknown, pathPrefix: string, errors: string[]): void {
    if (Array.isArray(val)) {
        for (let i = 0; i < val.length; i++) {
            collectForbiddenKeys(val[i], `${pathPrefix}[${i}]`, errors);
        }
        return;
    }
    if (IsPlainObject(val)) {
        for (const key of Object.getOwnPropertyNames(val)) {
            if (FORBIDDEN_CONFIG_KEYS.has(key)) {
                errors.push(`${pathPrefix}.${key} is a forbidden prototype-pollution key.`);
                continue;
            }
            collectForbiddenKeys(val[key], `${pathPrefix}.${key}`, errors);
        }
    }
}

/**
 * Tolerantly parses an `IAgentConfiguration` JSON string.
 * Strips forbidden prototype-pollution keys (`__proto__`, `constructor`, `prototype`) recursively.
 * Returns `null` when absent, empty, invalid JSON, or not a plain JSON object.
 */
export function ParseAgentConfiguration(json: string | null | undefined): IAgentConfiguration | null {
    const parsed = tryParseNonEmptyJson(json);
    if (!IsPlainObject(parsed)) {
        return null;
    }
    const copy: IAgentConfiguration = Object.assign<IAgentConfiguration, Record<string, unknown>>(
        {},
        sanitizePlainRecord(parsed)
    );
    for (const key of OBJECT_SECTION_KEYS) {
        const val = copy[key];
        if (val !== undefined && val !== null && !IsPlainObject(val)) {
            delete copy[key];
        }
    }
    if (copy.helperPlugins !== undefined && copy.helperPlugins !== null && !Array.isArray(copy.helperPlugins)) {
        delete copy.helperPlugins;
    }
    return copy;
}

function mergePlainRecords(base: object, override: object): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const baseEntries: ReadonlyArray<[string, unknown]> = Object.entries(base);
    for (const [key, val] of baseEntries) {
        if (!FORBIDDEN_CONFIG_KEYS.has(key)) {
            out[key] = val;
        }
    }
    const overEntries: ReadonlyArray<[string, unknown]> = Object.entries(override);
    for (const [key, overVal] of overEntries) {
        if (FORBIDDEN_CONFIG_KEYS.has(key) || overVal === undefined) {
            continue;
        }
        const baseVal = Object.prototype.hasOwnProperty.call(out, key) ? out[key] : undefined;
        out[key] = IsPlainObject(baseVal) && IsPlainObject(overVal)
            ? mergePlainRecords(baseVal, overVal)
            : overVal;
    }
    return out;
}

/**
 * Recursively deep-merges two `IAgentConfiguration` objects (higher-precedence `override` wins
 * per leaf key; plain nested section objects merge recursively; `undefined` keys preserve `base`;
 * `null` or array values replace cleanly). Neither input is mutated.
 */
export function DeepMergeAgentConfigurations(
    base: IAgentConfiguration | null | undefined,
    override: IAgentConfiguration | null | undefined
): IAgentConfiguration {
    const merged = mergePlainRecords(base ?? {}, override ?? {});
    return Object.assign<IAgentConfiguration, Record<string, unknown>>({}, merged);
}

type LegacyFieldSyncKind =
    | 'boolean'
    | 'nonNullEnum'
    | 'nonNullNumber'
    | 'nullableNumber'
    | 'nullableString'
    | 'jsonRecord'
    | 'nonNullJsonStringArray'
    | 'nullableJsonStringArray';

interface LegacyFieldSpecBase {
    readonly section: ConfigSectionName;
    readonly jsonKey: string;
    readonly kind: LegacyFieldSyncKind;
    /** Explicit null in JSON must not loosen a security column (such as RequirePlanMode) that JSON never set. */
    readonly narrowOnly?: boolean;
}

interface LegacyFieldSpec<TLegacy extends object> extends LegacyFieldSpecBase {
    readonly col: keyof TLegacy;
    readonly dbDefault: TLegacy[keyof TLegacy];
}

const AGENT_LEGACY_FIELD_SPECS: ReadonlyArray<LegacyFieldSpec<LegacyAIAgentConfigColumns>> = [
    // execution
    { col: 'ModelSelectionMode', section: 'execution', jsonKey: 'modelSelectionMode', kind: 'nonNullEnum', dbDefault: 'Agent Type' },
    { col: 'DefaultPromptEffortLevel', section: 'execution', jsonKey: 'defaultPromptEffortLevel', kind: 'nullableNumber', dbDefault: null },
    { col: 'ChatHandlingOption', section: 'execution', jsonKey: 'chatHandlingOption', kind: 'nullableString', dbDefault: null },
    { col: 'SupportsPlanMode', section: 'execution', jsonKey: 'supportsPlanMode', kind: 'boolean', dbDefault: true, narrowOnly: true },
    { col: 'RequirePlanMode', section: 'execution', jsonKey: 'requirePlanMode', kind: 'boolean', dbDefault: false, narrowOnly: true },
    { col: 'DeclareActionsAsNativeTools', section: 'execution', jsonKey: 'declareActionsAsNativeTools', kind: 'boolean', dbDefault: true },
    // contextWindow
    { col: 'EnableContextCompression', section: 'contextWindow', jsonKey: 'enableCompression', kind: 'boolean', dbDefault: false },
    { col: 'ContextCompressionMessageThreshold', section: 'contextWindow', jsonKey: 'compressionMessageThreshold', kind: 'nullableNumber', dbDefault: null },
    { col: 'ContextCompressionPromptID', section: 'contextWindow', jsonKey: 'compressionPromptID', kind: 'nullableString', dbDefault: null },
    { col: 'ContextCompressionMessageRetentionCount', section: 'contextWindow', jsonKey: 'compressionMessageRetentionCount', kind: 'nullableNumber', dbDefault: null },
    { col: 'ContextWindowMaxTokens', section: 'contextWindow', jsonKey: 'maxTokens', kind: 'nullableNumber', dbDefault: null },
    { col: 'CompactionTriggerPercent', section: 'contextWindow', jsonKey: 'compactionTriggerPercent', kind: 'nullableNumber', dbDefault: null },
    { col: 'CompactionTargetPercent', section: 'contextWindow', jsonKey: 'compactionTargetPercent', kind: 'nullableNumber', dbDefault: null },
    { col: 'ConversationSummaryPromptID', section: 'contextWindow', jsonKey: 'summaryPromptID', kind: 'nullableString', dbDefault: null },
    // memory
    { col: 'InjectNotes', section: 'memory', jsonKey: 'injectNotes', kind: 'boolean', dbDefault: true },
    { col: 'MaxNotesToInject', section: 'memory', jsonKey: 'maxNotesToInject', kind: 'nonNullNumber', dbDefault: 5 },
    { col: 'NoteInjectionStrategy', section: 'memory', jsonKey: 'noteInjectionStrategy', kind: 'nonNullEnum', dbDefault: 'Relevant' },
    { col: 'InjectExamples', section: 'memory', jsonKey: 'injectExamples', kind: 'boolean', dbDefault: false },
    { col: 'MaxExamplesToInject', section: 'memory', jsonKey: 'maxExamplesToInject', kind: 'nonNullNumber', dbDefault: 3 },
    { col: 'ExampleInjectionStrategy', section: 'memory', jsonKey: 'exampleInjectionStrategy', kind: 'nonNullEnum', dbDefault: 'Semantic' },
    { col: 'NoteRetentionDays', section: 'memory', jsonKey: 'noteRetentionDays', kind: 'nullableNumber', dbDefault: 90 },
    { col: 'ExampleRetentionDays', section: 'memory', jsonKey: 'exampleRetentionDays', kind: 'nullableNumber', dbDefault: 180 },
    { col: 'AutoArchiveEnabled', section: 'memory', jsonKey: 'autoArchiveEnabled', kind: 'boolean', dbDefault: true },
    { col: 'AllowMemoryWrite', section: 'memory', jsonKey: 'allowMemoryWrite', kind: 'boolean', dbDefault: true, narrowOnly: true },
    { col: 'RerankerConfiguration', section: 'memory', jsonKey: 'reranker', kind: 'jsonRecord', dbDefault: null },
    // payload
    { col: 'PayloadDownstreamPaths', section: 'payload', jsonKey: 'downstreamPaths', kind: 'nonNullJsonStringArray', dbDefault: '["*"]' },
    { col: 'PayloadUpstreamPaths', section: 'payload', jsonKey: 'upstreamPaths', kind: 'nonNullJsonStringArray', dbDefault: '["*"]' },
    { col: 'PayloadSelfReadPaths', section: 'payload', jsonKey: 'selfReadPaths', kind: 'nullableJsonStringArray', dbDefault: null },
    { col: 'PayloadSelfWritePaths', section: 'payload', jsonKey: 'selfWritePaths', kind: 'nullableJsonStringArray', dbDefault: null },
    { col: 'PayloadScope', section: 'payload', jsonKey: 'scope', kind: 'nullableString', dbDefault: null },
    { col: 'StartingPayloadValidation', section: 'payload', jsonKey: 'startingValidationSchema', kind: 'nullableString', dbDefault: null },
    { col: 'StartingPayloadValidationMode', section: 'payload', jsonKey: 'startingValidationMode', kind: 'nonNullEnum', dbDefault: 'Fail' },
    { col: 'FinalPayloadValidation', section: 'payload', jsonKey: 'finalValidationSchema', kind: 'nullableString', dbDefault: null },
    { col: 'FinalPayloadValidationMode', section: 'payload', jsonKey: 'finalValidationMode', kind: 'nonNullEnum', dbDefault: 'Retry' },
    { col: 'FinalPayloadValidationMaxRetries', section: 'payload', jsonKey: 'finalValidationMaxRetries', kind: 'nonNullNumber', dbDefault: 3 },
    // subAgentExecution
    { col: 'ExecutionMode', section: 'subAgentExecution', jsonKey: 'mode', kind: 'nonNullEnum', dbDefault: 'Sequential' },
    { col: 'MinExecutionsPerRun', section: 'subAgentExecution', jsonKey: 'minExecutionsPerRun', kind: 'nullableNumber', dbDefault: null },
    { col: 'MaxExecutionsPerRun', section: 'subAgentExecution', jsonKey: 'maxExecutionsPerRun', kind: 'nullableNumber', dbDefault: null },
    { col: 'MaxSubAgentConsultRounds', section: 'subAgentExecution', jsonKey: 'maxConsultRounds', kind: 'nullableNumber', dbDefault: null },
    // attachments
    { col: 'MessageMode', section: 'attachments', jsonKey: 'messageMode', kind: 'nonNullEnum', dbDefault: 'None' },
    { col: 'MaxMessages', section: 'attachments', jsonKey: 'maxMessages', kind: 'nullableNumber', dbDefault: null },
    { col: 'AttachmentRootPath', section: 'attachments', jsonKey: 'rootPath', kind: 'nullableString', dbDefault: null },
    { col: 'InlineStorageThresholdBytes', section: 'attachments', jsonKey: 'inlineStorageThresholdBytes', kind: 'nullableNumber', dbDefault: null },
    { col: 'AcceptUnregisteredFiles', section: 'attachments', jsonKey: 'acceptUnregisteredFiles', kind: 'boolean', dbDefault: false, narrowOnly: true },
    // artifacts
    { col: 'ArtifactCreationMode', section: 'artifacts', jsonKey: 'creationMode', kind: 'nonNullEnum', dbDefault: 'Always' },
    { col: 'DefaultArtifactTypeID', section: 'artifacts', jsonKey: 'defaultArtifactTypeID', kind: 'nullableString', dbDefault: null },
    // scope
    { col: 'SearchScopeAccess', section: 'scope', jsonKey: 'searchScopeAccess', kind: 'nonNullEnum', dbDefault: 'None', narrowOnly: true },
    { col: 'ScopeConfig', section: 'scope', jsonKey: 'secondaryScopeConfig', kind: 'jsonRecord', dbDefault: null },
    // skills
    { col: 'SkillActivationMode', section: 'skills', jsonKey: 'activationMode', kind: 'nonNullEnum', dbDefault: 'RequestedOnly', narrowOnly: true },
    // clientTools
    { col: 'AllowEphemeralClientTools', section: 'clientTools', jsonKey: 'allowEphemeral', kind: 'boolean', dbDefault: true, narrowOnly: true },
    // recording
    { col: 'RecordingDefault', section: 'recording', jsonKey: 'defaultMode', kind: 'nullableString', dbDefault: null },
];

const AGENT_TYPE_LEGACY_FIELD_SPECS: ReadonlyArray<LegacyFieldSpec<LegacyAIAgentTypeConfigColumns>> = [
    { col: 'ContextCompressionMessageThreshold', section: 'contextWindow', jsonKey: 'compressionMessageThreshold', kind: 'nullableNumber', dbDefault: null },
    { col: 'ContextCompressionPromptID', section: 'contextWindow', jsonKey: 'compressionPromptID', kind: 'nullableString', dbDefault: null },
    { col: 'ContextCompressionMessageRetentionCount', section: 'contextWindow', jsonKey: 'compressionMessageRetentionCount', kind: 'nullableNumber', dbDefault: null },
    { col: 'ContextWindowMaxTokens', section: 'contextWindow', jsonKey: 'maxTokens', kind: 'nullableNumber', dbDefault: null },
    { col: 'CompactionTriggerPercent', section: 'contextWindow', jsonKey: 'compactionTriggerPercent', kind: 'nonNullNumber', dbDefault: 75 },
    { col: 'CompactionTargetPercent', section: 'contextWindow', jsonKey: 'compactionTargetPercent', kind: 'nonNullNumber', dbDefault: 30 },
    { col: 'ConversationSummaryPromptID', section: 'contextWindow', jsonKey: 'summaryPromptID', kind: 'nullableString', dbDefault: null },
];

function applyLegacyValueToSection(
    sectionObj: Record<string, unknown>,
    spec: LegacyFieldSpecBase,
    legacyVal: unknown
): void {
    const strOrNull: string | null = typeof legacyVal === 'string' ? legacyVal : null;
    if (spec.kind === 'jsonRecord') {
        sectionObj[spec.jsonKey] = parseJsonRecord(strOrNull);
        return;
    }
    if (spec.kind === 'nonNullJsonStringArray' || spec.kind === 'nullableJsonStringArray') {
        assignLegacyJsonStringArrayToRecord(sectionObj, spec.jsonKey, strOrNull);
        return;
    }
    sectionObj[spec.jsonKey] = legacyVal;
}

function buildConfigurationFromLegacyFieldsCore<TLegacy extends object>(
    row: Partial<TLegacy>,
    specs: ReadonlyArray<LegacyFieldSpec<TLegacy>>
): IAgentConfiguration {
    const cfg: Record<string, Record<string, unknown>> = {};
    for (const spec of specs) {
        const legacyVal = row[spec.col];
        if (legacyVal === undefined) {
            continue;
        }
        const sectionObj = cfg[spec.section] ?? {};
        applyLegacyValueToSection(sectionObj, spec, legacyVal);
        if (Object.keys(sectionObj).length > 0) {
            cfg[spec.section] = sectionObj;
        }
    }
    return Object.assign<IAgentConfiguration, Record<string, Record<string, unknown>>>({}, cfg);
}

/**
 * Extracts a clean `IAgentConfiguration` snapshot from an `AIAgent` row's legacy columns
 * (used for dual-read fallback when `Configuration` is NULL or partial).
 */
export function BuildAgentConfigurationFromLegacyFields(
    row: Partial<LegacyAIAgentConfigColumns>
): IAgentConfiguration {
    return buildConfigurationFromLegacyFieldsCore(row, AGENT_LEGACY_FIELD_SPECS);
}

/**
 * True when `configuration` has the key that mirrors the legacy column `field`, an explicit `null` included.
 *
 * @param value The column's value, used to find the key it maps to.
 */
export function AgentConfigurationHasLegacyField<K extends keyof LegacyAIAgentConfigColumns>(
    configuration: IAgentConfiguration | null,
    field: K,
    value: LegacyAIAgentConfigColumns[K]
): boolean {
    if (!configuration) {
        return false;
    }
    const column: Partial<LegacyAIAgentConfigColumns> = {};
    column[field] = value;
    const sections = new Map<string, unknown>(Object.entries(configuration));
    return Object.entries(BuildAgentConfigurationFromLegacyFields(column)).some(([section, mirrored]) => {
        const stored = new Map<string, unknown>(Object.entries(sections.get(section) ?? {}));
        return Object.keys(mirrored ?? {}).some((key) => stored.get(key) !== undefined);
    });
}

/**
 * Extracts an `IAgentConfiguration` snapshot from an `AIAgentType` row's 7 legacy columns.
 */
export function BuildAgentTypeConfigurationFromLegacyFields(
    row: Partial<LegacyAIAgentTypeConfigColumns>
): IAgentConfiguration {
    return buildConfigurationFromLegacyFieldsCore(row, AGENT_TYPE_LEGACY_FIELD_SPECS);
}

/**
 * Result of bidirectional dirty-field sync between `Configuration` JSON and legacy columns.
 */
export interface BidirectionalConfigSyncResult<TLegacy extends object> {
    /** Updated JSON string for `Configuration` / `DefaultAgentConfiguration` (or `null` if unchanged/empty). */
    ConfigurationJson: string | null;
    /** Whether `ConfigurationJson` should be written back to the entity's JSON column. */
    ShouldUpdateConfiguration: boolean;
    /** Partial legacy-column mutations to write back when `Configuration` was dirty. */
    LegacyColumnUpdates: Partial<TLegacy>;
}

type FieldValidationRule =
    | { readonly key: string; readonly kind: 'bool' }
    | { readonly key: string; readonly kind: 'str' }
    | { readonly key: string; readonly kind: 'strArray' }
    | { readonly key: string; readonly kind: 'plainObj' }
    | { readonly key: string; readonly kind: 'enum'; readonly allowed: readonly string[] }
    | { readonly key: string; readonly kind: 'num'; readonly min?: number; readonly max?: number; readonly integer?: boolean };

interface SectionValidationSpec {
    readonly section: ConfigSectionName | 'instantiation';
    readonly rules: ReadonlyArray<FieldValidationRule>;
}

interface ValidationIssueContext {
    readonly fieldLabel: string;
    readonly section: string;
    readonly errors: string[];
}

const SECTION_VALIDATION_SPECS: ReadonlyArray<SectionValidationSpec> = [
    {
        section: 'execution',
        rules: [
            { key: 'modelSelectionMode', kind: 'enum', allowed: ['Agent', 'Agent Type'] },
            { key: 'defaultPromptEffortLevel', kind: 'num', min: 0, max: 100, integer: true },
            { key: 'chatHandlingOption', kind: 'enum', allowed: ['Consult', 'Failed', 'Retry', 'Success'] },
            { key: 'supportsPlanMode', kind: 'bool' },
            { key: 'requirePlanMode', kind: 'bool' },
            { key: 'declareActionsAsNativeTools', kind: 'bool' },
        ],
    },
    {
        section: 'contextWindow',
        rules: [
            { key: 'enableCompression', kind: 'bool' },
            { key: 'compressionMessageThreshold', kind: 'num', min: 1, integer: true },
            { key: 'compressionPromptID', kind: 'str' },
            { key: 'compressionMessageRetentionCount', kind: 'num', min: 0, integer: true },
            { key: 'maxTokens', kind: 'num', min: 1, integer: true },
            { key: 'compactionTriggerPercent', kind: 'num', min: 0, max: 100 },
            { key: 'compactionTargetPercent', kind: 'num', min: 0, max: 100 },
            { key: 'summaryPromptID', kind: 'str' },
        ],
    },
    {
        section: 'memory',
        rules: [
            { key: 'injectNotes', kind: 'bool' },
            { key: 'maxNotesToInject', kind: 'num', min: 0, integer: true },
            { key: 'noteInjectionStrategy', kind: 'enum', allowed: ['All', 'Recent', 'Relevant'] },
            { key: 'injectExamples', kind: 'bool' },
            { key: 'maxExamplesToInject', kind: 'num', min: 0, integer: true },
            { key: 'exampleInjectionStrategy', kind: 'enum', allowed: ['Rated', 'Recent', 'Semantic'] },
            { key: 'noteRetentionDays', kind: 'num', min: 0, integer: true },
            { key: 'exampleRetentionDays', kind: 'num', min: 0, integer: true },
            { key: 'autoArchiveEnabled', kind: 'bool' },
            { key: 'allowMemoryWrite', kind: 'bool' },
            { key: 'reranker', kind: 'plainObj' },
        ],
    },
    {
        section: 'payload',
        rules: [
            { key: 'downstreamPaths', kind: 'strArray' },
            { key: 'upstreamPaths', kind: 'strArray' },
            { key: 'selfReadPaths', kind: 'strArray' },
            { key: 'selfWritePaths', kind: 'strArray' },
            { key: 'scope', kind: 'str' },
            { key: 'startingValidationSchema', kind: 'str' },
            { key: 'startingValidationMode', kind: 'enum', allowed: ['Fail', 'Warn'] },
            { key: 'finalValidationSchema', kind: 'str' },
            { key: 'finalValidationMode', kind: 'enum', allowed: ['Fail', 'Retry', 'Warn'] },
            { key: 'finalValidationMaxRetries', kind: 'num', min: 0, integer: true },
        ],
    },
    {
        section: 'subAgentExecution',
        rules: [
            { key: 'mode', kind: 'enum', allowed: ['Parallel', 'Sequential'] },
            { key: 'minExecutionsPerRun', kind: 'num', min: 0, integer: true },
            { key: 'maxExecutionsPerRun', kind: 'num', min: 1, integer: true },
            { key: 'maxConsultRounds', kind: 'num', min: 0, integer: true },
        ],
    },
    {
        section: 'attachments',
        rules: [
            { key: 'messageMode', kind: 'enum', allowed: ['All', 'Bookend', 'Latest', 'None'] },
            { key: 'maxMessages', kind: 'num', min: 0, integer: true },
            { key: 'rootPath', kind: 'str' },
            { key: 'inlineStorageThresholdBytes', kind: 'num', min: 0, integer: true },
            { key: 'acceptUnregisteredFiles', kind: 'bool' },
        ],
    },
    {
        section: 'artifacts',
        rules: [
            { key: 'creationMode', kind: 'enum', allowed: ['Always', 'Never', 'System Only'] },
            { key: 'defaultArtifactTypeID', kind: 'str' },
        ],
    },
    {
        section: 'scope',
        rules: [
            { key: 'searchScopeAccess', kind: 'enum', allowed: ['All', 'Assigned', 'None'] },
            { key: 'secondaryScopeConfig', kind: 'plainObj' },
        ],
    },
    {
        section: 'skills',
        rules: [{ key: 'activationMode', kind: 'enum', allowed: ['Auto', 'RequestedOnly'] }],
    },
    {
        section: 'clientTools',
        rules: [{ key: 'allowEphemeral', kind: 'bool' }],
    },
    {
        section: 'recording',
        rules: [{ key: 'defaultMode', kind: 'enum', allowed: ['Audio', 'AudioVideo', 'None'] }],
    },
    {
        section: 'instantiation',
        rules: [
            { key: 'suggestedNames', kind: 'strArray' },
            { key: 'suggestedIcons', kind: 'strArray' },
            { key: 'suggestedPersonaNames', kind: 'strArray' },
            { key: 'maxInstancesPerUser', kind: 'num', min: 1, integer: true },
            { key: 'onboardingGreeting', kind: 'str' },
        ],
    },
];

function fieldPathPrefix(ctx: ValidationIssueContext, key: string): string {
    return `${ctx.fieldLabel}.${ctx.section}.${key}`;
}

function validateNumberField(
    ctx: ValidationIssueContext,
    val: unknown,
    rule: Extract<FieldValidationRule, { kind: 'num' }>
): void {
    const path = fieldPathPrefix(ctx, rule.key);
    if (typeof val !== 'number' || !Number.isFinite(val)) {
        ctx.errors.push(`${path} must be a finite number or null.`);
        return;
    }
    if (rule.integer && !Number.isInteger(val)) {
        ctx.errors.push(`${path} must be an integer (got ${val}).`);
    }
    if (rule.min !== undefined && val < rule.min) {
        ctx.errors.push(`${path} must be >= ${rule.min} (got ${val}).`);
    }
    if (rule.max !== undefined && val > rule.max) {
        ctx.errors.push(`${path} must be <= ${rule.max} (got ${val}).`);
    }
}

function validatePrimitiveField(
    ctx: ValidationIssueContext,
    val: unknown,
    key: string,
    expectedType: 'boolean' | 'string'
): void {
    if (typeof val !== expectedType) {
        ctx.errors.push(`${fieldPathPrefix(ctx, key)} must be a ${expectedType} or null.`);
    }
}

function validateEnumField(
    ctx: ValidationIssueContext,
    val: unknown,
    key: string,
    allowed: readonly string[]
): void {
    if (typeof val !== 'string' || !allowed.includes(val)) {
        ctx.errors.push(
            `${fieldPathPrefix(ctx, key)} must be one of [${allowed.join(', ')}] or null (got '${String(val)}').`
        );
    }
}

function validateStringArrayField(ctx: ValidationIssueContext, val: unknown, key: string): void {
    if (!Array.isArray(val) || !val.every((item) => typeof item === 'string')) {
        ctx.errors.push(`${fieldPathPrefix(ctx, key)} must be an array of strings or null.`);
    }
}

function validatePlainObjectField(ctx: ValidationIssueContext, val: unknown, key: string): void {
    if (!IsPlainObject(val)) {
        ctx.errors.push(`${fieldPathPrefix(ctx, key)} must be a JSON object or null.`);
    }
}

function dispatchFieldValidation(ctx: ValidationIssueContext, val: unknown, rule: FieldValidationRule): void {
    switch (rule.kind) {
        case 'num':
            validateNumberField(ctx, val, rule);
            return;
        case 'bool':
            validatePrimitiveField(ctx, val, rule.key, 'boolean');
            return;
        case 'str':
            validatePrimitiveField(ctx, val, rule.key, 'string');
            return;
        case 'enum':
            validateEnumField(ctx, val, rule.key, rule.allowed);
            return;
        case 'strArray':
            validateStringArrayField(ctx, val, rule.key);
            return;
        case 'plainObj':
            validatePlainObjectField(ctx, val, rule.key);
            return;
    }
}

function validateSectionFields(
    spec: SectionValidationSpec,
    sectionObj: { [key: string]: unknown },
    fieldLabel: string,
    errors: string[]
): void {
    const ctx: ValidationIssueContext = { fieldLabel, section: spec.section, errors };
    for (const rule of spec.rules) {
        const val = sectionObj[rule.key];
        if (val !== undefined && val !== null) {
            dispatchFieldValidation(ctx, val, rule);
        }
    }
}

function validateHelperPluginSeam(seamVal: unknown, itemPath: string, errors: string[]): void {
    if (typeof seamVal !== 'string' || seamVal.trim().length === 0) {
        errors.push(`${itemPath}.seam must be a non-empty string.`);
        return;
    }
    if (IsForbiddenMetadataHelperSeam(seamVal)) {
        errors.push(
            `${itemPath}.seam '${seamVal}' is code-only and cannot be configured via metadata helperPlugins.`
        );
        return;
    }
    if (!VALID_AGENT_HELPER_SEAMS.has(seamVal.trim())) {
        errors.push(
            `${itemPath}.seam '${seamVal}' is not a valid helper seam. ` +
            `Valid seams: ${Array.from(VALID_AGENT_HELPER_SEAMS).join(', ')}.`
        );
    }
}

function validateSingleHelperPlugin(
    rec: { [key: string]: unknown },
    itemPath: string,
    errors: string[]
): void {
    validateHelperPluginSeam(rec.seam, itemPath, errors);
    if (typeof rec.driverClass !== 'string' || rec.driverClass.trim().length === 0) {
        errors.push(`${itemPath}.driverClass must be a non-empty string.`);
    }
    if (rec.priority !== undefined && rec.priority !== null && (typeof rec.priority !== 'number' || !Number.isFinite(rec.priority))) {
        errors.push(`${itemPath}.priority must be a finite number.`);
    }
}

function validateSinglePersonalityPreset(
    pr: { [key: string]: unknown },
    itemPath: string,
    errors: string[]
): void {
    if (typeof pr.label !== 'string' || typeof pr.tone !== 'string' || typeof pr.speakingStyle !== 'string') {
        errors.push(`${itemPath} must have string label, tone, and speakingStyle.`);
    }
    if (pr.description !== undefined && typeof pr.description !== 'string') {
        errors.push(`${itemPath}.description must be a string.`);
    }
}

interface ObjectArrayValidationRule {
    readonly pathLabel: string;
    readonly notArraySuffix: string;
    readonly validateItem: (rec: { [key: string]: unknown }, itemPath: string, errors: string[]) => void;
}

function validateObjectArrayField(
    raw: unknown,
    rule: ObjectArrayValidationRule,
    errors: string[]
): void {
    if (raw === undefined || raw === null) {
        return;
    }
    if (!Array.isArray(raw)) {
        errors.push(`${rule.pathLabel} ${rule.notArraySuffix}`);
        return;
    }
    for (let i = 0; i < raw.length; i++) {
        const entry = raw[i];
        const itemPath = `${rule.pathLabel}[${i}]`;
        if (!IsPlainObject(entry)) {
            errors.push(`${itemPath} must be an object.`);
            continue;
        }
        rule.validateItem(entry, itemPath, errors);
    }
}

interface CrossFieldOrderSpec {
    readonly section: 'contextWindow' | 'subAgentExecution';
    readonly lowKey: string;
    readonly highKey: string;
    readonly comparator: '<' | '<=';
}

const CROSS_FIELD_ORDER_SPECS: ReadonlyArray<CrossFieldOrderSpec> = [
    { section: 'contextWindow', lowKey: 'compactionTargetPercent', highKey: 'compactionTriggerPercent', comparator: '<' },
    { section: 'subAgentExecution', lowKey: 'minExecutionsPerRun', highKey: 'maxExecutionsPerRun', comparator: '<=' },
];

function validateCrossFieldConstraints(obj: { [key: string]: unknown }, fieldLabel: string, errors: string[]): void {
    for (const spec of CROSS_FIELD_ORDER_SPECS) {
        const sec = obj[spec.section];
        if (!IsPlainObject(sec)) {
            continue;
        }
        const low = sec[spec.lowKey];
        const high = sec[spec.highKey];
        if (typeof low !== 'number' || typeof high !== 'number' || !Number.isFinite(low) || !Number.isFinite(high)) {
            continue;
        }
        const violated = spec.comparator === '<' ? low >= high : low > high;
        if (violated) {
            errors.push(
                `${fieldLabel}.${spec.section}.${spec.lowKey} (${low}) must be ${spec.comparator} ${spec.highKey} (${high}).`
            );
        }
    }
}

function validateTopLevelShapes(obj: { [key: string]: unknown }, fieldLabel: string, errors: string[]): void {
    const allowWidenVal = Object.prototype.hasOwnProperty.call(obj, 'allowWidenFromBase')
        ? obj.allowWidenFromBase
        : undefined;
    if (allowWidenVal !== undefined && allowWidenVal !== null && typeof allowWidenVal !== 'boolean') {
        errors.push(`${fieldLabel}.allowWidenFromBase must be a boolean or null.`);
    }
    for (const key of OBJECT_SECTION_KEYS) {
        const val = Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
        if (val !== undefined && val !== null && !IsPlainObject(val)) {
            errors.push(`${fieldLabel}.${String(key)} must be a JSON object or null.`);
        }
    }
}

/**
 * Validates raw `IAgentConfiguration` JSON syntax, forbidden prototype-pollution keys, root shape,
 * section shapes, enum value lists, string arrays, and numeric range bounds.
 * Returns an array of human-readable error strings (empty when absent or valid).
 */
export function ValidateAgentConfigurationJson(
    json: string | null | undefined,
    fieldLabel: string = 'Configuration'
): string[] {
    if (json === null || json === undefined || json.trim().length === 0) {
        return [];
    }
    const parsed = parseJsonWithError(json);
    if (parsed.errorMessage !== undefined) {
        return [`${fieldLabel} is not valid JSON: ${parsed.errorMessage}`];
    }
    if (!IsPlainObject(parsed.value)) {
        return [`${fieldLabel} must be a JSON object.`];
    }
    const errors: string[] = [];
    collectForbiddenKeys(parsed.value, fieldLabel, errors);

    const obj = parsed.value;
    validateTopLevelShapes(obj, fieldLabel, errors);
    validateObjectArrayField(
        Object.prototype.hasOwnProperty.call(obj, 'helperPlugins') ? obj.helperPlugins : undefined,
        {
            pathLabel: `${fieldLabel}.helperPlugins`,
            notArraySuffix: 'must be an array or null.',
            validateItem: validateSingleHelperPlugin,
        },
        errors
    );
    for (const spec of SECTION_VALIDATION_SPECS) {
        const sectionVal = obj[spec.section];
        if (IsPlainObject(sectionVal)) {
            validateSectionFields(spec, sectionVal, fieldLabel, errors);
        }
    }
    validateCrossFieldConstraints(obj, fieldLabel, errors);
    if (IsPlainObject(obj.instantiation)) {
        validateObjectArrayField(
            obj.instantiation.personalityPresets,
            {
                pathLabel: `${fieldLabel}.instantiation.personalityPresets`,
                notArraySuffix: 'must be an array.',
                validateItem: validateSinglePersonalityPreset,
            },
            errors
        );
    }
    if (IsPlainObject(obj.UserPolicySettingsSchema)) {
        errors.push(
            ...ValidateAgentUserPolicySettingsSchema(
                obj.UserPolicySettingsSchema,
                `${fieldLabel}.UserPolicySettingsSchema`
            )
        );
    }
    return errors;
}

const serializeOptionalJson = (val: unknown): { matched: boolean; value?: unknown } =>
    val !== undefined ? { matched: true, value: val ? JSON.stringify(val) : null } : { matched: false };

const LEGACY_VALUE_EXTRACTORS: Record<LegacyFieldSyncKind, (val: unknown) => { matched: boolean; value?: unknown }> = {
    boolean: (val) => (typeof val === 'boolean' ? { matched: true, value: val } : { matched: false }),
    nonNullEnum: (val) => (val != null ? { matched: true, value: val } : { matched: false }),
    nonNullNumber: (val) => (typeof val === 'number' ? { matched: true, value: val } : { matched: false }),
    nullableNumber: (val) => (val === null || typeof val === 'number' ? { matched: true, value: val } : { matched: false }),
    nullableString: (val) => (val === null || typeof val === 'string' ? { matched: true, value: val } : { matched: false }),
    jsonRecord: serializeOptionalJson,
    nullableJsonStringArray: serializeOptionalJson,
    nonNullJsonStringArray: (val) => (Array.isArray(val) ? { matched: true, value: JSON.stringify(val) } : { matched: false }),
};

function getSectionFieldValue(
    config: IAgentConfiguration | null,
    section: ConfigSectionName,
    jsonKey: string
): unknown {
    if (!config) {
        return undefined;
    }
    const sectionObj: unknown = config[section];
    if (!IsPlainObject(sectionObj)) {
        return undefined;
    }
    return Object.prototype.hasOwnProperty.call(sectionObj, jsonKey) ? sectionObj[jsonKey] : undefined;
}

function shouldResetLegacyColumn<TLegacy extends object>(
    spec: LegacyFieldSpec<TLegacy>,
    nextVal: unknown,
    prevVal: unknown,
    resetOnExplicitNullWithoutPrior: boolean
): boolean {
    const hadPriorJsonKey = prevVal !== undefined && prevVal !== null;
    if (spec.narrowOnly || !resetOnExplicitNullWithoutPrior) {
        return (nextVal === null || nextVal === undefined) && hadPriorJsonKey;
    }
    return nextVal === null || (nextVal === undefined && hadPriorJsonKey);
}

interface ApplyJsonToLegacyArgs<TLegacy extends object> {
    readonly parsedConfig: IAgentConfiguration | null;
    readonly prevConfig: IAgentConfiguration | null;
    readonly specs: ReadonlyArray<LegacyFieldSpec<TLegacy>>;
    readonly dirtyLegacyFields: ReadonlySet<keyof TLegacy>;
    readonly resetOnExplicitNullWithoutPrior: boolean;
    readonly legacyUpdates: Partial<TLegacy>;
}

function applyConfigJsonToLegacyUpdates<TLegacy extends object>(args: ApplyJsonToLegacyArgs<TLegacy>): void {
    const { parsedConfig, prevConfig, specs, dirtyLegacyFields, resetOnExplicitNullWithoutPrior, legacyUpdates } = args;
    for (const spec of specs) {
        if (dirtyLegacyFields.has(spec.col)) {
            continue;
        }
        const nextVal = getSectionFieldValue(parsedConfig, spec.section, spec.jsonKey);
        const extracted = LEGACY_VALUE_EXTRACTORS[spec.kind](nextVal);
        if (extracted.matched) {
            legacyUpdates[spec.col] = extracted.value as TLegacy[keyof TLegacy];
            continue;
        }
        const prevVal = getSectionFieldValue(prevConfig, spec.section, spec.jsonKey);
        if (shouldResetLegacyColumn(spec, nextVal, prevVal, resetOnExplicitNullWithoutPrior)) {
            legacyUpdates[spec.col] = spec.dbDefault;
        }
    }
}

interface SyncConfigCoreArgs<TLegacy extends object> {
    readonly isNewRecord: boolean;
    readonly configurationJson: string | null | undefined;
    readonly previousConfigurationJson: string | null | undefined;
    readonly configurationDirty: boolean;
    readonly legacyValues: Partial<TLegacy>;
    readonly dirtyLegacyFields: ReadonlySet<keyof TLegacy>;
    readonly specs: ReadonlyArray<LegacyFieldSpec<TLegacy>>;
    readonly resetOnExplicitNullWithoutPrior: boolean;
    readonly buildFromLegacy: (row: Partial<TLegacy>) => IAgentConfiguration;
}

interface ApplyDirtyLegacyArgs<TLegacy extends object> {
    readonly parsedConfig: IAgentConfiguration | null;
    readonly configurationJson: string | null | undefined;
    readonly legacyValues: Partial<TLegacy>;
    readonly dirtyLegacyFields: ReadonlySet<keyof TLegacy>;
    readonly buildFromLegacy: (row: Partial<TLegacy>) => IAgentConfiguration;
}

function applyDirtyLegacyToConfiguration<TLegacy extends object>(
    args: ApplyDirtyLegacyArgs<TLegacy>
): { configurationJson: string | null; shouldUpdate: boolean } {
    const dirtySubset: Partial<TLegacy> = {};
    for (const key of args.dirtyLegacyFields) {
        if (args.legacyValues[key] !== undefined) {
            dirtySubset[key] = args.legacyValues[key];
        }
    }
    const patchFromLegacy = args.buildFromLegacy(dirtySubset);
    const merged = DeepMergeAgentConfigurations(args.parsedConfig ?? {}, patchFromLegacy);
    const serialized = Object.keys(merged).length > 0 ? JSON.stringify(merged) : null;
    return {
        configurationJson: serialized,
        shouldUpdate: serialized !== (args.configurationJson ?? null),
    };
}

function syncLegacyColumnsAndConfigCore<TLegacy extends object>(
    args: SyncConfigCoreArgs<TLegacy>
): BidirectionalConfigSyncResult<TLegacy> {
    const {
        isNewRecord,
        configurationJson,
        previousConfigurationJson,
        configurationDirty,
        legacyValues,
        dirtyLegacyFields,
        specs,
        resetOnExplicitNullWithoutPrior,
        buildFromLegacy,
    } = args;
    const hasRawJson = typeof configurationJson === 'string' && configurationJson.trim().length > 0;
    const parsedConfig = ParseAgentConfiguration(configurationJson);
    const prevConfig = ParseAgentConfiguration(previousConfigurationJson);
    const legacyUpdates: Partial<TLegacy> = {};

    // Never destroy non-empty malformed JSON on a legacy-column edit; ValidateAsync rejects it cleanly.
    if (hasRawJson && !parsedConfig) {
        return {
            ConfigurationJson: configurationJson ?? null,
            ShouldUpdateConfiguration: false,
            LegacyColumnUpdates: legacyUpdates,
        };
    }

    if (configurationDirty || isNewRecord) {
        applyConfigJsonToLegacyUpdates({
            parsedConfig,
            prevConfig,
            specs,
            dirtyLegacyFields,
            resetOnExplicitNullWithoutPrior,
            legacyUpdates,
        });
    }

    if (dirtyLegacyFields.size > 0) {
        const updated = applyDirtyLegacyToConfiguration({
            parsedConfig,
            configurationJson,
            legacyValues,
            dirtyLegacyFields,
            buildFromLegacy,
        });
        return {
            ConfigurationJson: updated.configurationJson,
            ShouldUpdateConfiguration: updated.shouldUpdate,
            LegacyColumnUpdates: legacyUpdates,
        };
    }

    return {
        ConfigurationJson: configurationJson ?? null,
        ShouldUpdateConfiguration: false,
        LegacyColumnUpdates: legacyUpdates,
    };
}

/**
 * Pure bidirectional dirty-field sync core for `MJAIAgentEntityServer.Save()`:
 *
 * - If `Configuration` is dirty (and a legacy column is NOT dirty), JSON values write through
 *   to the corresponding legacy columns (resetting non-security NOT NULL columns to their schema
 *   defaults on explicit `null` or removal, and resetting narrow-only security columns only when
 *   the key was previously set in `PreviousConfigurationJson`) so older v6.x readers stay consistent.
 * - If any legacy column IS dirty, each dirty legacy column writes its value into the
 *   corresponding `Configuration` section so legacy writers never drift from `Configuration`.
 * - Non-empty malformed `Configuration` JSON is NEVER overwritten silently (validation rejects it).
 * - On create (`IsNewRecord === true`), ONLY caller-dirty legacy fields are written into
 *   `Configuration` so untouched DB defaults are never frozen as explicit overrides.
 */
export function SyncAgentLegacyColumnsAndConfiguration(args: {
    IsNewRecord: boolean;
    ConfigurationJson: string | null | undefined;
    PreviousConfigurationJson?: string | null | undefined;
    ConfigurationDirty: boolean;
    LegacyValues: Partial<LegacyAIAgentConfigColumns>;
    DirtyLegacyFields: ReadonlySet<keyof LegacyAIAgentConfigColumns>;
}): BidirectionalConfigSyncResult<LegacyAIAgentConfigColumns> {
    return syncLegacyColumnsAndConfigCore({
        isNewRecord: args.IsNewRecord,
        configurationJson: args.ConfigurationJson,
        previousConfigurationJson: args.PreviousConfigurationJson,
        configurationDirty: args.ConfigurationDirty,
        legacyValues: args.LegacyValues,
        dirtyLegacyFields: args.DirtyLegacyFields,
        specs: AGENT_LEGACY_FIELD_SPECS,
        resetOnExplicitNullWithoutPrior: true,
        buildFromLegacy: BuildAgentConfigurationFromLegacyFields,
    });
}

/**
 * Pure bidirectional dirty-field sync core for `MJAIAgentTypeEntityServer.Save()` across
 * `DefaultAgentConfiguration` and the 7 legacy context-window columns on `AIAgentType`.
 */
export function SyncAgentTypeLegacyColumnsAndConfiguration(args: {
    IsNewRecord: boolean;
    DefaultAgentConfigurationJson: string | null | undefined;
    PreviousDefaultAgentConfigurationJson?: string | null | undefined;
    DefaultAgentConfigurationDirty: boolean;
    LegacyValues: Partial<LegacyAIAgentTypeConfigColumns>;
    DirtyLegacyFields: ReadonlySet<keyof LegacyAIAgentTypeConfigColumns>;
}): BidirectionalConfigSyncResult<LegacyAIAgentTypeConfigColumns> {
    return syncLegacyColumnsAndConfigCore({
        isNewRecord: args.IsNewRecord,
        configurationJson: args.DefaultAgentConfigurationJson,
        previousConfigurationJson: args.PreviousDefaultAgentConfigurationJson,
        configurationDirty: args.DefaultAgentConfigurationDirty,
        legacyValues: args.LegacyValues,
        dirtyLegacyFields: args.DirtyLegacyFields,
        specs: AGENT_TYPE_LEGACY_FIELD_SPECS,
        resetOnExplicitNullWithoutPrior: false,
        buildFromLegacy: BuildAgentTypeConfigurationFromLegacyFields,
    });
}
