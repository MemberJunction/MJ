import type { IMetadataProvider, UserInfo } from '@memberjunction/core';

export type PromptUsageKind = 'SimplePrompt' | 'Embedding' | 'RoutinePrompt';

export interface PromptUsageRequest {
    readonly Kind: PromptUsageKind;
    readonly User: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly RoutineID?: string;
    readonly ModelID?: string;
    readonly EstimatedCostUsd?: number;
    /** Nonempty inputs in a batch, reserved before dispatching the first item. */
    readonly Units?: number;
}

export interface PromptUsageReceipt {
    readonly TokensUsed: number;
    readonly CostUsd: number;
    readonly DurationMs: number;
    readonly PromptRunID?: string;
    /** Completed items whose vendor did not report a price and whose catalog price is unavailable. */
    readonly UnpricedUnits?: number;
}

export interface PromptUsageReservation {
    Complete(receipt: PromptUsageReceipt): Promise<void>;
    Release(): Promise<void>;
}

export interface PromptUsagePolicy {
    Reserve(request: PromptUsageRequest): Promise<PromptUsageReservation>;
}

let configuredPolicy: PromptUsagePolicy | undefined;

/** Install the host's atomic accounting policy. Unconfigured workers cannot initiate paid calls. */
export function SetPromptUsagePolicy(policy: PromptUsagePolicy | undefined): void {
    configuredPolicy = policy;
}

/** Resolve the active policy at invocation time, including for workers launched before host setup. */
export function GetPromptUsagePolicy(): PromptUsagePolicy {
    return PromptUsagePolicy;
}

export const PromptUsagePolicy: PromptUsagePolicy = {
    async Reserve(request) {
        if (!configuredPolicy || !request.User?.ID?.trim() || !request.Provider) {
            throw new Error('Prompt usage authorization is unavailable.');
        }
        return configuredPolicy.Reserve(request);
    },
};
