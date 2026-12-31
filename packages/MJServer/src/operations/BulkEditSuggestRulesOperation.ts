/**
 * @fileoverview Server-side `BaseRemotableOperation` implementation for `BulkEdit.SuggestRules`
 * ("Just Ask for Bulk Edit").
 *
 * Enforces strict FLS privacy and human-in-the-loop safety:
 * - Authorizes `Bulk Edit: AI Assistant` + entity `CanUpdate` + active non-scope-limited principal
 * - Projects ONLY FLS-writable fields as targets and ONLY FLS-readable fields as sources (never sends
 *   denied-read columns to the LLM!)
 * - Constrains permitted rule `Source.Kind` values to the caller's live `Bulk Edit:*` capabilities
 * - Server-side AST + FLS validates EVERY generated rule via `EntityFieldRules.Validate()` before returning
 * - NEVER auto-applies or mutates any record!
 *
 * @module @memberjunction/server
 */

import { AIPromptParams } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { AIEngine } from '@memberjunction/aiengine';
import {
    BaseRemotableOperation,
    EntityFieldRules,
    type EntityInfo,
    type IMetadataProvider,
    type RemoteOpServerContext,
    UserInfo,
} from '@memberjunction/core';
import { BULK_EDIT_AUTH_NAMES } from '@memberjunction/core';
import {
    GetGlobalObjectStore,
    RegisterClass,
    type FieldRule,
    type FieldRuleSet,
} from '@memberjunction/global';
import {
    BULK_EDIT_SUGGEST_RULES_KEY,
    BuildEntityFieldEditEligibilityCache,
    BulkEditAuthPolicy,
    BulkEditSuggestRulesOperation,
    CanInlineEditField,
    type BulkEditSuggestRulesInput,
    type BulkEditSuggestRulesOutput,
} from '@memberjunction/viewing-core';
import { IsScopeLimitedPrincipal } from '../auth/scopeLimitedPrincipal.js';

const SUGGEST_RULES_PROMPT_NAME = 'Bulk Edit: Suggest Field Rules';
const MAX_SUGGEST_PROMPT_LENGTH = 8_000; // Caps natural-language prompt length to prevent oversized LLM requests
const TEST_RUNNER_STORE_KEY = '__MJ_BULK_EDIT_SUGGEST_RULES_RUNNER__';

/** Payload passed to the governed AI prompt runner (or test stub). */
export interface BulkEditSuggestPromptData {
    EntityName: string;
    AllowedSourceKinds: string[];
    WritableFieldsJson: string;
    ReadableFieldsJson: string;
    ExistingRuleSetJson: string;
    UserPrompt: string;
}

/** Injectable runner function type used by deterministic unit tests (zero LLM spend). */
export type BulkEditSuggestRulesRunnerFn = (
    data: BulkEditSuggestPromptData,
    user: UserInfo,
) => Promise<string>;

/** Overrides the prompt execution runner for unit tests; pass `null` to restore production `AIPromptRunner`. */
export function SetBulkEditSuggestRulesRunnerForTest(runner: BulkEditSuggestRulesRunnerFn | null): void {
    const store = GetGlobalObjectStore();
    if (runner === null) {
        delete store[TEST_RUNNER_STORE_KEY];
    } else {
        store[TEST_RUNNER_STORE_KEY] = runner;
    }
}

interface RawAiSuggestResponse {
    summary?: unknown;
    rules?: unknown;
    ruleExplanations?: unknown;
    warnings?: unknown;
}

function buildWritableFieldSchema(entityInfo: EntityInfo, user: UserInfo): Array<Record<string, unknown>> {
    const eligibility = BuildEntityFieldEditEligibilityCache(entityInfo, user);
    const out: Array<Record<string, unknown>> = [];
    for (const field of entityInfo.Fields) {
        if (!CanInlineEditField(eligibility, field.Name).editable) continue;
        const valueList = Array.isArray(field.EntityFieldValues)
            ? field.EntityFieldValues.map((v) => String(v.Value)).filter(Boolean)
            : [];
        out.push({
            Name: field.Name,
            DisplayName: field.DisplayNameOrName || field.Name,
            TSType: String(field.TSType ?? field.Type ?? 'string'),
            AllowsNull: field.AllowsNull,
            ...(field.Length > 0 ? { MaxLength: field.Length } : {}),
            ...(valueList.length > 0 ? { ValueList: valueList } : {}),
            ...(field.RelatedEntity ? { RelatedEntity: field.RelatedEntity } : {}),
        });
    }
    return out;
}

function buildReadableFieldSchema(entityInfo: EntityInfo, user: UserInfo): Array<Record<string, unknown>> {
    const deniedRead = typeof entityInfo.GetEffectiveDeniedReadFields === 'function'
        ? entityInfo.GetEffectiveDeniedReadFields(user)
        : new Set<string>();
    const out: Array<Record<string, unknown>> = [];
    for (const field of entityInfo.Fields) {
        if (deniedRead.has(field.Name.toLowerCase())) continue;
        out.push({
            Name: field.Name,
            DisplayName: field.DisplayNameOrName || field.Name,
            TSType: String(field.TSType ?? field.Type ?? 'string'),
        });
    }
    return out;
}

function resolveAllowedSourceKinds(
    entityInfo: EntityInfo,
    user: UserInfo,
    provider: IMetadataProvider,
): string[] {
    const caps = BulkEditAuthPolicy.ResolveCapabilities(entityInfo, user, provider);
    const allowed: string[] = ['static'];
    if (caps.CanUseRules) {
        allowed.push('field', 'formula', 'lookup');
    }
    if (caps.CanUseAiRules) {
        allowed.push('prompt');
    }
    return allowed;
}

function firstNonEmptyString(...candidates: readonly unknown[]): string {
    for (const candidate of candidates) {
        if (typeof candidate === 'string') {
            const trimmed = candidate.trim();
            if (trimmed.length > 0) return trimmed;
        }
    }
    return '';
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
}

/**
 * Normalizes minor LLM key-name variations (e.g. Flash-Lite emitting `Formula`, `Transform`, `Value`,
 * `Mode`, or lowercase `expression` on `formula`-kind rules) into canonical {@link FieldRule} objects
 * BEFORE running strict capability and `EntityFieldRules.Validate` checks.
 */
function normalizeRawAiRule(raw: unknown): FieldRule | null {
    const obj = asRecord(raw);
    if (!obj) return null;

    const targetField = firstNonEmptyString(obj['TargetField'], obj['targetField'], obj['Field'], obj['field']);
    if (!targetField) return null;

    const rawSource = asRecord(obj['Source']) ?? asRecord(obj['source']) ?? obj;
    const rawKind = firstNonEmptyString(
        rawSource['Kind'],
        rawSource['kind'],
        rawSource['Mode'],
        rawSource['mode'],
        obj['Mode'],
        obj['mode'],
    ).toLowerCase();
    if (!rawKind) return null;

    const condition = firstNonEmptyString(obj['Condition'], obj['condition']);
    const withCond = (source: FieldRule['Source']): FieldRule => ({
        TargetField: targetField,
        Source: source,
        ...(condition ? { Condition: condition } : {}),
    });

    switch (rawKind) {
        case 'static': {
            const value =
                rawSource['Value'] !== undefined
                    ? rawSource['Value']
                    : rawSource['value'] !== undefined
                      ? rawSource['value']
                      : obj['Value'] !== undefined
                        ? obj['Value']
                        : (obj['value'] ?? null);
            return withCond({ Kind: 'static', Value: value });
        }
        case 'formula': {
            const expression = firstNonEmptyString(
                rawSource['Expression'],
                rawSource['expression'],
                rawSource['Formula'],
                rawSource['formula'],
                rawSource['Transform'],
                rawSource['transform'],
                rawSource['Value'],
                rawSource['value'],
                obj['Expression'],
                obj['expression'],
                obj['Formula'],
                obj['formula'],
                obj['Transform'],
                obj['transform'],
                obj['Value'],
                obj['value'],
            );
            return withCond({ Kind: 'formula', Expression: expression });
        }
        case 'field': {
            const field = firstNonEmptyString(
                rawSource['Field'],
                rawSource['field'],
                rawSource['SourceField'],
                rawSource['sourceField'],
                obj['SourceField'],
                obj['sourceField'],
            );
            return withCond({ Kind: 'field', Field: field });
        }
        case 'lookup': {
            const lookup = (rawSource['Lookup'] ?? rawSource['lookup']) as Extract<FieldRule['Source'], { Kind: 'lookup' }>['Lookup'];
            return withCond({ Kind: 'lookup', Lookup: lookup });
        }
        case 'prompt': {
            const prompt = (rawSource['Prompt'] ?? rawSource['prompt']) as Extract<FieldRule['Source'], { Kind: 'prompt' }>['Prompt'];
            return withCond({ Kind: 'prompt', Prompt: prompt });
        }
        default:
            return withCond({ Kind: rawKind } as FieldRule['Source']);
    }
}

function parseJsonResponse(raw: string): RawAiSuggestResponse {
    const trimmed = raw.trim();
    const fenceMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
    const jsonText = fenceMatch ? fenceMatch[1] : trimmed;
    const parsed = JSON.parse(jsonText) as RawAiSuggestResponse;
    if (!parsed || typeof parsed !== 'object') {
        throw new Error('AI response was not a JSON object');
    }
    return parsed;
}

async function runGovernedPrompt(
    data: BulkEditSuggestPromptData,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<string> {
    const store = GetGlobalObjectStore();
    const override = store[TEST_RUNNER_STORE_KEY] as BulkEditSuggestRulesRunnerFn | undefined;
    if (override) {
        return override(data, user);
    }

    await AIEngine.Instance.Config(false, user, provider);
    const prompt = AIEngine.Instance.Prompts.find(
        (p) => p.Name.toLowerCase() === SUGGEST_RULES_PROMPT_NAME.toLowerCase(),
    );
    if (!prompt) {
        throw new Error(`Governed AI prompt '${SUGGEST_RULES_PROMPT_NAME}' is not configured in metadata.`);
    }

    const params = new AIPromptParams();
    params.prompt = prompt;
    const promptDataObj: Record<string, unknown> = { ...data };
    params.data = promptDataObj;
    params.contextUser = user;

    const result = await new AIPromptRunner().ExecutePrompt(params);
    if (!result.success || !result.result) {
        throw new Error(result.errorMessage ?? 'AI prompt execution failed.');
    }
    return typeof result.result === 'string' ? result.result : JSON.stringify(result.result);
}

/**
 * Server-side Remote Operation implementing `BulkEdit.SuggestRules`.
 */
@RegisterClass(BaseRemotableOperation, BULK_EDIT_SUGGEST_RULES_KEY)
export class BulkEditSuggestRulesServerOperation extends BulkEditSuggestRulesOperation {
    public override async GetScopeResourceIds(input: BulkEditSuggestRulesInput): Promise<string[]> {
        const EntityName = typeof input?.EntityName === 'string' ? input.EntityName.trim() : '';
        return EntityName.length > 0 ? [EntityName] : [];
    }

    protected override async Authorize(
        input: BulkEditSuggestRulesInput,
        user: UserInfo,
        context?: RemoteOpServerContext,
    ): Promise<boolean> {
        if (!user || !user.ID || user.IsActive === false) return false;
        if (IsScopeLimitedPrincipal(user)) return false;
        if (!input || typeof input.EntityName !== 'string' || input.EntityName.trim().length === 0) return false;
        if (typeof input.Prompt !== 'string' || input.Prompt.trim().length === 0) return false;
        if (input.Prompt.length > MAX_SUGGEST_PROMPT_LENGTH) return false;

        const provider = context?.provider;
        if (!provider) return false;

        return BulkEditAuthPolicy.HasAuthorization(user, BULK_EDIT_AUTH_NAMES.AiAssistant, provider);
    }

    protected override async InternalExecute(
        input: BulkEditSuggestRulesInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<BulkEditSuggestRulesOutput> {
        const entityInfo = provider.EntityByName(input.EntityName.trim());
        if (!entityInfo || entityInfo.AllowUpdateAPI === false || !entityInfo.GetUserPermisions(user).CanUpdate) {
            return {
                Success: false,
                RuleSet: { Rules: [] },
                RuleExplanations: [],
                Summary: '',
                Warnings: [],
                ErrorMessage: `Entity "${input.EntityName}" does not exist or cannot be updated by the current user.`,
            };
        }

        const writableFields = buildWritableFieldSchema(entityInfo, user);
        const readableFields = buildReadableFieldSchema(entityInfo, user);
        const allowedKinds = resolveAllowedSourceKinds(entityInfo, user, provider);

        const promptData: BulkEditSuggestPromptData = {
            EntityName: entityInfo.Name,
            AllowedSourceKinds: allowedKinds,
            WritableFieldsJson: JSON.stringify(writableFields, null, 2),
            ReadableFieldsJson: JSON.stringify(readableFields, null, 2),
            ExistingRuleSetJson: input.ExistingRuleSet?.Rules?.length
                ? JSON.stringify(input.ExistingRuleSet, null, 2)
                : '',
            UserPrompt: input.Prompt.trim(),
        };

        let parsed: RawAiSuggestResponse;
        try {
            const rawText = await runGovernedPrompt(promptData, user, provider);
            parsed = parseJsonResponse(rawText);
        } catch (err) {
            return {
                Success: false,
                RuleSet: { Rules: [] },
                RuleExplanations: [],
                Summary: '',
                Warnings: [],
                ErrorMessage: err instanceof Error ? err.message : String(err),
            };
        }

        return this.validateAndFilterResponse(parsed, entityInfo, allowedKinds, provider, user);
    }

    private validateAndFilterResponse(
        parsed: RawAiSuggestResponse,
        entityInfo: EntityInfo,
        allowedKinds: readonly string[],
        provider: IMetadataProvider,
        user: UserInfo,
    ): BulkEditSuggestRulesOutput {
        const allowedSet = new Set(allowedKinds);
        const rawRules = Array.isArray(parsed.rules) ? parsed.rules : [];
        const rawExplanations = Array.isArray(parsed.ruleExplanations)
            ? parsed.ruleExplanations.map((e) => String(e))
            : [];
        const warnings: string[] = Array.isArray(parsed.warnings)
            ? parsed.warnings.map((w) => String(w)).filter(Boolean)
            : [];

        const validRules: FieldRule[] = [];
        const validExplanations: string[] = [];

        rawRules.forEach((rawRule, index) => {
            const rule = normalizeRawAiRule(rawRule);
            if (!rule) {
                warnings.push(`Dropped malformed AI rule #${index + 1}.`);
                return;
            }
            if (!allowedSet.has(rule.Source.Kind)) {
                warnings.push(
                    `Dropped rule targeting '${rule.TargetField}': source kind '${rule.Source.Kind}' is not permitted for your role.`,
                );
                return;
            }

            // Server-side AST + FLS + metadata validation on every single AI-generated rule!
            const singleCheck = EntityFieldRules.Validate(entityInfo.Name, { Rules: [rule] }, provider, user);
            if (!singleCheck.Valid) {
                warnings.push(
                    `Dropped invalid rule targeting '${rule.TargetField}': ${singleCheck.Errors[0] ?? 'field or expression not allowed'}.`,
                );
                return;
            }

            validRules.push(rule);
            validExplanations.push(rawExplanations[index] ?? `Update ${rule.TargetField}`);
        });

        const summary = typeof parsed.summary === 'string' && parsed.summary.trim().length > 0
            ? parsed.summary.trim()
            : `Drafted ${validRules.length} validated rule(s) for dry-run review.`;

        return {
            Success: true,
            RuleSet: { Rules: validRules },
            RuleExplanations: validExplanations,
            Summary: summary,
            Warnings: warnings,
        };
    }
}

/** Ensures `BulkEdit.SuggestRules` `@RegisterClass` decorator is evaluated on server startup. */
export function LoadBulkEditSuggestRulesOperation(): void {
    void BulkEditSuggestRulesServerOperation;
}
