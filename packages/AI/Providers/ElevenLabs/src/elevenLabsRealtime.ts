// ElevenLabs Agents Platform — realtime (voice) driver.
import { ElevenLabs, ElevenLabsClient } from '@elevenlabs/elevenlabs-js';

// MemberJunction AI core contract
import {
    AsConfigRecord,
    BaseRealtimeModel,
    BaseRealtimeSession,
    ResolveRealtimeTiming,
    RealtimeDroppedInputReporter,
    RenderRealtimeMemorySeedAsContextNote,
    RenderLateToolResultNote,
    type ClientRealtimeSessionConfig,
    type IRealtimeSession,
    type RealtimeReconnectContext,
    type RealtimeContextNoteOptions,
    type RealtimeSessionParams,
    type RealtimeToolDefinition,
    type RealtimeTranscript,
    type RealtimeToolCall,
    type RealtimeUsage,
    type RealtimeSessionError,
    type JSONObject,
    type JSONValue,
    type RealtimeTurnDetectionSettings,
    type RealtimeVoiceOption,
    type RealtimeInputFrame,
    type RealtimeDriverFacts,
    type SupportedTurnSettingsMap,
    RealtimeDriverFactsOf,
} from '@memberjunction/ai';
import { BaseSingleton, RegisterClass } from '@memberjunction/global';
import { ElevenLabsPremadeVoices } from './elevenLabsVoices';

/**
 * Lifetime of an ElevenLabs signed websocket URL: the browser (or server bridge) must OPEN the
 * conversation within ~15 minutes of minting; an already-open conversation continues past it.
 */
const ELEVENLABS_SIGNED_URL_TTL_MS = 15 * 60 * 1000;

/**
 * Prefix of native ElevenLabs agent ids (e.g. `agent_3701k3ttaq12ewp8b7qv5rfyszkz`). When
 * `RealtimeSessionParams.Model` carries this prefix the driver treats it as a VERBATIM agent id
 * (a deployment-managed agent); otherwise it is the NAME of the driver-managed agent to ensure.
 */
const ELEVENLABS_AGENT_ID_PREFIX = 'agent_';

/**
 * How many times {@link ElevenLabsRealtime.findAgentByName} looks for a managed agent before
 * concluding it does not exist. More than one because ElevenLabs' agent search is eventually
 * consistent and a single miss would fork a duplicate agent (see that method).
 */
const MAX_AGENT_LOOKUP_ATTEMPTS = 3;

/** Base backoff between agent-lookup retries; attempt N waits N × this. */
const AGENT_LOOKUP_RETRY_BASE_MS = 500;

/**
 * Placeholder prompt stored on the MANAGED agent's server-side configuration. The real
 * per-session system prompt is supplied at conversation start via
 * `conversation_initiation_client_data.conversation_config_override.agent.prompt.prompt`,
 * which the managed agent's platform settings explicitly enable.
 */
const MANAGED_AGENT_BASE_PROMPT =
    'You are a MemberJunction realtime co-agent. The effective system prompt for each session is ' +
    'supplied at conversation start via the prompt override; this base prompt is a placeholder.';

/**
 * The per-session overrides the MANAGED agent must allow, in the SDK's camelCase shape.
 *
 * ElevenLabs DROPS any `conversation_config_override` field the agent has not explicitly enabled,
 * so every override the driver sends has to be declared here first — this is what
 * {@link ElevenLabsRealtime.buildAgentBody} WRITES onto a managed agent.
 *
 * Adding an override here is only HALF the job: {@link ElevenLabsRealtime.OverridesSatisfied}
 * must require it too, or an already-deployed agent still matches on tools, is never re-PATCHed,
 * and silently drops the new override forever — precisely the defect behind issue #3374. The two
 * halves are pinned together by the round-trip test "considers an agent this driver just
 * provisioned already satisfied".
 *
 * Returned fresh per call so no caller can mutate the shared definition.
 */
function buildRequiredOverrideEnablement(): ElevenLabs.ConversationConfigClientOverrideConfigInput {
    return {
        // `prompt.llm: true` makes the conversational MODEL a per-session choice (#3859). The
        // platform has no such flag for `temperature` (see PromptAgentApiModelOverrideConfig), so
        // temperature is deliberately NOT here — it is agent-body state, applied at ensure time and
        // re-PATCHed on drift via ModelSettingsSatisfied.
        agent: { prompt: { prompt: true, llm: true }, firstMessage: true },
        tts: { voiceId: true },
    };
}

/**
 * A neutral config-bag key as a usable string, or `undefined` when it is absent, blank, or not a
 * string — the shared rule behind every per-session override this driver resolves.
 *
 * Blank-is-absent, rather than blank-is-a-value, because for each of these keys the empty form is
 * the setting being UNSET rather than a value worth sending: an empty `voice_id` would kill the
 * whole session over a misconfigured persona, and an empty `first_message` IS the platform's
 * wait-for-the-user default. Sending either would be noise at best.
 */
function resolveTrimmedConfigString(config: JSONObject | undefined, key: string): string | undefined {
    const value = config?.[key];
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * The one declaration of what this driver honours; feeds both {@link ELEVENLABS_SUPPORTED_TURN_SETTINGS}
 * and the driver's static facts. A const here (not read off the class) because the class is defined later
 * in the module.
 */
const ELEVENLABS_TURN_SETTING_FIDELITY: SupportedTurnSettingsMap = { Eagerness: 'exact' };

/**
 * The turn-detection settings this driver can actually deliver to ElevenLabs (#3534).
 *
 * MJ's {@link RealtimeTurnDetectionSettings} carries four — `Mode`, `Eagerness`, `Threshold`,
 * `SilenceDurationMs` — and **ElevenLabs can express exactly one**. Its `TurnConfig` has
 * `turnEagerness` and nothing corresponding to a server-VAD activation threshold or a trailing
 * silence duration: `turnTimeout` is the wait before RE-ENGAGING a silent user, a different
 * quantity, so mapping `SilenceDurationMs` onto it would quietly change what the author asked
 * for. `Mode` has no analogue — ElevenLabs owns its turn model and does not expose the VAD under it.
 *
 * Declared rather than left implicit because the alternative — accepting all four and applying
 * one — is exactly the transmitted-then-discarded defect #3374 and #3859 exist to end. A caller
 * that needs to know what will survive can ask.
 */
export const ELEVENLABS_SUPPORTED_TURN_SETTINGS: ReadonlyArray<keyof RealtimeTurnDetectionSettings> =
    Object.keys(ELEVENLABS_TURN_SETTING_FIDELITY) as Array<keyof RealtimeTurnDetectionSettings>;

/**
 * Maps MJ's normalized `Eagerness` onto ElevenLabs' `turnEagerness`.
 *
 * The vocabularies differ in spelling, not meaning: MJ's `low` is "less eager, waits longer",
 * which is ElevenLabs' `patient`; `high` is `eager`. This is the setting that answers #3534 — an
 * agent taking a turn on room noise is one that is too eager, and `patient` is the fix.
 *
 * Returns `undefined` for absent, unrecognised or wrong-shaped input, so a typo leaves the agent
 * on the eagerness it was deployed with instead of silently resetting it.
 */
export function MapTurnEagerness(eagerness: unknown): ElevenLabs.TurnEagerness | undefined {
    switch (eagerness) {
        case 'low': return 'patient';
        case 'auto': return 'normal';
        case 'high': return 'eager';
        default: return undefined;
    }
}

/** The session's requested `turnEagerness`, read out of the config bag's `turnDetection` block. */
function resolveTurnEagerness(config: JSONObject | undefined): ElevenLabs.TurnEagerness | undefined {
    const turnDetection = config?.['turnDetection'];
    if (typeof turnDetection !== 'object' || turnDetection === null || Array.isArray(turnDetection)) {
        return undefined;
    }
    return MapTurnEagerness((turnDetection as JSONObject)['Eagerness']);
}

// ── Tool-parameter schema sanitization (ElevenLabs client-tool validator quirks) ──

/**
 * JSON-schema keywords whose values are DATA, not subschemas — the sanitizer's walker must not
 * descend into them (an enum/default/example value that happens to look like a schema is data).
 */
const NON_SUBSCHEMA_KEYWORDS = new Set(['enum', 'const', 'default', 'examples', 'description', 'title', 'required']);

/**
 * Pure sanitizer for tool-parameter JSON schemas bound for the ElevenLabs Agents Platform.
 *
 * ElevenLabs validates client-tool `parameters` schemas STRICTLY and its schema model only
 * allows `enum` on **string-typed** properties — a numeric enum such as
 * `{ type: 'number', enum: [12, 14, 18, 24, 32] }` is rejected at agents.create/update with
 * "Expected string. Received 12.". This provider quirk is handled here in the driver (never in
 * the tool definitions): the schema is deep-cloned and walked (nested objects, array `items`,
 * composition keywords — anything subschema-shaped); any NON-string node carrying `enum` has
 * the enum REMOVED and its allowed values appended to the node's `description`
 * (`"Allowed values: 12, 14, 18, 24, 32."`) so the model still sees the constraint. String
 * enums and everything else pass through unchanged.
 *
 * Pure and idempotent: the input is never mutated, and re-sanitizing a sanitized schema is a
 * no-op — which is what lets {@link ElevenLabsRealtime.ToolSetFingerprint} hash the sanitized
 * form on both the local and the round-tripped remote side without PATCH loops.
 */
export function SanitizeToolParametersForElevenLabs(schema: JSONObject): JSONObject {
    const clone = JSON.parse(JSON.stringify(schema)) as JSONObject;
    sanitizeSchemaNode(clone);
    return clone;
}

/** Recursive walker behind {@link SanitizeToolParametersForElevenLabs} (mutates the clone). */
function sanitizeSchemaNode(node: JSONValue): void {
    if (node === null || typeof node !== 'object') {
        return;
    }
    if (Array.isArray(node)) {
        for (const item of node) {
            sanitizeSchemaNode(item);
        }
        return;
    }
    const obj = node as JSONObject;
    stripDisallowedEnum(obj);
    ensureLeafDescription(obj);
    for (const [key, value] of Object.entries(obj)) {
        if (!NON_SUBSCHEMA_KEYWORDS.has(key)) {
            sanitizeSchemaNode(value);
        }
    }
}

/**
 * ElevenLabs' schema model requires every VALUE-typed subschema to declare one of
 * `description` / `dynamic_variable` / `is_system_provided` / `constant_value` /
 * `is_omitted` — a bare `{ type: 'string' }` array-items node 422s agents.create with
 * "Must set one of: description, …". Whenever a typed node lacks all of those markers,
 * synthesize a short generic description from its type. Idempotent (only fills gaps).
 */
function ensureLeafDescription(obj: JSONObject): void {
    const type = obj['type'];
    if (typeof type !== 'string') {
        return;
    }
    const hasMarker = ['description', 'dynamic_variable', 'is_system_provided', 'constant_value', 'is_omitted']
        .some((key) => obj[key] !== undefined);
    if (!hasMarker) {
        const article = /^[aeiou]/i.test(type) ? 'An' : 'A';
        obj['description'] = `${article} ${type} value.`;
    }
}

/**
 * If this schema node carries an `enum` ElevenLabs would reject (any non-string type — number,
 * integer, boolean, object, array, or untyped), removes the enum and folds the allowed values
 * into the node's `description`.
 */
function stripDisallowedEnum(obj: JSONObject): void {
    const enumValues = obj['enum'];
    if (!Array.isArray(enumValues) || obj['type'] === 'string') {
        return;
    }
    delete obj['enum'];
    const allowed = `Allowed values: ${enumValues.map((v) => JSON.stringify(v)).join(', ')}.`;
    const existing = obj['description'];
    obj['description'] =
        typeof existing === 'string' && existing.trim().length > 0 ? `${existing.trim()} ${allowed}` : allowed;
}

/**
 * Reduces a tool-parameter schema to the canonical form {@link ElevenLabsRealtime.ToolSetFingerprint}
 * hashes, so that the schema WE send and the schema ElevenLabs STORES compare equal. Two
 * normalizations, each answering a difference observed against the live API:
 *
 * 1. **Object keys are sorted.** The platform returns schema keys in its own order, so a
 *    key-order-sensitive `JSON.stringify` never matched what we sent.
 * 2. **Empty/default-valued entries are dropped** (`""`, `false`, `[]`). The platform
 *    MATERIALIZES its own defaults into the stored schema — `dynamic_variable: ""`,
 *    `is_omitted: false`, `required: []`, `isSystemProvided: false`, `constantValue: ""` —
 *    making the stored form a superset of ours. Pruning them on BOTH sides converges the two
 *    without having to enumerate (and chase) the platform's field list.
 *
 * Left as-is, either difference made the ensure flow see permanent drift and re-PATCH the
 * managed agent on every single session.
 *
 * ARRAYS KEEP THEIR ORDER — an array here is data (`enum` values, `required` names), so
 * reordering would make two genuinely different schemas hash alike.
 *
 * Accepted, deliberate loss of sensitivity: a field changing from `false`/`""`/`[]` to ABSENT
 * (or back) no longer registers as drift. Any change to a MEANINGFUL value still does.
 */
function canonicalizeSchemaForFingerprint(value: JSONValue): JSONValue {
    if (value === null || typeof value !== 'object') {
        return value;
    }
    if (Array.isArray(value)) {
        return value.map((item) => canonicalizeSchemaForFingerprint(item));
    }
    const source = value as JSONObject;
    const canonical: JSONObject = {};
    for (const key of Object.keys(source).sort()) {
        if (isMaterializedDefault(source[key])) {
            continue;
        }
        canonical[key] = canonicalizeSchemaForFingerprint(source[key]);
    }
    return canonical;
}

/**
 * Whether a value is one of the empty defaults the platform materializes into stored schemas.
 *
 * Matches on the VALUE, not on a list of known platform keys — deliberately, because chasing the
 * platform's field list is exactly the maintenance burden this avoids. The consequence is that it
 * prunes more than those fields: ANY entry whose value is `''`, `false`, or `[]` goes, including a
 * meaningful one such as `additionalProperties: false`.
 *
 * That is safe in the direction that matters. Pruning happens on BOTH sides, so it never
 * manufactures drift (no PATCH loop); it only costs sensitivity — two schemas differing solely by
 * the PRESENCE of such an entry hash alike. A change to a meaningful value (`false` → `true`) still
 * registers, because only one side then prunes.
 */
function isMaterializedDefault(value: JSONValue): boolean {
    return value === '' || value === false || (Array.isArray(value) && value.length === 0);
}

// ── Wire-event shapes (snake_case, exactly as the Agents websocket emits/accepts) ──
// The websocket protocol is spoken RAW (the SDK's high-level Conversation wrapper owns audio
// devices, which a server bridge must not), so the minimal frame shapes are declared here.

/** A parsed inbound websocket frame. The protocol multiplexes on `type`. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ElevenLabsServerEvent {
    type?: string;
    conversation_initiation_metadata_event?: {
        conversation_id?: string;
        agent_output_audio_format?: string;
        user_input_audio_format?: string;
    };
    audio_event?: { audio_base_64?: string; event_id?: number };
    user_transcription_event?: { user_transcript?: string };
    agent_response_event?: { agent_response?: string };
    agent_response_correction_event?: { original_agent_response?: string; corrected_agent_response?: string };
    client_tool_call?: { tool_name?: string; tool_call_id?: string; parameters?: JSONObject };
    interruption_event?: { event_id?: number };
    ping_event?: { event_id?: number; ping_ms?: number };
    vad_score_event?: { vad_score?: number };
}

// ── Transport / REST seams (typed subsets — fakes in tests, SDK / raw WS in prod) ──

/**
 * The minimal outbound surface of the conversation websocket the session depends on. Declaring
 * the seam as an interface lets unit tests inject a fully in-memory fake that captures outbound
 * frames and drives {@link ElevenLabsRealtimeSession.HandleServerEvent} with ElevenLabs-shaped
 * events — no websocket, no network.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ElevenLabsRealtimeSocket {
    /** Sends one JSON-serialized client frame. */
    send(data: string): void;
    /** Terminates the underlying connection. */
    close(): void;
}

/**
 * Arguments handed to {@link ElevenLabsRealtime.connectConversation}: the signed URL plus the
 * lifecycle callbacks, so the seam owns the entire websocket dance and tests substitute it
 * wholesale.
 */
export interface ElevenLabsConnectArgs {
    /** The signed `wss://…&token=…` URL minted for the agent. */
    SignedUrl: string;
    /** Invoked with each parsed inbound frame. */
    OnMessage: (event: ElevenLabsServerEvent) => void;
    /** Invoked on a websocket-level error (fatal — the session is unusable). */
    OnError: (message: string) => void;
    /** Invoked when the websocket closes. */
    OnClose: (code?: number, reason?: string) => void;
}

/**
 * Structural subset of the global `WebSocket` constructor used by the production
 * {@link ElevenLabsRealtime.connectConversation} seam (global in browsers and Node 22+;
 * typed structurally so the package compiles without DOM lib types).
 */
interface NativeWebSocketLike {
    onopen: (() => void) | null;
    onmessage: ((event: { data: unknown }) => void) | null;
    onerror: (() => void) | null;
    onclose: ((event: { code?: number; reason?: string }) => void) | null;
    send(data: string): void;
    close(): void;
}

/**
 * How long a fingerprint hit is trusted. Drift made by another MJAPI instance or in the ElevenLabs
 * dashboard is invisible to this process's cache, so a hit must expire to be repaired.
 */
const ENSURE_CACHE_TTL_MS = 10 * 60 * 1000;

/** What the ensure cache remembers per managed-agent name. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ManagedAgentCacheEntry {
    /** The ensure in flight or finished; callers for the same name await the same promise. */
    agentId: Promise<string>;
    /** Tool-set + model-settings fingerprint the ensure ran with; a different one re-runs the ensure. */
    fingerprint: string;
    /** Epoch ms the entry was created; an entry older than {@link ENSURE_CACHE_TTL_MS} is a miss. */
    cachedAt: number;
}

/**
 * The process-wide home of the managed-agent ensure cache (MJ#4803): one map per ElevenLabs API key,
 * shared by every {@link ElevenLabsRealtime} instance the session service builds. Entry semantics
 * (fingerprint match, in-flight promise sharing, eviction of a rejected ensure) are
 * {@link ElevenLabsRealtime.ensureAgent}'s; this class only owns the storage.
 */
export class ElevenLabsManagedAgentCache extends BaseSingleton<ElevenLabsManagedAgentCache> {
    private readonly accounts = new Map<string, Map<string, ManagedAgentCacheEntry>>();

    public static get Instance(): ElevenLabsManagedAgentCache {
        return super.getInstance<ElevenLabsManagedAgentCache>();
    }

    /** The cache for one API key, created on first use. */
    public ForAccount(apiKey: string): Map<string, ManagedAgentCacheEntry> {
        let cache = this.accounts.get(apiKey);
        if (!cache) {
            cache = new Map<string, ManagedAgentCacheEntry>();
            this.accounts.set(apiKey, cache);
        }
        return cache;
    }

    /** Forgets every account's entries. For tests only; nothing in production calls it. */
    public Clear(): void {
        this.accounts.clear();
    }
}

/**
 * Real-time, full-duplex driver for the **ElevenLabs Agents Platform**, implementing the Core
 * {@link BaseRealtimeModel} primitive. Registers as `ElevenLabsRealtime` and is resolved for
 * `MJ: AI Models` typed `Realtime` (API-key env alias: `AI_VENDOR_API_KEY__ElevenLabsRealtime`).
 *
 * **Why an "agent", not a model:** ElevenLabs realtime is an orchestrated STT→LLM→TTS stack
 * exposed only through pre-configured server-side *agents* — there is no bare-model realtime
 * socket. The driver hides that behind the standard realtime contract with a **managed-agent
 * strategy** ({@link ensureAgent}):
 * - `params.Model` starting with `agent_` → used VERBATIM as a deployment-managed agent id.
 * - any other value → the NAME of the driver-managed agent: find-by-name; create-if-missing
 *   (with the session's client-tool set and the override enablement that lets each session
 *   supply its own system prompt, voice and opening utterance); PATCH when the order-insensitive tool fingerprint
 *   differs or any required override is not enabled. Results are instance-cached per name+tools.
 * - a host session cap (`MaxSessionSeconds`) is agent-BODY state (`conversation.max_duration_seconds`),
 *   so it is part of the managed agent's NAME ({@link ManagedAgentName}): each distinct cap gets its
 *   own agent and uncapped sessions keep the plain-named agent, never PATCHed with anyone's cap.
 *
 * **Per-session prompt, voice AND opening-utterance authority** stays with MJ: the managed agent
 * stores only a placeholder prompt and explicitly enables the overrides in
 * {@link buildRequiredOverrideEnablement} (`agent.prompt.prompt` + `agent.first_message` +
 * `tts.voice_id`); every session (server-bridged or client-direct) sends the real system prompt —
 * plus its voice and first message, when configured — in its `conversation_initiation_client_data`
 * frame. All three are per-session overrides, so sessions differing in any of them still share ONE
 * managed agent.
 *
 * **The agent can speak first** only because `agent.first_message` is among those overrides: with
 * none set, ElevenLabs waits for user audio before producing any, and no wording of the persona
 * prompt changes that (issue #3557).
 *
 * **Topologies:**
 * - Server-bridged ({@link StartSession}): the driver opens the conversation websocket itself
 *   (raw protocol behind the {@link connectConversation} seam) and returns an
 *   {@link ElevenLabsRealtimeSession}.
 * - Client-direct ({@link CreateClientSession}): the signed websocket URL IS the ephemeral
 *   credential — the browser opens its own socket with it (no API key ever leaves the server).
 *
 * **No usage events:** the Agents websocket reports no token usage; sessions never emit
 * {@link IRealtimeSession.OnUsage}. Usage accounting for ElevenLabs realtime lives in the
 * platform's own conversation dashboard / billing exports.
 */
@RegisterClass(BaseRealtimeModel, 'ElevenLabsRealtime')
export class ElevenLabsRealtime extends BaseRealtimeModel {
    /** ElevenLabs conversational-agent session ceiling (2 hours): the provider ceiling MJ uses for ElevenLabs Agents (#6182 design). */
    public static override readonly DriverFacts: Readonly<RealtimeDriverFacts> = {
        ProviderMaxSessionSeconds: 7200,
        SupportedTurnSettings: ELEVENLABS_TURN_SETTING_FIDELITY,
    };

    public override get DefaultCallDurationSeconds(): number | undefined {
        return 600;
    }

    public override get TrustsNativeResumption(): boolean {
        return false;
    }

    private elevenClient: ElevenLabsClient | null = null;

    /**
     * Managed-agent ensure cache for THIS driver's API key: managed agent NAME → the IN-FLIGHT ensure +
     * the tool-set fingerprint it was started with. A cache hit with an identical fingerprint skips the
     * REST round-trips entirely; a different fingerprint re-runs the ensure flow.
     *
     * Holds the PROMISE, not the resolved id, so concurrent callers for the same name join the
     * one ensure already running instead of each starting their own — see {@link ensureAgent}.
     *
     * Lives in {@link ElevenLabsManagedAgentCache}, one per process, not on the instance: the session
     * service builds a NEW driver for every session, so an instance field was always empty and every
     * voice session start paid list → get (→ PATCH) → signed URL, about 3.8 s, before it could connect
     * (MJ#4803). Keyed by API key, since agents belong to an ElevenLabs account.
     */
    private get agentCache(): Map<string, ManagedAgentCacheEntry> {
        return ElevenLabsManagedAgentCache.Instance.ForAccount(this.apiKey);
    }

    constructor(apiKey: string) {
        super(apiKey);
        // Client is created lazily so subclasses (and tests overriding the REST seams) never
        // trigger an unused SDK client construction.
    }

    /**
     * Opens a server-bridged conversation: ensures the agent, mints a signed URL, opens the
     * websocket (via the {@link connectConversation} seam), sends the
     * `conversation_initiation_client_data` frame carrying the per-session system prompt, and
     * resolves only once the server's `conversation_initiation_metadata` confirms the session
     * config is applied (driver obligation #7 — "ready only after the config is applied").
     */
    public async StartSession(params: RealtimeSessionParams): Promise<IRealtimeSession> {
        const agentId = await this.ensureAgent(params);
        const signedUrl = await this.mintSignedUrl(agentId);
        const session = new ElevenLabsRealtimeSession(this, params);
        session.SetConnectTimeTools(params.Tools ?? []);
        const connectWithGuards = async (url: string): Promise<ElevenLabsRealtimeSocket> => {
            let boundSocket: ElevenLabsRealtimeSocket | null = null;
            let activeAttempt = true;
            try {
                const created = await this.connectConversation({
                    SignedUrl: url,
                    OnMessage: (event) => {
                        if (boundSocket ? session.IsActiveOrPendingSocket(boundSocket) : activeAttempt) {
                            session.HandleServerEvent(event);
                        }
                    },
                    OnError: (message) => {
                        if (boundSocket ? session.IsActiveOrPendingSocket(boundSocket) : activeAttempt) {
                            session.HandleTransportError(message);
                        }
                    },
                    OnClose: (code, reason) => {
                        if (boundSocket ? session.IsActiveOrPendingSocket(boundSocket) : activeAttempt) {
                            session.HandleTransportClose(code, reason);
                        }
                    },
                });
                boundSocket = created;
                return created;
            } finally {
                activeAttempt = false;
            }
        };
        const socket = await connectWithGuards(signedUrl);
        session.AttachSocket(socket);
        session.SetReconnectFactory(async () => {
            const nextSignedUrl = await this.mintSignedUrl(agentId);
            return connectWithGuards(nextSignedUrl);
        });
        session.SendInitiation(
            ElevenLabsRealtime.BuildSessionOverrides(params.SystemPrompt, params.Config),
            params.InitialContext
        );
        await session.WaitForMetadata();
        return session;
    }

    /**
     * The built-in default voices available in ElevenLabs — used to populate the voice picker.
     */
    public override get SupportedVoices(): RealtimeVoiceOption[] {
        return ElevenLabsPremadeVoices();
    }

    /**
     * ElevenLabs supports the client-direct topology natively: the signed websocket URL is a
     * short-lived, agent-scoped credential the browser can open directly.
     */
    public override get SupportsClientDirect(): boolean {
        return true;
    }

    /**
     * Mints the client-direct config: ensures the managed agent, fetches a signed URL
     * (the ephemeral credential — connect window ≈ {@link ELEVENLABS_SIGNED_URL_TTL_MS}),
     * and packs the **private pact** `SessionConfig` the same-keyed `'elevenlabs'` client
     * driver consumes: `{ agentId, overrides, config }`, where `overrides` is the wire-shaped
     * `conversation_config_override` carrying the server-authored system prompt and `config`
     * passes `params.Config` through opaquely.
     */
    public override async CreateClientSession(params: RealtimeSessionParams): Promise<ClientRealtimeSessionConfig> {
        const agentId = await this.ensureAgent(params);
        const signedUrl = await this.mintSignedUrl(agentId);
        const reasoning = (params.Config as Record<string, unknown> | undefined)?.Reasoning as
            | { Remote?: { Ref?: string } }
            | undefined;
        const resolvedModel = (reasoning?.Remote?.Ref && reasoning.Remote.Ref.length > 0)
            ? reasoning.Remote.Ref
            : (params.Model && params.Model.length > 0 ? params.Model : 'MJ Realtime Co-Agent');
        const timing = ResolveRealtimeTiming({
            Config: params.Config,
            DriverDefaultConnectionSeconds: this.DefaultCallDurationSeconds,
            DriverDefaultBufferSeconds: this.ReconnectBufferSeconds,
            DefaultTrustNativeResumption: this.ClientSessionTrustsNativeResumption('direct'),
            ZeroDataRetention: params.ZeroDataRetention,
        });
        const nativeMaxDuration = resolvedModel.startsWith(ELEVENLABS_AGENT_ID_PREFIX)
            ? undefined
            : this.resolveNativeMaxDuration(params);
        return {
            Provider: 'elevenlabs',
            Model: resolvedModel,
            EphemeralToken: signedUrl,
            ExpiresAt: new Date(Date.now() + ELEVENLABS_SIGNED_URL_TTL_MS).toISOString(),
            SessionConfig: {
                agentId,
                overrides: ElevenLabsRealtime.BuildSessionOverrides(params.SystemPrompt, params.Config),
                config: params.Config ?? {},
            },
            // The cap actually put on the agent. With no host cap (or a verbatim agent id MJ does not manage) the agent's
            // own max_duration_seconds applies — ElevenLabs creates agents with 600 s, not the 7200 s ceiling — and it
            // is not known here, so none is reported.
            MaxSessionSeconds: nativeMaxDuration,
            ...(timing.ConnectionMaxSeconds !== undefined ? { ConnectionMaxSeconds: timing.ConnectionMaxSeconds } : {}),
            ReconnectBufferSeconds: timing.ReconnectBufferSeconds,
            TrustNativeResumption: timing.TrustNativeResumption,
        };
    }

    /**
     * Mints a fresh signed URL for an existing ElevenLabs client session without re-running
     * {@link ensureAgent} with a mutated remaining-duration cap (which would rename and create
     * a new managed agent on every refresh).
     */
    public override async RefreshClientSessionCredential(
        params: RealtimeSessionParams,
        existingSessionConfig?: JSONObject
    ): Promise<ClientRealtimeSessionConfig> {
        const existingAgentId =
            typeof existingSessionConfig?.['agentId'] === 'string' && existingSessionConfig['agentId'].trim().length > 0
                ? existingSessionConfig['agentId'].trim()
                : undefined;
        const agentId = existingAgentId ?? (await this.ensureAgent({ ...params, MaxSessionSeconds: undefined }));
        const signedUrl = await this.mintSignedUrl(agentId);
        return {
            Provider: 'elevenlabs',
            Model: params.Model || 'MJ Realtime Co-Agent',
            EphemeralToken: signedUrl,
            ExpiresAt: new Date(Date.now() + ELEVENLABS_SIGNED_URL_TTL_MS).toISOString(),
            SessionConfig: existingSessionConfig ?? {
                agentId,
                overrides: ElevenLabsRealtime.BuildSessionOverrides(params.SystemPrompt, params.Config),
                config: params.Config ?? {},
            },
        };
    }

    /**
     * Builds the RAW-WIRE `conversation_config_override` for one session: the server-authored
     * system prompt, plus the per-session TTS voice and opening utterance when the config bag
     * carries them.
     *
     * **Mind the casing split.** This object is forwarded VERBATIM onto the conversation
     * websocket (by this driver server-bridged, by the `'elevenlabs'` client driver
     * client-direct), so it is snake_case — `tts.voice_id`, `agent.first_message`. The matching
     * ENABLEMENT in {@link buildRequiredOverrideEnablement} goes out through the SDK's serializer
     * instead and is therefore camelCase — `tts.voiceId`, `agent.firstMessage`. Only
     * `agent.prompt.prompt` reads the same in both, so every override added after it has to be
     * spelled twice, differently.
     *
     * Each optional key is omitted ENTIRELY when unconfigured, so a session that configures
     * neither is byte-for-byte the frame it was before either existed. That is what preserves
     * the platform's wait-for-the-user default: an ENABLED-but-empty `first_message` means
     * exactly "no opening utterance", so omitting the key and sending it blank are the same
     * behavior — and omitting keeps the frame honest.
     *
     * @param systemPrompt The per-session system prompt (the standing prompt override).
     * @param config The session's open config bag (`realtime.voice.providers.elevenlabs` merged in).
     * @returns The wire-shaped override object.
     */
    public static BuildSessionOverrides(systemPrompt: string, config?: JSONObject): JSONObject {
        // `first_message` is a SIBLING of `prompt` inside `agent`, so the agent object is built
        // once and added to — assigning `overrides['agent']` a second time would drop the prompt.
        const prompt: JSONObject = { prompt: systemPrompt };
        // Per-session LLM (#3859): `llm` is one word, so for once the wire spelling and the SDK
        // spelling agree. Omitted entirely when unconfigured, like every optional key here.
        const llm = resolveTrimmedConfigString(config, 'llm');
        if (llm) {
            prompt['llm'] = llm;
        }
        const agent: JSONObject = { prompt };
        const firstMessage = ElevenLabsRealtime.ResolveFirstMessage(config);
        if (firstMessage) {
            agent['first_message'] = firstMessage;
        }
        const overrides: JSONObject = { agent };
        const voiceId = ElevenLabsRealtime.ResolveVoiceID(config);
        if (voiceId) {
            overrides['tts'] = { voice_id: voiceId };
        }
        return overrides;
    }

    /**
     * Reads the DRIVER-NEUTRAL `voice` key out of the session's config bag — the same key the
     * AssemblyAI and Inworld realtime drivers read, so a persona's configured voice is authored
     * identically whichever provider ends up speaking it. Reached in practice via the effective
     * config's per-provider bag, `realtime.voice.providers.elevenlabs.voice`.
     *
     * A missing, blank, or non-string value yields `undefined` so the override is omitted rather
     * than sent empty (ElevenLabs would reject an empty `voice_id`, killing the whole session
     * over a misconfigured persona).
     *
     * @param config The session's open config bag.
     * @returns The trimmed ElevenLabs voice id, or `undefined` when none is configured.
     */
    public static ResolveVoiceID(config?: JSONObject): string | undefined {
        return resolveTrimmedConfigString(config, 'voice');
    }

    /**
     * Reads the session's opening utterance out of the config bag — the `firstMessage` key, which
     * maps to ElevenLabs' `agent.first_message` override.
     *
     * **This is spoken VERBATIM, not interpreted.** It is the literal first thing the agent says,
     * not an instruction to the model about how to open — which is also why it is immune to the
     * ordering of {@link ElevenLabsRealtimeSession.SendInitiation}'s deferred initial-context
     * injection: there is no generation to race.
     *
     * A missing, blank, or non-string value yields `undefined` so the override is omitted rather
     * than sent empty. An empty `first_message` IS the platform's wait-for-the-user default, so
     * this is a no-op either way — omitting simply keeps the frame free of meaningless keys.
     *
     * @param config The session's open config bag.
     * @returns The trimmed opening utterance, or `undefined` when none is configured.
     */
    public static ResolveFirstMessage(config?: JSONObject): string | undefined {
        return resolveTrimmedConfigString(config, 'firstMessage');
    }

    // ── Managed-agent strategy ─────────────────────────────────────────────────

    /**
     * Resolves `params.Model` to a concrete ElevenLabs agent id.
     *
     * - A verbatim agent id (`agent_…`) is returned as-is — the deployment owns that agent's
     *   configuration (including its tool set and override enablement).
     * - Anything else is the MANAGED agent name: find-by-name → create-if-missing → PATCH when
     *   the order-insensitive client-tool fingerprint differs or any required per-session
     *   override is not enabled. The resolution is instance-cached per name + fingerprint —
     *   deliberately NOT per voice, which is a per-session override rather than agent state.
     *   A host session cap selects a cap-suffixed name ({@link ManagedAgentName}).
     */
    protected async ensureAgent(params: RealtimeSessionParams): Promise<string> {
        const reasoning = (params.Config as Record<string, unknown> | undefined)?.Reasoning as
            | { Remote?: { Ref?: string } }
            | undefined;
        const model = (reasoning?.Remote?.Ref && reasoning.Remote.Ref.length > 0)
            ? reasoning.Remote.Ref
            : (params.Model && params.Model.length > 0 ? params.Model : 'MJ Realtime Co-Agent');
        if (model.startsWith(ELEVENLABS_AGENT_ID_PREFIX)) {
            return model;
        }
        const tools = params.Tools ?? [];
        // The session cap is agent-BODY state, so it is part of the agent's IDENTITY (its name),
        // not a value PATCHed onto one shared agent: otherwise a capped session would leave its
        // cap on the agent a later uncapped session uses, and concurrent sessions with different
        // caps would PATCH one agent back and forth. Uncapped sessions keep the plain name.
        const maxSessionSeconds = this.resolveNativeMaxDuration(params);
        const name = ElevenLabsRealtime.ManagedAgentName(model, maxSessionSeconds);
        // The cache key carries the DESIRED model settings alongside the tool fingerprint (#3859).
        // Without them, a config-bag llm/temperature change inside one process lifetime would be
        // served from cache and never reach the drift check — the same never-re-PATCHed defect,
        // one layer earlier. (The cap needs no place here: the name already carries it.)
        const fingerprint = ElevenLabsRealtime.ToolSetFingerprint(tools)
            + '|' + ElevenLabsRealtime.ModelSettingsFingerprint(params.Config);
        const cached = this.agentCache.get(name);
        if (cached && cached.fingerprint === fingerprint && Date.now() - cached.cachedAt < ENSURE_CACHE_TTL_MS) {
            return cached.agentId;
        }
        // Publish the in-flight ensure BEFORE awaiting it, so a second caller arriving mid-flight
        // joins this one rather than starting a rival find-create and forking a duplicate agent.
        const pending = this.findCreateOrUpdateAgent(name, tools, params.Config, maxSessionSeconds);
        this.agentCache.set(name, { agentId: pending, fingerprint, cachedAt: Date.now() });
        try {
            return await pending;
        } catch (error) {
            // A REJECTED promise is a cache entry too. Evict it, or one transient REST failure
            // would be replayed from memory to every later session for this name — disabling the
            // agent until the process restarts, without ever retrying the API.
            if (this.agentCache.get(name)?.agentId === pending) {
                this.agentCache.delete(name);
            }
            throw error;
        }
    }

    /**
     * The uncached ensure flow: list-by-name, then create or (when drifted) update.
     *
     * Drift is THREE independent comparisons, each against what the remote can actually witness:
     * the tool fingerprint (plain — computed HERE from `tools`, never the composite cache key,
     * whose `|settings` suffix the remote could never equal), the override enablement, and the
     * agent-body model settings (#3859), which include the native max duration.
     */
    private async findCreateOrUpdateAgent(
        name: string,
        tools: RealtimeToolDefinition[],
        config?: JSONObject,
        maxSessionSeconds?: number
    ): Promise<string> {
        const existing = await this.findAgentByName(name);
        if (!existing) {
            return this.createAgent(this.buildAgentBody(name, tools, config, maxSessionSeconds));
        }
        const detail = await this.getAgent(existing.agentId);
        const remoteFingerprint = ElevenLabsRealtime.ToolSetFingerprint(
            ElevenLabsRealtime.ExtractClientTools(detail)
        );
        if (remoteFingerprint !== ElevenLabsRealtime.ToolSetFingerprint(tools)
            || !ElevenLabsRealtime.OverridesSatisfied(detail)
            || !ElevenLabsRealtime.ModelSettingsSatisfied(detail, config, maxSessionSeconds)) {
            await this.updateAgent(existing.agentId, this.buildAgentBody(name, tools, config, maxSessionSeconds));
        }
        return existing.agentId;
    }

    /**
     * The managed agent's NAME — its identity for find-by-name and the ensure cache. With no
     * host cap it is `baseName` exactly (today's agent, untouched); with a cap it is suffixed,
     * so each distinct cap owns its own agent and no session's cap reaches another's agent.
     *
     * @param baseName The managed agent name from `params.Model` (or the default).
     * @param maxSessionSeconds The clamped native max duration, or `undefined` when the host set none.
     */
    public static ManagedAgentName(baseName: string, maxSessionSeconds: number | undefined): string {
        return maxSessionSeconds === undefined ? baseName : `${baseName} (max ${maxSessionSeconds}s)`;
    }

    /**
     * The value for the agent's native `conversation.max_duration_seconds`: the host's
     * `MaxSessionSeconds` clamped to the provider ceiling by the one clamp in the base class.
     *
     * **Sent only when the host set a cap.** The clamp alone would return the provider ceiling
     * even for a host that set nothing, which would stamp 7200 onto every managed agent and fight
     * a hand-tuned value; with no host cap the field stays unset and ElevenLabs enforces its own
     * ceiling.
     */
    private resolveNativeMaxDuration(params: RealtimeSessionParams): number | undefined {
        if (this.ClampSessionSeconds(params.MaxSessionSeconds) === undefined) {
            return undefined;
        }
        return this.ClampSessionSeconds(RealtimeDriverFactsOf(this).ProviderMaxSessionSeconds, params.MaxSessionSeconds);
    }

    /**
     * Resolves the managed agent by NAME, retrying a miss up to
     * {@link MAX_AGENT_LOOKUP_ATTEMPTS} times.
     *
     * ElevenLabs' agent search is EVENTUALLY CONSISTENT: an agent created moments ago — by us
     * or by a concurrent process — is briefly invisible to find-by-name. Treating one miss as
     * "does not exist" makes the ensure flow CREATE, forking a duplicate managed agent that
     * then competes for the same name forever.
     *
     * **Cost falls entirely on the FIRST-EVER provision of a name.** A name that resolves pays
     * nothing (it hits on attempt 1); a name that genuinely does not exist yet exhausts every
     * attempt before falling through to create, so it pays the whole backoff ladder —
     * 500ms + 1000ms ≈ **1.5s** at the current constants, once, before the create call. Every
     * later session for that name is served from {@link agentCache} without any of this.
     *
     * @param name The managed agent name to resolve.
     * @returns The adopted agent summary, or `undefined` once the attempts are exhausted.
     */
    protected async findAgentByName(name: string): Promise<ElevenLabs.AgentSummaryResponseModel | undefined> {
        for (let attempt = 1; attempt <= MAX_AGENT_LOOKUP_ATTEMPTS; attempt++) {
            const match = ElevenLabsRealtime.PickCanonicalAgent(await this.listAgents(name), name);
            if (match) {
                return match;
            }
            if (attempt < MAX_AGENT_LOOKUP_ATTEMPTS) {
                await this.pauseBetweenAgentLookups(attempt);
            }
        }
        return undefined;
    }

    /**
     * Chooses ONE agent when the search returns several with the requested name — which happens
     * whenever a duplicate was forked before this guard existed. The OLDEST wins (ties broken by
     * agent id), so every process and every session converges on the SAME agent instead of
     * picking whichever the API happened to list first and PATCHing them alternately.
     *
     * @param summaries The search results.
     * @param name The exact name being resolved.
     * @returns The canonical match, or `undefined` when none has that exact name.
     */
    public static PickCanonicalAgent(
        summaries: ElevenLabs.AgentSummaryResponseModel[],
        name: string
    ): ElevenLabs.AgentSummaryResponseModel | undefined {
        const exact = summaries.filter((a) => a.name === name);
        if (exact.length === 0) {
            return undefined;
        }
        return exact.reduce((winner, candidate) => {
            const byAge = (candidate.createdAtUnixSecs ?? 0) - (winner.createdAtUnixSecs ?? 0);
            if (byAge !== 0) {
                return byAge < 0 ? candidate : winner;
            }
            return candidate.agentId < winner.agentId ? candidate : winner;
        });
    }

    /** Backoff between agent-lookup retries. Overridden in tests so they never sleep. */
    protected async pauseBetweenAgentLookups(attempt: number): Promise<void> {
        await new Promise((resolve) => setTimeout(resolve, attempt * AGENT_LOOKUP_RETRY_BASE_MS));
    }

    /**
     * Builds the create/update body for the managed agent: the placeholder base prompt, the
     * session tool set mapped to inline CLIENT tools (`expects_response: true` so the agent
     * blocks on — and then speaks — each result; max response timeout because MJ client tools
     * delegate to long-running agents), and the platform-settings enablement of every
     * per-session override the driver sends ({@link buildRequiredOverrideEnablement}).
     *
     * `maxSessionSeconds` (already clamped by {@link resolveNativeMaxDuration}; omitted = unset)
     * becomes `conversation.max_duration_seconds`, the agent's native session cap.
     *
     * `params.Config.llm` (when a string) selects the agent's underlying LLM; all other
     * provider-level agent settings are deployment concerns (use a verbatim agent id for full
     * control).
     */
    protected buildAgentBody(
        name: string,
        tools: RealtimeToolDefinition[],
        config?: JSONObject,
        maxSessionSeconds?: number
    ): ElevenLabs.conversationalAi.BodyCreateAgentV1ConvaiAgentsCreatePost {
        const prompt: ElevenLabs.PromptAgentApiModelOutput = {
            prompt: MANAGED_AGENT_BASE_PROMPT,
            tools: tools.map((tool) => ElevenLabsRealtime.MapToolToClientTool(tool)),
        };
        const llm = config?.['llm'];
        if (typeof llm === 'string') {
            prompt.llm = llm as ElevenLabs.Llm;
        }
        // Temperature is AGENT state, not a per-session override — the platform has no enablement
        // flag for it (#3859). Set here and kept honest by ModelSettingsSatisfied in the ensure
        // flow, which re-PATCHes an already-deployed agent when the configured value changes.
        const temperature = config?.['temperature'];
        if (typeof temperature === 'number' && Number.isFinite(temperature)) {
            prompt.temperature = temperature;
        }
        // Turn detection is a SIBLING of `agent` in the conversation config, and agent-BODY state:
        // ElevenLabs' per-session override surface exposes only `softTimeoutConfig`, so eagerness
        // cannot ride the initiation frame and must live on the agent — which is why it joins the
        // drift check below rather than BuildSessionOverrides.
        const turnEagerness = resolveTurnEagerness(config);
        const conversationConfig: ElevenLabs.ConversationalConfig = { agent: { prompt } };
        if (turnEagerness !== undefined) {
            conversationConfig.turn = { turnEagerness };
        }
        // Agent-BODY state like eagerness: no per-session override exists, so it joins the drift check.
        if (maxSessionSeconds !== undefined) {
            conversationConfig.conversation = { maxDurationSeconds: maxSessionSeconds };
        }
        return {
            name,
            conversationConfig,
            platformSettings: {
                overrides: { conversationConfigOverride: buildRequiredOverrideEnablement() },
            },
        };
    }

    /** Maps a Core tool definition up to an ElevenLabs inline CLIENT tool config. */
    public static MapToolToClientTool(tool: RealtimeToolDefinition): ElevenLabs.PromptAgentApiModelOutputToolsItem.Client {
        return {
            type: 'client',
            name: tool.Name,
            description: tool.Description,
            // The Core ParametersSchema is a JSON-schema object in the same SHAPE ElevenLabs'
            // client-tool `parameters` slot accepts — but their validator is STRICTER than
            // JSON Schema (e.g. enum is string-only), so the schema is SANITIZED first.
            // Provider quirk, handled in this driver only — other providers get the
            // original richer schemas.
            parameters: SanitizeToolParametersForElevenLabs(tool.ParametersSchema) as ElevenLabs.ObjectJsonSchemaPropertyOutput,
            expectsResponse: true,
            responseTimeoutSecs: 120,
        };
    }

    /**
     * Extracts the CLIENT tools from a fetched agent as Core tool definitions, for fingerprint
     * comparison against the requested set. Non-client tools (webhook/system/mcp) are ignored —
     * they are deployment-side additions the managed flow must not fight over.
     */
    public static ExtractClientTools(agent: ElevenLabs.GetAgentResponseModel): RealtimeToolDefinition[] {
        const tools = agent.conversationConfig?.agent?.prompt?.tools ?? [];
        const clientTools: RealtimeToolDefinition[] = [];
        for (const tool of tools) {
            if (tool.type === 'client') {
                clientTools.push({
                    Name: tool.name,
                    Description: tool.description,
                    ParametersSchema: (tool.parameters ?? {}) as JSONObject,
                });
            }
        }
        return clientTools;
    }

    /**
     * Whether the agent's platform settings enable the per-session system-prompt override.
     *
     * @deprecated This is only ONE of the overrides the driver requires, so a `true` here does
     * NOT mean the agent is up to date — an agent predating per-session voice passes this while
     * still dropping the voice. Retained for API compatibility only; the ensure flow uses
     * {@link ElevenLabsRealtime.OverridesSatisfied}, and so should any caller.
     */
    public static PromptOverrideEnabled(agent: ElevenLabs.GetAgentResponseModel): boolean {
        return agent.platformSettings?.overrides?.conversationConfigOverride?.agent?.prompt?.prompt === true;
    }

    /**
     * Whether the agent's platform settings enable EVERY per-session override this driver sends
     * — the drift condition the ensure flow repairs. Checking the whole required set (rather
     * than the prompt override alone) is what lets an agent provisioned by an older MJ version
     * pick up a newly-added override: it still matches on tools, so the enablement gap is the
     * only signal that it needs a PATCH.
     *
     * **This is the READ half of the contract {@link buildRequiredOverrideEnablement} WRITES.**
     * The two are deliberately spelled out separately rather than derived from one another: the
     * write side is the SDK's `…Input` shape and this reads the `…Output` shape, so a generic
     * walker over either would have to erase both types and lose exactly the compile-time
     * checking that catches a mistake here. They are kept honest instead by the round-trip test
     * "considers an agent this driver just provisioned already satisfied" — add an override to
     * one half only and that test fails (as a permanent re-PATCH loop).
     *
     * @param agent The agent configuration as fetched from the REST API.
     * @returns `true` when every required override is enabled.
     */
    public static OverridesSatisfied(agent: ElevenLabs.GetAgentResponseModel): boolean {
        const overrides = agent.platformSettings?.overrides?.conversationConfigOverride;
        return (
            overrides?.agent?.prompt?.prompt === true &&
            overrides?.agent?.prompt?.llm === true &&
            overrides?.agent?.firstMessage === true &&
            overrides?.tts?.voiceId === true
        );
    }

    /**
     * Whether the agent's OWN configuration matches the model settings the config bag asks for —
     * the drift the ensure flow repairs for settings that are AGENT STATE rather than per-session
     * overrides (#3859).
     *
     * `temperature` lives here because the platform offers no per-session override flag for it
     * (`PromptAgentApiModelOverrideConfig` has `prompt`/`llm`/`nativeMcpServerIds` only), so the
     * only honest delivery is: set it on the managed agent's body and re-PATCH when it changes.
     * `llm` is checked here TOO, even though it is also per-session overridable, so an agent whose
     * configured default model changed is repaired even for callers that send no override.
     *
     * An UNCONFIGURED desire matches anything: half the point of the managed agent is that the
     * deployment may tune it, and a config bag that says nothing must not stampede a PATCH war
     * against a hand-tuned value.
     */
    public static ModelSettingsSatisfied(
        agent: ElevenLabs.GetAgentResponseModel,
        config?: JSONObject,
        maxSessionSeconds?: number
    ): boolean {
        const prompt = agent.conversationConfig?.agent?.prompt;
        const wantedLlm = resolveTrimmedConfigString(config, 'llm');
        if (wantedLlm !== undefined && prompt?.llm !== wantedLlm) {
            return false;
        }
        const wantedTemperature = config?.['temperature'];
        if (typeof wantedTemperature === 'number' && Number.isFinite(wantedTemperature)
            && prompt?.temperature !== wantedTemperature) {
            return false;
        }
        const wantedEagerness = resolveTurnEagerness(config);
        if (wantedEagerness !== undefined
            && agent.conversationConfig?.turn?.turnEagerness !== wantedEagerness) {
            return false;
        }
        if (maxSessionSeconds !== undefined
            && agent.conversationConfig?.conversation?.maxDurationSeconds !== maxSessionSeconds) {
            return false;
        }
        return true;
    }

    /**
     * The desired-model-settings half of the ensure cache key (#3859): the config bag's `llm`
     * and `temperature` in one stable string. Unconfigured values serialize as absent, so a bag
     * that says nothing produces the same fingerprint forever.
     */
    public static ModelSettingsFingerprint(config?: JSONObject): string {
        const llm = resolveTrimmedConfigString(config, 'llm');
        const temperature = config?.['temperature'];
        const turnEagerness = resolveTurnEagerness(config);
        return JSON.stringify({
            ...(llm === undefined ? {} : { llm }),
            ...(typeof temperature === 'number' && Number.isFinite(temperature) ? { temperature } : {}),
            ...(turnEagerness === undefined ? {} : { turnEagerness }),
        });
    }

    /**
     * Canonical, order-insensitive fingerprint of a tool set (same scheme as the Gemini
     * realtime driver). A schema round-trip through ElevenLabs that fails exact equality
     * merely triggers a harmless idempotent PATCH.
     */
    public static ToolSetFingerprint(tools: RealtimeToolDefinition[]): string {
        return JSON.stringify(
            [...tools]
                .sort((a, b) => a.Name.localeCompare(b.Name))
                // Hash the SANITIZED then CANONICALIZED schema: sanitized because the remote
                // stores the sanitized form, canonicalized because the remote reorders keys and
                // pads the schema with its own empty defaults (see
                // {@link canonicalizeSchemaForFingerprint}). Without both, the remote never
                // matched the local form and every session re-PATCHed the agent.
                .map((t) => ({
                    Name: t.Name,
                    Description: t.Description,
                    ParametersSchema: canonicalizeSchemaForFingerprint(SanitizeToolParametersForElevenLabs(t.ParametersSchema)),
                }))
        );
    }

    // ── Overridable REST / transport seams (tests inject fakes — no network) ──

    /** REST seam: lists agents matching a name search. */
    protected async listAgents(search: string): Promise<ElevenLabs.AgentSummaryResponseModel[]> {
        const page = await this.ensureClient().conversationalAi.agents.list({ search, pageSize: 100 });
        return page.agents;
    }

    /** REST seam: fetches an agent's full configuration. */
    protected async getAgent(agentId: string): Promise<ElevenLabs.GetAgentResponseModel> {
        return this.ensureClient().conversationalAi.agents.get(agentId);
    }

    /** REST seam: creates an agent, returning its id. */
    protected async createAgent(body: ElevenLabs.conversationalAi.BodyCreateAgentV1ConvaiAgentsCreatePost): Promise<string> {
        const created = await this.ensureClient().conversationalAi.agents.create(body);
        return created.agentId;
    }

    /** REST seam: PATCHes an agent's configuration. */
    protected async updateAgent(agentId: string, body: ElevenLabs.conversationalAi.UpdateAgentRequest): Promise<void> {
        await this.ensureClient().conversationalAi.agents.update(agentId, body);
    }

    /**
     * REST seam: mints the signed websocket URL for an agent
     * (`GET /v1/convai/conversation/get-signed-url?agent_id=…` with the `xi-api-key` header —
     * the SDK call below is that exact request).
     */
    protected async mintSignedUrl(agentId: string): Promise<string> {
        const response = await this.ensureClient().conversationalAi.conversations.getSignedUrl({ agentId });
        return response.signedUrl;
    }

    /**
     * Transport seam for the server-bridged conversation websocket. Production speaks the RAW
     * Agents protocol over the platform-global `WebSocket` (browsers / Node 22+) — the SDK's
     * high-level `Conversation` wrapper owns audio devices, which a server bridge must not.
     * Resolves once the socket is OPEN; unit tests override this to return an in-memory fake.
     */
    protected async connectConversation(args: ElevenLabsConnectArgs): Promise<ElevenLabsRealtimeSocket> {
        const WS = (globalThis as unknown as { WebSocket?: new (url: string) => NativeWebSocketLike }).WebSocket;
        if (!WS) {
            throw new Error(
                'ElevenLabsRealtime.StartSession requires a global WebSocket (Node 22+ or a browser runtime).'
            );
        }
        return new Promise<ElevenLabsRealtimeSocket>((resolve, reject) => {
            const ws = new WS(args.SignedUrl);
            let opened = false;
            ws.onopen = () => {
                opened = true;
                resolve({
                    send: (data) => ws.send(data),
                    close: () => {
                        ws.onopen = null;
                        ws.onmessage = null;
                        ws.onerror = null;
                        ws.onclose = null;
                        ws.close();
                    },
                });
            };
            ws.onmessage = (event) => {
                try {
                    args.OnMessage(JSON.parse(String(event.data)) as ElevenLabsServerEvent);
                } catch {
                    /* non-JSON frame — ignore */
                }
            };
            ws.onerror = () => {
                args.OnError('ElevenLabs conversation websocket error');
                if (!opened) {
                    reject(new Error('ElevenLabs conversation websocket failed to open'));
                }
            };
            ws.onclose = (event) => {
                args.OnClose(event.code, event.reason);
                if (!opened) {
                    reject(new Error('ElevenLabs conversation websocket closed before opening'));
                }
            };
        });
    }

    /** Lazily constructs the `ElevenLabsClient` from the driver's API key. */
    private ensureClient(): ElevenLabsClient {
        if (!this.elevenClient) {
            this.elevenClient = new ElevenLabsClient({ apiKey: this.apiKey });
        }
        return this.elevenClient;
    }
}

/**
 * Concrete {@link IRealtimeSession} backed by a raw ElevenLabs Agents conversation websocket.
 *
 * Owns the inbound translation (snake_case wire events → Core events) and the outbound
 * translation (Core calls → wire frames). Created by {@link ElevenLabsRealtime.StartSession};
 * never instantiated directly by consumers.
 *
 * Provider-behavior notes (the contract deltas a consumer should know):
 * - **Transcripts are FINAL-only.** The Agents websocket emits whole-utterance
 *   `user_transcript` / `agent_response` events — there are no interim deltas, so every
 *   {@link RealtimeTranscript} this session emits has `IsFinal: true`.
 * - **`agent_response_correction` re-finalizes a truncated turn.** After a barge-in the
 *   platform sends the corrected (actually-spoken) agent text; the session emits it as a
 *   fresh FINAL assistant transcript — consumers persisting transcripts should treat a final
 *   assistant transcript arriving immediately after an interruption as the authoritative
 *   replacement for the previous one.
 * - **No usage events** — see the driver-level note.
 * - **{@link RequestSpokenUpdate} is emulated** with a `user_message` turn (ElevenLabs has no
 *   per-response-instructions channel), queued behind any in-flight response. Fidelity caveat:
 *   the instruction enters the conversation as a user turn, so the agent may occasionally
 *   reference it ("you asked me to give an update") — hosts should phrase instructions
 *   accordingly. {@link SendContextNote} is NATIVE (`contextual_update`) and never interrupts.
 */
export class ElevenLabsRealtimeSession extends BaseRealtimeSession implements IRealtimeSession {
    private socket: ElevenLabsRealtimeSocket | null = null;
    private pendingSocket: ElevenLabsRealtimeSocket | null = null;
    private reconnectFactory?: () => Promise<ElevenLabsRealtimeSocket>;
    private initialOverrides?: JSONObject;

    private outputHandler: ((chunk: ArrayBuffer) => void) | null = null;
    private transcriptHandler: ((t: RealtimeTranscript) => void) | null = null;
    private toolCallHandler: ((call: RealtimeToolCall) => void) | null = null;
    private interruptionHandler: (() => void) | null = null;
    private errorHandler: ((error: RealtimeSessionError) => void) | null = null;

    /** Resolves when `conversation_initiation_metadata` arrives; rejects on transport death. */
    private metadataPromise: Promise<void>;
    private resolveMetadata: (() => void) | null = null;
    private rejectMetadata: ((error: Error) => void) | null = null;
    private metadataReceived = false;

    /** Initial context to inject (as a contextual update) once the metadata confirms the session. */
    private pendingInitialContext: string | null = null;

    /**
     * Whether an agent response is currently in flight (first `audio` / `agent_response` of a
     * turn sets it; `agent_response_complete`, `interruption`, and a `client_tool_call` clear
     * it). Consumed by {@link enqueueOrRun} so the emulated {@link RequestSpokenUpdate} never
     * injects a user turn into — and thereby barges in on — an active response.
     */
    private responseActive = false;

    /** Sends deferred while a response is in flight; drained in order at the next boundary. */
    private queuedSends: Array<() => void> = [];

    /**
     * Fingerprint of the tool set bound at connect time (the managed agent's client tools);
     * {@link RegisterTools} compares against it to no-op identical re-registrations.
     */
    private connectTimeToolsFingerprint = ElevenLabsRealtime.ToolSetFingerprint([]);

    /** Reports the frames {@link SendInput} drops, once per kind and type. */
    private readonly droppedInput = new RealtimeDroppedInputReporter('ElevenLabsRealtime', 'this session sends audio only');

    constructor(model?: BaseRealtimeModel, params?: RealtimeSessionParams) {
        super(model, params?.Config as Record<string, unknown> | undefined);
        this.metadataPromise = new Promise<void>((resolve, reject) => {
            this.resolveMetadata = resolve;
            this.rejectMetadata = reject;
        });
        // The promise is always consumed by WaitForMetadata before any rejection can fire
        // (StartSession awaits it immediately), but guard against unhandled-rejection noise
        // if a transport error lands between construction and the await.
        this.metadataPromise.catch(() => undefined);
    }

    protected override get DefaultCallDurationSeconds(): number | undefined {
        return this.model?.DefaultCallDurationSeconds ?? undefined;
    }

    protected override get DefaultTrustsNativeResumption(): boolean {
        return false;
    }

    /** Binds the underlying socket. Called by the driver once the websocket is open. */
    public AttachSocket(socket: ElevenLabsRealtimeSocket): void {
        this.socket = socket;
    }

    /** Returns true when `candidate` is the active or currently-handshaking replacement socket. */
    public IsActiveOrPendingSocket(candidate: ElevenLabsRealtimeSocket): boolean {
        return this.socket === candidate || this.pendingSocket === candidate;
    }

    /** Registers the factory used to mint a fresh signed URL and open a replacement conversation socket. */
    public SetReconnectFactory(factory: () => Promise<ElevenLabsRealtimeSocket>): void {
        this.reconnectFactory = factory;
    }

    /**
     * Sends the `conversation_initiation_client_data` frame carrying the session's overrides
     * (the per-session system prompt, and the voice when one is configured), which the managed
     * agent's platform settings enable. The override object is built by
     * {@link ElevenLabsRealtime.BuildSessionOverrides} and passed in already wire-shaped, so
     * this server-bridged path and the client-direct mint cannot drift apart.
     *
     * `initialContext`, when provided, is held back and injected as a native
     * `contextual_update` once the metadata confirms the session — ElevenLabs has no pre-turn
     * history-seeding channel, so prior context rides the contextual-update lane.
     *
     * @param overrides The wire-shaped `conversation_config_override` for this session.
     * @param initialContext Optional prior context to inject once the session is confirmed.
     * @param targetSocket Optional socket to send the initiation frame on (used during reconnect handshake).
     */
    public SendInitiation(overrides: JSONObject, initialContext?: string, targetSocket?: ElevenLabsRealtimeSocket): void {
        this.initialOverrides = overrides;
        this.pendingInitialContext = initialContext && initialContext.trim().length > 0 ? initialContext : null;
        this.sendFrame(
            {
                type: 'conversation_initiation_client_data',
                conversation_config_override: overrides,
            },
            targetSocket
        );
        if (this.metadataReceived && this.pendingInitialContext) {
            this.sendFrame({ type: 'contextual_update', text: this.pendingInitialContext }, targetSocket);
            this.pendingInitialContext = null;
        }
    }

    /**
     * Resolves once the server's `conversation_initiation_metadata` arrives (the provider's
     * confirmation that the session — including the prompt override — is applied); rejects if
     * the transport dies first. Awaited by {@link ElevenLabsRealtime.StartSession} so the
     * session is never handed to a consumer before it is actually configured.
     */
    public WaitForMetadata(): Promise<void> {
        return this.metadataPromise;
    }

    /**
     * @inheritdoc
     *
     * Streams one PCM16 audio frame as a base64 `user_audio_chunk`. The session sends audio only, so a frame of another
     * kind (a camera or screen frame) is dropped, never sent as audio, and reported once per kind and type.
     */
    public SendInput(frame: RealtimeInputFrame): void {
        if (frame.Kind !== 'audio') {
            this.droppedInput.Report(frame);
            return;
        }
        this.sendFrame({ user_audio_chunk: Buffer.from(new Uint8Array(frame.Data)).toString('base64') });
    }

    /**
     * @inheritdoc
     *
     * ElevenLabs binds the tool set on the server-side AGENT configuration (the driver's
     * managed-agent ensure flow), not on the open conversation. Per the contract's idempotency
     * rule: an identical post-start set is a silent no-op; a different set is unsupported on an
     * open conversation — it logs a clear warning and does nothing (the NEXT session picks the
     * new set up via the ensure flow's fingerprint check).
     */
    public async RegisterTools(tools: RealtimeToolDefinition[]): Promise<void> {
        if (ElevenLabsRealtime.ToolSetFingerprint(tools) === this.connectTimeToolsFingerprint) {
            return; // identical to the connect-time set — silent no-op
        }
        console.warn(
            'ElevenLabsRealtimeSession.RegisterTools: ElevenLabs binds the tool set on the server-side agent ' +
            'configuration and cannot re-declare it on an open conversation. The requested set differs from the ' +
            'connect-time set and is IGNORED for this session — the next StartSession/CreateClientSession ' +
            're-ensures the agent with the new set.'
        );
    }

    /** Records the tool set bound at connect time. Called by {@link ElevenLabsRealtime.StartSession}. */
    public SetConnectTimeTools(tools: RealtimeToolDefinition[]): void {
        this.connectTimeToolsFingerprint = ElevenLabsRealtime.ToolSetFingerprint(tools);
    }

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

    /**
     * @inheritdoc
     *
     * Never fires: the Agents websocket reports no token usage (see the class-level note).
     */
    public OnUsage(_handler: (u: RealtimeUsage) => void): void {
        // intentionally unbound — no usage events exist on this provider surface
    }

    /** @inheritdoc */
    public OnError(handler: (error: RealtimeSessionError) => void): void {
        this.errorHandler = handler;
    }

    /**
     * Surfaces a websocket-level failure as a FATAL session error — the transport is gone,
     * so the consumer should finalize cleanly instead of idling (driver obligation #6).
     */
    public HandleTransportError(message: string, fromSocket?: ElevenLabsRealtimeSocket): void {
        if (!fromSocket || fromSocket === (this.pendingSocket ?? this.socket)) {
            this.failMetadataWait(message);
        }
        if (this.IsReconnecting) {
            return;
        }
        this.errorHandler?.({ Message: message, Fatal: true });
    }

    /**
     * Surfaces an UNEXPECTED socket close as a fatal error (expected closes — the consumer
     * called {@link Close} — are silent). ElevenLabs hard-closes at signed-URL expiry and when
     * the agent itself ends the conversation, so this is also how credential / conversation
     * death reaches the consumer.
     */
    public HandleTransportClose(code?: number, reason?: string, fromSocket?: ElevenLabsRealtimeSocket): void {
        const detail = [code != null ? `code ${code}` : null, reason || null].filter(Boolean).join(' — ');
        const message = `ElevenLabs conversation closed unexpectedly${detail ? ` (${detail})` : ''}`;
        if (!fromSocket || fromSocket === (this.pendingSocket ?? this.socket)) {
            this.failMetadataWait(message);
        }
        if (this.closedByConsumer || this.IsReconnecting) {
            return;
        }
        this.errorHandler?.({ Message: message, Fatal: true });
    }

    /**
     * @inheritdoc
     *
     * Sends `client_tool_result` correlated by `tool_call_id`. Sent IMMEDIATELY (never queued behind
     * a reply): the platform requested the result (`expects_response: true` blocks the conversation on
     * it) and handles its own continuation, so deferring it could only delay the spoken reply. The one
     * wait is a reconnect: the result is held and sent on the new socket (`holdToolResultDuringReconnect`).
     * The result string rides as given, never parsed.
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
            this.sendFrame({ type: 'contextual_update', text: RenderLateToolResultNote(name, output) });
            this.RequestSpokenUpdate(`Please continue with the tool result for ${name}.`);
            return;
        }
        this.sendFrame({
            type: 'client_tool_result',
            tool_call_id: callID,
            // ElevenLabs takes client_tool_result.result as a string and closes the conversation on an
            // object, so the JSON string goes out unchanged (MJ#4806).
            result: output,
            is_error: false,
        });
        if (this.pendingToolCallNames.size === 0) {
            this.NotifyToolCallsDrained();
        }
    }

    /**
     * @inheritdoc
     *
     * NATIVE on this provider: `contextual_update` is ElevenLabs' purpose-built
     * non-interrupting context channel — sent immediately regardless of an in-flight response
     * (the platform guarantees it never triggers or disturbs generation).
     */
    public SendContextNote(text: string, options?: RealtimeContextNoteOptions): void {
        this.conversationMemory.Record({
            Kind: 'note',
            Text: text,
            ...options,
        });
        this.sendFrame({ type: 'contextual_update', text });
    }

    /**
     * @inheritdoc
     *
     * EMULATED via a `user_message` turn (see the class-level fidelity caveat).
     * **Collision behavior: queue.** A `user_message` sent mid-response would barge in on the
     * in-flight reply (the platform treats it as the user taking the floor), so the send is
     * deferred until the active response completes.
     */
    public RequestSpokenUpdate(instructions: string): void {
        this.enqueueOrRun(() => {
            this.responseActive = true; // the emulated turn triggers a response of its own
            this.NotifyTurnStarted();
            this.sendFrame({ type: 'user_message', text: instructions });
        });
    }

    /**
     * Reconnects the ElevenLabs conversation websocket by minting a fresh signed URL, opening a
     * replacement socket, sending initiation overrides (with `first_message` stripped so the
     * greeting is not repeated), and injecting accumulated conversation history as a
     * `contextual_update` once metadata is confirmed — promoting `this.socket` only after the
     * replacement handshake completes.
     */
    protected override async Reconnect(context: RealtimeReconnectContext): Promise<void> {
        if (context.Abandoned) {
            throw new Error('ElevenLabs reconnect attempt abandoned');
        }
        if (!this.reconnectFactory) {
            throw new Error('ElevenLabsRealtimeSession: No reconnect factory available for Reconnect');
        }
        this.metadataReceived = false;
        this.metadataPromise = new Promise<void>((resolve, reject) => {
            this.resolveMetadata = resolve;
            this.rejectMetadata = reject;
        });
        this.metadataPromise.catch(() => undefined);

        const nextSocket = await this.reconnectFactory();
        if (context.Abandoned) {
            try {
                nextSocket.close();
            } catch {
                // ignore close error on abandoned socket
            }
            throw new Error('ElevenLabs reconnect attempt abandoned');
        }

        this.pendingSocket = nextSocket;
        const onAbort = (): void => {
            if (this.pendingSocket === nextSocket) {
                this.pendingSocket = null;
            }
            this.failMetadataWait('ElevenLabs reconnect attempt timed out');
            try {
                nextSocket.close();
            } catch {
                // ignore close error on timed-out socket
            }
        };
        context.Signal.addEventListener('abort', onAbort, { once: true });

        try {
            const seedNote =
                context.ConversationSeed && context.ConversationSeed.Entries.length > 0
                    ? RenderRealtimeMemorySeedAsContextNote(context.ConversationSeed)
                    : undefined;
            const reconnectOverrides = ElevenLabsRealtimeSession.stripFirstMessageFromOverrides(this.initialOverrides ?? {});
            this.SendInitiation(reconnectOverrides, seedNote, nextSocket);
            await this.WaitForMetadata();
        } finally {
            context.Signal.removeEventListener('abort', onAbort);
            if (this.pendingSocket === nextSocket) {
                this.pendingSocket = null;
            }
        }

        if (context.Abandoned) {
            try {
                nextSocket.close();
            } catch {
                // ignore close error on abandoned socket
            }
            throw new Error('ElevenLabs reconnect attempt abandoned');
        }

        const prevSocket = this.socket;
        this.socket = nextSocket;
        this.responseActive = false;
        try {
            prevSocket?.close();
        } catch {
            // ignore close error on replaced socket
        }
    }

    /** Strips `agent.first_message` from initiation overrides so reconnects do not replay the initial greeting. */
    private static stripFirstMessageFromOverrides(overrides: JSONObject): JSONObject {
        const clone: JSONObject = { ...overrides };
        const agentObj = AsConfigRecord(clone.agent);
        if (agentObj && 'first_message' in agentObj) {
            const { first_message: _dropped, ...restAgent } = agentObj;
            clone.agent = restAgent as JSONObject;
        }
        return clone;
    }

    protected override emitSessionError(error: RealtimeSessionError): void {
        if (this.closedByConsumer) {
            return;
        }
        this.errorHandler?.(error);
    }

    /** @inheritdoc */
    public async Close(): Promise<void> {
        this.DisposeReconnectTimers();
        this.failMetadataWait('session closed by consumer before initiation completed');
        this.pendingSocket?.close();
        this.pendingSocket = null;
        this.socket?.close();
        this.socket = null;
        this.clearHandlers();
    }

    /**
     * Entry point for an inbound websocket frame. Multiplexes on `type` to focused
     * per-concern handlers so each translation unit stays small and testable.
     */
    public HandleServerEvent(event: ElevenLabsServerEvent, fromSocket?: ElevenLabsRealtimeSocket): void {
        switch (event.type) {
            case 'conversation_initiation_metadata': {
                if (fromSocket && fromSocket !== (this.pendingSocket ?? this.socket)) {
                    return;
                }
                const convId = event.conversation_initiation_metadata_event?.conversation_id;
                if (convId && convId.length > 0) {
                    this.RecordResumptionHandle(convId);
                }
                this.handleInitiationMetadata();
                break;
            }
            case 'audio':
                this.handleAudio(event.audio_event?.audio_base_64);
                break;
            case 'user_transcript':
                this.emitTranscript('user', event.user_transcription_event?.user_transcript, false);
                break;
            case 'agent_response':
                this.responseActive = true;
                this.NotifyTurnStarted();
                this.emitTranscript('assistant', event.agent_response_event?.agent_response, false);
                break;
            case 'agent_response_correction':
                // Post-barge-in truncation: the corrected text is what was ACTUALLY spoken —
                // re-finalize the assistant turn with it (see the class-level note).
                this.emitTranscript('assistant', event.agent_response_correction_event?.corrected_agent_response, true);
                break;
            case 'agent_response_complete':
                this.completeResponse();
                break;
            case 'client_tool_call':
                this.handleClientToolCall(event.client_tool_call);
                break;
            case 'interruption':
                this.interruptionHandler?.();
                this.completeResponse();
                break;
            case 'ping':
                this.sendFrame(
                    { type: 'pong', event_id: event.ping_event?.event_id ?? 0 },
                    fromSocket ?? this.socket ?? undefined
                );
                break;
            case 'vad_score':
                break; // continuous voice-activity telemetry — deliberately ignored
            case 'guardrail_triggered':
                console.warn('ElevenLabsRealtimeSession: agent guardrail triggered', event);
                break;
            default:
                break; // unknown / future frame types are ignored
        }
    }

    /** Marks the session configured, releases {@link WaitForMetadata}, injects initial context. */
    private handleInitiationMetadata(): void {
        const target = this.pendingSocket ?? this.socket ?? undefined;
        this.metadataReceived = true;
        this.ArmConnectionDurationTimer();
        this.resolveMetadata?.();
        if (this.pendingInitialContext) {
            this.sendFrame({ type: 'contextual_update', text: this.pendingInitialContext }, target);
            this.pendingInitialContext = null;
        }
    }

    /** Decodes one base64 model-audio frame and forwards it as a raw `ArrayBuffer`. */
    private handleAudio(audioBase64: string | undefined): void {
        if (!audioBase64) {
            return;
        }
        this.responseActive = true;
        this.NotifyTurnStarted();
        this.outputHandler?.(ElevenLabsRealtimeSession.base64ToArrayBuffer(audioBase64));
    }

    /**
     * Surfaces a `client_tool_call` to the consumer. The model has yielded the floor pending
     * the result, so the busy flag is cleared (deadlock guard — driver obligation #2) WITHOUT
     * draining the queue (a queued narration must not inject a user turn between the tool call
     * and its result; it drains at the next real response boundary).
     */
    private handleClientToolCall(call: { tool_name?: string; tool_call_id?: string; parameters?: JSONObject } | undefined): void {
        if (!call) {
            return;
        }
        this.responseActive = false;
        const callId = call.tool_call_id ?? '';
        const toolName = call.tool_name ?? '';
        const args = JSON.stringify(call.parameters ?? {});
        this.pendingToolCallNames.set(callId, toolName);
        this.conversationMemory.Record({
            Kind: 'toolCall',
            Name: toolName,
            ArgumentsJson: args,
        });
        this.toolCallHandler?.({
            CallID: callId,
            ToolName: toolName,
            Arguments: args,
        });
    }

    /** Response boundary: releases the busy flag and drains queued sends in order. */
    private completeResponse(): void {
        this.responseActive = false;
        this.NotifyTurnEnded();
        while (!this.responseActive && this.queuedSends.length > 0) {
            const send = this.queuedSends.shift();
            send?.();
        }
    }

    /** Emits a FINAL transcript (this provider has no interim deltas — see the class note). */
    private emitTranscript(role: 'user' | 'assistant', text: string | undefined, replacesPrevious: boolean): void {
        if (!text || text.trim().length === 0) {
            return;
        }
        this.conversationMemory.Record({
            Kind: role,
            Text: text,
            ReplacesPrevious: replacesPrevious,
        });
        this.transcriptHandler?.({ Role: role, Text: text, IsFinal: true });
    }

    /** Runs a send immediately when idle; otherwise queues it for the next response boundary. */
    private enqueueOrRun(send: () => void): void {
        if (this.responseActive) {
            this.queuedSends.push(send);
            return;
        }
        send();
    }

    /** JSON-serializes and sends one client frame (throws if the socket was never attached). */
    private sendFrame(frame: JSONObject, targetSocket?: ElevenLabsRealtimeSocket): void {
        const active = targetSocket ?? this.socket;
        if (!active) {
            throw new Error('ElevenLabs realtime session is not open (no socket attached or it was closed).');
        }
        active.send(JSON.stringify(frame));
    }

    /** Rejects a still-pending metadata wait (transport death / consumer close during startup). */
    private failMetadataWait(message: string): void {
        if (!this.metadataReceived && this.rejectMetadata) {
            const reject = this.rejectMetadata;
            this.rejectMetadata = null;
            this.resolveMetadata = null;
            this.metadataReceived = true; // nothing further can resolve/reject it
            reject(new Error(message));
        }
    }

    /** Drops all registered handlers so a closed session can't fire stale callbacks. */
    private clearHandlers(): void {
        this.outputHandler = null;
        this.transcriptHandler = null;
        this.toolCallHandler = null;
        this.interruptionHandler = null;
        this.queuedSends = [];
        this.responseActive = false;
    }

    /** Decodes a base64 audio payload into a freshly-allocated `ArrayBuffer`. */
    private static base64ToArrayBuffer(base64: string): ArrayBuffer {
        const bytes = Buffer.from(base64, 'base64');
        const out = new ArrayBuffer(bytes.byteLength);
        new Uint8Array(out).set(bytes);
        return out;
    }
}
