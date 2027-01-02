/**
 * @fileoverview The platform MJ Credentials a realtime voice session may mint on, resolved before
 * vendor selection runs.
 *
 * Vendor selection ({@link SelectRealtimeVendorForModel}) is synchronous and asks a key resolver per
 * `DriverClass`; MJ Credential resolution is asynchronous and keyed by vendor rows. So the async part
 * runs first: {@link ResolveRealtimePlatformCredentials} resolves each candidate vendor's credential
 * through the same tiers a prompt uses ({@link ResolvePlatformAICredential}: ModelVendor bindings,
 * then Vendor bindings, then the vendor's default credential), and the result answers synchronously
 * inside the key chain that selection and the mint share.
 *
 * Precedence in that chain, per driver class: this platform credential, then the run's `apiKeys`,
 * then the environment (`AI_VENDOR_API_KEY__<driver>`) — the order `BaseModelRunner` resolves a
 * prompt's key in. A run whose `CredentialScope` is `'RuntimeOnly'` resolves no platform credential.
 *
 * @module @memberjunction/ai-agents
 * @author MemberJunction.com
 */

import { UserInfo, LogError, LogStatus, IsVerboseLoggingEnabled } from '@memberjunction/core';
import { AIAPIKeyResolver, AICredentialScope, CredentialScopeAllows } from '@memberjunction/ai';
import { NormalizeUUID } from '@memberjunction/global';
import { AIEngine } from '@memberjunction/aiengine';
import { ResolvePlatformAICredentialDetailed, type PlatformCredentialSource, type ResolvedPlatformAICredential } from '@memberjunction/ai-prompts';
import { ListRealtimeVendorsForModel, RealtimeVendorSelection } from './realtime-vendor-resolution';

/** The credential-access subsystem name realtime sessions record. */
const REALTIME_CREDENTIAL_SUBSYSTEM = 'RealtimeSession';

/**
 * The platform credentials resolved for a set of realtime models, keyed by `MJ: AI Model Vendors`
 * row. Immutable; answers synchronously.
 */
export class RealtimePlatformCredentials {
    /** No platform credentials: every lookup falls through to the run's keys and the environment. */
    public static readonly None = new RealtimePlatformCredentials(new Map());

    /**
     * @param byModelVendor Resolved credentials keyed by normalized `MJ: AI Model Vendors` row id.
     */
    constructor(private readonly byModelVendor: ReadonlyMap<string, ResolvedPlatformAICredential>) {}

    /** The number of model-vendor rows a platform credential resolved for. */
    public get Count(): number {
        return this.byModelVendor.size;
    }

    /**
     * Returns the full identity-preserving platform credential for a model's vendor with this
     * driver class (including `CredentialID` and `Source` for privacy evaluation & audit logging).
     */
    public CredentialFor(modelID: string, driverClass: string): ResolvedPlatformAICredential | undefined {
        if (this.byModelVendor.size === 0) {
            return undefined;
        }
        for (const vendor of ListRealtimeVendorsForModel(modelID)) {
            if (vendor.DriverClass === driverClass) {
                const resolved = this.byModelVendor.get(NormalizeUUID(vendor.ModelVendorID));
                if (resolved) return resolved;
            }
        }
        return undefined;
    }

    /**
     * Returns the full identity-preserving platform credential by `AIModelVendor.ID`.
     */
    public CredentialForModelVendor(modelVendorID: string): ResolvedPlatformAICredential | undefined {
        return this.byModelVendor.get(NormalizeUUID(modelVendorID));
    }

    /**
     * The platform credential value for a model's vendor with this driver class, or `undefined`.
     */
    public KeyFor(modelID: string, driverClass: string): string | undefined {
        return this.CredentialFor(modelID, driverClass)?.Value;
    }

    /**
     * A key resolver for one model: its platform credential first, then `fallback` (the run's keys,
     * then the environment, as the caller built them).
     *
     * @param modelID The `MJ: AI Models` row id the resolver serves.
     * @param fallback The resolver consulted when no platform credential applies.
     */
    public ResolverFor(modelID: string, fallback: AIAPIKeyResolver): AIAPIKeyResolver {
        return (driverClass) => this.KeyFor(modelID, driverClass) ?? fallback(driverClass);
    }
}

export async function ResolveRealtimePlatformCredentials(
    modelIDs: string[],
    contextUser: UserInfo | undefined,
    scope: AICredentialScope | undefined
): Promise<RealtimePlatformCredentials> {
    if (!CredentialScopeAllows(scope, 'PlatformCredential')) {
        return RealtimePlatformCredentials.None;
    }
    const byModelVendor = new Map<string, ResolvedPlatformAICredential>();
    const shared = new Map<string, Promise<ResolvedPlatformAICredential | undefined>>();
    for (const modelID of modelIDs) {
        for (const vendor of ListRealtimeVendorsForModel(modelID)) {
            const resolved = await resolveVendorCredential(vendor, contextUser, shared);
            if (resolved) {
                byModelVendor.set(NormalizeUUID(vendor.ModelVendorID), resolved);
            }
        }
    }
    return byModelVendor.size > 0 ? new RealtimePlatformCredentials(byModelVendor) : RealtimePlatformCredentials.None;
}

async function resolveVendorCredential(
    vendor: RealtimeVendorSelection,
    contextUser: UserInfo | undefined,
    shared: Map<string, Promise<ResolvedPlatformAICredential | undefined>>
): Promise<ResolvedPlatformAICredential | undefined> {
    try {
        const hasRowBinding = AIEngine.Instance.HasCredentialBindings('ModelVendor', vendor.ModelVendorID);
        if (!hasRowBinding && !vendorMayHaveCredential(vendor.VendorID)) {
            return undefined;
        }
        const shareKey = hasRowBinding ? `ModelVendor:${NormalizeUUID(vendor.ModelVendorID)}` : `Vendor:${NormalizeUUID(vendor.VendorID)}`;
        let pending = shared.get(shareKey);
        if (!pending) {
            pending = ResolvePlatformAICredentialDetailed({
                ModelVendorIDs: [vendor.ModelVendorID],
                VendorID: vendor.VendorID || undefined,
                ContextUser: contextUser,
                Subsystem: REALTIME_CREDENTIAL_SUBSYSTEM,
                Verbose: IsVerboseLoggingEnabled(),
                Logger: realtimeCredentialLogger,
            });
            shared.set(shareKey, pending);
        }
        return await pending;
    } catch (error) {
        LogError(
            `[Realtime] Could not resolve the MJ Credential for vendor DriverClass '${vendor.DriverClass}': ` +
                `${error instanceof Error ? error.message : String(error)}. Falling back to run keys and the environment.`,
        );
        return undefined;
    }
}

export type { PlatformCredentialSource, ResolvedPlatformAICredential };

/** Whether the vendor has a Vendor binding or declares a credential type (whose default may apply). */
function vendorMayHaveCredential(vendorID: string): boolean {
    if (!vendorID) {
        return false;
    }
    return AIEngine.Instance.HasCredentialBindings('Vendor', vendorID) ||
        !!AIEngine.Instance.VendorsByID.get(NormalizeUUID(vendorID))?.CredentialTypeID;
}

/** Routes the shared resolver's reports to the server log. */
const realtimeCredentialLogger = {
    Status: (message: string): void => LogStatus(`[Realtime]${message}`),
    Failure: (error: Error, metadata: { credentialName: string; source: string }): void =>
        LogError(`[Realtime] MJ Credential "${metadata.credentialName}" from ${metadata.source} could not be resolved: ${error.message}`),
};
