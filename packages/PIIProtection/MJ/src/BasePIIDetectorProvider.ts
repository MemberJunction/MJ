/**
 * Abstract ClassFactory base class for optional enterprise Stage-2 PII detector providers
 * (such as `PresidioAnalyzerPIIDetector` or `LocalGLiNEROnnxPIIDetector`).
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RequiresSubclass } from '@memberjunction/global';
import type { IPIIDecisionModel, PIIVendorTrustTier } from '@memberjunction/pii-protection';

/** Runtime options passed when initializing a `BasePIIDetectorProvider` instance. */
export interface PIIDetectorProviderInitOptions {
    Config?: Record<string, unknown>;
    ContextUser?: UserInfo;
    Provider?: IMetadataProvider;
}

/**
 * Abstract base class registered via `@RegisterClass(BasePIIDetectorProvider, '<DriverKey>')`
 * so enterprise Stage-2 detectors plug into `MJPIIProtectionEngine` cleanly with zero hard deps.
 */
@RequiresSubclass()
export abstract class BasePIIDetectorProvider {
    /** Unique provider key (matching its `@RegisterClass` key). */
    public abstract readonly ProviderName: string;

    /** Data-residency trust tier of the underlying detector runtime. */
    public abstract readonly TrustTier: PIIVendorTrustTier;

    /**
     * Instantiates and returns a configured L0 `IPIIDecisionModel` backed by this detector provider.
     */
    public abstract CreateDecisionModel(options?: PIIDetectorProviderInitOptions): Promise<IPIIDecisionModel>;

    /** Optional health check probing whether the underlying detector runtime is reachable. */
    public async IsAvailable(signal?: AbortSignal): Promise<boolean> {
        const model = await this.CreateDecisionModel();
        if (model.HealthCheck) {
            return model.HealthCheck(signal);
        }
        return true;
    }
}
