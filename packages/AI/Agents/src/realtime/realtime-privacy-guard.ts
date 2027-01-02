import { RealtimeSessionParams } from '@memberjunction/ai';
import { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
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
 * Evaluates active AI privacy requirements before a realtime co-agent session is minted or bridged.
 * Throws `AIPrivacyViolationError` on refusal; returns `undefined` when no policy applies.
 */
export async function AssertRealtimePrivacyCompliance(
    coAgent: MJAIAgentEntityExtended,
    resolution: { ModelID: string; VendorID: string; ModelVendorID?: string; DriverClass?: string },
    sessionParams: RealtimeSessionParams | undefined,
    configurationId: string | undefined,
    contextUser: UserInfo,
    subsystem: string,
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
    const result = await AIEngine.Instance.AssertPrivacyCompliance({
        ModelID: resolution.ModelID,
        VendorID: resolution.VendorID,
        ModelVendorID: resolution.ModelVendorID,
        DriverClass: resolution.DriverClass ?? '',
        AgentId: coAgent.ID,
        ConfigurationId: configurationId ?? null,
        HasVendorAddOnFeatures: hasVendorAddOnFeatures,
        Subsystem: subsystem,
        ContextUser: contextUser,
    });
    if (!result.requirement || !result.evaluation || !result.auditSnapshot) {
        return undefined;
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
