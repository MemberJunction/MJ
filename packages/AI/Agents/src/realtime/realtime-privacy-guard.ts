import {
    AIAPIKey,
    AICredentialScope,
    BaseRealtimeModel,
    CredentialScopeAllows,
    GetActiveAIPrivacyScope,
    MarkDriverPrivacyVerified,
    RealtimeSessionParams,
    RunWithAuthorizedPrivacyDriver,
} from '@memberjunction/ai';
import { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { PeekPlatformAICredentialIdentity } from '@memberjunction/ai-prompts';
import { AIEngine, type PrivacyCredentialSource } from '@memberjunction/aiengine';
import { UserInfo } from '@memberjunction/core';
import { MJAIPromptRunEntity } from '@memberjunction/core-entities';

/** Privacy audit fields captured for a realtime co-agent `MJ: AI Prompt Runs` record. */
export interface RealtimePrivacyAuditFields {
    CredentialID: string | null;
    PrivacyRequirementID: string | null;
    VendorAgreementTermID: string | null;
    DeveloperAgreementTermID: string | null;
    PrivacyEvaluationJSON: string | null;
}

/**
 * Resolves the exact `(CredentialID, CredentialSource)` for a realtime vendor endpoint from
 * platform bindings, runtime `apiKeys[]`, or environment fallback.
 */
function resolveRealtimeCredentialIdentity(
    vendorInfo: { VendorID?: string; ModelVendorID?: string; DriverClass: string },
    apiKeys?: AIAPIKey[],
    credentialScope?: AICredentialScope,
    platformCredential?: { CredentialID: string; Source: PrivacyCredentialSource }
): { credentialId: string | null; credentialSource: PrivacyCredentialSource; runtimeApiKey?: string } {
    if (platformCredential) {
        return { credentialId: platformCredential.CredentialID, credentialSource: platformCredential.Source };
    }
    if (CredentialScopeAllows(credentialScope, 'PlatformCredential')) {
        const peeked = PeekPlatformAICredentialIdentity({
            ModelVendorIDs: vendorInfo.ModelVendorID ? [vendorInfo.ModelVendorID] : [],
            VendorID: vendorInfo.VendorID || undefined,
        });
        if (peeked) {
            return { credentialId: peeked.CredentialID, credentialSource: peeked.Source };
        }
    }
    if (apiKeys && vendorInfo.DriverClass) {
        const runtimeMatch = apiKeys.find((k) => k.driverClass?.toUpperCase() === vendorInfo.DriverClass.toUpperCase());
        if (runtimeMatch) {
            return {
                credentialId: runtimeMatch.credentialId ?? null,
                credentialSource: 'RuntimeKey',
                runtimeApiKey: runtimeMatch.apiKey,
            };
        }
    }
    return { credentialId: null, credentialSource: 'Environment' };
}

/**
 * Synchronous pre-construction privacy gate for realtime driver instantiation (fixes P1-2 & P1-3).
 *
 * Evaluates the EXACT candidate `(ModelID, VendorID, ModelVendorID, DriverClass)` against all
 * active privacy requirements (instance default, default config, ALS scope, optional agent/config)
 * BEFORE calling `createDriver()`.
 * - If no privacy requirement applies, calls `createDriver()` directly with zero overhead.
 * - If the candidate satisfies the requirement, runs `createDriver()` inside
 *   {@link RunWithAuthorizedPrivacyDriver} with the exact verified requirement IDs and term expiry
 *   so `BaseModel`'s constructor guard passes cleanly under instance-wide defaults.
 * - If the candidate does NOT satisfy the requirement, returns `null` without constructing the
 *   driver (so candidate selection / avatar fallback skips non-compliant vendors cleanly).
 *
 * Note: For raw runtime keys carrying a claimed `credentialId`, synchronous construction treats
 * the credential as unverified (`credentialId = null`) until the async pre-mint call to
 * {@link AssertRealtimePrivacyCompliance} verifies the claim against `CredentialEngine`.
 */
export function CreatePrivacyAuthorizedRealtimeDriverSync(
    options: {
        ModelID: string;
        VendorID?: string;
        ModelVendorID?: string;
        DriverClass: string;
        AgentId?: string | null;
        ConfigurationId?: string | null;
        PrivacyRequirementId?: string | null;
        InheritedRequirementIds?: ReadonlyArray<string>;
        ApiKeys?: AIAPIKey[];
        CredentialScope?: AICredentialScope;
        PlatformCredential?: { CredentialID: string; Source: PrivacyCredentialSource };
    },
    createDriver: () => BaseRealtimeModel | null
): BaseRealtimeModel | null {
    const evaluator = AIEngine.Instance?.PrivacyEvaluator;
    if (!evaluator) {
        return createDriver();
    }
    const activeScope = GetActiveAIPrivacyScope();
    const inheritedIds = [
        ...(activeScope?.RequirementIDs ?? []),
        ...(options.InheritedRequirementIds ?? []),
    ];
    const requirement = evaluator.ResolveEffectiveRequirement({
        ConfigurationId: options.ConfigurationId ?? activeScope?.ConfigurationId ?? null,
        AgentId: options.AgentId ?? null,
        InheritedRequirementIds: inheritedIds,
        RunPrivacyRequirementId: options.PrivacyRequirementId ?? null,
    });
    if (!requirement) {
        return createDriver();
    }

    const identity = resolveRealtimeCredentialIdentity(
        { VendorID: options.VendorID, ModelVendorID: options.ModelVendorID, DriverClass: options.DriverClass },
        options.ApiKeys,
        options.CredentialScope,
        options.PlatformCredential
    );
    // Never trust an unverified caller-supplied credentialId on a raw runtime key synchronously
    const effectiveCredId = identity.credentialSource === 'RuntimeKey' ? null : identity.credentialId;

    const evaluation = evaluator.EvaluateCandidate(
        {
            ModelID: options.ModelID,
            VendorID: options.VendorID ?? null,
            ModelVendorID: options.ModelVendorID ?? null,
            DriverClass: options.DriverClass,
            CredentialID: effectiveCredId,
            CredentialSource: identity.credentialSource,
        },
        requirement
    );
    if (!evaluation.Allowed) {
        return null;
    }

    const reqIds = requirement.SourceRequirements.map((r) => r.ID);
    const expiresAtMs = evaluator.ComputeTermsExpiryMs(evaluation.ResolvedTerms);
    return RunWithAuthorizedPrivacyDriver(reqIds, createDriver, expiresAtMs);
}

/**
 * Evaluates active AI privacy requirements before a realtime co-agent session is minted, bridged,
 * or refreshed. Verifies any caller-supplied `apiKeys[i].credentialId`, evaluates add-on tools,
 * stamps `resolution.Model` with a time-bounded L0 verification, records audit telemetry, and
 * throws `AIPrivacyViolationError` on refusal.
 */
export async function AssertRealtimePrivacyCompliance(
    coAgent: MJAIAgentEntityExtended,
    resolution: { Model?: object; ModelID: string; VendorID: string; ModelVendorID?: string; DriverClass?: string },
    sessionParams: RealtimeSessionParams | undefined,
    configurationId: string | undefined,
    contextUser: UserInfo,
    subsystem: string,
    apiKeys?: AIAPIKey[],
    credentialScope?: AICredentialScope,
): Promise<RealtimePrivacyAuditFields | undefined> {
    const tools = sessionParams?.Tools ?? [];
    const hasVendorAddOnFeatures = tools.some((t) => {
        const raw = t as unknown as Record<string, unknown>;
        const kind = typeof raw['Type'] === 'string' ? raw['Type'] : typeof raw['type'] === 'string' ? raw['type'] : t.Name;
        return kind === 'web_search' || kind === 'file_search' || kind === 'x_search' || kind === 'mcp';
    });
    if (typeof AIEngine.Instance?.AssertPrivacyCompliance !== 'function') {
        return undefined;
    }

    const driverClass = resolution.DriverClass ?? '';
    const identity = resolveRealtimeCredentialIdentity(
        { VendorID: resolution.VendorID, ModelVendorID: resolution.ModelVendorID, DriverClass: driverClass },
        apiKeys,
        credentialScope
    );
    if (identity.credentialSource === 'RuntimeKey' && identity.credentialId && identity.runtimeApiKey) {
        if (typeof AIEngine.Instance.VerifyCallerCredentialClaim === 'function') {
            await AIEngine.Instance.VerifyCallerCredentialClaim(identity.runtimeApiKey, identity.credentialId, contextUser);
        }
    }

    const result = await AIEngine.Instance.AssertPrivacyCompliance({
        ModelID: resolution.ModelID,
        VendorID: resolution.VendorID,
        ModelVendorID: resolution.ModelVendorID,
        DriverClass: driverClass,
        CredentialID: identity.credentialId,
        CredentialSource: identity.credentialSource,
        AgentId: coAgent.ID,
        ConfigurationId: configurationId ?? null,
        HasVendorAddOnFeatures: hasVendorAddOnFeatures,
        Subsystem: subsystem,
        ContextUser: contextUser,
    });
    if (!result.requirement || !result.evaluation || !result.auditSnapshot) {
        return undefined;
    }
    if (resolution.Model && typeof MarkDriverPrivacyVerified === 'function') {
        const reqIds = result.requirement.SourceRequirements.map((r) => r.ID);
        const expiresAtMs = AIEngine.Instance?.PrivacyEvaluator?.ComputeTermsExpiryMs?.(result.evaluation.ResolvedTerms);
        MarkDriverPrivacyVerified(resolution.Model, reqIds, expiresAtMs);
    }
    return {
        CredentialID: result.evaluation.ResolvedTerms.CredentialID,
        PrivacyRequirementID: result.requirement.PrimaryRequirementID,
        VendorAgreementTermID: result.evaluation.ResolvedTerms.VendorTerm?.ID ?? null,
        DeveloperAgreementTermID: result.evaluation.ResolvedTerms.DeveloperTermsApplied[0]?.ID ?? null,
        PrivacyEvaluationJSON: JSON.stringify(result.auditSnapshot),
    };
}

/** Stamps captured privacy audit fields onto a realtime co-agent `MJ: AI Prompt Runs` record. */
export function ApplyRealtimePrivacyAuditFields(
    promptRun: MJAIPromptRunEntity,
    privacyAudit?: RealtimePrivacyAuditFields,
): void {
    if (!privacyAudit) {
        return;
    }
    promptRun.CredentialID = privacyAudit.CredentialID;
    promptRun.PrivacyRequirementID = privacyAudit.PrivacyRequirementID;
    promptRun.VendorAgreementTermID = privacyAudit.VendorAgreementTermID;
    promptRun.DeveloperAgreementTermID = privacyAudit.DeveloperAgreementTermID;
    promptRun.PrivacyEvaluationJSON = privacyAudit.PrivacyEvaluationJSON;
}
