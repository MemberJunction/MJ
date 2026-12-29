/**
 * Platform-wide extensible `MJ: Redaction Modes` plugin base class (`BasePIIRedactionMode`).
 *
 * Every row in `__mj.RedactionMode` (`MJ: Redaction Modes`) names a `DriverClass` registered via
 * `@RegisterClass(BasePIIRedactionMode, '<DriverClass>')`. Subclasses bridge MJ metadata configuration
 * (`DefaultConfig` JSON) to L0 `IPIIRedactionOperator` implementations so custom customer-authored
 * redaction modes work across Actions, Feature Pipelines, ContentPipeline, and AI egress with zero
 * core code changes.
 */

import { RequiresSubclass, SafeJSONParse } from '@memberjunction/global';
import type {
    IPIIRedactionOperator,
    PIIOperatorApplyContext,
    PIIOperatorConfig,
} from '@memberjunction/pii-protection';

/** Parsed default configuration shape shared across built-in and custom redaction modes. */
export interface PIIRedactionModeDefaultConfig {
    Template?: string;
    MaskChar?: string;
    MaskVisibleTailChars?: number;
    HashSalt?: string;
    HashLength?: number;
    UnknownTokenBehavior?: 'KeepLiteral' | 'Redact';
    CustomConfig?: Record<string, unknown>;
}

/**
 * Abstract base class for all MemberJunction `MJ: Redaction Modes` plugin drivers.
 * Decorated with `@RequiresSubclass()` so `ClassFactory` never silently falls back to a hollow base.
 */
@RequiresSubclass()
export abstract class BasePIIRedactionMode {
    /** Canonical L0 operator name registered into `PIIRedactionOperatorRegistry`. */
    public abstract readonly OperatorName: string;

    /** Whether transformations produced by this mode can be reversed via a `PIIVault`. */
    public abstract readonly IsReversible: boolean;

    /** Optional human-readable description for diagnostics and registries. */
    public readonly Description?: string;

    /**
     * Converts this mode plugin (merged with optional `MJ: Redaction Modes.DefaultConfig` JSON)
     * into an L0 `IPIIRedactionOperator` ready for registration in `PIIRedactionOperatorRegistry`.
     */
    public abstract ToOperator(defaultConfigJson?: string | null): IPIIRedactionOperator;

    /**
     * Convenience direct-apply method delegating to this plugin's L0 operator.
     */
    public Apply(context: PIIOperatorApplyContext, defaultConfigJson?: string | null): string {
        const operator = this.ToOperator(defaultConfigJson);
        return operator.Apply(context);
    }

    /**
     * Safely parses `MJ: Redaction Modes.DefaultConfig` JSON into a plain object, returning `{}`
     * when null, empty, or malformed.
     */
    protected ParseDefaultConfig(defaultConfigJson?: string | null): PIIRedactionModeDefaultConfig {
        if (!defaultConfigJson || defaultConfigJson.trim().length === 0) {
            return {};
        }
        const parsed = SafeJSONParse<Record<string, unknown>>(defaultConfigJson);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return {};
        }
        return parsed as PIIRedactionModeDefaultConfig;
    }

    /**
     * Wraps an L0 operator with merged row-level `DefaultConfig` defaults from `MJ: Redaction Modes`,
     * letting explicit per-call `PIIOperatorConfig` options override row defaults.
     */
    protected WrapOperatorWithDefaults(
        baseOperator: IPIIRedactionOperator,
        defaultConfigJson?: string | null
    ): IPIIRedactionOperator {
        if (!defaultConfigJson || defaultConfigJson.trim().length === 0) {
            return baseOperator;
        }
        const defaults = this.ParseDefaultConfig(defaultConfigJson);
        return {
            Name: baseOperator.Name,
            IsReversible: baseOperator.IsReversible,
            Description: baseOperator.Description,
            Apply: (context: PIIOperatorApplyContext): string => {
                const mergedConfig = this.MergeOperatorConfig(defaults, context.Config);
                return baseOperator.Apply({
                    ...context,
                    Config: mergedConfig,
                });
            },
        };
    }

    /**
     * Merges mode-level default config with per-call `PIIOperatorConfig`, letting explicit per-call
     * options override row-level defaults.
     */
    protected MergeOperatorConfig(
        defaults: PIIRedactionModeDefaultConfig,
        callConfig: PIIOperatorConfig
    ): PIIOperatorConfig {
        const mergedCustomConfig =
            defaults.CustomConfig || callConfig.CustomConfig
                ? { ...(defaults.CustomConfig ?? {}), ...(callConfig.CustomConfig ?? {}) }
                : undefined;

        return {
            Type: callConfig.Type,
            Template: callConfig.Template ?? defaults.Template,
            MaskChar: callConfig.MaskChar ?? defaults.MaskChar,
            MaskVisibleTailChars: callConfig.MaskVisibleTailChars ?? defaults.MaskVisibleTailChars,
            HashSalt: callConfig.HashSalt ?? defaults.HashSalt,
            HashLength: callConfig.HashLength ?? defaults.HashLength,
            ...(mergedCustomConfig ? { CustomConfig: mergedCustomConfig } : {}),
        };
    }
}
