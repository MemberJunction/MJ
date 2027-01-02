/**
 * @fileoverview Pure headless AI Governance & 5-Group Workspace core logic.
 *
 * Zero Angular imports, zero DOM access — 100% deterministic pure TypeScript so every
 * governance calculation, term freshness check, renewal alert, ZDR posture check,
 * 6-step simulator trace, remediation hint, and audit snapshot parser is unit-testable
 * with plain object literals and reusable across any UI framework.
 */

import type {
    MJAIAgentEntity,
    MJAIConfigurationEntity,
    MJAIModelEntity,
    MJAIModelVendorEntity,
    MJAIPrivacyRequirementEntity,
    MJAIPromptEntity,
    MJAIVendorAgreementCredentialEntity,
    MJAIVendorAgreementEntity,
    MJAIVendorAgreementEntity_AIVendorAgreementConfiguration,
    MJAIVendorAgreementTermEntity,
    MJAIVendorEntity,
} from '@memberjunction/core-entities';
import {
    AIPrivacyPolicyEvaluator,
    CandidatePrivacyEvaluation,
    DEFAULT_STALE_TERM_WARNING_DAYS,
    EffectivePrivacyRequirement,
    HostingTypeValue,
    PrivacyCatalogView,
    PrivacyCredentialSource,
    PrivacyEvaluationAuditSnapshot,
    PrivacyFieldFailure,
} from '@memberjunction/ai-engine-base';
import { GroupByUUID, NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { BoundNameList } from '../../shared/agent-tool-validation';

/** Milliseconds in one 24-hour UTC day, used for age and renewal calculations. */
export const MS_PER_UTC_DAY = 86_400_000; // 24h * 60m * 60s * 1000ms

/** Default number of days prior to agreement expiration when a renewal reminder surfaces. */
export const DEFAULT_RENEWAL_REMINDER_DAYS = 30; // fallback when Agreement.ConfigurationObject.RenewalReminderDays is unset

/** Default maximum number of names included in bounded agent context payloads. */
export const GOVERNANCE_CONTEXT_LIST_CAP = 25; // keeps co-agent context compact and deterministic

/** Semantic tone mapped to MJ status badges (`<mj-badge Tone="...">`). */
export type GovernanceStatusTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

/** Freshness classification of an active agreement term's `LastVerifiedAt` timestamp. */
export type TermFreshnessState = 'fresh' | 'stale-warning' | 'stale-expired' | 'unverified';

/** Evaluated freshness metadata for an `AIVendorAgreementTerm` row. */
export interface TermFreshnessEvaluation {
    AgeDays: number | null;
    State: TermFreshnessState;
    Tone: GovernanceStatusTone;
    Label: string;
}

/** Renewal / expiry status for an `AIVendorAgreement` row. */
export interface AgreementRenewalEvaluation {
    DaysUntilExpiry: number | null;
    ReminderWindowDays: number;
    IsExpired: boolean;
    NeedsRenewalAlert: boolean;
    Tone: GovernanceStatusTone;
    Label: string;
}

/** Aggregated governance health summary for one `MJ: AI Vendors` record. */
export interface VendorGovernanceHealth {
    VendorID: string;
    VendorName: string;
    ActiveAgreementCount: number;
    CustomAgreementCount: number;
    StandardAgreementCount: number;
    HasStaleTerms: boolean;
    HasUnknownFields: boolean;
    RenewalAlertCount: number;
    EndpointCount: number;
    IsModelDeveloper: boolean;
    IsInferenceProvider: boolean;
    HealthTone: GovernanceStatusTone;
    HealthLabel: string;
}

/** Per-endpoint privacy & ZDR posture for one `MJ: AI Model Vendors` inference row. */
export interface ModelEndpointPosture {
    ModelVendorID: string;
    ModelID: string;
    VendorID: string;
    VendorName: string;
    DriverClass: string;
    Priority: number;
    HostingType: HostingTypeValue;
    AgreementName: string | null;
    AgreementType: MJAIVendorAgreementEntity['AgreementType'] | null;
    ZdrEligible: boolean;
    ZdrSummary: string;
    Failures: ReadonlyArray<PrivacyFieldFailure>;
}

/** Aggregated platform-wide governance summary for Command Center & Govern hub headers. */
export interface GovernanceOverviewSummary {
    TotalModels: number;
    ZdrReadyModels: number;
    ActiveAgreements: number;
    CustomAgreements: number;
    ActiveRequirements: number;
    ActiveCredentialLinks: number;
    StaleTermCount: number;
    UnknownHostingEndpointCount: number;
    RenewalAlertCount: number;
    TotalGovernanceAlerts: number;
}

/** Single step in the interactive 6-step Policy Simulator execution trace. */
export interface SimulatorTraceStep {
    StepNumber: 1 | 2 | 3 | 4 | 5 | 6;
    Title: string;
    BadgeLabel: string;
    BadgeTone: GovernanceStatusTone;
    Summary: string;
    Detail?: string;
}

/** Actionable remediation hint paired with a simulator failure. */
export interface SimulatorRemediationHint {
    Field: PrivacyFieldFailure['Field'];
    Title: string;
    ActionText: string;
    TargetSection: 'agreements' | 'requirements' | 'credentials' | 'models';
    TargetTab: 'Govern' | 'Infra';
}

/** Complete output produced by `BuildSimulatorResult` for the Policy Simulator UI. */
export interface PolicySimulationReport {
    FastPathNoPolicy: boolean;
    Allowed: boolean;
    VerdictLabel: string;
    VerdictDetail: string;
    VerdictTone: GovernanceStatusTone;
    EffectiveRequirement: EffectivePrivacyRequirement | null;
    Evaluation: CandidatePrivacyEvaluation | null;
    Steps: ReadonlyArray<SimulatorTraceStep>;
    RemediationHints: ReadonlyArray<SimulatorRemediationHint>;
    FailoverCandidates: ReadonlyArray<ModelEndpointPosture>;
}

/** Data classification quick-preset definition for the Live Policy Simulator. */
export interface DataClassificationPreset {
    Key: string;
    Label: string;
    Description: string;
    PreferredRequirementNames: ReadonlyArray<string>;
    CredentialMode: SimulatorCredentialMode;
    IncludeVendorAddOn: boolean;
}

/** Supported credential modes in the Live Policy Simulator. */
export type SimulatorCredentialMode = 'linked' | 'env-var' | 'keyless' | 'consumer-subscription';

/** Parsed, display-ready row for the Compliance Audit log. */
export interface ComplianceAuditRow {
    RunID: string;
    RunAt: string;
    ModelName: string;
    VendorName: string;
    PromptName: string;
    RequirementName: string;
    VendorAgreementTermID: string | null;
    DeveloperAgreementTermID: string | null;
    CustomExemptionApplied: boolean;
    Outcome: 'Allowed' | 'Refused' | 'Stale Warning';
    OutcomeTone: GovernanceStatusTone;
    SummaryNote: string;
    Snapshot: PrivacyEvaluationAuditSnapshot | null;
    RawJSON: string | null;
}

/** Canonical AI App 5-group navigation metadata for quick-jump links & tests. */
export interface AIAppGroupDefinition {
    Key: 'operate' | 'govern' | 'infra' | 'build' | 'observe';
    NavItemLabel: 'Operate' | 'Govern' | 'Infra' | 'Build' | 'Observe';
    DriverClass: string;
    Icon: string;
    Description: string;
    DefaultSection: string;
}

/** Canonical 5-group IA registry matching `metadata/applications/.ai-application.json`. */
export const AI_APP_GROUPS: ReadonlyArray<AIAppGroupDefinition> = [
    {
        Key: 'operate',
        NavItemLabel: 'Operate',
        DriverClass: 'AIOperateResource',
        Icon: 'fa-solid fa-gauge-high',
        Description: 'Command Center overview, Agent Requests HITL queue, and Live Executions.',
        DefaultSection: 'overview',
    },
    {
        Key: 'govern',
        NavItemLabel: 'Govern',
        DriverClass: 'AIGovernanceResource',
        Icon: 'fa-solid fa-shield-halved',
        Description: 'Vendor Agreements & Terms, Privacy Requirements, Credential Bindings, 6-Step Policy Simulator, Redaction Modes, and Compliance Audit.',
        DefaultSection: 'agreements',
    },
    {
        Key: 'infra',
        NavItemLabel: 'Infra',
        DriverClass: 'AIInfraResource',
        Icon: 'fa-solid fa-server',
        Description: 'Full Models & Vendors catalog, Configurations & Routing, Realtime Bridges, and Credentials Vault.',
        DefaultSection: 'models',
    },
    {
        Key: 'build',
        NavItemLabel: 'Build',
        DriverClass: 'AIBuildResource',
        Icon: 'fa-solid fa-cubes',
        Description: 'First-class Agents, Prompts (with Priority Matrix & Version Diff), and MCP Servers & Tools.',
        DefaultSection: 'agents',
    },
    {
        Key: 'observe',
        NavItemLabel: 'Observe',
        DriverClass: 'AIObserveResource',
        Icon: 'fa-solid fa-chart-line',
        Description: 'AI Analytics, Cost & Token Usage, Execution History, Realtime Transcripts, and Testing & Feedback.',
        DefaultSection: 'executive-summary',
    },
];

/** Default Data Classification presets offered in the Live Policy Simulator. */
export const SIMULATOR_CLASSIFICATION_PRESETS: ReadonlyArray<DataClassificationPreset> = [
    {
        Key: 'hipaa-phi',
        Label: 'Regulated / PHI (True ZDR + Strict Key)',
        Description: 'Zero data retention, self-hosted only, no add-on tools, linked MJ Credential.',
        PreferredRequirementNames: ['HIPAA Enterprise', 'True ZDR'],
        CredentialMode: 'linked',
        IncludeVendorAddOn: false,
    },
    {
        Key: 'confidential-zdr',
        Label: 'Confidential (True ZDR)',
        Description: 'Enforces 0-day retention, memory-only cache, never human-reviewed, no training.',
        PreferredRequirementNames: ['True ZDR'],
        CredentialMode: 'env-var',
        IncludeVendorAddOn: false,
    },
    {
        Key: 'internal-no-training',
        Label: 'Internal Business (No Training)',
        Description: 'Prohibits vendor model training and content rights while allowing standard retention.',
        PreferredRequirementNames: ['No Training'],
        CredentialMode: 'env-var',
        IncludeVendorAddOn: false,
    },
    {
        Key: 'addon-tool-check',
        Label: 'Web Search Add-On Check (True ZDR)',
        Description: 'Tests provider-hosted add-on tool gating under a strict ZDR policy.',
        PreferredRequirementNames: ['True ZDR'],
        CredentialMode: 'linked',
        IncludeVendorAddOn: true,
    },
    {
        Key: 'public-unrestricted',
        Label: 'Public / Unrestricted (Fast Path)',
        Description: 'No privacy requirement attached — zero-overhead pass-through.',
        PreferredRequirementNames: [],
        CredentialMode: 'env-var',
        IncludeVendorAddOn: false,
    },
];

function toTimestampMs(value: Date | string | null | undefined): number | null {
    if (value == null) return null;
    const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
    return Number.isNaN(ms) ? null : ms;
}

/**
 * Safely parses `Agreement.Configuration` JSON into the strongly-typed agreement config shape.
 */
export function ParseAgreementConfiguration(
    agreement: Pick<MJAIVendorAgreementEntity, 'Configuration'> & {
        ConfigurationObject?: MJAIVendorAgreementEntity_AIVendorAgreementConfiguration | null;
    },
): MJAIVendorAgreementEntity_AIVendorAgreementConfiguration {
    if (agreement.ConfigurationObject && typeof agreement.ConfigurationObject === 'object') {
        return agreement.ConfigurationObject;
    }
    if (typeof agreement.Configuration === 'string' && agreement.Configuration.trim().length > 0) {
        try {
            const parsed: unknown = JSON.parse(agreement.Configuration);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed as MJAIVendorAgreementEntity_AIVendorAgreementConfiguration;
            }
        } catch {
            return {};
        }
    }
    return {};
}

/**
 * Returns true if a term row is currently in effect at `asOfUtc` under half-open `[EffectiveFrom, EffectiveTo)`.
 */
export function IsTermEffectiveAt(
    term: Pick<MJAIVendorAgreementTermEntity, 'EffectiveFrom' | 'EffectiveTo'>,
    asOfUtc: Date = new Date(),
): boolean {
    const asOfMs = asOfUtc.getTime();
    const fromMs = toTimestampMs(term.EffectiveFrom);
    if (fromMs !== null && fromMs > asOfMs) {
        return false;
    }
    const toMs = toTimestampMs(term.EffectiveTo);
    if (toMs !== null && toMs <= asOfMs) {
        return false;
    }
    return true;
}

/**
 * Returns true when any of the 5 core privacy fields on a term is `null` (which fails closed at runtime).
 */
export function TermHasUnknownPrivacyFields(
    term: Pick<
        MJAIVendorAgreementTermEntity,
        'MaxRetentionDays' | 'CacheStorage' | 'TrainsOnData' | 'HumanReview' | 'ClaimsContentRights'
    >,
): boolean {
    return (
        term.MaxRetentionDays == null ||
        term.CacheStorage == null ||
        term.TrainsOnData == null ||
        term.HumanReview == null ||
        term.ClaimsContentRights == null
    );
}

/**
 * Evaluates verification freshness for an agreement term relative to `nowUtc`.
 */
export function EvaluateTermFreshness(
    term: Pick<MJAIVendorAgreementTermEntity, 'LastVerifiedAt'>,
    nowUtc: Date = new Date(),
    warnDays: number = DEFAULT_STALE_TERM_WARNING_DAYS,
    maxAgeDays: number | null = null,
): TermFreshnessEvaluation {
    const verifiedMs = toTimestampMs(term.LastVerifiedAt);
    if (verifiedMs === null) {
        return {
            AgeDays: null,
            State: 'unverified',
            Tone: 'warning',
            Label: 'Unverified',
        };
    }

    const ageDays = Math.max(0, Math.floor((nowUtc.getTime() - verifiedMs) / MS_PER_UTC_DAY));
    if (maxAgeDays != null && ageDays > maxAgeDays) {
        return {
            AgeDays: ageDays,
            State: 'stale-expired',
            Tone: 'danger',
            Label: `Expired · ${ageDays}d`,
        };
    }
    if (ageDays > warnDays) {
        return {
            AgeDays: ageDays,
            State: 'stale-warning',
            Tone: 'warning',
            Label: `Stale · ${ageDays}d`,
        };
    }
    return {
        AgeDays: ageDays,
        State: 'fresh',
        Tone: 'success',
        Label: ageDays === 0 ? 'Verified today' : `Verified · ${ageDays}d`,
    };
}

/**
 * Evaluates renewal alert & expiry status for an `MJ: AI Vendor Agreements` record.
 */
export function EvaluateAgreementRenewal(
    agreement: Pick<MJAIVendorAgreementEntity, 'Status' | 'EffectiveTo' | 'Configuration'> & {
        ConfigurationObject?: MJAIVendorAgreementEntity_AIVendorAgreementConfiguration | null;
    },
    nowUtc: Date = new Date(),
): AgreementRenewalEvaluation {
    const cfg = ParseAgreementConfiguration(agreement);
    const reminderWindow =
        typeof cfg.RenewalReminderDays === 'number' && Number.isFinite(cfg.RenewalReminderDays) && cfg.RenewalReminderDays > 0
            ? Math.floor(cfg.RenewalReminderDays)
            : DEFAULT_RENEWAL_REMINDER_DAYS;

    const endMs = toTimestampMs(agreement.EffectiveTo);
    if (endMs === null) {
        return {
            DaysUntilExpiry: null,
            ReminderWindowDays: reminderWindow,
            IsExpired: false,
            NeedsRenewalAlert: false,
            Tone: agreement.Status === 'Active' ? 'success' : 'neutral',
            Label: 'Open-ended',
        };
    }

    const daysUntil = Math.ceil((endMs - nowUtc.getTime()) / MS_PER_UTC_DAY);
    if (daysUntil <= 0) {
        return {
            DaysUntilExpiry: daysUntil,
            ReminderWindowDays: reminderWindow,
            IsExpired: true,
            NeedsRenewalAlert: agreement.Status === 'Active',
            Tone: 'danger',
            Label: `Expired ${Math.abs(daysUntil)}d ago`,
        };
    }
    if (daysUntil <= reminderWindow && agreement.Status === 'Active') {
        return {
            DaysUntilExpiry: daysUntil,
            ReminderWindowDays: reminderWindow,
            IsExpired: false,
            NeedsRenewalAlert: true,
            Tone: 'warning',
            Label: `Renews in ${daysUntil}d`,
        };
    }
    return {
        DaysUntilExpiry: daysUntil,
        ReminderWindowDays: reminderWindow,
        IsExpired: false,
        NeedsRenewalAlert: false,
        Tone: 'neutral',
        Label: `Ends in ${daysUntil}d`,
    };
}

/**
 * Computes per-vendor governance health across all agreements, active terms, and endpoints.
 */
export function ComputeVendorGovernanceHealthList(
    vendors: ReadonlyArray<MJAIVendorEntity>,
    agreements: ReadonlyArray<MJAIVendorAgreementEntity>,
    terms: ReadonlyArray<MJAIVendorAgreementTermEntity>,
    modelVendors: ReadonlyArray<MJAIModelVendorEntity>,
    isModelDeveloper: (mv: MJAIModelVendorEntity) => boolean,
    isInferenceProvider: (mv: MJAIModelVendorEntity) => boolean,
    nowUtc: Date = new Date(),
): VendorGovernanceHealth[] {
    const agreementsByVendor = GroupByUUID(agreements, (a) => a.VendorID);
    const termsByAgreement = GroupByUUID(terms, (t) => t.AgreementID);
    const mvByVendor = GroupByUUID(modelVendors, (mv) => mv.VendorID);

    return vendors.map((vendor) => {
        const vendorAgreements = agreementsByVendor.Get(vendor.ID) ?? [];
        const activeAgreements = vendorAgreements.filter((a) => a.Status === 'Active');
        const customCount = activeAgreements.filter((a) => a.AgreementType === 'Custom').length;
        const stdCount = activeAgreements.filter((a) => a.AgreementType === 'Standard').length;

        let hasStale = false;
        let hasUnknown = false;
        let renewalAlerts = 0;

        for (const ag of activeAgreements) {
            if (EvaluateAgreementRenewal(ag, nowUtc).NeedsRenewalAlert) {
                renewalAlerts++;
            }
            const agTerms = (termsByAgreement.Get(ag.ID) ?? []).filter((t) => IsTermEffectiveAt(t, nowUtc));
            for (const term of agTerms) {
                const freshness = EvaluateTermFreshness(term, nowUtc);
                if (freshness.State === 'stale-warning' || freshness.State === 'stale-expired') {
                    hasStale = true;
                }
                if (TermHasUnknownPrivacyFields(term)) {
                    hasUnknown = true;
                }
            }
        }

        const vendorEndpoints = mvByVendor.Get(vendor.ID) ?? [];
        const devRole = vendorEndpoints.some((mv) => isModelDeveloper(mv));
        const infRole = vendorEndpoints.some((mv) => isInferenceProvider(mv));
        const endpointCount = vendorEndpoints.filter((mv) => isInferenceProvider(mv)).length;

        let healthTone: GovernanceStatusTone = 'neutral';
        let healthLabel = 'No Agreement';
        if (activeAgreements.length > 0) {
            if (hasStale || renewalAlerts > 0) {
                healthTone = 'danger';
                healthLabel = hasStale ? 'Stale Terms' : 'Renewal Due';
            } else if (hasUnknown) {
                healthTone = 'warning';
                healthLabel = 'Incomplete Fields';
            } else {
                healthTone = 'success';
                healthLabel = 'Verified';
            }
        }

        return {
            VendorID: vendor.ID,
            VendorName: vendor.Name,
            ActiveAgreementCount: activeAgreements.length,
            CustomAgreementCount: customCount,
            StandardAgreementCount: stdCount,
            HasStaleTerms: hasStale,
            HasUnknownFields: hasUnknown,
            RenewalAlertCount: renewalAlerts,
            EndpointCount: endpointCount,
            IsModelDeveloper: devRole,
            IsInferenceProvider: infRole,
            HealthTone: healthTone,
            HealthLabel: healthLabel,
        };
    });
}

/** Result of validating an optional integer form field. */
export type OptionalIntegerParseResult =
    | { Valid: true; Value: number | null }
    | { Valid: false; Error: string };

/**
 * Parses an optional non-negative integer string (e.g., `MaxRetentionDays`).
 * Rejects `NaN`, decimals, negative numbers, and non-numeric strings so invalid form input
 * never reaches entity saves.
 */
export function ParseOptionalNonNegativeInteger(raw: string | null | undefined, fieldLabel: string): OptionalIntegerParseResult {
    const trimmed = (raw ?? '').trim();
    if (trimmed.length === 0) {
        return { Valid: true, Value: null };
    }
    if (!/^\d+$/.test(trimmed)) {
        return { Valid: false, Error: `${fieldLabel} must be a whole number of 0 or greater.` };
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
        return { Valid: false, Error: `${fieldLabel} must be a valid non-negative integer.` };
    }
    return { Valid: true, Value: parsed };
}

/**
 * Parses an optional strictly positive integer string (e.g., `RenewalReminderDays`, `MaxTermAgeDays`).
 */
export function ParseOptionalPositiveInteger(raw: string | null | undefined, fieldLabel: string): OptionalIntegerParseResult {
    const res = ParseOptionalNonNegativeInteger(raw, fieldLabel);
    if (!res.Valid) return res;
    if (res.Value !== null && res.Value <= 0) {
        return { Valid: false, Error: `${fieldLabel} must be greater than 0.` };
    }
    return res;
}

/**
 * Evaluates every inference `AIModelVendor` endpoint for a model against a target requirement
 * (typically `True ZDR`) using the real `AIPrivacyPolicyEvaluator`.
 */
export function EvaluateModelEndpointsPosture(
    modelId: string,
    modelName: string,
    catalog: PrivacyCatalogView,
    evaluator: AIPrivacyPolicyEvaluator,
    requirement: EffectivePrivacyRequirement | null,
    asOfUtc: Date = new Date(),
    credentialByVendorId?: UUIDMap<string>,
    hasVendorAddOnFeatures: boolean = false,
    inferenceEndpointsByModel?: UUIDMap<MJAIModelVendorEntity[]>,
): ModelEndpointPosture[] {
    const matched = inferenceEndpointsByModel
        ? (inferenceEndpointsByModel.Get(modelId) ?? [])
        : catalog.ModelVendors.filter((mv) => UUIDsEqual(mv.ModelID, modelId) && catalog.IsInferenceProvider(mv));
    const inferenceRows = [...matched].sort((a, b) => (a.Priority ?? 999) - (b.Priority ?? 999));

    return inferenceRows.map((mv) => {
        const vendor = catalog.VendorsByID.get(NormalizeUUID(mv.VendorID));
        const vendorName = vendor?.Name ?? mv.Vendor ?? 'Unknown Vendor';
        const linkedCredId = credentialByVendorId?.Get(mv.VendorID) ?? null;

        if (!requirement) {
            const stdAg = catalog.ActiveStandardAgreementByVendorID.get(NormalizeUUID(mv.VendorID)) ?? null;
            return {
                ModelVendorID: mv.ID,
                ModelID: modelId,
                VendorID: mv.VendorID,
                VendorName: vendorName,
                DriverClass: mv.DriverClass || '',
                Priority: mv.Priority ?? 1,
                HostingType: mv.HostingType ?? 'Unknown',
                AgreementName: stdAg?.Name ?? null,
                AgreementType: stdAg?.AgreementType ?? null,
                ZdrEligible: mv.HostingType === 'Self-Hosted' && stdAg !== null,
                ZdrSummary: stdAg ? `${stdAg.AgreementType} · ${mv.HostingType ?? 'Unknown'}` : 'No active agreement',
                Failures: [],
            };
        }

        const evalResult = evaluator.EvaluateCandidate(
            {
                ModelID: modelId,
                ModelName: modelName,
                VendorID: mv.VendorID,
                VendorName: vendorName,
                ModelVendorID: mv.ID,
                ModelVendor: mv,
                DriverClass: mv.DriverClass ?? undefined,
                CredentialID: linkedCredId,
                CredentialSource: linkedCredId ? 'VendorBinding' : 'Environment',
                HasVendorAddOnFeatures: hasVendorAddOnFeatures,
            },
            requirement,
            asOfUtc,
        );

        const resolvedAg = evalResult.ResolvedTerms.Agreement;
        const zdrSummary = evalResult.Allowed
            ? `${resolvedAg?.AgreementType ?? 'Verified'} · ${evalResult.ResolvedTerms.HostingType}${evalResult.ResolvedTerms.CustomExemptionApplied ? ' (Custom Exemption)' : ''}`
            : evalResult.Failures.map((f) => `${f.Field}: ${f.Actual}`).slice(0, 2).join(' · ');

        return {
            ModelVendorID: mv.ID,
            ModelID: modelId,
            VendorID: mv.VendorID,
            VendorName: vendorName,
            DriverClass: mv.DriverClass || '',
            Priority: mv.Priority ?? 1,
            HostingType: evalResult.ResolvedTerms.HostingType,
            AgreementName: resolvedAg?.Name ?? null,
            AgreementType: resolvedAg?.AgreementType ?? null,
            ZdrEligible: evalResult.Allowed,
            ZdrSummary: zdrSummary,
            Failures: evalResult.Failures,
        };
    });
}

/**
 * Finds the active "True ZDR" privacy requirement (or first strict 0-day retention policy) if present.
 */
export function FindDefaultZdrRequirement(
    requirements: ReadonlyArray<MJAIPrivacyRequirementEntity>,
): MJAIPrivacyRequirementEntity | null {
    const active = requirements.filter((r) => r.Status === 'Active');
    const byName = active.find((r) => r.Name.trim().toLowerCase() === 'true zdr');
    if (byName) return byName;
    return active.find((r) => r.MaxRetentionDays === 0) ?? null;
}

/**
 * Computes platform-wide governance KPIs for Command Center and Govern overview headers.
 */
export function BuildGovernanceOverviewSummary(
    models: ReadonlyArray<Pick<MJAIModelEntity, 'ID' | 'Name'>>,
    agreements: ReadonlyArray<MJAIVendorAgreementEntity>,
    terms: ReadonlyArray<MJAIVendorAgreementTermEntity>,
    requirements: ReadonlyArray<MJAIPrivacyRequirementEntity>,
    agreementCredentials: ReadonlyArray<MJAIVendorAgreementCredentialEntity>,
    catalog: PrivacyCatalogView,
    evaluator: AIPrivacyPolicyEvaluator,
    nowUtc: Date = new Date(),
): GovernanceOverviewSummary {
    const activeAgreements = agreements.filter((a) => a.Status === 'Active');
    const customAgreements = activeAgreements.filter((a) => a.AgreementType === 'Custom');
    const activeRequirements = requirements.filter((r) => r.Status === 'Active');
    const activeLinks = agreementCredentials.filter((c) => c.Status === 'Active');

    const activeAgreementIds = new UUIDSet(activeAgreements.map((a) => a.ID));
    let staleTermCount = 0;
    for (const term of terms) {
        if (!activeAgreementIds.Has(term.AgreementID)) continue;
        if (!IsTermEffectiveAt(term, nowUtc)) continue;
        const fresh = EvaluateTermFreshness(term, nowUtc);
        if (fresh.State === 'stale-warning' || fresh.State === 'stale-expired') {
            staleTermCount++;
        }
    }

    let renewalAlertCount = 0;
    for (const ag of activeAgreements) {
        if (EvaluateAgreementRenewal(ag, nowUtc).NeedsRenewalAlert) {
            renewalAlertCount++;
        }
    }

    const inferenceEndpoints = catalog.ModelVendors.filter((mv) => catalog.IsInferenceProvider(mv));
    const inferenceEndpointsByModel = GroupByUUID(inferenceEndpoints, (mv) => mv.ModelID);
    const unknownHostingCount = inferenceEndpoints.filter((mv) => !mv.HostingType || mv.HostingType === 'Unknown').length;

    const zdrRow = FindDefaultZdrRequirement(requirements);
    let zdrEffective: EffectivePrivacyRequirement | null = null;
    if (zdrRow) {
        try {
            zdrEffective = evaluator.ResolveEffectiveRequirement({ RunPrivacyRequirementId: zdrRow.ID });
        } catch {
            zdrEffective = null;
        }
    }

    // Build vendor -> active linked credential map so models with Custom ZDR credentials count as ZDR-ready.
    const agreementsById = new UUIDMap<MJAIVendorAgreementEntity>(activeAgreements.map((a) => [a.ID, a]));
    const credByVendor = new UUIDMap<string>();
    for (const link of activeLinks) {
        const ag = agreementsById.Get(link.AgreementID);
        if (ag && !credByVendor.Has(ag.VendorID)) {
            credByVendor.Set(ag.VendorID, link.CredentialID);
        }
    }

    let zdrReadyModels = 0;
    for (const model of models) {
        const endpoints = EvaluateModelEndpointsPosture(
            model.ID,
            model.Name,
            catalog,
            evaluator,
            zdrEffective,
            nowUtc,
            credByVendor,
            false,
            inferenceEndpointsByModel,
        );
        if (endpoints.some((e) => e.ZdrEligible)) {
            zdrReadyModels++;
        }
    }

    return {
        TotalModels: models.length,
        ZdrReadyModels: zdrReadyModels,
        ActiveAgreements: activeAgreements.length,
        CustomAgreements: customAgreements.length,
        ActiveRequirements: activeRequirements.length,
        ActiveCredentialLinks: activeLinks.length,
        StaleTermCount: staleTermCount,
        UnknownHostingEndpointCount: unknownHostingCount,
        RenewalAlertCount: renewalAlertCount,
        TotalGovernanceAlerts: staleTermCount + unknownHostingCount + renewalAlertCount,
    };
}

/**
 * Generates actionable remediation hints for each privacy failure returned by `AIPrivacyPolicyEvaluator`.
 */
export function BuildRemediationHints(failures: ReadonlyArray<PrivacyFieldFailure>): SimulatorRemediationHint[] {
    const seen = new Set<string>();
    const hints: SimulatorRemediationHint[] = [];

    for (const f of failures) {
        if (seen.has(f.Field)) continue;
        seen.add(f.Field);
        switch (f.Field) {
            case 'Agreement':
                hints.push({
                    Field: f.Field,
                    Title: 'Create or activate a Vendor Agreement',
                    ActionText: 'Add an active Standard or Custom agreement for this inference vendor under Govern → Vendor Agreements.',
                    TargetSection: 'agreements',
                    TargetTab: 'Govern',
                });
                break;
            case 'CredentialAgreement':
                hints.push({
                    Field: f.Field,
                    Title: 'Link an MJ: Credentials record to a verified agreement',
                    ActionText: 'Bind your vendor credential to a verified Custom/Standard agreement under Govern → Credential Bindings.',
                    TargetSection: 'credentials',
                    TargetTab: 'Govern',
                });
                break;
            case 'HostingType':
                hints.push({
                    Field: f.Field,
                    Title: 'Verify or update AIModelVendor.HostingType',
                    ActionText: 'Set HostingType to Self-Hosted where verified, or route to a self-hosted inference endpoint under Infra → Models & Vendors.',
                    TargetSection: 'models',
                    TargetTab: 'Infra',
                });
                break;
            case 'Terms':
            case 'MaxRetentionDays':
            case 'CacheStorage':
            case 'TrainsOnData':
            case 'HumanReview':
            case 'ClaimsContentRights':
                hints.push({
                    Field: f.Field,
                    Title: f.Source === 'DeveloperTerm'
                        ? `Developer mandate restricts ${f.Field}`
                        : `Verify or append updated ${f.Field} term`,
                    ActionText: f.Source === 'DeveloperTerm'
                        ? 'Switch to a compliant model, or record a signed Custom model-specific exemption with ExemptionApprovalReference.'
                        : 'Append a new effective-dated term version with verified non-null privacy fields under Govern → Vendor Agreements.',
                    TargetSection: 'agreements',
                    TargetTab: 'Govern',
                });
                break;
            case 'TermStaleness':
                hints.push({
                    Field: f.Field,
                    Title: 'Re-verify stale vendor terms',
                    ActionText: 'Review vendor privacy documentation and click "Verify Terms" on the active agreement to refresh LastVerifiedAt.',
                    TargetSection: 'agreements',
                    TargetTab: 'Govern',
                });
                break;
            case 'VendorAddOnFeatures':
                hints.push({
                    Field: f.Field,
                    Title: 'Disable provider-hosted add-on tools or adjust policy',
                    ActionText: 'Turn off provider web_search/file_search/mcp add-ons for this workload, or select a requirement allowing vendor add-ons.',
                    TargetSection: 'requirements',
                    TargetTab: 'Govern',
                });
                break;
            default:
                hints.push({
                    Field: f.Field,
                    Title: `Review ${f.Field} configuration`,
                    ActionText: 'Check the referenced Privacy Requirement and AI Model Vendor settings for missing or disabled records.',
                    TargetSection: 'requirements',
                    TargetTab: 'Govern',
                });
                break;
        }
    }

    return hints;
}

/**
 * Builds an explicit non-allowing simulator report when required simulation inputs
 * (such as a target AI Model) are missing, so a configured privacy policy is NEVER
 * misrepresented as an "Allowed / No Policy" fast path.
 */
export function BuildIncompleteSimulationReport(
    effectiveRequirement: EffectivePrivacyRequirement | null,
    reason: string,
): PolicySimulationReport {
    return {
        FastPathNoPolicy: false,
        Allowed: false,
        VerdictLabel: 'INCOMPLETE INPUT — Select a Model to Evaluate',
        VerdictDetail: effectiveRequirement
            ? `Effective policy "${effectiveRequirement.DisplayName}" is active, but simulation cannot run yet: ${reason}`
            : reason,
        VerdictTone: 'warning',
        EffectiveRequirement: effectiveRequirement,
        Evaluation: null,
        Steps: [
            {
                StepNumber: 1,
                Title: 'Effective Requirement Resolution (Monotonic Lattice ⊔)',
                BadgeLabel: effectiveRequirement ? effectiveRequirement.DisplayName : 'No Policy',
                BadgeTone: effectiveRequirement ? 'info' : 'neutral',
                Summary: effectiveRequirement
                    ? `Resolved active policy "${effectiveRequirement.DisplayName}". Choose a target AI Model to run all 6 evaluation steps.`
                    : reason,
            },
        ],
        RemediationHints: [],
        FailoverCandidates: [],
    };
}

/**
 * Translates a live `AIPrivacyPolicyEvaluator` evaluation into the 6-step visual trace,
 * verdict banner, remediation hints, and failover preview.
 */
export function BuildPolicySimulationReport(
    evaluation: CandidatePrivacyEvaluation | null,
    effectiveRequirement: EffectivePrivacyRequirement | null,
    credentialSource: PrivacyCredentialSource,
    asOfUtc: Date,
    failoverCandidates: ReadonlyArray<ModelEndpointPosture>,
    configurationError?: string | null,
): PolicySimulationReport {
    if (configurationError) {
        return {
            FastPathNoPolicy: false,
            Allowed: false,
            VerdictLabel: 'REFUSED — Policy Configuration Error (Fail-Closed)',
            VerdictDetail: configurationError,
            VerdictTone: 'danger',
            EffectiveRequirement: null,
            Evaluation: null,
            Steps: [],
            RemediationHints: [
                {
                    Field: 'Requirement',
                    Title: 'Inspect policy / configuration hierarchy',
                    ActionText: 'Ensure every referenced AI Privacy Requirement is Active and AI Configuration parent chains are valid.',
                    TargetSection: 'requirements',
                    TargetTab: 'Govern',
                },
            ],
            FailoverCandidates: failoverCandidates,
        };
    }

    if (!effectiveRequirement || !evaluation) {
        return {
            FastPathNoPolicy: true,
            Allowed: true,
            VerdictLabel: 'ALLOWED — Zero-Overhead Fast Path (No Policy Configured)',
            VerdictDetail: 'No Privacy Requirement is attached across Instance, Configuration, Agent, Prompt, or Run tiers. Agreements and credentials are optional until a policy is attached.',
            VerdictTone: 'info',
            EffectiveRequirement: null,
            Evaluation: null,
            Steps: [
                {
                    StepNumber: 1,
                    Title: 'Effective Requirement Resolution (Monotonic Lattice ⊔)',
                    BadgeLabel: 'No Policy',
                    BadgeTone: 'info',
                    Summary: 'No AIPrivacyRequirement is configured at any tier — runtime execution passes through with zero overhead.',
                },
            ],
            RemediationHints: [],
            FailoverCandidates: failoverCandidates,
        };
    }

    const rt = evaluation.ResolvedTerms;
    const hasStaleWarn = evaluation.Allowed && rt.StalenessWarnings.length > 0;

    const steps: SimulatorTraceStep[] = [
        {
            StepNumber: 1,
            Title: 'Endpoint & Credential Identity',
            BadgeLabel: rt.HostingType,
            BadgeTone: rt.HostingType === 'Self-Hosted' ? 'success' : rt.HostingType === 'Unknown' ? 'danger' : 'warning',
            Summary: `Model "${rt.ModelName}" via "${rt.VendorName}" (HostingType = ${rt.HostingType}). Credential source: ${credentialSource}${rt.CredentialID ? ` (${rt.CredentialID.slice(0, 8)}…)` : ' (none)'}.`,
        },
        {
            StepNumber: 2,
            Title: 'Active Agreement Resolution',
            BadgeLabel: rt.Agreement ? `${rt.Agreement.AgreementType}` : 'Missing',
            BadgeTone: rt.Agreement ? (rt.Agreement.AgreementType === 'Custom' ? 'info' : 'neutral') : 'danger',
            Summary: rt.Agreement
                ? `Resolved active ${rt.Agreement.AgreementType} agreement "${rt.Agreement.Name}"${rt.ConfigurationMetadata.AgreementContractReference ? ` (Ref: ${rt.ConfigurationMetadata.AgreementContractReference})` : ''}.`
                : 'No active credential-linked or vendor Standard agreement resolved (fails closed).',
        },
        {
            StepNumber: 3,
            Title: 'Effective-Dated Term Lookup [EffectiveFrom, EffectiveTo)',
            BadgeLabel: rt.VendorTerm ? (rt.VendorTerm.ModelID ? 'Model Exception' : 'General Term') : 'No Active Term',
            BadgeTone: rt.VendorTerm ? (rt.StalenessWarnings.length > 0 ? 'warning' : 'success') : 'danger',
            Summary: rt.VendorTerm
                ? `Matched term ${rt.VendorTerm.ID.slice(0, 8)}… at ${asOfUtc.toISOString().slice(0, 10)}: Retention=${rt.VendorTerm.MaxRetentionDays ?? 'Unknown'}, Cache=${rt.VendorTerm.CacheStorage ?? 'Unknown'}, Trains=${rt.VendorTerm.TrainsOnData == null ? 'Unknown' : rt.VendorTerm.TrainsOnData ? 'Yes' : 'No'}, HumanReview=${rt.VendorTerm.HumanReview ?? 'Unknown'}.`
                : 'No active effective-dated term found for this agreement at the evaluation timestamp.',
            Detail: rt.StalenessWarnings.length > 0 ? rt.StalenessWarnings.join(' ') : undefined,
        },
        {
            StepNumber: 4,
            Title: 'Model Developer Platform-Wide Overlay (AppliesOnAllPlatforms)',
            BadgeLabel: rt.DeveloperTermsApplied.length > 0 ? `${rt.DeveloperTermsApplied.length} Overlay(s)` : 'None Applied',
            BadgeTone: rt.DeveloperTermsApplied.length > 0 ? 'warning' : 'neutral',
            Summary: rt.DeveloperTermsApplied.length > 0
                ? `Applied ${rt.DeveloperTermsApplied.length} developer platform-wide mandate term(s) via customer-unfavorable meet (⊓).`
                : 'No active Model Developer AppliesOnAllPlatforms mandates narrowed the effective terms.',
        },
        {
            StepNumber: 5,
            Title: 'Signed Custom Model Exemption Check',
            BadgeLabel: rt.CustomExemptionApplied ? 'Custom Exemption Applied' : 'Not Applicable',
            BadgeTone: rt.CustomExemptionApplied ? 'success' : 'neutral',
            Summary: rt.CustomExemptionApplied
                ? `Active Custom agreement carries a model-specific term row overriding developer platform-wide mandates${rt.ConfigurationMetadata.TermExemptionApprovalReference ? ` (Approval: ${rt.ConfigurationMetadata.TermExemptionApprovalReference})` : ''}.`
                : 'Requires both AgreementType = Custom and a model-specific term row (ModelID set) to override developer mandates.',
        },
        {
            StepNumber: 6,
            Title: 'Strictest Requirement Field-by-Field Matrix',
            BadgeLabel: evaluation.Allowed ? (hasStaleWarn ? 'Pass (Stale Warning)' : 'All Checks Pass') : `${evaluation.Failures.length} Violation(s)`,
            BadgeTone: evaluation.Allowed ? (hasStaleWarn ? 'warning' : 'success') : 'danger',
            Summary: evaluation.Allowed
                ? `Satisfies effective policy "${effectiveRequirement.DisplayName}" across every constrained privacy dimension.`
                : `Failed ${evaluation.Failures.length} policy check(s): ${evaluation.Failures.map((f) => `${f.Field} (${f.Actual})`).join(', ')}.`,
        },
    ];

    const verdictTone: GovernanceStatusTone = !evaluation.Allowed ? 'danger' : hasStaleWarn ? 'warning' : 'success';
    const verdictLabel = !evaluation.Allowed
        ? 'REFUSED — AIPrivacyViolationError'
        : hasStaleWarn
          ? 'ALLOWED WITH STALE TERM WARNING'
          : 'EXECUTION ALLOWED';
    const verdictDetail = !evaluation.Allowed
        ? `Refused under "${effectiveRequirement.DisplayName}": ${evaluation.Failures.map((f) => `${f.Field} [${f.Source}] required ${f.Required}, actual ${f.Actual}`).join(' · ')}`
        : hasStaleWarn
          ? `Satisfies "${effectiveRequirement.DisplayName}", with advisory warning: ${rt.StalenessWarnings[0]}`
          : `Satisfies "${effectiveRequirement.DisplayName}" for ${rt.ModelName} via ${rt.VendorName}.`;

    return {
        FastPathNoPolicy: false,
        Allowed: evaluation.Allowed,
        VerdictLabel: verdictLabel,
        VerdictDetail: verdictDetail,
        VerdictTone: verdictTone,
        EffectiveRequirement: effectiveRequirement,
        Evaluation: evaluation,
        Steps: steps,
        RemediationHints: BuildRemediationHints(evaluation.Failures),
        FailoverCandidates: failoverCandidates,
    };
}

/**
 * Strongly-typed parser for `AIPromptRun.PrivacyEvaluationJSON`.
 */
export function ParsePrivacyEvaluationSnapshot(raw: string | null | undefined): PrivacyEvaluationAuditSnapshot | null {
    if (!raw || typeof raw !== 'string' || raw.trim().length === 0) {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return null;
        }
        const record = parsed as Record<string, unknown>;
        if (typeof record['Allowed'] !== 'boolean' || typeof record['RequirementDisplayName'] !== 'string') {
            return null;
        }
        return parsed as PrivacyEvaluationAuditSnapshot;
    } catch {
        return null;
    }
}

/** Raw simple-result projection row returned by `RunView` on `MJ: AI Prompt Runs`. */
export interface PromptRunAuditProjection {
    ID: string;
    RunAt: Date | string;
    Model?: string | null;
    Vendor?: string | null;
    Prompt?: string | null;
    PrivacyRequirementID?: string | null;
    VendorAgreementTermID?: string | null;
    DeveloperAgreementTermID?: string | null;
    PrivacyEvaluationJSON?: string | null;
    Success?: boolean | null;
    ErrorMessage?: string | null;
}

/**
 * Maps raw `MJ: AI Prompt Runs` projection rows into display-ready {@link ComplianceAuditRow} items.
 */
export function MapPromptRunsToAuditRows(
    rows: ReadonlyArray<PromptRunAuditProjection>,
    requirementsById: ReadonlyMap<string, MJAIPrivacyRequirementEntity>,
): ComplianceAuditRow[] {
    return rows.map((row) => {
        const snapshot = ParsePrivacyEvaluationSnapshot(row.PrivacyEvaluationJSON);
        const reqName =
            snapshot?.RequirementDisplayName ||
            (row.PrivacyRequirementID ? requirementsById.get(NormalizeUUID(row.PrivacyRequirementID))?.Name : undefined) ||
            'Governed Policy';
        const allowed = snapshot ? snapshot.Allowed : row.Success !== false;
        const staleWarnings = snapshot?.StalenessWarnings ?? [];
        const outcome: ComplianceAuditRow['Outcome'] = !allowed
            ? 'Refused'
            : staleWarnings.length > 0
              ? 'Stale Warning'
              : 'Allowed';
        const outcomeTone: GovernanceStatusTone =
            outcome === 'Refused' ? 'danger' : outcome === 'Stale Warning' ? 'warning' : 'success';

        let summaryNote = '';
        if (!allowed && snapshot && snapshot.Failures.length > 0) {
            summaryNote = snapshot.Failures.map((f) => `${f.Field}: ${f.Actual} (req ${f.Required})`).join(' · ');
        } else if (staleWarnings.length > 0) {
            summaryNote = staleWarnings[0];
        } else if (snapshot?.Terms.CustomExemptionApplied) {
            summaryNote = snapshot.Terms.ExemptionApprovalReference
                ? `Custom Exemption (${snapshot.Terms.ExemptionApprovalReference})`
                : 'Custom Model Exemption Applied';
        } else if (!allowed && row.ErrorMessage) {
            summaryNote = row.ErrorMessage.slice(0, 140);
        }

        const runAtDate = row.RunAt instanceof Date ? row.RunAt.toISOString() : String(row.RunAt ?? '');

        return {
            RunID: row.ID,
            RunAt: runAtDate,
            ModelName: snapshot?.Endpoint.ModelName || row.Model || 'Unknown Model',
            VendorName: snapshot?.Endpoint.VendorName || row.Vendor || 'Unknown Vendor',
            PromptName: row.Prompt || 'Direct Model Run',
            RequirementName: reqName,
            VendorAgreementTermID: row.VendorAgreementTermID ?? snapshot?.Terms.VendorAgreementTermID ?? null,
            DeveloperAgreementTermID:
                row.DeveloperAgreementTermID ??
                (snapshot?.Terms.DeveloperAgreementTermIDs?.[0] ?? null),
            CustomExemptionApplied: snapshot?.Terms.CustomExemptionApplied ?? false,
            Outcome: outcome,
            OutcomeTone: outcomeTone,
            SummaryNote: summaryNote,
            Snapshot: snapshot,
            RawJSON: row.PrivacyEvaluationJSON ?? null,
        };
    });
}

/**
 * Counts how many configurations, agents, and prompts reference each `MJAIPrivacyRequirementEntity`.
 */
export function CountPrivacyRequirementUsage(
    requirements: ReadonlyArray<MJAIPrivacyRequirementEntity>,
    configurations: ReadonlyArray<Pick<MJAIConfigurationEntity, 'DefaultPrivacyRequirementID'>>,
    agents: ReadonlyArray<Pick<MJAIAgentEntity, 'PrivacyRequirementID'>>,
    prompts: ReadonlyArray<Pick<MJAIPromptEntity, 'PrivacyRequirementID'>>,
): UUIDMap<{ Configs: number; Agents: number; Prompts: number; Total: number }> {
    const counts = new UUIDMap<{ Configs: number; Agents: number; Prompts: number; Total: number }>();
    for (const req of requirements) {
        counts.Set(req.ID, { Configs: 0, Agents: 0, Prompts: 0, Total: 0 });
    }
    for (const cfg of configurations) {
        if (!cfg.DefaultPrivacyRequirementID) continue;
        const bucket = counts.Get(cfg.DefaultPrivacyRequirementID);
        if (bucket) {
            bucket.Configs++;
            bucket.Total++;
        }
    }
    for (const agent of agents) {
        if (!agent.PrivacyRequirementID) continue;
        const bucket = counts.Get(agent.PrivacyRequirementID);
        if (bucket) {
            bucket.Agents++;
            bucket.Total++;
        }
    }
    for (const prompt of prompts) {
        if (!prompt.PrivacyRequirementID) continue;
        const bucket = counts.Get(prompt.PrivacyRequirementID);
        if (bucket) {
            bucket.Prompts++;
            bucket.Total++;
        }
    }
    return counts;
}

/**
 * Builds a bounded, read-only agent context payload for any Govern hub surface.
 */
export function BuildGovernanceAgentContext(params: {
    Surface: string;
    ActiveSection: string;
    ItemCount: number;
    FilteredCount?: number;
    VisibleNames?: ReadonlyArray<string>;
    AlertCount?: number;
    Extras?: Record<string, unknown>;
}): Record<string, unknown> {
    const names = params.VisibleNames ?? [];
    const bounded = BoundNameList(names, GOVERNANCE_CONTEXT_LIST_CAP);
    return {
        Surface: params.Surface,
        ActiveSection: params.ActiveSection,
        ItemCount: params.ItemCount,
        ...(typeof params.FilteredCount === 'number' ? { FilteredCount: params.FilteredCount } : {}),
        ...(typeof params.AlertCount === 'number' ? { AlertCount: params.AlertCount } : {}),
        ...(names.length > 0
            ? {
                  VisibleNames: bounded,
                  ...(names.length > bounded.length ? { VisibleNamesTotalCount: names.length } : {}),
              }
            : {}),
        ...(params.Extras ?? {}),
    };
}
