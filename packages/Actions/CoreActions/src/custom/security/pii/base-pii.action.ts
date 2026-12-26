/**
 * Shared thin base class for MemberJunction PII Protection Core Actions.
 *
 * Delegates all detection, redaction, vaulting, and `MJ: Redaction Modes` plugin resolution
 * to `@memberjunction/pii-protection-mj` and `@memberjunction/pii-protection`.
 */

import { ActionParam, type ActionResultSimple, type RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import {
    IsValidPIIPolicyProfile,
    type PIIEntityType,
    type PIIOperatorConfig,
    type PIIPolicyProfile,
    PIIStage2FailedClosedError,
    type PIIStage2Mode,
    ValidateStage2ModeForPolicy,
} from '@memberjunction/pii-protection';
import {
    FormatInvalidPIIEntityTypesMessage,
    MJPIIProtectionEngine,
    NormalizeAndValidatePIIEntityType,
    NormalizeAndValidatePIIEntityTypes,
    PIIVaultAccessDeniedError,
    PIIVaultExpiredError,
    PIIVaultStorageNotConfiguredError,
} from '@memberjunction/pii-protection-mj';

const CANONICAL_STAGE2_MODES: Readonly<Record<string, PIIStage2Mode>> = {
    off: 'Off',
    ambiguousonly: 'AmbiguousOnly',
    always: 'Always',
};

/**
 * Abstract base action for PII Protection actions (`Detect PII`, `Redact Text`,
 * `Rehydrate Redacted Text`, `Scrub Structured Data`).
 */
export abstract class BasePIIAction extends BaseAction {
    protected GetEngine(): MJPIIProtectionEngine {
        return MJPIIProtectionEngine.Instance;
    }

    protected GetRawParam(params: RunActionParams, name: string): unknown {
        const lower = name.toLowerCase();
        const found = params.Params.find((p) => p.Name.trim().toLowerCase() === lower);
        return found?.Value;
    }

    protected GetStringParam(params: RunActionParams, name: string): string | undefined {
        const raw = this.GetRawParam(params, name);
        if (raw === undefined || raw === null) {
            return undefined;
        }
        const str = String(raw);
        return str.length > 0 ? str : undefined;
    }

    protected GetTrimmedStringParam(params: RunActionParams, name: string): string | undefined {
        const str = this.GetStringParam(params, name);
        const trimmed = str?.trim();
        return trimmed && trimmed.length > 0 ? trimmed : undefined;
    }

    protected GetNumberParam(params: RunActionParams, name: string): number | undefined {
        const raw = this.GetRawParam(params, name);
        if (raw === undefined || raw === null || raw === '') {
            return undefined;
        }
        const num = Number(raw);
        return Number.isFinite(num) ? num : undefined;
    }

    protected GetBooleanParam(params: RunActionParams, name: string, defaultValue: boolean): boolean {
        const raw = this.GetRawParam(params, name);
        if (raw === undefined || raw === null) {
            return defaultValue;
        }
        if (typeof raw === 'boolean') {
            return raw;
        }
        const normalized = String(raw).trim().toLowerCase();
        if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
            return true;
        }
        if (normalized === 'false' || normalized === '0' || normalized === 'no') {
            return false;
        }
        return defaultValue;
    }

    protected GetStringArrayParam(params: RunActionParams, name: string): string[] | undefined {
        const raw = this.GetRawParam(params, name);
        if (raw === undefined || raw === null) {
            return undefined;
        }
        if (Array.isArray(raw)) {
            return raw.map((item) => String(item).trim()).filter((s) => s.length > 0);
        }
        if (typeof raw === 'string') {
            const trimmed = raw.trim();
            if (trimmed.length === 0) {
                return undefined;
            }
            if (trimmed.startsWith('[')) {
                try {
                    const parsed = JSON.parse(trimmed) as unknown;
                    if (Array.isArray(parsed)) {
                        return parsed.map((item) => String(item).trim()).filter((s) => s.length > 0);
                    }
                } catch {
                    // Fall through to comma-separated parsing
                }
            }
            return trimmed.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
        }
        return undefined;
    }

    protected GetObjectParam<T>(params: RunActionParams, name: string): T | undefined {
        const raw = this.GetRawParam(params, name);
        if (raw === undefined || raw === null) {
            return undefined;
        }
        if (typeof raw === 'string') {
            const trimmed = raw.trim();
            if (trimmed.length === 0) {
                return undefined;
            }
            try {
                return JSON.parse(trimmed) as T;
            } catch {
                return undefined;
            }
        }
        return raw as T;
    }

    protected ParseProfileParam(params: RunActionParams): { Profile?: PIIPolicyProfile; Error?: ActionResultSimple } {
        const raw = this.GetTrimmedStringParam(params, 'Profile');
        if (!raw) {
            return {};
        }
        if (!IsValidPIIPolicyProfile(raw)) {
            return {
                Error: {
                    Success: false,
                    ResultCode: 'INVALID_PROFILE',
                    Message: `Invalid PII policy profile '${raw}'. Expected one of: StructuredPII, CredentialsOnly, EnterpriseNER, HIPAA_SafeHarbor, PCIDSS.`,
                },
            };
        }
        return { Profile: raw };
    }

    protected ParseStage2ModeParam(
        params: RunActionParams,
        profile?: PIIPolicyProfile,
        entityTypes?: readonly PIIEntityType[]
    ): { EnableStage2?: PIIStage2Mode; Error?: ActionResultSimple } {
        const raw = this.GetTrimmedStringParam(params, 'EnableStage2');
        if (!raw) {
            return {};
        }
        const canonical = CANONICAL_STAGE2_MODES[raw.toLowerCase()];
        if (!canonical) {
            return {
                Error: {
                    Success: false,
                    ResultCode: 'INVALID_STAGE2_MODE',
                    Message: `Invalid EnableStage2 value '${raw}'. Expected one of: Off, AmbiguousOnly, Always.`,
                },
            };
        }
        const policyError = ValidateStage2ModeForPolicy(canonical, profile ?? 'StructuredPII', entityTypes);
        if (policyError) {
            return {
                Error: {
                    Success: false,
                    ResultCode: 'INVALID_STAGE2_MODE',
                    Message: policyError,
                },
            };
        }
        return { EnableStage2: canonical };
    }

    protected ParseEntityTypesParam(
        params: RunActionParams,
        paramName: string = 'EntityTypes',
        options?: { PreserveEmptyArray?: boolean }
    ): { EntityTypes?: PIIEntityType[]; Error?: ActionResultSimple } {
        const list = this.GetStringArrayParam(params, paramName);
        if (list === undefined) {
            return {};
        }
        if (list.length === 0) {
            return options?.PreserveEmptyArray ? { EntityTypes: [] } : {};
        }
        const registered = this.GetEngine().GetRegisteredEntityTypes();
        const { Valid, Invalid } = NormalizeAndValidatePIIEntityTypes(list, registered);
        if (Invalid.length > 0) {
            return {
                Error: {
                    Success: false,
                    ResultCode: 'INVALID_ENTITY_TYPE',
                    Message: FormatInvalidPIIEntityTypesMessage(paramName, Invalid),
                },
            };
        }
        return { EntityTypes: Valid };
    }

    protected ParseEntityOperatorsParam(
        params: RunActionParams
    ): { EntityOperators?: Partial<Record<PIIEntityType, PIIOperatorConfig>>; Error?: ActionResultSimple } {
        const raw = this.GetRawParam(params, 'EntityOperators');
        if (raw === undefined || raw === null) {
            return {};
        }

        let parsedObj: unknown;
        if (typeof raw === 'string') {
            const trimmed = raw.trim();
            if (trimmed.length === 0) {
                return {};
            }
            try {
                parsedObj = JSON.parse(trimmed) as unknown;
            } catch (err) {
                const detail = err instanceof Error ? err.message : String(err);
                return {
                    Error: {
                        Success: false,
                        ResultCode: 'INVALID_ENTITY_OPERATORS',
                        Message: `Parameter 'EntityOperators' is not valid JSON: ${detail}`,
                    },
                };
            }
        } else {
            parsedObj = raw;
        }

        if (!parsedObj || typeof parsedObj !== 'object' || Array.isArray(parsedObj)) {
            return {
                Error: {
                    Success: false,
                    ResultCode: 'INVALID_ENTITY_OPERATORS',
                    Message: "Parameter 'EntityOperators' must be a JSON object mapping PIIEntityType keys to operator configs.",
                },
            };
        }

        const registered = this.GetEngine().GetRegisteredEntityTypes();
        const normalized: Partial<Record<PIIEntityType, PIIOperatorConfig>> = {};
        const invalidKeys: string[] = [];

        for (const [key, value] of Object.entries(parsedObj as Record<string, unknown>)) {
            const canonicalKey = NormalizeAndValidatePIIEntityType(key, registered);
            if (!canonicalKey) {
                invalidKeys.push(key);
                continue;
            }
            if (!value || typeof value !== 'object' || Array.isArray(value)) {
                return {
                    Error: {
                        Success: false,
                        ResultCode: 'INVALID_ENTITY_OPERATORS',
                        Message: `EntityOperators['${key}'] must be an object with a non-empty string 'Type' property.`,
                    },
                };
            }
            const cfg = value as Record<string, unknown>;
            if (typeof cfg['Type'] !== 'string' || cfg['Type'].trim().length === 0) {
                return {
                    Error: {
                        Success: false,
                        ResultCode: 'INVALID_ENTITY_OPERATORS',
                        Message: `EntityOperators['${key}'].Type must be a non-empty redaction operator name.`,
                    },
                };
            }
            normalized[canonicalKey] = value as PIIOperatorConfig;
        }

        if (invalidKeys.length > 0) {
            return {
                Error: {
                    Success: false,
                    ResultCode: 'INVALID_ENTITY_TYPE',
                    Message: FormatInvalidPIIEntityTypesMessage('EntityOperators', invalidKeys),
                },
            };
        }

        return { EntityOperators: normalized };
    }

    protected AddOutputParam(params: RunActionParams, name: string, value: unknown): void {
        const lower = name.trim().toLowerCase();
        const existing = params.Params.find(
            (p) => (p.Type === 'Output' || p.Type === 'Both') && p.Name.trim().toLowerCase() === lower
        );
        if (existing) {
            existing.Value = value;
            return;
        }
        const out = new ActionParam();
        out.Name = name;
        out.Type = 'Output';
        out.Value = value;
        params.Params.push(out);
    }

    protected HandlePIIActionError(error: unknown, fallbackCode: string = 'OPERATION_FAILED'): ActionResultSimple {
        if (error instanceof PIIStage2FailedClosedError) {
            return {
                Success: false,
                ResultCode: 'STAGE2_FAILED_CLOSED',
                Message: error.message,
            };
        }
        if (error instanceof PIIVaultAccessDeniedError) {
            return {
                Success: false,
                ResultCode: 'VAULT_ACCESS_DENIED',
                Message: error.message,
            };
        }
        if (error instanceof PIIVaultExpiredError) {
            return {
                Success: false,
                ResultCode: 'VAULT_EXPIRED',
                Message: error.message,
            };
        }
        if (error instanceof PIIVaultStorageNotConfiguredError) {
            return {
                Success: false,
                ResultCode: 'VAULT_STORAGE_NOT_CONFIGURED',
                Message: error.message,
            };
        }
        const message = error instanceof Error ? error.message : String(error);
        if (message.startsWith('Unknown PII redaction operator') || message.startsWith('Active MJ: Redaction Modes record')) {
            return {
                Success: false,
                ResultCode: 'INVALID_MODE',
                Message: message,
            };
        }
        return {
            Success: false,
            ResultCode: fallbackCode,
            Message: message,
        };
    }
}
