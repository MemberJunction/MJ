import type { IPIIDecisionModel } from '../decision/IPIIDecisionModel.js';
import { PIIProtectionEngine } from '../engine/PIIProtectionEngine.js';
import { GetProfileDefinition, IsSemanticEntityType, IsValidPIIEntityType, IsValidPIIPolicyProfile } from '../profiles.js';
import { PIIStage2FailedClosedError, type StructuredScrubOptions } from '../types.js';

/** Trusted host configuration for structured data leaving the application. */
export interface PIIScrubPolicyOptions extends Pick<StructuredScrubOptions,
    'Profile' | 'Mode' | 'EntityTypes' | 'AllowPaths' | 'ForceRedactPaths'> {
    /** A configured engine, including its default profile and model. */
    Engine?: PIIProtectionEngine;
    /** Supply a model directly when using the default engine. */
    Stage2Model?: IPIIDecisionModel;
}

/** The lower-camel-case form used by server configuration files. */
type ScrubSettings = {
    [K in keyof PIIScrubPolicyOptions as Uncapitalize<K>]: PIIScrubPolicyOptions[K];
} & { enabled?: boolean };

/** The requested policy cannot be honored by the configured detector. */
export class PIIPolicyConfigurationError extends Error {
    public readonly Code = 'PII_POLICY_CONFIGURATION_ERROR';

    constructor(reason: string) {
        super(`PII policy configuration error: ${reason}`);
        this.name = 'PIIPolicyConfigurationError';
    }
}

/** Validate a host-supplied decision model without cloning class instances or losing their methods. */
export function IsPIIDecisionModel(value: unknown): value is IPIIDecisionModel {
    return typeof value === 'object' && value !== null &&
        'Name' in value && typeof value.Name === 'string' &&
        'TrustTier' in value && typeof value.TrustTier === 'string' &&
        'SupportsCandidateVerification' in value && typeof value.SupportsCandidateVerification === 'boolean' &&
        'SupportsSpanExtraction' in value && typeof value.SupportsSpanExtraction === 'boolean';
}

/**
 * Validate a structured response policy before its operation starts. The general-purpose engine
 * permits Stage-1 fallback, but a response promising semantic redaction must never use that fallback.
 */
export class PIIScrubPolicy {
    private readonly engine: PIIProtectionEngine;
    private readonly options: StructuredScrubOptions;
    private readonly semantic: boolean;

    /** Disabled server settings do not create a detector or scan data. */
    public static FromSettings(settings?: ScrubSettings): PIIScrubPolicy | undefined {
        if (!settings?.enabled) return undefined;
        return new PIIScrubPolicy({
            Profile: settings.profile,
            Mode: settings.mode,
            EntityTypes: settings.entityTypes,
            AllowPaths: settings.allowPaths,
            ForceRedactPaths: settings.forceRedactPaths,
            Engine: settings.engine,
            Stage2Model: settings.stage2Model,
        });
    }

    constructor(policy: PIIScrubPolicyOptions) {
        if (policy.Engine && policy.Stage2Model) {
            throw new PIIPolicyConfigurationError('Supply either an engine or a Stage-2 decision model.');
        }
        this.engine = policy.Engine ?? new PIIProtectionEngine({ Stage2Model: policy.Stage2Model });
        const profile = policy.Profile === undefined ? this.engine.DefaultProfile : policy.Profile;
        if (typeof profile !== 'string' || !IsValidPIIPolicyProfile(profile)) {
            throw new PIIPolicyConfigurationError('Invalid PII profile.');
        }
        const types = policy.EntityTypes;
        if (types !== undefined && (!Array.isArray(types) || !types.every(IsValidPIIEntityType))) {
            throw new PIIPolicyConfigurationError('Invalid PII entity type.');
        }
        // Explicit types replace the profile list, matching the engine's own policy resolution.
        this.semantic = (types ?? GetProfileDefinition(profile).EntityTypes).some(IsSemanticEntityType);
        if (this.semantic && !this.engine.SupportsStage2SpanExtraction) {
            throw new PIIPolicyConfigurationError(
                `Semantic PII detection (${profile}) requires a Stage-2 IPIIDecisionModel with span extraction.`
            );
        }
        this.options = {
            Profile: profile, Mode: policy.Mode, EntityTypes: types?.slice(),
            AllowPaths: policy.AllowPaths?.slice(), ForceRedactPaths: policy.ForceRedactPaths?.slice(),
            SkipUUIDValues: true,
            ...(this.semantic ? { EnableStage2: 'Always', Stage2FailureMode: 'FailClosed' } : {}),
        };
    }

    /** Return only successfully scrubbed data. Neither model errors nor raw fields may escape. */
    public async Scrub<T>(projected: T): Promise<T> {
        try {
            const result = await this.engine.ScrubStructured(projected, this.options);
            if (!this.semantic || !result.Stage2Degraded) return result.ScrubbedData;
        } catch {
            if (!this.semantic) throw new Error('PII scrubbing failed.');
        }
        throw new PIIStage2FailedClosedError('Semantic PII detection failed or degraded.');
    }
}
