import { LogError } from '@memberjunction/core';
import type { RealtimeToolDefinition } from '@memberjunction/ai';
import { RenderRealtimeTemplate } from './realtime-prompts';

/** Structural subset of a session client policy needed to detect Whiteboard presence. */
export interface WhiteboardChannelPolicyLike {
    readonly Channels: ReadonlyArray<{ readonly Key: string }>;
}

/** Structural subset of an observability run needed to finalize it if minting fails. */
export interface CoAgentObservabilityRunLike {
    readonly CoAgentRunID?: string;
    readonly PromptRunID?: string | null;
    readonly CoAgentRunStepID?: string | null;
}

/**
 * Whether the Whiteboard channel is in scope for a realtime session — used to conditionally
 * omit the ~50-line Whiteboard HTML/SVG guide from the voice co-agent system prompt when unused.
 */
export function SessionIncludesWhiteboard(
    extraTools: readonly RealtimeToolDefinition[] | undefined,
    clientPolicy: WhiteboardChannelPolicyLike | undefined,
    channelCandidates: ReadonlyArray<{ readonly Key: string }> | undefined
): boolean {
    if (extraTools?.some(t => t.Name.startsWith('Whiteboard_'))) {
        return true;
    }
    if (clientPolicy) {
        return clientPolicy.Channels.some(c => c.Key.trim().toLowerCase() === 'whiteboard');
    }
    if (channelCandidates && channelCandidates.length > 0) {
        return channelCandidates.some(c => c.Key.trim().toLowerCase() === 'whiteboard');
    }
    return false;
}

/**
 * Renders the co-agent system prompt through Nunjucks when it contains template tags (`{%`),
 * preserving plain-text prompts verbatim while allowing conditional sections such as
 * `{% if hasWhiteboard %}` to be omitted when unused.
 */
export function RenderCoAgentPromptText(rawCoAgentPrompt: string, hasWhiteboard: boolean): string {
    if (!rawCoAgentPrompt.includes('{%')) {
        return rawCoAgentPrompt;
    }
    return RenderRealtimeTemplate(rawCoAgentPrompt, { hasWhiteboard, agentSpecificPrompt: '' }) ?? rawCoAgentPrompt;
}

/** Result returned by {@link MintSessionWithParallelObservability}. */
export interface ParallelMintResult<TConfig, TObs> {
    readonly Ok: boolean;
    readonly ClientConfig?: TConfig;
    readonly Obs?: TObs | null;
    readonly ErrorMessage?: string;
}

/**
 * Runs provider session minting and best-effort co-agent observability run creation in parallel.
 * If minting fails after an observability run was created, invokes `onMintFailedWithObs` to finalize
 * the orphaned run as failed; an observability failure never fails the mint.
 */
export async function MintSessionWithParallelObservability<TConfig, TObs extends CoAgentObservabilityRunLike>(params: {
    readonly Mint: () => Promise<TConfig>;
    readonly CreateObservability: () => Promise<TObs | null>;
    readonly OnMintFailedWithObs: (obs: TObs, errorMessage: string) => Promise<void>;
}): Promise<ParallelMintResult<TConfig, TObs>> {
    const [mintSettled, obsSettled] = await Promise.allSettled([
        params.Mint(),
        params.CreateObservability(),
    ]);
    const obs = obsSettled.status === 'fulfilled' ? obsSettled.value : null;
    if (obsSettled.status === 'rejected') {
        LogError(
            `RealtimeClientSessionService.PrepareClientSession: observability run creation failed: ` +
            `${obsSettled.reason instanceof Error ? obsSettled.reason.message : String(obsSettled.reason)}`
        );
    }
    if (mintSettled.status === 'rejected') {
        const message = mintSettled.reason instanceof Error ? mintSettled.reason.message : String(mintSettled.reason);
        if (obs?.CoAgentRunID) {
            void params.OnMintFailedWithObs(obs, message).catch(() => undefined);
        }
        return { Ok: false, ErrorMessage: `Failed to mint client realtime session: ${message}` };
    }
    return { Ok: true, ClientConfig: mintSettled.value, Obs: obs };
}

/**
 * Combines the broker's per-call abort signal with an optional caller-supplied signal so either
 * source can cancel the delegated run, paired with a `Dispose` callback that removes the
 * forwarding listeners when the call finishes.
 */
export function CombineRealtimeAbortSignals(
    brokerSignal: AbortSignal,
    callerSignal?: AbortSignal
): { Signal: AbortSignal; Dispose: () => void } {
    if (!callerSignal || callerSignal === brokerSignal) {
        return { Signal: brokerSignal, Dispose: () => undefined };
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (brokerSignal.aborted || callerSignal.aborted) {
        controller.abort();
        return { Signal: controller.signal, Dispose: () => undefined };
    }
    brokerSignal.addEventListener('abort', abort, { once: true });
    callerSignal.addEventListener('abort', abort, { once: true });
    const dispose = () => {
        brokerSignal.removeEventListener('abort', abort);
        callerSignal.removeEventListener('abort', abort);
    };
    return { Signal: controller.signal, Dispose: dispose };
}

/**
 * Parses the natural-language request text out of an `invoke-target-agent` call's arguments.
 * Falls back to the raw argument string when it is not the expected `{ request: string }` JSON.
 */
export function ParseRealtimeDelegateRequestText(argumentsJson: string): string {
    try {
        const parsed = JSON.parse(argumentsJson) as { request?: unknown };
        if (typeof parsed.request === 'string') {
            return parsed.request;
        }
    } catch {
        /* not JSON — fall through to raw */
    }
    return argumentsJson;
}
