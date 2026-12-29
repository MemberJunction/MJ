import { RegisterClass } from '@memberjunction/global';
import {
    BaseRealtimeModel,
    BaseRealtimeSession,
    AsConfigRecord,
    ResolveRealtimeTiming,
    ScrubRealtimeSharedConfigKeys,
    RealtimeDiagLog,
    IRealtimeSession,
    RealtimeSessionCapabilities,
    RealtimeReconfigureParams,
    RealtimeSessionParams,
    RealtimeToolDefinition,
    RealtimeTranscript,
    RealtimeToolCall,
    RealtimeUsage,
    RealtimeUsageModalityDetail,
    RealtimeSessionError,
    RealtimeVoiceOption,
    IsTranscriptContinuation,
    JSONObject,
    RealtimeTurnDetectionMode,
    RealtimeTurnDetectionSettings,
    RealtimeDroppedInputReporter,
    type JSONValue,
    RealtimeDriverFactsOf,
    RenderRealtimeMemorySeed,
    RenderRealtimeMemorySeedAsContextNote,
    RenderLateToolResultNote,
    REALTIME_CONNECTION_SETUP_TIMEOUT_MS,
    IsRealtimeOutputMode,
    type RealtimeDriverFacts,
    type RealtimeInputFrame,
    type RealtimeListenOnlyOptions,
    type RealtimeMemorySeed,
    type RealtimeOutputMode,
    type RealtimeReconnectContext,
    type RealtimeContextNoteOptions,
} from '@memberjunction/ai';
import { ClientRealtimeSessionConfig, MapRealtimeUsageModalityDetail, NormalizeTurnDetectionSettings, RealtimeWireUsageModalityDetail, ResolveResponseDoneUsage } from '@memberjunction/ai';
import { OpenAI } from 'openai';
import { OpenAIRealtimeWebSocket } from 'openai/realtime/websocket';
// NOTE: the bare 'openai/realtime' directory subpath is not exported by the SDK's package
// exports map — only './realtime/*' file segments are — so the explicit /index is required.
import type { OpenAIRealtimeError } from 'openai/realtime/index';
import type {
    RealtimeClientEvent,
    RealtimeServerEvent,
    RealtimeFunctionTool,
    RealtimeConversationItemAssistantMessage,
    RealtimeConversationItemFunctionCallOutput,
    RealtimeConversationItemSystemMessage,
    RealtimeConversationItemUserMessage,
    RealtimeSessionCreateRequest,
    RealtimeAudioInputTurnDetection,
    RealtimeToolsConfigUnion,
    AudioTranscription,
} from 'openai/resources/realtime/realtime';
import type {
    ClientSecretCreateParams,
    ClientSecretCreateResponse,
} from 'openai/resources/realtime/client-secrets';

/**
 * The ASR model used to transcribe the USER's audio input. Realtime models accept audio
 * natively, so input transcription is a separate pass that must be opted into — without it only
 * assistant-side transcripts flow. Shared by BOTH topologies ({@link OpenAIRealtime.CreateClientSession}
 * for client-direct and {@link OpenAIRealtimeSession.applyInitialConfig} for server-bridged) so the
 * contract's promise of both-role transcripts holds everywhere.
 */
const OPENAI_INPUT_TRANSCRIPTION_MODEL = 'gpt-4o-mini-transcribe';

/**
 * The reasoning effort levels the GA Realtime API accepts for reasoning-capable realtime models
 * (gpt-realtime-2 / gpt-realtime-2.1 line). `low` is the provider default — it keeps latency down
 * for voice; raise only when task complexity justifies the added latency and reasoning tokens.
 */
export type RealtimeReasoningEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

/** Runtime validation set for {@link RealtimeReasoningEffort} values arriving via the untyped Config bag. */
const REALTIME_REASONING_EFFORTS: ReadonlySet<string> = new Set(['minimal', 'low', 'medium', 'high', 'xhigh']);

/**
 * Maps MJ's NORMALIZED effort level (the same `ChatParams.effortLevel` vocabulary the LLM drivers
 * consume: a numeric 1–100 value, or a named level) onto OpenAI's realtime
 * {@link RealtimeReasoningEffort} union. This is the OpenAI implementation of the
 * {@link OpenAIRealtimeProfile.mapEffortLevel} seam — providers with a DIFFERENT effort vocabulary
 * override the profile function rather than the protocol code.
 *
 * Numeric mapping is quintile-based across OpenAI's five levels: ≤20 → `minimal`, ≤40 → `low`,
 * ≤60 → `medium`, ≤80 → `high`, >80 → `xhigh`. Named values already in the union pass through.
 * Unmappable values return `undefined` (dropped with a diag log — never sent raw).
 *
 * @param effortLevel The MJ-normalized effort level (numeric string/number 1–100 or named level).
 * @returns The provider effort literal, or `undefined` when the value cannot be mapped.
 */
export function MapEffortLevelToOpenAIRealtime(effortLevel: string): RealtimeReasoningEffort | undefined {
    const named = effortLevel.trim().toLowerCase();
    if (REALTIME_REASONING_EFFORTS.has(named)) {
        return named as RealtimeReasoningEffort;
    }
    const numValue = Number.parseInt(named, 10);
    // A non-numeric OR non-positive value is nonsensical for a 1–100 scale — drop it (no override)
    // rather than silently flooring 0/negatives to a real 'minimal' reasoning setting.
    if (Number.isNaN(numValue) || numValue <= 0) {
        return undefined;
    }
    if (numValue <= 20) return 'minimal';
    if (numValue <= 40) return 'low';
    if (numValue <= 60) return 'medium';
    if (numValue <= 80) return 'high';
    return 'xhigh';
}

/**
 * GA Realtime API session fields that the pinned `openai` SDK's `RealtimeSessionCreateRequest`
 * typings do not yet declare. The wire protocol accepts them (documented for the GA API and the
 * gpt-realtime-2/2.1 reasoning models); this typed extension lets the driver send them without
 * weakening types. Remove once the SDK typings catch up.
 *
 * `reasoning.effort` is typed `string` (not the OpenAI union) because the value is produced by
 * the per-provider {@link OpenAIRealtimeProfile.mapEffortLevel} seam — an OpenAI-compatible
 * provider may legally emit a different level vocabulary.
 */
interface RealtimeSessionGAFields {
    /** Session-level reasoning effort for reasoning realtime models (`reasoning.effort`). */
    reasoning?: { effort: string };
    /** Whether the model may call multiple tools in one turn (GA default: true). */
    parallel_tool_calls?: boolean;
    /** Whether server-side session/conversation resumption is enabled (`resumption.enabled`). */
    resumption?: { enabled: boolean };
    /** Native GA output modalities (`['text']` for listen-only sessions, omitting TTS audio synthesis). */
    output_modalities?: Array<'text' | 'audio'>;
    /** The output voice on endpoints that keep it at the session top level (xAI Grok Voice). */
    voice?: string;
    /** Turn detection on endpoints that keep it at the session top level (xAI Grok Voice). */
    turn_detection?: RealtimeAudioInputTurnDetection;
    /**
     * Function, MCP and provider-hosted tools. The SDK's union models only the first two, so the list
     * is widened here; {@link toWireSession} hands the request back to the SDK's send/mint calls.
     */
    tools?: RealtimeSessionTool[];
}

/** One entry of a session's `tools` list: a function or MCP tool (SDK union) or a provider-hosted tool. */
type RealtimeSessionTool = RealtimeToolsConfigUnion | RealtimeProviderToolDeclaration;

/** The SDK session-create request widened with the fields the SDK typings don't declare yet. */
type GARealtimeSessionCreateRequest = Omit<RealtimeSessionCreateRequest, 'tools'> & RealtimeSessionGAFields;

/**
 * Input-transcription settings widened with the xAI Grok Voice fields the SDK typings don't declare:
 * `language_hint` (BCP-47) and `keyterms` (recognition-bias terms).
 */
type RealtimeInputTranscription = AudioTranscription & { language_hint?: string; keyterms?: string[] };

/**
 * Hands a session request to the SDK's `session.update` / client-secret calls. The SDK request type
 * is assignable to ours, so this only re-narrows a list that may carry provider-hosted tools — which
 * the endpoint accepts but the SDK union does not model.
 */
function toWireSession(session: GARealtimeSessionCreateRequest): RealtimeSessionCreateRequest {
    return session as RealtimeSessionCreateRequest;
}

/** The GA `response.done` usage payload fields this driver reads (totals + per-modality detail). */
interface GARealtimeResponseUsage {
    input_tokens?: number;
    output_tokens?: number;
    input_token_details?: RealtimeWireUsageModalityDetail;
    output_token_details?: RealtimeWireUsageModalityDetail;
}

/**
 * Provider profile for the OpenAI-Realtime-protocol driver family.
 *
 * `OpenAIRealtime` implements the full OpenAI Realtime wire protocol once; OpenAI-compatible
 * providers (e.g. xAI Grok Voice) subclass it and supply their own profile instead of cloning the
 * driver. The profile carries the per-provider knobs — transcription model, turn detection, GA
 * feature gates — so protocol/feature work lands here once and flows to every compatible provider,
 * while providers that have NOT confirmed a GA feature keep it gated off (a one-line flip later).
 */
export interface OpenAIRealtimeProfile {
    /** The {@link ClientRealtimeSessionConfig.Provider} key the browser uses to pick its client driver. */
    providerKey: string;
    /**
     * The ASR model for USER input transcription (opt-in pass; see {@link OPENAI_INPUT_TRANSCRIPTION_MODEL}).
     * `undefined` means the provider transcribes natively (e.g. a cascaded STT stage) and no
     * transcription block is sent unless the Config bag supplies `inputTranscriptionModel`.
     */
    inputTranscriptionModel?: string;
    /**
     * Whether the initial `session.update` must wait for the server's `session.created` frame.
     * OpenAI's socket drops config sent during the handshake; xAI's accepts it immediately.
     */
    deferInitialConfigUntilSessionCreated: boolean;
    /**
     * When true, `InitialContext` is folded into the system prompt under a "Prior context" heading
     * instead of being seeded as a separate user conversation item — for compat endpoints with no
     * guaranteed history-seeding channel (HuggingFace speech-to-speech).
     */
    foldInitialContextIntoPrompt: boolean;
    /** Whether the provider accepts the GA `reasoning.effort` session field. */
    supportsReasoningEffort: boolean;
    /** Whether the provider accepts the GA `parallel_tool_calls` session field. */
    supportsParallelToolCalls: boolean;
    /** Whether the provider accepts remote MCP server tools (`type: "mcp"`) in `session.tools`. */
    supportsMcpTools: boolean;
    /** Whether the provider accepts an output voice (where it goes is {@link audioControlsPlacement}). */
    supportsVoiceOutput: boolean;
    /** Whether the provider supports native text-only output (`output_modalities: ['text']`). */
    supportsTextOnlyOutput?: boolean;
    /**
     * Where `voice` and `turn_detection` sit in the session object. `'audioBlock'` is OpenAI's GA
     * shape (`audio.output.voice`, `audio.input.turn_detection`); `'sessionTopLevel'` is xAI Grok
     * Voice's (`session.voice`, `session.turn_detection`), which keeps the pre-GA placement for
     * those two fields while nesting everything else under `audio` as GA does.
     */
    audioControlsPlacement: 'audioBlock' | 'sessionTopLevel';
    /**
     * Whether server VAD accepts `idle_timeout_ms` — the provider takes a turn on its own after the
     * user has been silent that long, and reports `input_audio_buffer.timeout_triggered`.
     */
    supportsIdleTimeout: boolean;
    /** The accepted `audio.output.speed` range, or `null` when the provider has no speed control. */
    voiceSpeedRange: { min: number; max: number } | null;
    /** Whether input transcription accepts a BCP-47 `language_hint` (filled from `transcriptionLanguages`). */
    supportsTranscriptionLanguageHint: boolean;
    /**
     * The limits on input-transcription `keyterms` (recognition bias terms), or `null` when the
     * provider has no keyterm channel. Terms beyond either limit are dropped with a diag log.
     */
    transcriptionKeyterms: { maxCount: number; maxLength: number } | null;
    /**
     * Provider-hosted tool types this provider accepts in `session.tools` from the `providerTools`
     * bag key, each mapped to the function names that tool answers to once enabled. A declared MJ
     * function tool with one of those names makes the provider fail the turn, so the driver drops
     * the colliding hosted tool rather than the MJ tool. Empty = no hosted tools.
     */
    providerToolReservedNames: Readonly<Record<string, readonly string[]>>;
    /**
     * Whether the provider supports LIVE turn-mode reconfiguration via a partial `session.update`
     * (drives both the session's `Capabilities.CanReconfigureTurnMode` and whether `Reconfigure`
     * emits anything). Compat endpoints without `create_response` gating set false.
     */
    supportsLiveReconfigure: boolean;
    /**
     * Whether this driver/session supports dynamic, multi-tool sets projected into the realtime
     * session (e.g. per-agent direct action invocation).
     */
    supportsDynamicToolSet: boolean;
    /**
     * Whether this provider supports native server-side session/conversation resumption
     * (`resumption: { enabled: true }` in `session.update` and `?conversation_id=<handle>` on reconnect).
     */
    supportsNativeResumption?: boolean;
    /**
     * Whether the provider ADDS a response's `instructions` to the session prompt, where OpenAI replaces the prompt with
     * them. A spoken update then sends its direction alone, instead of the session prompt and the direction.
     */
    responseInstructionsAddToPrompt?: boolean;
    /** The fatal-error message surfaced when the socket closes unexpectedly. */
    unexpectedCloseMessage: string;
    /**
     * The MJ-normalized turn-detection modes this provider's endpoint actually supports (the
     * catalog/cascade `turnDetection.Mode` vocabulary, `'default'` excluded — it means "no
     * request"). A requested mode NOT in this list is diag-logged and falls back to the profile
     * default — a shared model catalog must be safe on every provider, never reject a session.
     */
    supportedTurnModes: ReadonlyArray<Exclude<RealtimeTurnDetectionMode, 'default'>>;
    /**
     * Builds the `audio.input.turn_detection` block. `disableAutoResponse` comes from the Config
     * bag (meeting mode: the bridge, not server VAD, decides when the model speaks); `requested`
     * is the normalized turn-detection request from the catalog/config cascade (the `turnDetection`
     * bag key), already extracted and never sent raw. Return `undefined` to omit the block and
     * accept the provider default. Meeting mode ALWAYS composes on top: whatever mode is chosen,
     * `create_response` must reflect `!disableAutoResponse`.
     */
    buildTurnDetection(disableAutoResponse: boolean, requested?: RealtimeTurnDetectionSettings): RealtimeAudioInputTurnDetection | undefined;
    /**
     * The `turn_detection.type` the provider applies when a session sends none (OpenAI: `server_vad`, as its
     * `session.created` reports). Used only when a Config-bag `audio.input.turn_detection` leaf would otherwise go out
     * without a `type`, which the provider rejects. Leave unset when the provider's default is not known; nothing is
     * then invented.
     */
    defaultTurnDetectionType?: 'server_vad' | 'semantic_vad';
    /**
     * Maps MJ's NORMALIZED effort level (numeric 1–100 or named — the same vocabulary as
     * `ChatParams.effortLevel`) onto THIS provider's realtime effort literals. Providers whose
     * endpoint uses a different level set override this seam; return `undefined` to drop an
     * unmappable value (it is never sent raw). Only consulted when `supportsReasoningEffort` is on.
     */
    mapEffortLevel(effortLevel: string): string | undefined;
}

/**
 * Maps a normalized {@link RealtimeTurnDetectionSettings} request onto the OpenAI-protocol
 * `turn_detection` wire block, gated by a profile's `supportedTurnModes`. Shared by every profile
 * in the family so the vocabulary translates identically on all of them:
 *
 * - `'serverVad'` → `{ type: 'server_vad' }` with the optional threshold/silence tuning;
 * - `'semanticVad'` → `{ type: 'semantic_vad' }` with the optional eagerness;
 * - `'native'` → no family-wide mapping YET (reserved for full-duplex modes providers document);
 *   profiles that gain one override {@link OpenAIRealtimeProfile.buildTurnDetection} to map it.
 *
 * `IdleTimeoutMs` rides on `server_vad` as `idle_timeout_ms` when the profile supports it. A request
 * that carries it with no mode (or `'default'`) is read as a server-VAD request, because the idle
 * timer only exists under server VAD — otherwise the setting would silently do nothing.
 *
 * Returns `undefined` when the request is absent, mode `'default'` (with no idle timeout), or the
 * mode is unsupported by this profile (diag-logged) — the caller then applies its own default.
 * Meeting-mode composition (`create_response: !disableAutoResponse`, `interrupt_response: true`) is
 * applied here so every mapped mode honors the bridge's floor control.
 */
export function MapNormalizedTurnDetection(
    profile: Pick<OpenAIRealtimeProfile, 'providerKey' | 'supportedTurnModes' | 'supportsIdleTimeout'>,
    disableAutoResponse: boolean,
    requested: RealtimeTurnDetectionSettings | undefined,
): RealtimeAudioInputTurnDetection | undefined {
    const mode = resolveRequestedTurnMode(profile, requested);
    if (!mode) {
        return undefined;
    }
    if (!profile.supportedTurnModes.includes(mode)) {
        RealtimeDiagLog(
            `[${profile.providerKey}Realtime][diag] Requested turn-detection mode '${mode}' is not supported by this provider ` +
            `(supported: ${profile.supportedTurnModes.join(', ') || '(none)'}) — falling back to the profile default`,
        );
        return undefined;
    }
    const floor = { create_response: !disableAutoResponse, interrupt_response: true };
    if (mode === 'semanticVad') {
        return {
            type: 'semantic_vad',
            ...(requested?.Eagerness ? { eagerness: requested.Eagerness } : {}),
            ...floor,
        } as RealtimeAudioInputTurnDetection;
    }
    if (mode === 'serverVad') {
        const idleTimeoutMs = profile.supportsIdleTimeout ? requested?.IdleTimeoutMs : undefined;
        return {
            type: 'server_vad',
            ...(typeof requested?.Threshold === 'number' ? { threshold: requested.Threshold } : {}),
            ...(typeof requested?.SilenceDurationMs === 'number' ? { silence_duration_ms: requested.SilenceDurationMs } : {}),
            ...(typeof idleTimeoutMs === 'number' ? { idle_timeout_ms: idleTimeoutMs } : {}),
            ...floor,
        } as RealtimeAudioInputTurnDetection;
    }
    // 'native' reached only when a profile declares it supported but did not override the mapping.
    RealtimeDiagLog(`[${profile.providerKey}Realtime][diag] Turn-detection mode 'native' has no wire mapping on this profile — falling back to the profile default`);
    return undefined;
}

/**
 * The turn mode a normalized request actually asks for: its explicit `Mode`, or `'serverVad'` when it
 * sets only an idle timeout the profile can honor (the timer exists only under server VAD). `undefined`
 * means "no request — use the profile default".
 */
function resolveRequestedTurnMode(
    profile: Pick<OpenAIRealtimeProfile, 'supportedTurnModes' | 'supportsIdleTimeout'>,
    requested: RealtimeTurnDetectionSettings | undefined,
): Exclude<RealtimeTurnDetectionMode, 'default'> | undefined {
    const mode = requested?.Mode;
    if (mode && mode !== 'default') {
        return mode;
    }
    const wantsIdleTimeout = typeof requested?.IdleTimeoutMs === 'number';
    return wantsIdleTimeout && profile.supportsIdleTimeout && profile.supportedTurnModes.includes('serverVad')
        ? 'serverVad'
        : undefined;
}

/**
 * The OpenAI provider profile — the defaults every OpenAI-compatible subclass overrides from.
 *
 * A raw `audio` key in the Config bag merges into the built audio block (see `MergeAudioOverride`),
 * so these native keys are reachable: `audio.input.turn_detection.{ prefix_padding_ms,
 * idle_timeout_ms, interrupt_response, create_response }`. `create_response` only takes effect
 * outside meeting mode (`disableAutoResponse`), where the floor `create_response: false` always wins,
 * and a live `Reconfigure` sets it from its own `DisableAutoResponse`. An explicit `null` is sent as
 * `null`: `turn_detection: null` turns VAD off (the client triggers responses).
 */
export const OPENAI_REALTIME_PROFILE: OpenAIRealtimeProfile = {
    providerKey: 'openai',
    inputTranscriptionModel: OPENAI_INPUT_TRANSCRIPTION_MODEL,
    defaultTurnDetectionType: 'server_vad',
    deferInitialConfigUntilSessionCreated: true,
    foldInitialContextIntoPrompt: false,
    supportsReasoningEffort: true,
    supportsParallelToolCalls: true,
    supportsMcpTools: true,
    supportsVoiceOutput: true,
    supportsTextOnlyOutput: true,
    audioControlsPlacement: 'audioBlock',
    supportsIdleTimeout: true,
    // GA `audio.output.speed`: 0.25–1.5, applied between turns.
    voiceSpeedRange: { min: 0.25, max: 1.5 },
    // GA transcription takes `language`/`prompt`, not `language_hint`/`keyterms`.
    supportsTranscriptionLanguageHint: false,
    transcriptionKeyterms: null,
    providerToolReservedNames: {},
    supportsLiveReconfigure: true,
    supportsDynamicToolSet: true,
    unexpectedCloseMessage: 'OpenAI realtime connection closed unexpectedly',
    supportedTurnModes: ['serverVad', 'semanticVad'],
    // A normalized request (catalog/cascade `turnDetection`) maps first; otherwise OpenAI's default
    // turn detection (server VAD with auto-response) is correct for 1:1 calls, so the block is only
    // sent when meeting mode needs create_response disabled.
    buildTurnDetection: (disableAutoResponse, requested) =>
        MapNormalizedTurnDetection(OPENAI_REALTIME_PROFILE, disableAutoResponse, requested)
        ?? (disableAutoResponse ? { type: 'server_vad', create_response: false, interrupt_response: true } : undefined),
    mapEffortLevel: MapEffortLevelToOpenAIRealtime,
};

/**
 * A provider-hosted tool in the provider's own wire shape (e.g. xAI's `{ type: 'web_search' }`). The
 * provider runs it itself, so it never reaches MJ as a tool call; the profile decides which `type`s
 * are accepted (see {@link OpenAIRealtimeProfile.providerToolReservedNames}).
 */
export interface RealtimeProviderToolDeclaration extends JSONObject {
    type: string;
}

/**
 * The realtime feature values extracted (and removed) from the open {@link RealtimeSessionParams.Config}
 * bag before the remainder is spread into the provider session payload.
 */
interface ExtractedRealtimeFeatures {
    /**
     * The raw effort value awaiting the profile's `mapEffortLevel` translation. Sourced from the
     * provider-native `reasoningEffort` bag key when present (explicit override), else from the
     * MJ-normalized `effortLevel` key (numeric 1–100 or named — `ChatParams.effortLevel` vocabulary).
     */
    effortLevel?: string;
    /** `parallelToolCalls` bag value, if present. */
    parallelToolCalls?: boolean;
    /** Remote MCP server tool declarations from the `mcpTools` bag value, if present. */
    mcpTools?: RealtimeToolsConfigUnion.Mcp[];
    /** Trimmed `voice` bag value, if present and non-blank. */
    voice?: string;
    /** The host-neutral meeting flag (`disableAutoResponse`) — never sent raw to a provider. */
    disableAutoResponse: boolean;
    /**
     * The MJ-normalized turn-detection request (`turnDetection` bag key) sourced from the model
     * catalog (`ModelConfiguration.Realtime.TurnDetection`) and/or the agent/app config cascade
     * (`realtime.session.turnDetection`). Translated per profile via `buildTurnDetection` —
     * NEVER sent raw (the normalized shape is not a wire field on any provider).
     */
    turnDetection?: RealtimeTurnDetectionSettings;
    /** Per-session input-transcription model override (`inputTranscriptionModel` bag key). */
    inputTranscriptionModel?: string;
    /** Expected spoken languages as BCP-47 codes (`transcriptionLanguages` bag key); the first is the ASR hint. */
    transcriptionLanguages?: string[];
    /** Recognition-bias terms for user ASR (`transcriptionKeyterms` bag key). */
    transcriptionKeyterms?: string[];
    /** Output playback-speed multiplier (`voiceSpeed` bag key), before the profile's range clamp. */
    voiceSpeed?: number;
    /** Provider-hosted tool declarations (`providerTools` bag key), before the profile's type filter. */
    providerTools?: RealtimeProviderToolDeclaration[];
    /**
     * MJ-side transport settings (`endpoint`, `sampleRate`, `proxyBaseUrl`, `brokerBaseUrl` bag keys) consumed by
     * self-hosted/proxied drivers and OpenAI Live — ALWAYS scrubbed so they never leak into a provider payload.
     */
    endpoint?: string;
    /** See {@link ExtractedRealtimeFeatures.endpoint}. */
    sampleRate?: number;
    /** See {@link ExtractedRealtimeFeatures.endpoint}. */
    proxyBaseUrl?: string;
    /** OpenAI Live's SDP broker origin. No driver in this family reads it, but a co-agent's provider bag keyed
     * `openai` is filed onto OpenAI Realtime as well as OpenAI Live. See {@link ExtractedRealtimeFeatures.endpoint}.
     */
    brokerBaseUrl?: string;
    /** Output modality extracted from the Config bag (`outputMode`), scrubbed before forwarding to wire. */
    outputMode?: RealtimeOutputMode;
    /** Listen-only turn cadence options extracted from the Config bag (`listenOnly`), scrubbed before forwarding to wire. */
    listenOnly?: RealtimeListenOnlyOptions;
    /** The remaining bag entries, safe to spread into the session payload. */
    rest: JSONObject;
}

/**
 * Pulls the MJ-idiomatic feature keys OUT of the open Config bag so they are (a) translated to
 * their provider-native session fields only when the profile confirms support, and (b) NEVER
 * leaked raw into a provider payload that would reject unknown fields.
 *
 * Recognized bag keys: `effortLevel` (MJ-normalized: numeric 1–100 or named), `reasoningEffort`
 * (provider-native literal — wins over `effortLevel` when both are present), `parallelToolCalls`,
 * `mcpTools`, `voice`, `voiceSpeed`, `providerTools`, `transcriptionLanguages`,
 * `transcriptionKeyterms`, `disableAutoResponse`. Everything else passes through in `rest`
 * (provider-native keys like `tool_choice` or `output_modalities` can be set directly by config
 * authors).
 *
 * @param config The open session Config bag (may be undefined).
 * @returns The extracted features plus the residual bag.
 */
export function ExtractRealtimeFeatures(config: JSONObject | undefined): ExtractedRealtimeFeatures {
    const rest = { ...(config ?? {}) } as JSONObject & {
        effortLevel?: unknown;
        reasoningEffort?: unknown;
        parallelToolCalls?: unknown;
        mcpTools?: unknown;
        voice?: unknown;
        disableAutoResponse?: unknown;
        firstMessage?: unknown;
    };

    // The provider-native key is an explicit override; the normalized key is the standard channel.
    // Both are scrubbed either way so neither ever leaks raw into a provider payload. Numbers are
    // accepted on effortLevel (ChatParams.effortLevel is a string, but config authors write JSON).
    const rawNative = rest.reasoningEffort;
    delete rest.reasoningEffort;
    const rawNormalized = rest.effortLevel;
    delete rest.effortLevel;
    let effortLevel: string | undefined;
    if (typeof rawNative === 'string' && rawNative.trim().length > 0) {
        effortLevel = rawNative.trim();
    }
    else if (typeof rawNormalized === 'string' && rawNormalized.trim().length > 0) {
        effortLevel = rawNormalized.trim();
    }
    else if (typeof rawNormalized === 'number' && Number.isFinite(rawNormalized)) {
        effortLevel = String(rawNormalized);
    }

    const rawParallel = rest.parallelToolCalls;
    delete rest.parallelToolCalls;
    const parallelToolCalls = typeof rawParallel === 'boolean' ? rawParallel : undefined;

    const rawMcp = rest.mcpTools;
    delete rest.mcpTools;
    const mcpTools = Array.isArray(rawMcp) && rawMcp.length > 0 ? (rawMcp as RealtimeToolsConfigUnion.Mcp[]) : undefined;

    const rawVoice = rest.voice;
    delete rest.voice;
    const trimmedVoice = typeof rawVoice === 'string' ? rawVoice.trim() : '';
    const voice = trimmedVoice.length > 0 ? trimmedVoice : undefined;

    const disableAutoResponse = rest.disableAutoResponse === true;
    delete rest.disableAutoResponse;

    // `firstMessage` is the neutral opening-utterance key (issue #3557). This protocol family has
    // no equivalent — the agent speaks when prompted — so there is nothing to translate, and the
    // key is scrubbed rather than forwarded. Unconsumed is NOT the same as harmless: everything
    // left in `rest` is spread into the session payload on BOTH topologies, and per the protected-
    // wire-fields note below this endpoint rejects a malformed session object wholesale.
    delete rest.firstMessage;

    // Normalized turn-detection request — validated structurally (only recognized, correctly-typed
    // knobs survive) and ALWAYS scrubbed: the normalized shape is MJ vocabulary, not a wire field.
    const turnDetectionBag = rest as JSONObject & { turnDetection?: unknown };
    const turnDetection = NormalizeTurnDetectionSettings(turnDetectionBag.turnDetection);
    delete turnDetectionBag.turnDetection;

    // PROTECTED WIRE FIELDS — never overridable through the open bag. `type` is the GA session
    // discriminator (a clobbered value makes strict endpoints reject the WHOLE session.update,
    // silently dropping the prompt AND tools); `instructions` is the server-authored co-agent
    // identity; `tools` is the server-authored tool authority. `audio` remains an intentional,
    // documented override channel.
    const protectedBag = rest as JSONObject & { type?: unknown; instructions?: unknown; tools?: unknown; model?: unknown };
    if (protectedBag.type !== undefined || protectedBag.instructions !== undefined || protectedBag.tools !== undefined || protectedBag.model !== undefined) {
        RealtimeDiagLog('[OpenAIRealtime][diag] Scrubbing protected wire field(s) (type/instructions/tools/model) from the session Config bag — these are server-authored and cannot be overridden per session');
    }
    delete protectedBag.type;
    delete protectedBag.instructions;
    delete protectedBag.tools;
    // `model` is server-authoritative on the client-direct minted session (set from params.Model) —
    // a bag override would let a browser pin a different model in the ephemeral pact.
    delete protectedBag.model;

    // Per-session transcription-model override + MJ-side transport settings. All scrubbed
    // unconditionally — none of these are wire fields on ANY provider in the family.
    const bag = rest as JSONObject & {
        inputTranscriptionModel?: unknown;
        transcriptionLanguages?: JSONValue;
        transcriptionKeyterms?: JSONValue;
        voiceSpeed?: JSONValue;
        providerTools?: JSONValue;
        endpoint?: unknown;
        sampleRate?: unknown;
        proxyBaseUrl?: unknown;
        brokerBaseUrl?: unknown;
    };
    const rawItm = bag.inputTranscriptionModel;
    delete bag.inputTranscriptionModel;
    const inputTranscriptionModel = typeof rawItm === 'string' && rawItm.trim().length > 0 ? rawItm.trim() : undefined;
    // Only user ASR can use a language hint (the model's own text is the agent caption); the profile
    // decides whether its endpoint takes one. Keyterms, speed and hosted tools are profile-gated the same way.
    const transcriptionLanguages = readNonBlankStrings(bag.transcriptionLanguages);
    delete bag.transcriptionLanguages;
    const transcriptionKeyterms = readNonBlankStrings(bag.transcriptionKeyterms);
    delete bag.transcriptionKeyterms;
    const rawSpeed = bag.voiceSpeed;
    delete bag.voiceSpeed;
    const voiceSpeed = typeof rawSpeed === 'number' && Number.isFinite(rawSpeed) && rawSpeed > 0 ? rawSpeed : undefined;
    const providerTools = readProviderToolDeclarations(bag.providerTools);
    delete bag.providerTools;
    const rawEndpoint = bag.endpoint;
    delete bag.endpoint;
    const endpoint = typeof rawEndpoint === 'string' && rawEndpoint.trim().length > 0 ? rawEndpoint.trim() : undefined;
    const rawRate = bag.sampleRate;
    delete bag.sampleRate;
    const sampleRate = typeof rawRate === 'number' && rawRate > 0 ? rawRate : undefined;
    const rawProxy = bag.proxyBaseUrl;
    delete bag.proxyBaseUrl;
    const proxyBaseUrl = typeof rawProxy === 'string' && rawProxy.trim().length > 0 ? rawProxy.trim() : undefined;
    const rawBroker = bag.brokerBaseUrl;
    delete bag.brokerBaseUrl;
    const brokerBaseUrl = typeof rawBroker === 'string' && rawBroker.trim().length > 0 ? rawBroker.trim() : undefined;

    const outputModeBag = rest as JSONObject & { outputMode?: unknown; listenOnly?: unknown };
    const outputMode = IsRealtimeOutputMode(outputModeBag.outputMode) ? outputModeBag.outputMode : undefined;
    delete outputModeBag.outputMode;
    const rawListenOnly = outputModeBag.listenOnly;
    delete outputModeBag.listenOnly;
    const listenOnly = isPlainObject(rawListenOnly) ? (rawListenOnly as RealtimeListenOnlyOptions) : undefined;

    const scrubbedRest = ScrubRealtimeSharedConfigKeys(rest) as JSONObject;

    return {
        effortLevel, parallelToolCalls, mcpTools, voice, disableAutoResponse, turnDetection, inputTranscriptionModel,
        transcriptionLanguages, transcriptionKeyterms, voiceSpeed, providerTools, endpoint, sampleRate, proxyBaseUrl,
        brokerBaseUrl, outputMode, listenOnly, rest: scrubbedRest,
    };
}

/** The non-blank strings of a bag array, trimmed — or `undefined` when none remain (a lone string is not a list). */
function readNonBlankStrings(value: JSONValue | undefined): string[] | undefined {
    if (!Array.isArray(value)) {
        return undefined;
    }
    const strings = value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim());
    return strings.length > 0 ? strings : undefined;
}

/** The well-formed entries of a `providerTools` bag array (plain objects with a non-blank string `type`). */
function readProviderToolDeclarations(value: JSONValue | undefined): RealtimeProviderToolDeclaration[] | undefined {
    if (!Array.isArray(value)) {
        return undefined;
    }
    const declarations = value.filter((entry): entry is RealtimeProviderToolDeclaration =>
        entry !== null && typeof entry === 'object' && !Array.isArray(entry)
        && typeof entry['type'] === 'string' && entry['type'].trim().length > 0);
    return declarations.length > 0 ? declarations : undefined;
}

/**
 * Applies the profile-gated GA features onto a session payload. Features a provider has not
 * confirmed are silently dropped (already scrubbed from the bag by {@link ExtractRealtimeFeatures})
 * rather than sent and rejected. Effort levels run through the profile's `mapEffortLevel` seam so
 * each provider translates MJ's normalized vocabulary to its own literals.
 *
 * Hosted tools (MCP servers, provider-hosted tools) are appended after the function tools; the
 * caller keeps the inputs so a later tool-set replacement can append them again.
 *
 * @param session The session payload under construction (its `tools` hold only function tools here).
 * @param features The features extracted from the Config bag.
 * @param profile The provider profile gating each feature.
 */
function applyGAFeatures(
    session: GARealtimeSessionCreateRequest,
    features: ExtractedRealtimeFeatures,
    profile: OpenAIRealtimeProfile,
): void {
    if (profile.supportsReasoningEffort && features.effortLevel) {
        const mapped = profile.mapEffortLevel(features.effortLevel);
        if (mapped) {
            session.reasoning = { effort: mapped };
        }
        else {
            RealtimeDiagLog(`[${profile.providerKey}Realtime][diag] Ignoring unmappable effort level '${features.effortLevel}'`);
        }
    }
    if (profile.supportsParallelToolCalls && features.parallelToolCalls !== undefined) {
        session.parallel_tool_calls = features.parallelToolCalls;
    }
    const hosted = BuildHostedTools(profile, features, session.tools ?? []);
    if (hosted.length > 0) {
        session.tools = [...(session.tools ?? []), ...hosted];
    }
}

/**
 * The tools the PROVIDER runs itself, to ride alongside the session's function tools: MCP servers
 * (when the profile accepts them) and the provider-hosted tools from the `providerTools` bag key.
 *
 * MCP note: the driver has no MCP approval UX yet, so config authors should declare servers with
 * `require_approval: 'never'`; an mcp_approval_request arriving mid-session is auto-denied and
 * surfaced as a recoverable session error (see OpenAIRealtimeSession.dispatch).
 *
 * @param profile The provider profile.
 * @param features The extracted Config-bag features.
 * @param functionTools The session's function tools, whose names a hosted tool must not shadow.
 * @returns The hosted tools to append (possibly empty).
 */
function BuildHostedTools(
    profile: OpenAIRealtimeProfile,
    features: ExtractedRealtimeFeatures,
    functionTools: readonly RealtimeSessionTool[],
): RealtimeSessionTool[] {
    const hosted: RealtimeSessionTool[] = [];
    if (profile.supportsMcpTools && features.mcpTools && features.mcpTools.length > 0) {
        hosted.push(...features.mcpTools);
    }
    hosted.push(...filterProviderTools(profile, features.providerTools, functionToolNames(functionTools)));
    return hosted;
}

/** The names of the function tools in a session tool list. */
function functionToolNames(tools: readonly RealtimeSessionTool[]): Set<string> {
    const names = new Set<string>();
    for (const tool of tools) {
        if (tool.type === 'function' && typeof tool.name === 'string') {
            names.add(tool.name);
        }
    }
    return names;
}

/**
 * Keeps the provider-hosted tools this profile accepts. A type the provider does not document is
 * dropped, and so is one whose own function names an MJ function tool already uses: the provider
 * fails the turn on that collision (observed on xAI as `server_error` on the first `response.create`),
 * and the MJ tool is the one the agent was configured around.
 */
function filterProviderTools(
    profile: OpenAIRealtimeProfile,
    declarations: RealtimeProviderToolDeclaration[] | undefined,
    functionNames: ReadonlySet<string>,
): RealtimeProviderToolDeclaration[] {
    const accepted: RealtimeProviderToolDeclaration[] = [];
    for (const declaration of declarations ?? []) {
        const label = `[${profile.providerKey}Realtime][diag] Provider tool '${declaration.type}'`;
        if (!Object.hasOwn(profile.providerToolReservedNames, declaration.type)) {
            RealtimeDiagLog(`${label} is not one this provider hosts — dropped`);
            continue;
        }
        const clashes = profile.providerToolReservedNames[declaration.type].filter((name) => functionNames.has(name));
        if (clashes.length > 0) {
            RealtimeDiagLog(`${label} dropped: function tool(s) ${clashes.join(', ')} already use the name(s) it answers to`);
            continue;
        }
        accepted.push(declaration);
    }
    return accepted;
}

/**
 * The input-transcription block: the per-session model override when present, else the profile's
 * default, plus the language hint and keyterms the profile accepts. `undefined` when no model applies
 * (natively-transcribing providers), since the hint and terms belong to that opt-in pass.
 */
function BuildInputTranscription(
    profile: OpenAIRealtimeProfile,
    features: ExtractedRealtimeFeatures,
): RealtimeInputTranscription | undefined {
    const model = features.inputTranscriptionModel ?? profile.inputTranscriptionModel;
    if (!model) {
        return undefined;
    }
    const transcription: RealtimeInputTranscription = { model };
    const languageHint = profile.supportsTranscriptionLanguageHint ? features.transcriptionLanguages?.[0] : undefined;
    if (languageHint) {
        transcription.language_hint = languageHint;
    }
    const keyterms = limitKeyterms(profile, features.transcriptionKeyterms);
    if (keyterms) {
        transcription.keyterms = keyterms;
    }
    return transcription;
}

/** The keyterms within the profile's count and length limits (the rest dropped with a diag log). */
function limitKeyterms(profile: OpenAIRealtimeProfile, requested: string[] | undefined): string[] | undefined {
    const limits = profile.transcriptionKeyterms;
    if (!limits || !requested) {
        return undefined;
    }
    const kept = requested.filter((term) => term.length <= limits.maxLength).slice(0, limits.maxCount);
    if (kept.length < requested.length) {
        RealtimeDiagLog(
            `[${profile.providerKey}Realtime][diag] Dropped ${requested.length - kept.length} transcription keyterm(s) ` +
            `beyond the provider's limits (at most ${limits.maxCount}, each at most ${limits.maxLength} characters)`,
        );
    }
    return kept.length > 0 ? kept : undefined;
}

/** The requested playback speed clamped to the profile's range, or `undefined` when none applies. */
function resolveVoiceSpeed(profile: OpenAIRealtimeProfile, requested: number | undefined): number | undefined {
    const range = profile.voiceSpeedRange;
    if (!range || requested === undefined) {
        return undefined;
    }
    const clamped = Math.min(range.max, Math.max(range.min, requested));
    if (clamped !== requested) {
        RealtimeDiagLog(`[${profile.providerKey}Realtime][diag] Voice speed ${requested} is outside ${range.min}–${range.max}; using ${clamped}`);
    }
    return clamped;
}

/**
 * Builds the session's `audio` block in OpenAI's GA shape: input transcription (model, language
 * hint, keyterms), turn detection, output voice and speed. A `'sessionTopLevel'` profile has
 * `voice` and `turn_detection` lifted out after the bag merge (see {@link liftAudioControls}), so
 * the merge and meeting floor work the same on every profile. `undefined` when nothing applies
 * (compat endpoints reject or ignore hollow blocks).
 *
 * @param profile The provider profile.
 * @param features The extracted Config-bag features.
 * @param turnDetection The already-built turn-detection block, if any.
 * @returns The audio block, or `undefined`.
 */
function BuildAudioBlock(
    profile: OpenAIRealtimeProfile,
    features: ExtractedRealtimeFeatures,
    turnDetection: RealtimeAudioInputTurnDetection | undefined,
): RealtimeSessionCreateRequest['audio'] | undefined {
    const transcription = BuildInputTranscription(profile, features);
    const voice = profile.supportsVoiceOutput ? features.voice : undefined;
    const speed = resolveVoiceSpeed(profile, features.voiceSpeed);
    const input = {
        ...(transcription ? { transcription } : {}),
        ...(turnDetection ? { turn_detection: turnDetection } : {}),
    };
    const output = {
        ...(voice ? { voice } : {}),
        ...(speed !== undefined ? { speed } : {}),
    };
    const hasInput = Object.keys(input).length > 0;
    const hasOutput = Object.keys(output).length > 0;
    if (!hasInput && !hasOutput) {
        return undefined;
    }
    return {
        ...(hasInput ? { input } : {}),
        ...(hasOutput ? { output } : {}),
    };
}

/** True for a non-null, non-array object — the only shape the audio merge recurses into. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A provider conversation item id, trimmed, or `undefined` when the frame carries none (a compat endpoint may omit it). */
function normalizeItemId(raw: string | undefined): string | undefined {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    return trimmed.length > 0 ? trimmed : undefined;
}

/** Bag keys that would let untrusted JSON poison object prototypes; skipped by {@link mergeDeep}. */
const UNSAFE_MERGE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Recursively merges `override` onto `base` without mutating either. Two plain objects merge key
 * by key; any other override value, `null` included, replaces the base value. `null` is kept
 * because on the OpenAI wire it means "off" (`turn_detection: null` turns VAD off), while an
 * omitted key already means "keep the built value".
 */
function mergeDeep(base: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> {
    const merged: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(override)) {
        if (UNSAFE_MERGE_KEYS.has(key)) {
            continue; // the bag is untrusted JSON; never let it reach Object.prototype
        }
        const current = merged[key];
        if (isPlainObject(value) && isPlainObject(current)) {
            merged[key] = mergeDeep(current, value);
        }
        else if (isPlainObject(value)) {
            merged[key] = mergeDeep({}, value);
        }
        else {
            merged[key] = value;
        }
    }
    return merged;
}

/** Reads `audio.input.turn_detection` from an untyped audio-shaped object, or `undefined`. */
function readTurnDetection(audio: Record<string, unknown>): Record<string, unknown> | undefined {
    const input = audio.input;
    if (!isPlainObject(input)) {
        return undefined;
    }
    return isPlainObject(input.turn_detection) ? input.turn_detection : undefined;
}

/**
 * Applies the meeting-mode floor to a merged audio block, in place on `merged` (a fresh object the
 * caller owns). The surviving `turn_detection` object gets `create_response: false`. An explicit
 * `turn_detection: null` is kept: with VAD off nothing commits a turn, so the model cannot auto-respond
 * and the floor already holds. When the bag nulled or broke `input`, or sent a `turn_detection` that is
 * neither an object nor null, the built `turn_detection` is restored (with the floor) on the built
 * input, since a missing block makes OpenAI fall back to auto-responding VAD. When the profile built
 * no `turn_detection` (e.g. HuggingFace), nothing is invented.
 */
function applyMeetingFloor(merged: Record<string, unknown>, base: Record<string, unknown>): void {
    const mergedInput = isPlainObject(merged.input) ? merged.input : undefined;
    if (mergedInput && mergedInput.turn_detection === null) {
        return;
    }
    const mergedDetection = mergedInput && isPlainObject(mergedInput.turn_detection) ? mergedInput.turn_detection : undefined;
    if (mergedInput && mergedDetection) {
        merged.input = { ...mergedInput, turn_detection: { ...mergedDetection, create_response: false } };
        return;
    }
    const builtDetection = readTurnDetection(base);
    if (!builtDetection) {
        return; // the profile built none; leave whatever the bag sent
    }
    const input = mergedInput ?? (isPlainObject(base.input) ? base.input : {});
    merged.input = { ...input, turn_detection: { ...builtDetection, create_response: false } };
}

/**
 * Merges a raw `audio` override from the Config bag into the audio block the driver built, so a
 * bag that tunes one leaf (say `turn_detection.idle_timeout_ms`) no longer discards the built
 * transcription model, voice, and VAD settings.
 *
 * Rules:
 * - Plain objects merge key by key; the bag's leaves win over the built values.
 * - An explicit `null` leaf in the bag is kept and sent as `null` (OpenAI's "off": `turn_detection:
 *   null` turns VAD off, `transcription: null` turns transcription off). Omitting a key keeps the
 *   built value. Null leaves inside an object the bag writes onto a non-object or nothing are kept too.
 * - A non-object override (string, null, array, ...) is ignored; `built` is returned unchanged.
 * - A `turn_detection.type` that differs from the built one replaces the whole `turn_detection`
 *   object, because fields of one detector kind (e.g. `silence_duration_ms`) are invalid on another.
 * - A merged `turn_detection` object that still has no `type` (nothing was built, the bag gave none) gets
 *   `defaultTurnDetectionType` when one is passed: the provider rejects a type-less block.
 * - In meeting mode, after the merge: a surviving `turn_detection` object gets `create_response:
 *   false`. An explicit `turn_detection: null` is kept (VAD off cannot auto-respond). If the bag nulled
 *   or broke `input`, or sent a `turn_detection` that is neither an object nor null, and the built block
 *   had a `turn_detection`, that block is restored with the floor (on the built input when `input` was
 *   clobbered). If the profile built none, nothing is invented and the bag's value stands.
 *
 * Neither argument is mutated.
 *
 * @param built The audio block from {@link BuildAudioBlock}, or `undefined` when nothing was built.
 * @param override The raw `audio` value from the open JSON Config bag; untrusted shape.
 * @param meetingMode Whether the session is a meeting (the model must not auto-respond).
 * @param defaultTurnDetectionType The provider's own default `turn_detection.type` ({@link OpenAIRealtimeProfile.defaultTurnDetectionType}), if known.
 * @returns The merged audio block, or `undefined` when there is neither a built block nor an override.
 */
export function MergeAudioOverride(
    built: RealtimeSessionCreateRequest['audio'] | undefined,
    override: unknown,
    meetingMode: boolean,
    defaultTurnDetectionType?: string,
): RealtimeSessionCreateRequest['audio'] | undefined {
    if (!isPlainObject(override)) {
        return built;
    }
    const base: Record<string, unknown> = built ? { ...built } : {};
    const merged = mergeDeep(base, override);

    const builtType = readTurnDetection(base)?.type;
    const overrideDetection = readTurnDetection(override);
    if (overrideDetection && typeof overrideDetection.type === 'string' && overrideDetection.type !== builtType
        && isPlainObject(merged.input)) {
        merged.input = { ...merged.input, turn_detection: mergeDeep({}, overrideDetection) };
    }
    // Nothing was built and the bag gave no type: the provider rejects a type-less block, so name its own default.
    const mergedDetection = readTurnDetection(merged);
    if (mergedDetection && typeof mergedDetection.type !== 'string' && defaultTurnDetectionType && isPlainObject(merged.input)) {
        merged.input = { ...merged.input, turn_detection: { type: defaultTurnDetectionType, ...mergedDetection } };
    }

    if (meetingMode) {
        applyMeetingFloor(merged, base);
    }
    // The bag's shape is unvalidated JSON, passed through for the provider to validate.
    return merged as RealtimeSessionCreateRequest['audio'];
}

/**
 * Returns a copy of `audio` without `output.voice`, for a profile that has no voice output. The
 * other output keys (`format`, `speed`, ...) are kept; `output` is dropped only if it ends empty.
 * Copies rather than deletes in place, so the merge result's nested objects are never mutated.
 */
function withoutOutputVoice(
    audio: RealtimeSessionCreateRequest['audio'] | undefined,
): RealtimeSessionCreateRequest['audio'] | undefined {
    if (!audio || !isPlainObject(audio.output)) {
        return audio;
    }
    const output = { ...audio.output };
    delete output.voice;
    const copy = { ...audio };
    if (Object.keys(output).length > 0) {
        copy.output = output;
    }
    else {
        delete copy.output;
    }
    return copy;
}

/**
 * Moves `audio.output.voice` and `audio.input.turn_detection` to the session top level, for a
 * `'sessionTopLevel'` profile (xAI Grok Voice). An explicit `turn_detection: null` moves too (VAD
 * off). An `input` or `output` left empty is dropped. Copies; the argument is not mutated.
 */
function liftAudioControls(
    audio: RealtimeSessionCreateRequest['audio'] | undefined,
): Pick<GARealtimeSessionCreateRequest, 'audio' | 'voice' | 'turn_detection'> {
    if (!audio) {
        return {};
    }
    const result: Pick<GARealtimeSessionCreateRequest, 'audio' | 'voice' | 'turn_detection'> = {};
    const copy: Record<string, unknown> = { ...audio };
    if (isPlainObject(copy.input) && 'turn_detection' in copy.input) {
        const { turn_detection: turnDetection, ...input } = copy.input;
        result.turn_detection = turnDetection as RealtimeAudioInputTurnDetection;
        copy.input = input;
    }
    if (isPlainObject(copy.output) && typeof copy.output.voice === 'string') {
        const { voice, ...output } = copy.output;
        result.voice = voice as string;
        copy.output = output;
    }
    for (const key of ['input', 'output']) {
        if (isPlainObject(copy[key]) && Object.keys(copy[key] as object).length === 0) {
            delete copy[key];
        }
    }
    if (Object.keys(copy).length > 0) {
        result.audio = copy as RealtimeSessionCreateRequest['audio'];
    }
    return result;
}

/**
 * Returns a copy of `audio` without the entire `output` block, for `'listen-only'` sessions
 * where TTS audio generation must be omitted completely (zero TTS billing).
 */
function withoutAudioOutput(
    audio: RealtimeSessionCreateRequest['audio'] | undefined,
): RealtimeSessionCreateRequest['audio'] | undefined {
    if (!audio || !isPlainObject(audio)) {
        return audio;
    }
    const copy = { ...audio };
    delete copy.output;
    return Object.keys(copy).length > 0 ? copy : undefined;
}

/**
 * Builds the provider session payload (minus `model`, `tools` and the GA features, which the caller
 * adds). Both topologies call this — the client-direct mint and the server-bridged `session.update` —
 * so the payload is built once and a raw `audio` override in the Config bag merges into the built
 * block (via {@link MergeAudioOverride}) instead of replacing it.
 *
 * `audio` is stripped from the residual bag before it is spread so it cannot overwrite the merged
 * block; the other protected wire fields are already scrubbed by {@link ExtractRealtimeFeatures}.
 *
 * @param profile The provider profile.
 * @param features The features extracted from the Config bag.
 * @param instructions The system prompt; omitted from the payload when undefined.
 * @param outputModeOverride Explicit `params.OutputMode` (wins over Config bag when `'listen-only'`).
 * @param listenOnlyOverride Explicit `params.ListenOnly` turn-cadence options.
 * @returns The session payload.
 */
export function BuildSessionPayload(
    profile: OpenAIRealtimeProfile,
    features: ExtractedRealtimeFeatures,
    instructions: string | undefined,
    outputModeOverride?: RealtimeOutputMode,
    listenOnlyOverride?: RealtimeListenOnlyOptions,
): GARealtimeSessionCreateRequest {
    const effectiveOutputMode =
        outputModeOverride === 'listen-only' || features.outputMode === 'listen-only'
            ? 'listen-only'
            : (outputModeOverride ?? features.outputMode);
    const effectiveListenOnly = listenOnlyOverride ?? features.listenOnly;
    const isListenOnly = effectiveOutputMode === 'listen-only';
    const suppressAutoResponse =
        features.disableAutoResponse ||
        (isListenOnly && effectiveListenOnly?.TurnCadence !== 'vad-silent');

    const turnDetection = profile.buildTurnDetection(suppressAutoResponse, features.turnDetection);
    const { audio: audioOverride, ...rest } = features.rest;
    const merged = MergeAudioOverride(
        BuildAudioBlock(profile, features, turnDetection),
        audioOverride,
        suppressAutoResponse,
        profile.defaultTurnDetectionType,
    );
    const voiced = isListenOnly
        ? withoutAudioOutput(merged)
        : (profile.supportsVoiceOutput ? merged : withoutOutputVoice(merged));
    const placed = profile.audioControlsPlacement === 'sessionTopLevel' ? liftAudioControls(voiced) : { audio: voiced };
    const audio = placed.audio && Object.keys(placed.audio).length > 0 ? placed.audio : undefined;
    return {
        ...rest,
        type: 'realtime',
        ...(instructions !== undefined ? { instructions } : {}),
        ...(audio ? { audio } : {}),
        ...(placed.voice !== undefined ? { voice: placed.voice } : {}),
        ...(placed.turn_detection !== undefined ? { turn_detection: placed.turn_detection } : {}),
        ...(isListenOnly && profile.supportsTextOnlyOutput !== false ? { output_modalities: ['text'] } : {}),
    };
}

/**
 * Maps Core {@link RealtimeToolDefinition}s up to OpenAI's native function-tool schema.
 *
 * The single mapping used everywhere a tool set is sent to the Realtime API: the live
 * `session.update` path ({@link OpenAIRealtimeSession.mapTools}) and the client-direct
 * ephemeral-secret path ({@link OpenAIRealtime.CreateClientSession}) both call this so the two
 * topologies expose byte-for-byte identical tool schemas.
 *
 * @param tools The Core tool definitions to map.
 * @returns The OpenAI realtime function-tool array.
 */
function mapRealtimeTools(tools: RealtimeToolDefinition[]): RealtimeFunctionTool[] {
    return tools.map((tool) => ({
        type: 'function',
        name: tool.Name,
        description: tool.Description,
        parameters: tool.ParametersSchema,
    }));
}

/**
 * Minimal connection surface the {@link OpenAIRealtime} driver depends on.
 *
 * This is the **injectable seam** for testing. It is a structural subset of the SDK's
 * `OpenAIRealtimeWebSocket` (which extends `OpenAIRealtimeEmitter`): the driver only ever
 * uses `on`, `off`, `send`, and `close`. Because the driver creates its connection through the
 * overridable {@link OpenAIRealtime.createConnection} method, unit tests subclass the driver and
 * return a fake connection implementing this interface — no network and no real WebSocket.
 */
export interface IOpenAIRealtimeConnection {
    /**
     * Registers a listener for a server event type (`'event'` for the catch-all firehose).
     *
     * Return type is `void` because the driver never uses the chained return value, even though the
     * SDK's `EventEmitter` returns `this` for chaining. A void-returning method is assignable from a
     * value-returning one, so a real `OpenAIRealtimeWebSocket` still satisfies this interface.
     */
    on(event: 'event', listener: (event: RealtimeServerEvent) => void): void;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /**
     * Registers a listener for connection errors. The SDK routes BOTH transport-level failures
     * (socket error, unparseable frame, failed send — `error.error` is undefined) and provider
     * `error` server frames (`error.error` carries the payload) through this channel; the driver
     * classifies fatality from that distinction.
     */
    on(event: 'error', listener: (error: OpenAIRealtimeError) => void): void;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** Removes a previously-registered listener. See {@link IOpenAIRealtimeConnection.on} re: return type. */
    off(event: 'event', listener: (event: RealtimeServerEvent) => void): void;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** Removes a previously-registered error listener. */
    off(event: 'error', listener: (error: OpenAIRealtimeError) => void): void;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** Sends a client event to the realtime API. */
    send(event: RealtimeClientEvent): void;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** Closes the underlying socket. */
    close(props?: { code: number; reason: string }): void;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /**
     * Optional raw WebSocket surface (present on the real `OpenAIRealtimeWebSocket`, which exposes
     * its underlying `socket`). Used solely to detect UNEXPECTED closure — the SDK emitter has no
     * close event of its own. The driver feature-detects; fakes may omit it.
     */
    socket?: { addEventListener(type: 'close', listener: () => void): void };  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/**
 * OpenAI implementation of the {@link BaseRealtimeModel} primitive, backed by OpenAI's
 * Realtime API over a WebSocket (`OpenAIRealtimeWebSocket` from the `openai` SDK, v6.18.0).
 *
 * The driver opens a duplex session, configures it (system prompt + tools + optional initial
 * context), and translates the provider's server-event stream into the modality-agnostic
 * {@link IRealtimeSession} contract.
 *
 * **This class is also the shared implementation for OpenAI-Realtime-compatible providers.**
 * Compatible providers (e.g. xAI Grok Voice) subclass it, pass their base URL to the constructor,
 * and override {@link OpenAIRealtime.Profile} — inheriting the whole protocol implementation and
 * every future GA feature (gated per-provider by the profile) instead of maintaining a clone.
 *
 * **GA features** (gpt-realtime-2 / 2.1 era) are driven from the open
 * {@link RealtimeSessionParams.Config} bag with MJ-idiomatic keys, translated to provider-native
 * session fields only when the profile confirms support:
 * - `reasoningEffort: 'minimal'|'low'|'medium'|'high'|'xhigh'` → `reasoning.effort`
 * - `parallelToolCalls: boolean` → `parallel_tool_calls`
 * - `mcpTools: [{ type:'mcp', server_label, server_url|connector_id, ... }]` → appended to `session.tools`
 *
 * **Tool results** complete the tool-call loop: the returned session implements the Core
 * `IRealtimeSession.SendToolResult` contract method, which the agent layer calls after executing a
 * tool to feed its result back to the model. See {@link OpenAIRealtimeSession.SendToolResult}.
 */
@RegisterClass(BaseRealtimeModel, 'OpenAIRealtime')
export class OpenAIRealtime extends BaseRealtimeModel {
    /** OpenAI documents a 60-minute maximum for one Realtime session. */
    public static override readonly DriverFacts: Readonly<RealtimeDriverFacts> = {
        ProviderMaxSessionSeconds: 3600,
        SupportedTurnSettings: { Mode: 'exact', Eagerness: 'exact', SilenceDurationMs: 'exact', Threshold: 'exact' },
        SupportsTrueTextOnlyOutput: true,
    };

    public static override readonly SupportsDynamicToolSet = OPENAI_REALTIME_PROFILE.supportsDynamicToolSet;

    public override get DefaultCallDurationSeconds(): number | undefined {
        return 3600;
    }

    public override get TrustsNativeResumption(): boolean {
        return false;
    }

    private _openAI: OpenAI;

    /**
     * @param apiKey The provider API key.
     * @param baseURL Optional override for OpenAI-compatible providers (subclasses pass their own
     * endpoint; the SDK's `buildRealtimeURL()` derives the wss:// realtime endpoint from it).
     */
    constructor(apiKey: string, baseURL?: string) {
        super(apiKey);
        this._openAI = baseURL ? new OpenAI({ apiKey, baseURL }) : new OpenAI({ apiKey });
    }

    /** Read-only accessor for the underlying OpenAI SDK client. */
    public get OpenAI(): OpenAI {
        return this._openAI;
    }

    /**
     * The provider profile driving per-provider knobs and GA feature gates. Subclasses override
     * this single seam instead of re-implementing the protocol.
     */
    protected get Profile(): OpenAIRealtimeProfile {
        return OPENAI_REALTIME_PROFILE;
    }

    /**
     * Creates the realtime connection for a model. Overridable seam for testing.
     *
     * Production returns a real `OpenAIRealtimeWebSocket`. Unit tests override this to return a
     * fake {@link IOpenAIRealtimeConnection} that emits OpenAI-shaped events and captures sends.
     *
     * @param model The provider realtime model id (e.g. `gpt-realtime-2.1`).
     * @param resumptionHandle Optional provider session/conversation handle to resume (`?conversation_id=`).
     * @returns A connection implementing {@link IOpenAIRealtimeConnection}.
     */
    protected createConnection(model: string, resumptionHandle?: string): IOpenAIRealtimeConnection {
        return new OpenAIRealtimeWebSocket(
            resumptionHandle
                ? { model, onURL: (url) => url.searchParams.set('conversation_id', resumptionHandle) }
                : { model },
            this._openAI,
        );
    }

    /**
     * Creates the session wrapper for a freshly-opened connection. Overridable seam so subclasses
     * can return their own session subclass while {@link StartSession} stays shared.
     *
     * @param connection The open provider connection.
     * @returns The session bound to this driver's {@link Profile}.
     */
    protected createSessionInstance(connection: IOpenAIRealtimeConnection): OpenAIRealtimeSession {
        return new OpenAIRealtimeSession(connection, this.Profile, RealtimeDriverFactsOf(this), this);
    }

    /**
     * Opens a duplex realtime session, applies the session config, and returns the live handle.
     *
     * @param params Session configuration (model, system prompt, tools, initial context, config bag).
     * @returns A promise resolving to the {@link IRealtimeSession} handle.
     */
    public async StartSession(params: RealtimeSessionParams): Promise<IRealtimeSession> {
        const connection = this.createConnection(params.Model);
        const session = this.createSessionInstance(connection);
        session.SetConnectionFactory((handle) => this.createConnection(params.Model, handle));
        session.applyInitialConfig(params);
        return session;
    }

    /**
     * OpenAI supports the client-direct topology: the server mints a short-lived ephemeral
     * client secret that the browser uses to open its OWN connection to OpenAI's Realtime API,
     * while the server still controls the system prompt + tools via the returned SessionConfig.
     */
    public override get SupportsClientDirect(): boolean {
        return true;
    }

    /**
     * The voices the OpenAI Realtime API can speak with — used to populate the dev voice picker so two
     * agents in one room can be given distinct voices. Kept in sync with OpenAI's realtime voice set.
     */
    public override get SupportedVoices(): RealtimeVoiceOption[] {
        return [
            { ID: 'alloy', Name: 'Alloy' },
            { ID: 'ash', Name: 'Ash' },
            { ID: 'ballad', Name: 'Ballad' },
            { ID: 'cedar', Name: 'Cedar' },
            { ID: 'coral', Name: 'Coral' },
            { ID: 'echo', Name: 'Echo' },
            { ID: 'marin', Name: 'Marin' },
            { ID: 'sage', Name: 'Sage' },
            { ID: 'shimmer', Name: 'Shimmer' },
            { ID: 'verse', Name: 'Verse' },
        ];
    }

    /**
     * Mints the ephemeral client secret via the provider's Realtime client-secrets API (resolved
     * from the SDK client's base URL, so OpenAI-compatible subclasses target their own endpoint).
     * Overridable seam for testing — unit tests return a fake response so no network call is made.
     *
     * @param body The client-secret create request (carries the realtime session config).
     * @returns The client-secret create response (token value + expiry + echoed session).
     */
    protected async mintClientSecret(body: ClientSecretCreateParams): Promise<ClientSecretCreateResponse> {
        return this._openAI.realtime.clientSecrets.create(body);
    }

    /**
     * Mints an ephemeral, server-scoped realtime session credential for a browser to open its
     * own provider connection (client-direct topology). The server builds the session config
     * (system prompt + tools + model) so it retains control of behavior even though the browser
     * owns the socket.
     *
     * The GA features (reasoning effort, parallel tool calls, MCP tools) and the output voice are
     * extracted from the Config bag and applied here exactly as on the server-bridged path, so the
     * two topologies stay behaviorally identical — the browser applies the minted SessionConfig
     * verbatim with no client-side changes needed.
     *
     * @param params Session configuration (model, system prompt, tools).
     * @returns The minted {@link ClientRealtimeSessionConfig} the browser authenticates + applies.
     */
    public override async CreateClientSession(params: RealtimeSessionParams): Promise<ClientRealtimeSessionConfig> {
        const profile = this.Profile;
        const features = ExtractRealtimeFeatures(params.Config);
        const timing = ResolveRealtimeTiming({
            Config: params.Config,
            DriverDefaultConnectionSeconds: this.DefaultCallDurationSeconds,
            DriverDefaultBufferSeconds: this.ReconnectBufferSeconds,
            DefaultTrustNativeResumption: this.ClientSessionTrustsNativeResumption('direct'),
            ZeroDataRetention: params.ZeroDataRetention,
        });
        const maxSessionSeconds = this.ClampSessionSeconds(
            RealtimeDriverFactsOf(this).ProviderMaxSessionSeconds,
            params.MaxSessionSeconds
        );
        // Enable transcription of the user's mic input so BOTH sides of the conversation are
        // captured (live captions + persisted ConversationDetail turns). Realtime models accept
        // audio natively, so input transcription is a separate ASR pass that must be opted into.
        // The OUTPUT voice comes from the effective config's per-provider voice (`params.Config.voice`,
        // shaped by GetProviderVoiceSettings) — this is what lets a co-agent's configured voice OR a
        // per-session override actually take effect in the client-direct topology.
        const effectiveOutputMode: RealtimeOutputMode | undefined =
            params.OutputMode === 'listen-only' || features.outputMode === 'listen-only'
                ? 'listen-only'
                : (params.OutputMode ?? features.outputMode);
        const effectiveListenOnly = params.ListenOnly ?? features.listenOnly;
        const session = BuildSessionPayload(profile, features, params.SystemPrompt, effectiveOutputMode, effectiveListenOnly);
        session.model = params.Model;
        if (params.Tools && params.Tools.length > 0) {
            session.tools = mapRealtimeTools(params.Tools);
        }
        applyGAFeatures(session, features, profile);
        const response = await this.mintClientSecret({ session: toWireSession(session) });
        return {
            Provider: profile.providerKey,
            Model: params.Model,
            EphemeralToken: response.value,
            ExpiresAt: new Date(response.expires_at * 1000).toISOString(),
            // The provider-native session config the browser applies verbatim (plain JSON).
            SessionConfig: JSON.parse(JSON.stringify(session)) as JSONObject,
            ...(maxSessionSeconds !== undefined ? { MaxSessionSeconds: maxSessionSeconds } : {}),
            ...(timing.ConnectionMaxSeconds !== undefined ? { ConnectionMaxSeconds: timing.ConnectionMaxSeconds } : {}),
            ReconnectBufferSeconds: timing.ReconnectBufferSeconds,
            TrustNativeResumption: timing.TrustNativeResumption,
            ...(effectiveOutputMode ? { OutputMode: effectiveOutputMode } : {}),
            ...(effectiveListenOnly ? { ListenOnly: effectiveListenOnly } : {}),
        };
    }
}

/**
 * Live {@link IRealtimeSession} backed by an {@link IOpenAIRealtimeConnection}.
 *
 * Holds the registered handlers and the single `'event'` listener that fans the provider's
 * server-event stream out to the contract handlers via {@link OpenAIRealtimeSession.dispatch}.
 *
 * The session is profile-parameterized (see {@link OpenAIRealtimeProfile}) so OpenAI-compatible
 * provider subclasses reuse it verbatim with their own knobs.
 */
export class OpenAIRealtimeSession extends BaseRealtimeSession implements IRealtimeSession {
    private connection: IOpenAIRealtimeConnection;
    private connectionFactory?: (resumptionHandle?: string) => IOpenAIRealtimeConnection | Promise<IOpenAIRealtimeConnection>;
    private profile: OpenAIRealtimeProfile;
    private readonly driverFacts: Readonly<RealtimeDriverFacts>;
    private initialParams?: RealtimeSessionParams;
    private currentTools?: RealtimeToolDefinition[];
    private lastReconfigureDisableAutoResponse?: boolean;
    private zeroDataRetention = false;
    private outputHandler?: (chunk: ArrayBuffer) => void;
    private transcriptHandler?: (t: RealtimeTranscript) => void;
    private toolCallHandler?: (call: RealtimeToolCall) => void;
    private interruptionHandler?: () => void;
    private usageHandler?: (u: RealtimeUsage) => void;
    private errorHandler?: (error: RealtimeSessionError) => void;
    private closeHandler?: () => void;
    private eventListener: (event: RealtimeServerEvent) => void;
    private errorListener: (error: OpenAIRealtimeError) => void;

    /**
     * The features extracted from the LAST applied session config, kept so {@link Reconfigure}'s
     * partial `session.update` rebuilds the session's actual mode (`turnDetection`) rather than
     * hardcoding server_vad (which would silently downgrade a semantic/native session), and
     * re-applies the same transcription model and raw `audio` override the start payload carried.
     */
    private lastFeatures?: ExtractedRealtimeFeatures;

    /** Backing promise for {@link WaitForConfigApplied}; resolve/reject handles null once settled. */
    private configAppliedPromise: Promise<void>;
    private resolveConfigApplied: (() => void) | null = null;
    private rejectConfigApplied: ((error: Error) => void) | null = null;
    /** The deferred-config listener awaiting `session.created`, tracked so teardown can remove it. */
    private pendingConfigListener: ((event: RealtimeServerEvent) => void) | null = null;
    /** Deadline timer for the deferred-config readiness wait (see {@link configReadinessTimeoutMs}). */
    private configReadinessTimer: ReturnType<typeof setTimeout> | null = null;

    /**
     * Whether a model response is currently in flight. Minimal response tracking that mirrors the
     * client driver's state machine: set on `response.created` (and eagerly whenever this session
     * sends its own `response.create`, so back-to-back local triggers can't race the server event),
     * cleared on `response.done` — which the API emits for every terminal status, including
     * `cancelled` after barge-in, so the flag can never stick. Consumed by
     * {@link OpenAIRealtimeSession.RequestSpokenUpdate} to skip (not collide with) an active
     * response, since the API rejects overlapping `response.create` requests.
     *
     * Protected (not private) so compat-endpoint session subclasses can apply provider-specific
     * robustness tweaks (e.g. HuggingFace marks a response active on the first audio delta and
     * releases the flag when a tool call yields the floor).
     */
    protected responseActive = false;

    /**
     * Whether the CURRENT user turn has already produced at least one finalized input transcription.
     * Streamed-transcription providers (Grok) emit `input_audio_transcription.completed` REPEATEDLY
     * for one utterance, each carrying the full growing text; without this flag every repeat lands as
     * a fresh non-replacing final and the persistence layer mints a duplicate `ConversationDetail`
     * row per caption. The second-and-later completeds are flagged {@link RealtimeTranscript.ReplacesPrevious}
     * so they REPLACE the turn's row in place — exactly the client-direct driver's behavior, kept in
     * sync here so the two topologies persist identically. Reset on each `speech_started` (new turn).
     * Harmless for single-completed providers (OpenAI): the flag is always false on the one completed.
     */
    private userTurnTranscribed = false;

    /**
     * Provider item id of the transcript that set {@link userTurnTranscribed}, or `undefined` when the frame carried
     * none. A late transcript for an EARLIER item can land after the next `speech_started` cleared the flag, and set it
     * again; the next item's first transcript must not then read the flag as its own and replace the earlier turn.
     */
    private userTurnItemId: string | undefined = undefined;

    /**
     * Whether the last `session.update` asked the provider to transcribe the user's audio
     * (`audio.input.transcription`). Only then does {@link reserveUserTurn} keep a committed turn's place in
     * conversation memory: without transcription no transcript comes to fill it.
     */
    private transcribesUserInput = false;

    /**
     * Text of the CURRENT user turn's most recent finalized transcription, used to detect that a new
     * `completed` is the same utterance continuing rather than a new turn.
     *
     * Streaming-transcription providers re-emit the FULL accumulated utterance on every `completed`,
     * and their VAD fires `speech_started` on ordinary mid-sentence pauses. Keying the turn boundary
     * solely off `speech_started` therefore splits one spoken thought into several turns, each a longer
     * copy of the last. Comparing against this text (via {@link IsTranscriptContinuation}, which
     * normalizes punctuation because ASR re-punctuates as a sentence grows) lets a post-pause caption
     * be recognized as a continuation and REPLACE the turn in place instead.
     *
     * Cleared when the model starts responding (`response.created`), which is the real end of the
     * user's turn — so two genuinely separate utterances can never be merged across a model reply.
     */
    private lastUserTranscript = '';

    /**
     * Reports the frames {@link SendInput} drops, once per kind and type. Named for the profile's provider, so an xAI or
     * Hugging Face session's line says which it is.
     */
    private readonly droppedInput: RealtimeDroppedInputReporter;

    /**
     * @param connection The injectable provider-connection seam.
     * @param profile The provider profile (defaults to OpenAI's so existing direct construction keeps working).
     * @param driverFacts The creating driver's static facts. Passed in (not read from a hard-coded
     * class) so a subclass driver's own ceiling wins; direct construction defaults to OpenAI's.
     * @param model Optional parent driver instance for timing resolution.
     */
    constructor(
        connection: IOpenAIRealtimeConnection,
        profile: OpenAIRealtimeProfile = OPENAI_REALTIME_PROFILE,
        driverFacts: Readonly<RealtimeDriverFacts> = OpenAIRealtime.DriverFacts,
        model?: BaseRealtimeModel,
    ) {
        super(model);
        this.connection = connection;
        this.profile = profile;
        this.driverFacts = driverFacts;
        this.droppedInput = new RealtimeDroppedInputReporter(`${profile.providerKey}Realtime`, 'this session sends audio only');
        this.configAppliedPromise = new Promise<void>((resolve, reject) => {
            this.resolveConfigApplied = resolve;
            this.rejectConfigApplied = reject;
        });
        // Not every consumer awaits WaitForConfigApplied — guard unhandled-rejection noise.
        this.configAppliedPromise.catch(() => undefined);
        this.eventListener = (event: RealtimeServerEvent) => this.dispatch(event);
        this.connection.on('event', this.eventListener);
        this.errorListener = (error: OpenAIRealtimeError) => this.handleConnectionError(error);
        this.connection.on('error', this.errorListener);
        this.wireCloseListener(this.connection);
    }

    protected override get DefaultCallDurationSeconds(): number | undefined {
        return this.model?.DefaultCallDurationSeconds ?? this.driverFacts.ProviderMaxSessionSeconds;
    }

    protected override get DefaultTrustsNativeResumption(): boolean {
        return (this.profile.supportsNativeResumption ?? false) && !this.zeroDataRetention;
    }

    public override get TrustsNativeResumption(): boolean {
        return !this.zeroDataRetention && super.TrustsNativeResumption;
    }

    /** Registers the factory used to open replacement connections on duration expiry. */
    public SetConnectionFactory(factory: (resumptionHandle?: string) => IOpenAIRealtimeConnection | Promise<IOpenAIRealtimeConnection>): void {
        this.connectionFactory = factory;
    }

    private wireCloseListener(conn: IOpenAIRealtimeConnection): void {
        // The SDK emitter has no close event; detect unexpected closure from the raw socket when
        // the connection exposes it (the real OpenAIRealtimeWebSocket does; fakes may omit it).
        conn.socket?.addEventListener('close', () => {
            if (this.connection === conn) {
                this.handleSocketClose();
            }
        });
    }

    /**
     * Applies the initial session config: system prompt + tools via `session.update`, optional initial
     * context as a user message. Called once by {@link OpenAIRealtime.StartSession}.
     *
     * **Deferral is profile-driven.** On OpenAI the realtime WebSocket is NOT open when `StartSession`
     * returns — sending `session.update` synchronously races the handshake and the instructions (the
     * **system prompt + tools**) are silently dropped, so the model runs with NO prompt (no identity, no
     * companion framing). We therefore wait for the server's `session.created` frame — the first event once
     * the socket is open and the session exists, and the canonical moment to configure a realtime session —
     * exactly the point the browser/client-direct path applies its config. Idempotent (a re-emitted
     * `session.created` can't double-apply); the listener removes itself once it fires. Providers whose
     * socket accepts config immediately (xAI) set the profile flag false and send synchronously.
     *
     * @param params The session parameters.
     */
    public applyInitialConfig(params: RealtimeSessionParams): void {
        this.initialParams = params;
        this.currentTools = params.Tools;
        this.zeroDataRetention = params.ZeroDataRetention === true || AsConfigRecord(params.Config)?.zeroDataRetention === true;
        this.ApplySessionTimingConfig(AsConfigRecord(params.Config));
        // Compat endpoints with no history-seeding channel fold the prior context into the system
        // prompt instead of seeding a separate user message (profile-driven).
        const fold = this.profile.foldInitialContextIntoPrompt;
        const context = params.InitialContext?.trim();
        const systemPrompt = fold && context ? `${params.SystemPrompt}\n\n## Prior context\n${context}` : params.SystemPrompt;
        const applyConfig = (): void => {
            this.sendSessionUpdate(systemPrompt, params.Tools, params.Config);
            if (!fold && context && context.length > 0) {
                this.sendInitialContext(context);
            }
            if (this.connectionFactory) {
                this.ArmConnectionDurationTimer();
            }
            this.clearConfigReadinessTimer();
            this.markReady();
            this.resolveConfigApplied?.();
            this.resolveConfigApplied = null;
            this.rejectConfigApplied = null;
        };
        if (!this.profile.deferInitialConfigUntilSessionCreated) {
            applyConfig();
            return;
        }
        this.deferReadiness();
        let applied = false;
        const applyWhenReady = (event: RealtimeServerEvent): void => {
            if (applied || event.type !== 'session.created') {
                return;
            }
            applied = true;
            this.connection.off('event', applyWhenReady);
            this.pendingConfigListener = null;
            applyConfig();
        };
        this.pendingConfigListener = applyWhenReady;
        this.connection.on('event', applyWhenReady);
        // Readiness deadline: a silent endpoint (socket open, no session.created) must not hang a
        // driver that AWAITS WaitForConfigApplied (HuggingFace) forever. The timeout rejects the
        // WAIT only — the deferred listener stays registered, so a late session.created on a
        // fire-and-forget flow (OpenAI's non-awaiting StartSession) still applies the config.
        this.configReadinessTimer = setTimeout(() => {
            this.configReadinessTimer = null;
            this.failConfigWaitOnly(`session.created not received within ${this.configReadinessTimeoutMs}ms — endpoint silent during startup`);
        }, this.configReadinessTimeoutMs);
        // Node-only nicety: never let a readiness timer keep the process alive (browser bundles
        // of this server package don't exist; unref is feature-detected anyway).
        (this.configReadinessTimer as { unref?: () => void }).unref?.();
    }

    /**
     * Readiness deadline in milliseconds for the deferred-config wait. Only affects consumers of
     * {@link WaitForConfigApplied}; the deferred apply itself is not cancelled. Overridable.
     */
    protected get configReadinessTimeoutMs(): number {
        return 15_000;
    }

    /** Rejects a pending config wait WITHOUT removing the deferred listener (timeout semantics). */
    private failConfigWaitOnly(message: string): void {
        if (this.rejectConfigApplied) {
            const reject = this.rejectConfigApplied;
            this.rejectConfigApplied = null;
            this.resolveConfigApplied = null;
            reject(new Error(message));
        }
    }

    /** Clears the readiness-deadline timer (config applied, or session torn down). */
    private clearConfigReadinessTimer(): void {
        if (this.configReadinessTimer) {
            clearTimeout(this.configReadinessTimer);
            this.configReadinessTimer = null;
        }
    }

    /** Removes a still-pending deferred-config listener (teardown before `session.created`). */
    private clearPendingConfigListener(): void {
        if (this.pendingConfigListener) {
            this.connection.off('event', this.pendingConfigListener);
            this.pendingConfigListener = null;
        }
    }

    /**
     * Resolves once the initial session config has been APPLIED (sent on the socket) — immediately
     * for providers that configure synchronously, or on the server's `session.created` frame for
     * deferring providers. Rejects if the transport dies (fatal error or unexpected close) or the
     * consumer closes the session before the config went out.
     *
     * The base {@link OpenAIRealtime.StartSession} deliberately does NOT await this (OpenAI
     * semantics: the session handle is returned while the handshake completes). Drivers whose
     * contract promises "ready only after config is applied" (HuggingFace) await it in their
     * `StartSession` override.
     */
    public WaitForConfigApplied(): Promise<void> {
        return this.configAppliedPromise;
    }

    /** Rejects a still-pending {@link WaitForConfigApplied} (transport death / early consumer close). */
    private failConfigWait(message: string): void {
        this.clearConfigReadinessTimer();
        this.clearPendingConfigListener();
        if (this.readinessState === 'pending') {
            this.failReadiness(message);
        }
        if (this.rejectConfigApplied) {
            const reject = this.rejectConfigApplied;
            this.rejectConfigApplied = null;
            this.resolveConfigApplied = null;
            reject(new Error(message));
        }
    }

    // ---- IRealtimeSession outbound ----

    /**
     * @inheritdoc
     *
     * Appends one audio frame to the input audio buffer. The session sends audio only, so a frame of another kind (a
     * camera or screen frame) is dropped, never appended as audio, and reported once per kind and type. The xAI and
     * Hugging Face sessions inherit this.
     */
    public SendInput(frame: RealtimeInputFrame): void {
        if (frame.Kind !== 'audio') {
            this.droppedInput.Report(frame);
            return;
        }
        this.connection.send({
            type: 'input_audio_buffer.append',
            audio: this.encodeBase64(frame.Data),
        });
    }

    /** @inheritdoc */
    public async RegisterTools(tools: RealtimeToolDefinition[]): Promise<void> {
        this.currentTools = tools;
        // `tools` REPLACES the session's whole list, so the hosted tools (MCP servers, provider-hosted
        // tools) the session config declared are appended again — re-checked against the new names.
        const functionTools = this.mapTools(tools);
        const hosted = this.lastFeatures ? BuildHostedTools(this.profile, this.lastFeatures, functionTools) : [];
        const session: GARealtimeSessionCreateRequest = { type: 'realtime', tools: [...functionTools, ...hosted] };
        this.connection.send({ type: 'session.update', session: toWireSession(session) });
    }

    /**
     * @inheritdoc
     *
     * Completes the tool-call loop for OpenAI: sends a `conversation.item.create` with a
     * `function_call_output` item carrying the tool output, then a `response.create` so the model
     * continues the turn with the result in context. While a reconnect is moving the session the
     * result is held and sent on the new connection (see `holdToolResultDuringReconnect`).
     *
     * @param callID The `CallID` from the originating {@link RealtimeToolCall}.
     * @param output The tool's result as a JSON-stringified string.
     */
    public async SendToolResult(callID: string, output: string): Promise<void> {
        if (this.holdToolResultDuringReconnect(callID, output)) {
            return;
        }
        const name = this.pendingToolCallNames.get(callID) ?? callID;
        this.conversationMemory.Record({
            Kind: 'toolResult',
            Name: name,
            OutputJson: output,
        });
        this.pendingToolCallNames.delete(callID);
        if (this.callsFromBeforeReseed.delete(callID)) {
            const item: RealtimeConversationItemUserMessage = {
                type: 'message',
                role: 'user',
                content: [{ type: 'input_text', text: RenderLateToolResultNote(name, output) }],
            };
            this.connection.send({ type: 'conversation.item.create', item });
            this.connection.send({ type: 'response.create' });
            this.responseActive = true;
            this.NotifyTurnStarted();
            return;
        }
        const item: RealtimeConversationItemFunctionCallOutput = {
            type: 'function_call_output',
            call_id: callID,
            output,
        };
        this.connection.send({ type: 'conversation.item.create', item });
        this.connection.send({ type: 'response.create' });
        if (this.pendingToolCallNames.size === 0) {
            this.NotifyToolCallsDrained();
        }
        // This deliberately triggers a response — mark it active eagerly so an interim
        // RequestSpokenUpdate arriving before the server's response.created cannot collide.
        this.responseActive = true;
        this.NotifyTurnStarted();
    }

    /**
     * @inheritdoc
     *
     * Injects a **system-role** conversation item (`conversation.item.create`) the model can draw
     * on the next time it speaks, WITHOUT a `response.create` — so no spoken reply is forced.
     *
     * NOTE: the role must be `'system'` — gpt-realtime rejects `'developer'` items ("Developer
     * messages are only supported for quicksilver sessions"); same constraint the client-direct
     * driver hit. Item creation is always safe mid-response on OpenAI, so no collision guard is
     * needed here (unlike {@link OpenAIRealtimeSession.RequestSpokenUpdate}).
     *
     * @param text The context note to append to the conversation.
     */
    public SendContextNote(text: string, options?: RealtimeContextNoteOptions): void {
        this.conversationMemory.Record({
            Kind: 'note',
            Text: text,
            ...options,
        });
        const item: RealtimeConversationItemSystemMessage = {
            type: 'message',
            role: 'system',
            content: [{ type: 'input_text', text }],
        };
        this.connection.send({ type: 'conversation.item.create', item });
    }

    /**
     * @inheritdoc
     *
     * Triggers ONE short spoken update via `response.create` with per-response `instructions`.
     *
     * **Collision behavior: skip.** The Realtime API rejects a `response.create` while another
     * response is active, so when {@link responseActive} is set the request is dropped — interim
     * updates are disposable by contract (the next update or the final result supersedes them).
     * When sent, the flag is set eagerly (before the server's `response.created` echo) so two
     * back-to-back local triggers can't both fire.
     *
     * @param instructions Instructions for the single spoken update. **Blank/empty means "respond now using
     *   the SESSION system prompt"** (the meeting-mode bridge trigger passes `''`); a non-empty value is
     *   forwarded as a per-response override **carrying the session prompt ahead of it** — see below.
     */
    public RequestSpokenUpdate(instructions: string): boolean {
        if (this.responseActive) {
            RealtimeDiagLog(`[${this.profile.providerKey}Realtime][diag] RequestSpokenUpdate SKIPPED — a response is already active (interim updates are disposable)`);
            return false; // NOT sent — the caller (bridge) releases the floor instead of wedging on it
        }
        this.responseActive = true;
        this.NotifyTurnStarted();
        const direction = typeof instructions === 'string' ? instructions.trim() : '';
        RealtimeDiagLog(`[${this.profile.providerKey}Realtime][diag] RequestSpokenUpdate → sending response.create (perResponseInstructions=${direction.length > 0 ? 'yes' : 'none → session prompt governs'})`);
        // CRITICAL: OpenAI's `response.create` treats `response.instructions` as a FULL override of the
        // session system prompt for that response. A blank value ⇒ plain `response.create` ⇒ the session
        // prompt governs; forwarding `''` as an override would wipe the co-agent identity framing (incl.
        // the "call invoke-target-agent, don't do the work yourself" directive) and the model would answer
        // directly instead of delegating.
        //
        // ⚠️ THE SAME IS TRUE OF A NON-BLANK VALUE, and that half went unguarded until #4591. A caller
        // handing over a real direction — an opening nudge, a silence check-in, a progress narration —
        // wiped the identity just as thoroughly and far less visibly: only the ONE turn riding this method
        // lost it, so the session read as intermittently amnesiac rather than as misconfigured. Observed
        // downstream (bizapps-caliber#397) as an interviewer opening a hiring assessment with "I'm ChatGPT,
        // your friendly voice companion" while every other turn in the same session correctly gave her
        // configured name. So the session prompt is carried AHEAD of the direction, which keeps the
        // direction last — the most recent line is the one the model weights hardest — and means no caller
        // has to restate an identity the session already holds.
        const identity = this.profile.responseInstructionsAddToPrompt ? null : this.activeSystemPrompt;
        const perResponse = identity === null ? direction : `${identity}\n\n${direction}`;
        this.connection.send(
            direction.length > 0
                ? { type: 'response.create', response: { instructions: perResponse } }
                : { type: 'response.create' },
        );
        return true; // a response.create was issued — the bridge may hold the floor for this turn
    }

    /** @inheritdoc — profile-gated: only providers whose endpoint honors a live partial `session.update`. */
    public get Capabilities(): RealtimeSessionCapabilities {
        const caps: RealtimeSessionCapabilities = {
            ...this.driverFacts,
            CanReconfigureTurnMode: this.profile.supportsLiveReconfigure,
            SupportsTextOnlyOutput: this.profile.supportsTextOnlyOutput !== false,
            SupportsSilentAudioMode: true,
        };
        if (this.profile.supportsDynamicToolSet) {
            caps.SupportsDynamicToolSet = true;
        }
        return caps;
    }

    /**
     * Deletes a previously committed conversation item from OpenAI's active socket context
     * (`conversation.item.delete`), keeping the live context lean after rolling compaction.
     */
    public DeleteConversationItem(itemId: string): boolean {
        const trimmed = itemId?.trim();
        if (!trimmed || this.closedByConsumer) {
            return false;
        }
        this.connection.send({
            type: 'conversation.item.delete',
            item_id: trimmed,
        } as RealtimeClientEvent);
        return true;
    }

    /**
     * @inheritdoc
     *
     * Live turn-mode change via a partial `session.update` — flips server-VAD auto-response on/off without
     * reconnecting (e.g. re-gate a 1:1 agent to meeting mode when its room becomes multi-agent). It re-sends
     * the merged `audio.input` block (transcription, turn detection and any raw bag `audio.input` override)
     * so the partial update can't drop them. It never sends `audio.output`: OpenAI rejects a voice change on
     * a live session once audio has played.
     *
     * The frame always carries `audio.input.turn_detection`, because flipping `create_response` is the
     * whole point. The explicit live `DisableAutoResponse` wins over any bag `create_response`: the
     * caller asked for this mode now. The one exception is a bag `turn_detection: null`, re-sent as `null`
     * in either mode so VAD stays off, as it was at start: without VAD nothing auto-responds.
     */
    public Reconfigure(params: RealtimeReconfigureParams): void {
        if (!this.profile.supportsLiveReconfigure) {
            // The profile declares no live-reconfigure support — advertising Capabilities false is
            // the primary guard; this no-op is defense-in-depth against callers that skip the check.
            RealtimeDiagLog(`[${this.profile.providerKey}Realtime][diag] Reconfigure ignored — profile declares no live turn-mode support`);
            return;
        }
        const disable = params.DisableAutoResponse === true;
        this.lastReconfigureDisableAutoResponse = disable;
        // Before any start there are no remembered features: fall back to the profile's transcription
        // model only (a partial update must not fabricate `transcription: { model: undefined }` for
        // natively-transcribing providers — BuildAudioBlock omits it when no model is set).
        const features = this.lastFeatures ?? ExtractRealtimeFeatures({});
        // Preserve the session's resolved turn-detection MODE across the live flip: rebuild from
        // the remembered normalized request (semantic/native sessions stay semantic/native) and
        // only fall back to explicit server_vad when no request produced a block.
        const turnDetection: RealtimeAudioInputTurnDetection = {
            ...(this.profile.buildTurnDetection(disable, features.turnDetection) ?? { type: 'server_vad', interrupt_response: true }),
            create_response: !disable,
        };
        const built = BuildAudioBlock(this.profile, features, turnDetection);
        const merged = MergeAudioOverride(built, features.rest.audio, disable);
        const input = this.buildReconfigureInput(merged, turnDetection, disable);
        this.connection.send({ type: 'session.update', session: toWireSession(this.buildReconfigureSession(input)) });
    }

    /**
     * The {@link Reconfigure} session frame. A `'sessionTopLevel'` profile (xAI) takes `turn_detection`
     * at the session top level, so it moves out of `audio.input`; the rest of the input stays there.
     */
    private buildReconfigureSession(input: NonNullable<RealtimeSessionCreateRequest['audio']>['input']): GARealtimeSessionCreateRequest {
        if (this.profile.audioControlsPlacement !== 'sessionTopLevel') {
            return { type: 'realtime', audio: { input } };
        }
        return { type: 'realtime', ...liftAudioControls({ input }) };
    }

    /**
     * The `audio.input` for a {@link Reconfigure} frame: the merged input with a `turn_detection`
     * that always carries `create_response: !disable`. A merged `input` that is not an object (the
     * bag nulled it) contributes nothing, so the frame does not re-add what the bag removed.
     */
    private buildReconfigureInput(
        merged: RealtimeSessionCreateRequest['audio'] | undefined,
        turnDetection: RealtimeAudioInputTurnDetection,
        disable: boolean,
    ): NonNullable<RealtimeSessionCreateRequest['audio']>['input'] {
        const input: Record<string, unknown> = isPlainObject(merged?.input) ? { ...merged.input } : {};
        const mergedDetection = input.turn_detection;
        if (isPlainObject(mergedDetection)) {
            input.turn_detection = { ...mergedDetection, create_response: !disable };
        }
        else if (mergedDetection === null) {
            input.turn_detection = null; // the bag turned VAD off at start; keep it off (without VAD nothing auto-responds)
        }
        else {
            input.turn_detection = turnDetection;
        }
        // The bag's shape is unvalidated JSON, passed through for the provider to validate.
        return input as NonNullable<RealtimeSessionCreateRequest['audio']>['input'];
    }

    // ---- IRealtimeSession handler registration ----

    /** @inheritdoc */
    public OnOutput(handler: (chunk: ArrayBuffer) => void): void {
        this.outputHandler = handler;
    }

    /** @inheritdoc */
    public OnTranscript(handler: (t: RealtimeTranscript) => void): void {
        this.transcriptHandler = handler;
    }

    /** @inheritdoc */
    public OnToolCall(handler: (call: RealtimeToolCall) => void): void {
        this.toolCallHandler = handler;
    }

    /** @inheritdoc */
    public OnInterruption(handler: () => void): void {
        this.interruptionHandler = handler;
    }

    /** @inheritdoc */
    public OnUsage(handler: (u: RealtimeUsage) => void): void {
        this.usageHandler = handler;
    }

    /** @inheritdoc */
    public OnError(handler: (error: RealtimeSessionError) => void): void {
        this.errorHandler = handler;
    }

    /** @inheritdoc */
    public OnClose(handler: () => void): void {
        this.closeHandler = handler;
    }

    /**
     * Reconnects the underlying OpenAI-protocol WebSocket before connection expiry and either
     * resumes natively via `context.ResumptionHandle` (`?conversation_id=<handle>`) or seeds
     * accumulated conversation history (`ConversationSeed`) onto the replacement connection.
     */
    protected override async Reconnect(context: RealtimeReconnectContext): Promise<void> {
        if (context.Abandoned) {
            throw new Error(`[${this.profile.providerKey}Realtime] Reconnect attempt abandoned`);
        }
        if (!this.connectionFactory) {
            throw new Error(`[${this.profile.providerKey}Realtime] No connection factory available for Reconnect`);
        }
        const factoryResult = this.connectionFactory(
            context.UseNativeResumption ? (context.ResumptionHandle ?? undefined) : undefined
        );
        const nextConn = factoryResult instanceof Promise ? await factoryResult : factoryResult;
        const earlyFrames = await this.waitUntilReplacementReady(nextConn);
        // Stopped in the same synchronous run as the swap below, so no frame falls between collecting and listening.
        earlyFrames.Stop();
        if (context.Abandoned) {
            this.discardConnection(nextConn, 'its reconnect attempt was abandoned');
            throw new Error(`[${this.profile.providerKey}Realtime] Reconnect attempt abandoned`);
        }
        const prevConn = this.swapToConnection(nextConn, earlyFrames.Frames);

        const params = this.initialParams;
        if (params) {
            const fold = this.profile.foldInitialContextIntoPrompt;
            const initialCtx = params.InitialContext?.trim();
            const seedNote =
                fold && !context.ResumptionHandle && context.ConversationSeed
                    ? RenderRealtimeMemorySeedAsContextNote(context.ConversationSeed)
                    : null;
            const combinedFoldCtx = [initialCtx, seedNote].filter((s): s is string => !!s && s.length > 0).join('\n\n');
            const systemPrompt =
                fold && combinedFoldCtx.length > 0
                    ? `${params.SystemPrompt}\n\n## Prior context\n${combinedFoldCtx}`
                    : params.SystemPrompt;

            this.sendSessionUpdate(systemPrompt, this.currentTools ?? params.Tools, params.Config);
            if (this.lastReconfigureDisableAutoResponse !== undefined) {
                this.Reconfigure({ DisableAutoResponse: this.lastReconfigureDisableAutoResponse });
            }
            if (!fold && !context.ResumptionHandle && initialCtx && initialCtx.length > 0) {
                this.sendInitialContext(initialCtx);
            }
        }

        if (
            !this.profile.foldInitialContextIntoPrompt &&
            !context.ResumptionHandle &&
            context.ConversationSeed &&
            context.ConversationSeed.Entries.length > 0
        ) {
            this.sendSeedTurns(context.ConversationSeed);
        }

        this.responseActive = false;
        this.discardConnection(prevConn, 'the session moved to a new connection');
    }

    /** Sends a reconnect's conversation seed as text messages, in conversation order. */
    private sendSeedTurns(seed: RealtimeMemorySeed): void {
        for (const turn of RenderRealtimeMemorySeed(seed)) {
            if (turn.Role === 'user') {
                const item: RealtimeConversationItemUserMessage = {
                    type: 'message',
                    role: 'user',
                    content: turn.Texts.map((text) => ({ type: 'input_text', text })),
                };
                this.connection.send({ type: 'conversation.item.create', item });
            } else {
                const item: RealtimeConversationItemAssistantMessage = {
                    type: 'message',
                    role: 'assistant',
                    content: turn.Texts.map((text) => ({ type: 'output_text', text })),
                };
                this.connection.send({ type: 'conversation.item.create', item });
            }
        }
    }

    /**
     * Waits until a replacement connection is ready (its `session.created`, on a profile that defers its config until
     * then) while collecting every frame it delivers. Collection starts as soon as the connection exists and runs until
     * the caller calls `Stop`, which it does in the same synchronous run as its swap, so a frame that arrives together
     * with `session.created` is not lost before the session listens on the new connection.
     */
    private async waitUntilReplacementReady(conn: IOpenAIRealtimeConnection): Promise<{ readonly Frames: RealtimeServerEvent[]; Stop(): void }> {
        const frames: RealtimeServerEvent[] = [];
        const collect = (event: RealtimeServerEvent): void => {
            frames.push(event);
        };
        const stop = (): void => conn.off('event', collect);
        conn.on('event', collect);
        try {
            if (this.profile.deferInitialConfigUntilSessionCreated) {
                await this.awaitConnectionCreated(conn);
            }
        } catch (error) {
            stop();
            throw error;
        }
        return { Frames: frames, Stop: stop };
    }

    /**
     * Moves the session's listeners from its current connection to `nextConn` and dispatches the frames `nextConn`
     * delivered before the session listened on it (xAI's `conversation.created` among them carries the new
     * connection's resumption handle). Returns the connection it left.
     */
    private swapToConnection(nextConn: IOpenAIRealtimeConnection, earlyFrames: readonly RealtimeServerEvent[]): IOpenAIRealtimeConnection {
        const prevConn = this.connection;
        prevConn.off('event', this.eventListener);
        prevConn.off('error', this.errorListener);

        this.connection = nextConn;
        this.connection.on('event', this.eventListener);
        this.connection.on('error', this.errorListener);
        this.wireCloseListener(this.connection);
        for (const frame of earlyFrames) {
            this.dispatch(frame);
        }
        return prevConn;
    }

    /**
     * Closes a connection the session no longer uses, leaving a logged no-op `error` listener on it. The SDK turns an
     * error on a connection with no `error` listener into an unhandled rejection; closing a socket that is still
     * connecting raises one ("closed before the connection was established"), which would crash a host that has no
     * global handler.
     */
    private discardConnection(conn: IOpenAIRealtimeConnection, why: string): void {
        conn.on('error', (error: OpenAIRealtimeError) => {
            RealtimeDiagLog(`[${this.profile.providerKey}Realtime][diag] error on a discarded connection (${why}): ${error.message}`);
        });
        try {
            conn.close();
        } catch {
            // Nothing more to do with a connection whose close throws.
        }
    }

    protected override emitSessionError(error: RealtimeSessionError): void {
        if (this.closedByConsumer) {
            return;
        }
        this.errorHandler?.(error);
    }

    private awaitConnectionCreated(conn: IOpenAIRealtimeConnection): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            let settled = false;
            const stopWaiting = (): void => {
                settled = true;
                clearTimeout(timer);
                conn.off('event', onEvent);
                conn.off('error', onError);
            };
            const fail = (why: string, message: string): void => {
                stopWaiting();
                this.discardConnection(conn, why);
                reject(new Error(message));
            };

            const timer = setTimeout(() => {
                fail('session.created did not arrive in time', `session.created not received within ${REALTIME_CONNECTION_SETUP_TIMEOUT_MS}ms during reconnect`);
            }, REALTIME_CONNECTION_SETUP_TIMEOUT_MS);
            (timer as { unref?: () => void }).unref?.();

            const onEvent = (event: RealtimeServerEvent): void => {
                if (event.type === 'session.created') {
                    stopWaiting();
                    resolve();
                }
            };

            const onError = (error: OpenAIRealtimeError): void => {
                if (error.error == null) {
                    fail('it failed before session.created', error.message);
                }
            };

            conn.on('event', onEvent);
            conn.on('error', onError);
            // The socket's close listener cannot be removed, so one that fires later is ignored.
            conn.socket?.addEventListener('close', () => {
                if (!settled) {
                    fail('it closed before session.created', `${this.profile.unexpectedCloseMessage} before session.created during reconnect`);
                }
            });
        });
    }

    /** @inheritdoc */
    public async Close(): Promise<void> {
        this.DisposeReconnectTimers();
        this.failConfigWait('session closed by consumer before the initial config was applied');
        this.clearPendingConfigListener();
        this.connection.off('event', this.eventListener);
        this.connection.off('error', this.errorListener);
        this.discardConnection(this.connection, 'the session closed');
        this.clearHandlers();
    }

    /**
     * Drops all registered callback handlers so a closed session can't keep the caller's
     * dispatch/UI context reachable through a stale closure. Mirrors the same cleanup in the
     * Gemini and ElevenLabs realtime sessions.
     */
    private clearHandlers(): void {
        this.outputHandler = undefined;
        this.transcriptHandler = undefined;
        this.toolCallHandler = undefined;
        this.interruptionHandler = undefined;
        this.usageHandler = undefined;
        this.errorHandler = undefined;
        this.closeHandler = undefined;
    }

    // ---- Inbound event translation ----

    /**
     * Routes a provider server event to the matching contract handler. Each branch delegates to a
     * small, single-purpose handler to keep this dispatcher flat.
     *
     * Protected (not private) so OpenAI-compatible session subclasses can pre-translate legacy /
     * beta frame aliases before delegating here.
     *
     * @param event The OpenAI realtime server event.
     */
    protected dispatch(event: RealtimeServerEvent): void {
        const rawType = (event as { type?: string }).type;
        if (rawType === 'session.going_away' || rawType === 'go_away') {
            this.NotifyConnectionEnding();
            return;
        }
        if (this.profile.supportsNativeResumption && rawType === 'conversation.created') {
            const handle = (event as { conversation?: { id?: string } }).conversation?.id;
            if (typeof handle === 'string' && handle.trim().length > 0) {
                this.RecordResumptionHandle(handle.trim());
            }
        }
        if (rawType === 'response.text.delta') {
            const delta = (event as { delta?: string }).delta;
            if (typeof delta === 'string') {
                return this.emitTranscript('assistant', delta, false);
            }
            return;
        }
        if (rawType === 'response.text.done') {
            const text = (event as { text?: string }).text;
            if (typeof text === 'string') {
                return this.emitTranscript('assistant', text, true);
            }
            return;
        }
        switch (event.type) {
            case 'response.output_audio.delta':
                return this.handleAudioDelta(event.delta);
            case 'response.output_audio_transcript.delta':
                return this.emitTranscript('assistant', event.delta, false);
            case 'response.output_audio_transcript.done':
                return this.emitTranscript('assistant', event.transcript, true);
            case 'response.output_text.delta':
                return this.emitTranscript('assistant', event.delta, false);
            case 'response.output_text.done':
                return this.emitTranscript('assistant', event.text, true);
            case 'conversation.item.input_audio_transcription.delta':
                return this.emitTranscript('user', event.delta ?? '', false);
            case 'conversation.item.input_audio_transcription.completed':
                return this.handleUserTranscription(event.transcript, event.item_id);
            case 'input_audio_buffer.committed':
                return this.reserveUserTurn(event.item_id);
            case 'conversation.item.input_audio_transcription.failed':
                return this.releaseUserTurn(event.item_id);
            case 'response.function_call_arguments.done':
                return this.handleFunctionCall(event.call_id, event.name, event.arguments);
            case 'input_audio_buffer.speech_started':
                // A new user turn begins — reset the streamed-transcription flag so its first
                // completed is a fresh (non-replacing) final. Do this UNCONDITIONALLY (not only on
                // true barge-in): handleInterruption gates its handler on responseActive, but the
                // turn boundary is real regardless of whether the model was mid-response.
                this.userTurnTranscribed = false;
                return this.handleInterruption();
            case 'response.created':
                // The model has taken the floor — the user's turn is definitively over. Clear the
                // continuation anchor so a LATER utterance can never be merged into it just because it
                // happens to start with the same words.
                this.lastUserTranscript = '';
                // A response is in flight (whether server-VAD-triggered or locally triggered).
                this.responseActive = true;
                this.NotifyTurnStarted();
                return;
            case 'response.done':
                // Emitted for every terminal status (completed, cancelled, failed) — always clears.
                this.responseActive = false;
                this.NotifyTurnEnded();
                return this.handleResponseDone(ResolveResponseDoneUsage(event));
            case 'input_audio_buffer.timeout_triggered':
                // The idle timeout (turn detection `IdleTimeoutMs`) fired: the provider commits the
                // silence as a user turn and answers it itself, so the usual response frames follow.
                RealtimeDiagLog(`[${this.profile.providerKey}Realtime][diag] Idle timeout reached — the provider is re-engaging the user`);
                return;
            default:
                return this.dispatchMcpEvent(event);
        }
    }

    /**
     * Emits one user transcription that carries the turn's FULL text so far — every OpenAI
     * `input_audio_transcription.completed`, and each of the cumulative captions a streaming provider
     * re-sends for one utterance (Grok repeats `.completed`, and sends `.updated` snapshots too).
     *
     * The 2nd+ caption of a turn REPLACES the turn's row in place rather than appending a duplicate.
     * Two ways a caption can be a replacement:
     *   1. another caption already landed in THIS turn for the same item (`userTurnTranscribed`); a
     *      late caption for an EARLIER item can land after the next `speech_started`, and the next
     *      item's transcript must not replace it; or
     *   2. it CONTINUES the previous utterance — the provider re-emitted the whole thing with more
     *      words on the end. This second case is what rescues a mid-sentence pause: the VAD fires
     *      `speech_started` (clearing the flag) even though the user never stopped talking, and
     *      without the continuation test that one spoken thought persists as several rows, each a
     *      longer copy of the last.
     *
     * An empty transcription (a VAD false positive) is no turn: it gives up the place reserved for
     * its item and, not being part of a streamed utterance, leaves the per-turn state alone.
     *
     * Protected so compat-endpoint sessions can route their own cumulative caption frames here.
     *
     * @param text The full transcription of the user's turn so far.
     * @param rawItemId Optional provider conversation item id for memory-order correlation.
     */
    protected handleUserTranscription(text: string, rawItemId?: string): void {
        const itemId = normalizeItemId(rawItemId);
        if (!text || text.trim().length === 0) {
            if (itemId !== undefined) {
                this.conversationMemory.ReleaseUserTurn(itemId);
            }
            return;
        }
        const sameItem = itemId === undefined || this.userTurnItemId === undefined || itemId === this.userTurnItemId;
        const replacesPrevious = (this.userTurnTranscribed && sameItem) || IsTranscriptContinuation(this.lastUserTranscript, text);
        this.userTurnTranscribed = true;
        this.userTurnItemId = itemId;
        this.lastUserTranscript = text;
        this.emitTranscript('user', text, true, replacesPrevious, itemId);
    }

    /**
     * Handles the MCP slice of the server-event stream. MCP tool calls execute SERVER-SIDE at the
     * provider (no MJ round-trip like function tools), so most lifecycle frames are diag-only. The
     * one that needs action — `mcp_approval_request` — cannot be satisfied yet (no approval UX in
     * the agent layer), so it is surfaced as a RECOVERABLE session error instead of silently
     * stalling the session; config authors should declare MCP servers with `require_approval: 'never'`.
     *
     * The frames are matched by type string because the pinned SDK's `RealtimeServerEvent` union
     * carries them with dedicated interfaces already (`McpListToolsFailed`, `ResponseMcpCallFailed`, etc.).
     *
     * @param event The (possibly MCP-related) server event.
     */
    private dispatchMcpEvent(event: RealtimeServerEvent): void {
        switch (event.type) {
            case 'response.mcp_call.failed':
                RealtimeDiagLog(`[${this.profile.providerKey}Realtime][diag] MCP tool call FAILED`);
                this.errorHandler?.({ Message: 'A remote MCP tool call failed at the provider', Fatal: false });
                return;
            case 'mcp_list_tools.failed':
                RealtimeDiagLog(`[${this.profile.providerKey}Realtime][diag] MCP server tool listing FAILED`);
                this.errorHandler?.({ Message: 'Listing tools from a remote MCP server failed at the provider', Fatal: false });
                return;
            default:
                // mcp_approval_request arrives as a conversation item add — detect it structurally.
                if (event.type === 'conversation.item.added' && event.item?.type === 'mcp_approval_request') {
                    // DEFENSIVE AUTO-DENY: no approval UX exists yet, and the model BLOCKS forever
                    // awaiting an mcp_approval_response — dead air from the user's perspective. A
                    // denial lets the model continue and voice the refusal instead of wedging the
                    // turn. Config authors who want silent MCP flow declare require_approval:'never'.
                    const approvalRequestId = event.item.id;
                    if (approvalRequestId) {
                        this.connection.send({
                            type: 'conversation.item.create',
                            item: {
                                type: 'mcp_approval_response',
                                approval_request_id: approvalRequestId,
                                approve: false,
                            },
                        } as RealtimeClientEvent);
                        RealtimeDiagLog(`[${this.profile.providerKey}Realtime][diag] MCP approval request AUTO-DENIED (no approval UX yet) — request ${approvalRequestId}`);
                    }
                    this.errorHandler?.({
                        Message: "An MCP server requested tool approval; no approval UX exists yet, so it was automatically DENIED (the model continues and voices the refusal). Declare the server with require_approval: 'never' to avoid the round-trip.",
                        Fatal: false,
                    });
                }
                return;
        }
    }

    /** Decodes a base64 audio delta and forwards it to the output handler. */
    private handleAudioDelta(deltaBase64: string): void {
        this.outputHandler?.(this.decodeBase64(deltaBase64));
    }

    /**
     * Keeps a committed user turn's place in conversation memory. Its transcription can finish after the model has
     * answered or called a tool, and a reseed must not put the request after what it caused (the model could run the
     * tool again). Only while input transcription is on: without it no transcript comes to fill the place.
     */
    private reserveUserTurn(rawItemId: string | undefined): void {
        const itemId = normalizeItemId(rawItemId);
        if (this.transcribesUserInput && itemId !== undefined) {
            this.conversationMemory.ReserveUserTurn(itemId);
        }
    }

    /** The provider could not transcribe a committed user item, so no transcript will fill the place kept for it. */
    private releaseUserTurn(rawItemId: string | undefined): void {
        const itemId = normalizeItemId(rawItemId);
        RealtimeDiagLog(`[${this.profile.providerKey}Realtime][diag] input transcription failed for item ${itemId ?? '(no id)'}; the turn is left out of conversation memory`);
        if (itemId !== undefined) {
            this.conversationMemory.ReleaseUserTurn(itemId);
        }
    }

    /**
     * Emits a transcript event, skipping empty/whitespace text — empty captions are pure noise.
     *
     * @param replacesPrevious When true, this final REPLACES the current turn's persisted row in
     *   place (streamed-transcription providers whose repeated completeds carry the full growing
     *   text) rather than appending a new turn. Defaults to false (append/normal final).
     * @param itemId The provider item id of a user transcript: conversation memory fills the place reserved for it
     *   at commit, or grows that item's turn in place.
     */
    private emitTranscript(role: 'user' | 'assistant', text: string, isFinal: boolean, replacesPrevious = false, itemId?: string): void {
        if (!text || text.trim().length === 0) {
            return;
        }
        if (isFinal) {
            this.conversationMemory.Record({
                Kind: role,
                Text: text,
                ...(replacesPrevious ? { ReplacesPrevious: true } : {}),
                ...(role === 'user' && itemId !== undefined ? { ItemId: itemId } : {}),
            });
        }
        this.transcriptHandler?.({ Role: role, Text: text, IsFinal: isFinal, ReplacesPrevious: replacesPrevious });
    }

    /** Forwards a completed function call to the tool-call handler. */
    private handleFunctionCall(callId: string, name: string, args: string): void {
        this.pendingToolCallNames.set(callId, name);
        this.conversationMemory.Record({
            Kind: 'toolCall',
            Name: name,
            ArgumentsJson: args,
        });
        this.toolCallHandler?.({ CallID: callId, ToolName: name, Arguments: args });
    }

    /**
     * Notifies the interruption handler of TRUE barge-in only: user speech that cut off an
     * ACTIVE model response. A `speech_started` while the model is idle is just the user taking
     * their normal turn — the {@link IRealtimeSession.OnInterruption} contract explicitly excludes
     * it, so the raw frame is gated on {@link responseActive} (the server-bridged topology's proxy
     * for "model output in flight"). The provider cancels its own turn and emits a terminal
     * `response.done`, which clears the flag.
     */
    private handleInterruption(): void {
        if (!this.responseActive) {
            return;
        }
        this.interruptionHandler?.();
    }

    /**
     * Classifies an SDK connection error and forwards it to the error handler. The SDK routes
     * BOTH kinds through its `'error'` emitter: provider `error` server frames carry a payload in
     * `error.error` (recoverable — the session stays open, `Fatal: false`) while transport-level
     * failures (socket error, unparseable frame, failed send) have no payload (`Fatal: true` —
     * including the credential/token-expiry case, which surfaces as a transport teardown).
     */
    private handleConnectionError(error: OpenAIRealtimeError): void {
        const isProviderFrame = error.error != null;
        if (!isProviderFrame) {
            this.failConfigWait(error.message);
            if (this.IsReconnecting) {
                return;
            }
        }
        this.errorHandler?.({
            Message: error.message,
            Code: error.error?.code ?? undefined,
            Fatal: !isProviderFrame,
        });
    }

    /**
     * Handles the raw socket closing. A consumer-initiated {@link Close} is expected and silent;
     * anything else (provider hangup, network drop, token death) is surfaced as a FATAL error —
     * so consumers finalize instead of idling on a dead socket — followed by the close handler.
     */
    private handleSocketClose(): void {
        if (this.closedByConsumer || this.IsReconnecting) {
            return;
        }
        this.failConfigWait(this.profile.unexpectedCloseMessage);
        this.errorHandler?.({ Message: this.profile.unexpectedCloseMessage, Fatal: true });
        this.closeHandler?.();
    }

    /**
     * Translates a response's usage block into a {@link RealtimeUsage} update, INCLUDING the
     * per-modality token details the GA API reports — realtime cost attribution is impossible
     * without the audio/text/cached split (audio-in bills ~8x text-in on GPT Realtime 2.1).
     */
    private handleResponseDone(usage: GARealtimeResponseUsage | undefined): void {
        if (!usage) {
            return;
        }
        const update: RealtimeUsage = {
            InputTokens: usage.input_tokens ?? 0,
            OutputTokens: usage.output_tokens ?? 0,
        };
        const input = MapRealtimeUsageModalityDetail(usage.input_token_details);
        if (input) {
            update.InputTokenDetails = input;
        }
        const output = MapRealtimeUsageModalityDetail(usage.output_token_details);
        if (output) {
            update.OutputTokenDetails = output;
        }
        this.usageHandler?.(update);
    }

    // ---- Config helpers ----

    /**
     * The session system prompt currently in force — the co-agent's identity, persona and standing
     * directives, exactly as the last `session.update` established them.
     *
     * Retained because {@link RequestSpokenUpdate} has to carry it: a per-response `instructions`
     * override REPLACES it rather than adding to it, so a spoken update that does not restate it
     * speaks with no identity at all (#4591). Null before the first `session.update`.
     */
    private activeSystemPrompt: string | null = null;

    /** Sends the `session.update` that establishes instructions, input transcription, tools, and GA features. */
    private sendSessionUpdate(systemPrompt: string, tools?: RealtimeToolDefinition[], config?: JSONObject): void {
        // Remembered here rather than at the call site so a LIVE Reconfigure that rebuilds the session
        // cannot leave the two disagreeing: whatever was last SENT is what the model is holding.
        this.activeSystemPrompt = systemPrompt.trim().length > 0 ? systemPrompt : null;
        // Pull the MJ-idiomatic feature keys OUT of the open Config bag: the host-neutral meeting flag
        // (disableAutoResponse), the output voice, and the GA features (reasoningEffort/parallelToolCalls/
        // mcpTools) — each translated to its provider-native field only when the profile confirms support,
        // and never sent raw to the API. In a multi-agent meeting the BRIDGE (after its turn policy gates
        // on addressing), not the model, decides WHEN to speak — so we disable server-VAD auto-response
        // while KEEPING detection so input transcription and barge-in still work. A 1:1 call (flag absent)
        // keeps the provider's default auto-response.
        const features = ExtractRealtimeFeatures(config);
        // Remember all extracted features (normalized turn request, transcription model, the bag
        // `audio` fragment) so a LIVE Reconfigure (meeting-mode flip) rebuilds the same audio block:
        // the same turn mode (no silent downgrade of a semantic/native session to server_vad), the
        // same transcription model and the same bag override.
        this.lastFeatures = features;
        // Opts into USER input transcription (as CreateClientSession does) so user-role transcripts flow
        // server-bridged too; see BuildSessionPayload for how the audio block and raw override merge.
        const session = BuildSessionPayload(
            this.profile,
            features,
            systemPrompt,
            this.initialParams?.OutputMode,
            this.initialParams?.ListenOnly,
        );
        // Read from what is sent: a bag `audio.input.transcription: null` turns transcription off.
        this.transcribesUserInput = isPlainObject(session.audio?.input?.transcription);
        if (this.profile.supportsNativeResumption && !this.zeroDataRetention) {
            session.resumption = { enabled: true };
        }
        if (tools && tools.length > 0) {
            session.tools = this.mapTools(tools);
        }
        applyGAFeatures(session, features, this.profile);
        this.connection.send({ type: 'session.update', session: toWireSession(session) });
    }

    /** Seeds the conversation with initial context as a user text message. */
    private sendInitialContext(context: string): void {
        const item: RealtimeConversationItemUserMessage = {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: context }],
        };
        this.connection.send({ type: 'conversation.item.create', item });
    }

    /** Maps Core tool definitions up to OpenAI's native function-tool schema (shared mapping). */
    private mapTools(tools: RealtimeToolDefinition[]): RealtimeFunctionTool[] {
        return mapRealtimeTools(tools);
    }

    // ---- Encoding helpers ----

    /** Encodes a raw media frame as base64 for the provider's append event. */
    private encodeBase64(chunk: ArrayBuffer): string {
        return Buffer.from(chunk).toString('base64');
    }

    /** Decodes a base64 audio delta into a freshly-allocated `ArrayBuffer`. */
    private decodeBase64(data: string): ArrayBuffer {
        const buffer = Buffer.from(data, 'base64');
        const out = new ArrayBuffer(buffer.byteLength);
        new Uint8Array(out).set(buffer);
        return out;
    }
}
