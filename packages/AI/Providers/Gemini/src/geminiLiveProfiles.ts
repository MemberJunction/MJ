/**
 * @fileoverview Per-model Live API profiles — which features are LEGAL on a given Gemini Live model.
 *
 * Gemini's BidiGenerateContent models share one protocol and differ in what they accept. Sending a key a
 * model has retired is not a degraded session, it is a **hard error at session mint** — the same
 * failure class as an illegal tool name, and upstream of every line of UI code. So the rules have to
 * be applied before the config is built, not discovered at connect time.
 *
 * **This is a data table, not a branch.** `if (model === 'gemini-3.8-live')` scattered through
 * config assembly is the shape MJ's design canon exists to prevent; a keyed table of capability
 * facts is inspectable, testable, and extends by adding a row. It is also provider-LOCAL knowledge —
 * "what does this vendor's model accept" belongs in the vendor's package, not in `@memberjunction/ai`.
 *
 * **This table decides legality.** `ModelConfiguration.Realtime` carries a deployment's preferences (a thinking level,
 * a turn coverage), which reach the driver through the session config bag; what the model ACCEPTS comes from here
 * alone, and a preference the model refuses is dropped with a log line rather than sent.
 *
 * **An unknown model is never a sibling's model.** A row matches its own id and versions of it (`-preview…`, `-latest`,
 * `-001`, a date); `gemini-4-live-translate` is a different model from `gemini-4-live`, so it gets
 * {@link GEMINI_LIVE_FALLBACK_PROFILE}, which sends nothing a known model refuses, rather than the stem row's facts.
 *
 * Facts verified against Google's published model pages and the Live API capabilities guide
 * (2026-09-15, `plans/realtime/gemini-3-8-live.md` §3), and for `gemini-4-live` against the live Developer API
 * (2026-12-02).
 *
 * @module @memberjunction/ai-gemini
 * @author MemberJunction.com
 */

import { ResolveMaxInboundVideoStreams, type RealtimeIdleSignal, type RealtimeToolingSettings, type RealtimeTurnCoverage } from '@memberjunction/ai';

/** Thinking levels the Live API accepts. `'minimal'` is legal on 3.1 but NOT on 3.8 Extended Thinking. */
export type GeminiThinkingLevel = 'minimal' | 'low' | 'medium' | 'high';

/**
 * Which Gemini endpoint serves a Live session: the Gemini Developer API (an API key) or Gemini Enterprise (Vertex AI,
 * Google Cloud credentials). The protocol is the same; some outputs and values are not. On the Developer API,
 * `gemini-3.8-live` refuses every avatar field and returns audio for a VIDEO request (probed 2026-10-08); Gemini
 * Enterprise refuses one turn coverage ({@link GEMINI_LIVE_ENDPOINT_PROFILES}).
 */
export type GeminiLiveEndpoint = 'developer' | 'enterprise';

/** What a Live model renders as video output on one endpoint: a live avatar, or nothing. */
export interface GeminiLiveAvatarFacts {
    /** Whether the model renders a live avatar on this endpoint. */
    SupportsAvatarOutput: boolean;
    /** The avatar stream's media type when it does: fragmented MP4 with its codecs, as Media Source Extensions name it. */
    AvatarOutputEncoding?: string;
    /**
     * Whether the avatar's video stream carries the voice. When it does, separate PCM must not also play, or the voice
     * doubles. From Google's sample stream (an AAC track inside the MP4); a player still follows the stream itself.
     */
    AvatarAudioMuxed?: boolean;
}

/** What an endpoint accepts whatever the model: facts of the endpoint's API, which every profile resolved for it carries. */
export interface GeminiLiveEndpointProfile {
    /**
     * The turn coverages the endpoint accepts in `realtimeInputConfig.turnCoverage`. A session sends one of these
     * ({@link ResolveGeminiTurnCoverage}); a configured coverage outside the list is sent as `audioActivityOnly`, which
     * every endpoint accepts.
     */
    AcceptedTurnCoverages: readonly RealtimeTurnCoverage[];
}

/** A model profile resolved for one endpoint: the model's facts, what it renders there, and what the endpoint accepts. */
export interface GeminiLiveResolvedProfile extends GeminiLiveModelProfile, GeminiLiveAvatarFacts, GeminiLiveEndpointProfile {
    /** The endpoint this profile was resolved for. */
    Endpoint: GeminiLiveEndpoint;
}

/** Endpoint-specific facts for one model row, matched by that row's exact {@link GeminiLiveModelProfile.MatchPrefix}. */
export interface GeminiLiveEndpointOverlay extends GeminiLiveAvatarFacts {
    /** The endpoint these facts hold on. */
    Endpoint: GeminiLiveEndpoint;
    /** The model row they belong to: equal to its `MatchPrefix`, so a longer model id never inherits another row's facts. */
    ModelPrefix: string;
}

/** What a given Gemini Live model accepts. Every field is a documented fact, not a preference. */
export interface GeminiLiveModelProfile {
    /**
     * The model id this row describes. It matches that id and versions of it (`<id>-preview…`, `<id>-latest`,
     * `<id>-001`, `<id>-2026…`), never another model whose id merely starts with it ({@link ResolveGeminiLiveProfile}).
     */
    MatchPrefix: string;
    /** Live Interactions has a distinct handshake and event protocol from BidiGenerateContent. */
    UsesDuplexInteractions?: boolean;

    /**
     * Whether `thinkingConfig.thinkingLevel` may be sent at all.
     *
     * `false` for `gemini-3.8-live`, whose page says thinkingLevel "is not supported ... Omit
     * thinking_level (or thinking_config) from your session setup". It still thinks — interleaved
     * reasoning — it just takes no level.
     */
    SupportsThinkingLevel: boolean;

    /** Levels this model accepts when it accepts any. Empty when SupportsThinkingLevel is false. */
    AllowedThinkingLevels: readonly GeminiThinkingLevel[];

    /** Whether `thinkingConfig.includeThoughts` yields thought summaries. */
    SupportsThoughtSummaries: boolean;

    /**
     * Default thinking level to send when the model supports/requires thinking level and none
     * was explicitly requested. For `gemini-3.8-live-extended-thinking`, Google's API requires
     * a thinkingLevel in thinkingConfig.
     */
    DefaultThinkingLevel?: GeminiThinkingLevel;

    /** Tool-execution semantics. */
    Tooling: Required<Pick<RealtimeToolingSettings, 'SupportsBlockingExecution' | 'SupportsScheduling'>>;

    /**
     * Which server signal actually means idle.
     *
     * `'interactionStatus'` on Extended Thinking, whose page is explicit that "turnComplete: true no
     * longer indicates that the model is idle" because the server may still be running background
     * reasoning or async tool calls.
     */
    IdleSignal: RealtimeIdleSignal;

    /**
     * Whether this model has RETIRED affective dialogue. When true, `enableAffectiveDialog` must
     * never be sent — the 3.8 pages say it "is removed from the API".
     */
    AffectiveDialogRemoved: boolean;

    /**
     * Whether proactive audio is permanently on, making `proactivity: false` an error rather than a
     * preference.
     */
    ProactiveAudioAlwaysOn: boolean;

    /** Whether the model owns overlapping speech. Older profiles inferred this from proactive audio. */
    FullDuplex?: boolean;

    /** Bidi accepts only user turns when restoring history, with no setup.history_config. */
    UserOnlyHistory?: boolean;

    /** Transcription deltas can arrive without a finished marker. Finalize each speaker at speech boundaries. */
    FinalizeTranscriptsAtBoundary?: boolean;

    /**
     * The model's OWN turn-coverage default, i.e. what we get if we say nothing, as the Developer API documents it. MJ
     * never relies on it: every session states its coverage, one its endpoint accepts
     * ({@link GeminiLiveEndpointProfile.AcceptedTurnCoverages}).
     */
    ProviderDefaultTurnCoverage: RealtimeTurnCoverage;

    /** Whether the model supports inbound video input stream. */
    SupportsInboundVideo: boolean;

    /**
     * Whether this model legally accepts `[Modality.TEXT]` in `generationConfig.responseModalities`.
     * Native-audio Gemini Live models (`gemini-4-live`, `gemini-3.8-live`, `gemini-3.1-flash-live`)
     * close the WebSocket with error `1007` when `[Modality.TEXT]` is requested, so they declare `false`
     * and run `'listen-only'` by keeping `[Modality.AUDIO]` with local playback silenced.
     */
    SupportsTextOnlyResponseModality: boolean;

    /**
     * Maximum inbound video frame rate (frames per second) this model accepts, when
     * {@link SupportsInboundVideo} is true.
     *
     * This is the model's own ceiling and the authority for any consumer pacing a video feed —
     * it is carried into the session config, negotiated into the live track descriptor by
     * `ResolveRequestedTracks` (which takes the more restrictive of requested and supported),
     * and read from there. Consumers must NOT hardcode a rate of their own: a future model that
     * accepts a faster feed says so HERE and every consumer follows, which is the whole point of
     * keeping per-model legality in this table rather than in code.
     *
     * Undefined means "no declared ceiling" — the requested rate passes through unclamped, so
     * declare it for every video-capable model.
     */
    MaxInboundVideoRate?: number;

    /**
     * How many concurrent inbound video streams this model accepts when {@link SupportsInboundVideo} is
     * true. Read it through {@link ResolveGeminiMaxInboundVideoStreams}, which returns `0` for a model
     * that does not accept video at all and `1` when a video model declares no limit.
     *
     * Every Live model shipped so far takes ONE stream, so a source arbiter chooses which of several
     * sources the model sees and tells it on each switch. A future model that accepts several says so
     * HERE and the arbiter passes sources through untouched; no consumer hardcodes the number.
     */
    MaxInboundVideoStreams?: number;

    /**
     * The facts that change when the session thinks above `minimal`, for a model whose tooling and idle signal depend
     * on its thinking level. `gemini-4-live` at its default (minimal) thinking behaves as `gemini-3.8-live` did, and at
     * LOW, MEDIUM or HIGH as `gemini-3.8-live-extended-thinking` did: BLOCKING tools close the setup with 1007, and its
     * first `turnComplete` arrives with `interactionStatus: IN_PROGRESS`, so only IDLE means idle. Applied by
     * {@link ResolveGeminiLiveProfile} when it is given the session's thinking level.
     */
    DeepThinking?: Pick<GeminiLiveModelProfile, 'Tooling' | 'IdleSignal'>;
}

/** Thinking levels that count as deep thinking for {@link GeminiLiveModelProfile.DeepThinking}. */
const DEEP_THINKING_LEVELS: ReadonlySet<GeminiThinkingLevel> = new Set<GeminiThinkingLevel>(['low', 'medium', 'high']);

/**
 * What may follow a row's id in a model id that is a VERSION of that model rather than another model: `-preview`,
 * `-latest` or `-exp` as a whole word (`-preview-12-2026`, `-exp`), or a number with anything after it (`-001`,
 * `-0915`). A word only starting with one of them (`-express`, `-previewer`) names another model.
 */
const VERSION_SUFFIX = /^-(?:(?:preview|latest|exp)(?:[-.][a-z0-9.-]*)?|\d[a-z0-9.-]*)$/;

/**
 * The inbound video stream count a profile ACTUALLY allows: `0` when the model accepts no video (whatever
 * the table says, so a stale number on a non-video row cannot enable streams), else its declared maximum
 * or `1`.
 */
export function ResolveGeminiMaxInboundVideoStreams(profile: GeminiLiveModelProfile): number {
    return ResolveMaxInboundVideoStreams(profile.SupportsInboundVideo, profile.MaxInboundVideoStreams);
}

/** Gemini 4 Live and Live 1 share the same Bidi thinking, tool and video settings. */
const GEMINI_4_LIVE_PROFILE: GeminiLiveModelProfile = {
    // Probed on 2026-12-02. All four thinking levels open, but thinkingBudget, enableAffectiveDialog and
    // proactiveAudio:false are refused. No thought parts came back even at HIGH.
    MatchPrefix: 'gemini-4-live',
    SupportsThinkingLevel: true,
    AllowedThinkingLevels: ['minimal', 'low', 'medium', 'high'],
    SupportsThoughtSummaries: false,
    Tooling: { SupportsBlockingExecution: true, SupportsScheduling: true },
    IdleSignal: 'turnComplete',
    DeepThinking: {
        // Above minimal, blocking tools and response scheduling are rejected. Speech may finish before reasoning.
        Tooling: { SupportsBlockingExecution: false, SupportsScheduling: false },
        IdleSignal: 'interactionStatus',
    },
    AffectiveDialogRemoved: true,
    ProactiveAudioAlwaysOn: true,
    ProviderDefaultTurnCoverage: 'audioActivityAndAllVideo',
    SupportsInboundVideo: true,
    SupportsTextOnlyResponseModality: false,
    MaxInboundVideoRate: 1,
    MaxInboundVideoStreams: 1,
};

/**
 * The known Live models. Order is irrelevant: a model id takes the row whose id it is, or is a version of
 * ({@link GeminiLiveModelProfile.MatchPrefix}), so `gemini-3.8-live-extended-thinking` is never `gemini-3.8-live`.
 */
export const GEMINI_LIVE_MODEL_PROFILES: readonly GeminiLiveModelProfile[] = [
    {
        // https://aistudio.google.com/docs/models/gemini-live-1#upgrade-bidi
        ...GEMINI_4_LIVE_PROFILE,
        MatchPrefix: 'gemini-live-1',
        FullDuplex: false,
        UserOnlyHistory: true,
        FinalizeTranscriptsAtBoundary: true,
    },
    {
        MatchPrefix: 'gemini-live-duplex-1',
        UsesDuplexInteractions: true,
        FullDuplex: true,
        SupportsThinkingLevel: true,
        AllowedThinkingLevels: ['low', 'medium', 'high'],
        DefaultThinkingLevel: 'medium',
        SupportsThoughtSummaries: false,
        Tooling: { SupportsBlockingExecution: false, SupportsScheduling: false },
        IdleSignal: 'interactionStatus',
        AffectiveDialogRemoved: true,
        ProactiveAudioAlwaysOn: true,
        ProviderDefaultTurnCoverage: 'audioActivityAndAllVideo',
        SupportsInboundVideo: true,
        MaxInboundVideoRate: 1,
        MaxInboundVideoStreams: 1,
        SupportsTextOnlyResponseModality: false,
    },
    GEMINI_4_LIVE_PROFILE,
    {
        MatchPrefix: 'gemini-3.8-live-extended-thinking',
        SupportsThinkingLevel: true,
        AllowedThinkingLevels: ['low', 'medium', 'high'],
        DefaultThinkingLevel: 'medium',
        SupportsThoughtSummaries: true,
        // Blocking mode "is not supported and returns a hard error"; scheduling is unsupported too.
        Tooling: { SupportsBlockingExecution: false, SupportsScheduling: false },
        IdleSignal: 'interactionStatus',
        AffectiveDialogRemoved: true,
        ProactiveAudioAlwaysOn: true,
        ProviderDefaultTurnCoverage: 'audioActivityAndAllVideo',
        SupportsInboundVideo: true,
        SupportsTextOnlyResponseModality: false,
        MaxInboundVideoRate: 1,
        MaxInboundVideoStreams: 1,
    },
    {
        MatchPrefix: 'gemini-3.8-live',
        SupportsThinkingLevel: false,
        AllowedThinkingLevels: [],
        SupportsThoughtSummaries: false,
        // NON_BLOCKING is the default but BLOCKING remains legal for back-compat, and scheduling
        // (SILENT / WHEN_IDLE / INTERRUPTED) is supported here and only here.
        Tooling: { SupportsBlockingExecution: true, SupportsScheduling: true },
        IdleSignal: 'turnComplete',
        AffectiveDialogRemoved: true,
        ProactiveAudioAlwaysOn: true,
        ProviderDefaultTurnCoverage: 'audioActivityAndAllVideo',
        SupportsInboundVideo: true,
        SupportsTextOnlyResponseModality: false,
        MaxInboundVideoRate: 1,
        MaxInboundVideoStreams: 1,
    },
    {
        // The legacy preview model. Retained deliberately: the capability table is what makes
        // supporting it cost nothing, so there is no reason to drop it.
        MatchPrefix: 'gemini-3.1-flash-live',
        SupportsThinkingLevel: true,
        AllowedThinkingLevels: ['minimal', 'low', 'medium', 'high'],
        SupportsThoughtSummaries: true,
        Tooling: { SupportsBlockingExecution: true, SupportsScheduling: false },
        IdleSignal: 'turnComplete',
        AffectiveDialogRemoved: false,
        ProactiveAudioAlwaysOn: false,
        ProviderDefaultTurnCoverage: 'audioActivityOnly',
        SupportsInboundVideo: false,
        SupportsTextOnlyResponseModality: false,
    },
];

/**
 * The profile applied to a Live model this table does not know.
 *
 * It sends nothing a known model refuses: an unknown model is most likely a newer one, and a key the current models
 * close the setup on (1007) would make every model release an outage until this table is updated. So it sends no
 * thinking level and drops affective dialogue; leaving out an optional key costs a feature, sending a refused one
 * costs the session. It still lets tools block: every known model that opens without a thinking level accepts
 * BLOCKING there. The models that refuse BLOCKING refuse it only with a thinking level (gemini-4-live above minimal),
 * or refuse any setup without one (gemini-3.8-live-extended-thinking: "Thinking level must be specified"), which this
 * profile never sends either way, so making tools NON_BLOCKING here would not open such a model.
 */
export const GEMINI_LIVE_FALLBACK_PROFILE: GeminiLiveModelProfile = {
    MatchPrefix: '',
    SupportsThinkingLevel: false,
    AllowedThinkingLevels: [],
    SupportsThoughtSummaries: false,
    Tooling: { SupportsBlockingExecution: true, SupportsScheduling: false },
    IdleSignal: 'turnComplete',
    // Every model since gemini-3.8-live closes the setup on enableAffectiveDialog.
    AffectiveDialogRemoved: true,
    ProactiveAudioAlwaysOn: false,
    ProviderDefaultTurnCoverage: 'audioActivityOnly',
    SupportsInboundVideo: false,
    SupportsTextOnlyResponseModality: false,
    // The stream count the model WOULD take if it accepted video. The effective value is still 0 while
    // SupportsInboundVideo is false (ResolveGeminiMaxInboundVideoStreams), so a newer unknown model that
    // turns out to take video is one profile row away from working, with the count already stated.
    MaxInboundVideoStreams: 1,
};

/**
 * What each model renders on each endpoint, beyond its row's facts. A model with no overlay for an endpoint renders no
 * avatar there. Matched by the row's exact `MatchPrefix`, so `gemini-3.8-live-extended-thinking` never inherits
 * `gemini-3.8-live`'s avatar.
 */
export const GEMINI_LIVE_ENDPOINT_OVERLAYS: readonly GeminiLiveEndpointOverlay[] = [
    {
        // Live avatars are Gemini Enterprise only, on `gemini-3.8-live` only. Encoding and muxing are from Google's sample
        // stream (H.264 Constrained Baseline 3.1, 704x1280 at 24 fps, and AAC-LC in fragmented MP4); the spike against a
        // live Enterprise session confirms them.
        Endpoint: 'enterprise',
        ModelPrefix: 'gemini-3.8-live',
        SupportsAvatarOutput: true,
        AvatarOutputEncoding: 'video/mp4; codecs="avc1.42c01f, mp4a.40.2"',
        AvatarAudioMuxed: true,
    },
];

/**
 * What each endpoint accepts whatever the model.
 *
 * Turn coverage: the Developer API takes both of MJ's coverages; its `RealtimeInputConfig.TurnCoverage` enum documents
 * `TURN_INCLUDES_ONLY_ACTIVITY` and `TURN_INCLUDES_AUDIO_ACTIVITY_AND_ALL_VIDEO`. Gemini Enterprise does not take the
 * second: a live Vertex AI session (2026-10-09) closed at setup with 1007 "Invalid value at
 * 'setup.realtime_input_config.turn_coverage'" on both `v1` and `v1beta1`, and opened with `TURN_INCLUDES_ONLY_ACTIVITY`.
 */
export const GEMINI_LIVE_ENDPOINT_PROFILES: Readonly<Record<GeminiLiveEndpoint, GeminiLiveEndpointProfile>> = {
    developer: { AcceptedTurnCoverages: ['audioActivityOnly', 'audioActivityAndAllVideo'] },
    enterprise: { AcceptedTurnCoverages: ['audioActivityOnly'] },
};

/**
 * The environment variable that gives a model id this table doesn't know the profile of one it does:
 * `<model id>=<known model id>`, comma-separated (`gemini-live-3.8-preview-1009=gemini-3.8-live`). For when Google names
 * a model differently from the table: the catalog's `APIName` is still what Google is sent; only what the model accepts
 * and renders (an avatar on Gemini Enterprise, for `gemini-3.8-live`) comes from the known model's row. An id matches
 * whole, ignoring case and spaces, and an alias wins over the table. Read on each resolution: a restart applies a change.
 */
export const GEMINI_LIVE_MODEL_ALIASES_ENV = 'MJ_GEMINI_LIVE_MODEL_ALIASES';

/** The longest part of a bad alias entry quoted in the log line. */
const MAX_QUOTED_ALIAS_CHARS = 80;

/** The parsed alias setting, kept while the variable's text stays the same. */
let aliasCache: { Raw: string; Aliases: ReadonlyMap<string, GeminiLiveModelProfile> } | null = null;

/** Aliases already reported as used (`alias=row`), so each is logged once per process. */
const reportedAliases = new Set<string>();

/** Resolved profiles by endpoint, model row and thinking depth, so every resolution of one of them is the same object. */
const resolvedProfiles = new Map<string, GeminiLiveResolvedProfile>();

/**
 * Resolves the profile for a model id on an endpoint: the model's row (an alias from
 * {@link GEMINI_LIVE_MODEL_ALIASES_ENV}, else the row whose id it is or is a version of), its
 * {@link GeminiLiveModelProfile.DeepThinking} facts when the session thinks above `minimal`, what it renders on that
 * endpoint ({@link GEMINI_LIVE_ENDPOINT_OVERLAYS}) and what the endpoint accepts ({@link GEMINI_LIVE_ENDPOINT_PROFILES}).
 *
 * Case- and whitespace-insensitive because model ids reach us from metadata that humans edit.
 * Never throws and never returns undefined — an unknown model gets
 * {@link GEMINI_LIVE_FALLBACK_PROFILE} so a new model release degrades to "treated conservatively"
 * rather than "cannot connect".
 *
 * @param model The model id.
 * @param endpoint The endpoint serving the session. Default: the Developer API.
 * @param thinkingLevel The thinking level the session sends, if any. Pass it wherever the session's config is known:
 *   on a model with deep-thinking facts it decides tool legality and the idle signal.
 */
export function ResolveGeminiLiveProfile(
    model: string | null | undefined,
    endpoint: GeminiLiveEndpoint = 'developer',
    thinkingLevel?: GeminiThinkingLevel
): GeminiLiveResolvedProfile {
    const row = resolveModelRow(model);
    const deep = row.DeepThinking !== undefined && thinkingLevel !== undefined && DEEP_THINKING_LEVELS.has(thinkingLevel);
    const key = `${endpoint}|${row.MatchPrefix}|${deep ? 'deep' : 'base'}`;
    let resolved = resolvedProfiles.get(key);
    if (!resolved) {
        const facts = deep && row.DeepThinking ? { ...row, ...row.DeepThinking } : row;
        resolved = { ...facts, ...avatarFactsFor(row, endpoint), ...GEMINI_LIVE_ENDPOINT_PROFILES[endpoint], Endpoint: endpoint };
        resolvedProfiles.set(key, resolved);
    }
    return resolved;
}

/** The model's row: its alias's row, else the row it is a version of, else the fallback. */
function resolveModelRow(model: string | null | undefined): GeminiLiveModelProfile {
    const id = normalizeModelId(model);
    if (id.length === 0) {
        return GEMINI_LIVE_FALLBACK_PROFILE;
    }
    const aliased = liveModelAliases().get(id);
    if (aliased) {
        reportAliasUsed(id, aliased);
        return aliased;
    }
    return rowOfModel(id) ?? GEMINI_LIVE_FALLBACK_PROFILE;
}

/** A model id as the table compares it: trimmed and lower case. */
function normalizeModelId(model: string | null | undefined): string {
    return String(model ?? '').trim().toLowerCase();
}

/**
 * Whether a model id is the row id itself or a version of it: the id followed by a {@link VERSION_SUFFIX}. Any other
 * continuation (`-translate`, `-extended-thinking`) names a different model, which must not inherit the row's facts.
 * Both ids must already be normalized (trimmed, lower case).
 */
export function IsGeminiLiveModelVersionOf(id: string, rowId: string): boolean {
    return id === rowId || (id.startsWith(rowId) && VERSION_SUFFIX.test(id.slice(rowId.length)));
}

/** The row the id is, or is a version of. At most one row matches, since no row's id is a version of another's. */
function rowOfModel(id: string): GeminiLiveModelProfile | undefined {
    return GEMINI_LIVE_MODEL_PROFILES.find((p) => IsGeminiLiveModelVersionOf(id, p.MatchPrefix));
}

/** The deployment's aliases ({@link GEMINI_LIVE_MODEL_ALIASES_ENV}), parsed again only when the variable's text changes. */
function liveModelAliases(): ReadonlyMap<string, GeminiLiveModelProfile> {
    const raw = typeof process !== 'undefined' && process.env ? (process.env[GEMINI_LIVE_MODEL_ALIASES_ENV] ?? '') : '';
    if (aliasCache?.Raw !== raw) {
        aliasCache = { Raw: raw, Aliases: parseModelAliases(raw) };
    }
    return aliasCache.Aliases;
}

/** The aliases in a setting; entries that are not `<id>=<known id>` are left out and named in one log line. */
function parseModelAliases(raw: string): ReadonlyMap<string, GeminiLiveModelProfile> {
    const aliases = new Map<string, GeminiLiveModelProfile>();
    const bad: string[] = [];
    for (const entry of raw.split(',').map((text) => text.trim()).filter((text) => text.length > 0)) {
        const alias = readAliasEntry(entry);
        if (alias) {
            aliases.set(alias.Id, alias.Row);
        } else {
            bad.push(entry);
        }
    }
    if (bad.length > 0) {
        const quoted = bad.map((entry) => `"${entry.replace(/[^\x20-\x7E]/g, '?').slice(0, MAX_QUOTED_ALIAS_CHARS)}"`).join(', ');
        const known = GEMINI_LIVE_MODEL_PROFILES.map((p) => p.MatchPrefix).join(', ');
        console.warn(`[GeminiLiveProfiles] Ignored ${GEMINI_LIVE_MODEL_ALIASES_ENV} entries ${quoted}: each must be <model id>=<a known model id> (${known}).`);
    }
    return aliases;
}

/** One `<id>=<known id>` entry: the id and the known model's row, or `null` when it is not one. */
function readAliasEntry(entry: string): { Id: string; Row: GeminiLiveModelProfile } | null {
    const separator = entry.indexOf('=');
    if (separator <= 0) {
        return null;
    }
    const id = normalizeModelId(entry.slice(0, separator));
    const target = normalizeModelId(entry.slice(separator + 1));
    const row = target.length > 0 ? rowOfModel(target) : undefined;
    return id.length > 0 && row ? { Id: id, Row: row } : null;
}

/** Says once per process that a model id took an alias's profile, so the log shows the setting took effect. */
function reportAliasUsed(id: string, row: GeminiLiveModelProfile): void {
    const key = `${id}=${row.MatchPrefix}`;
    if (!reportedAliases.has(key)) {
        reportedAliases.add(key);
        console.log(`[GeminiLiveProfiles] Model ${id} uses the ${row.MatchPrefix} profile (${GEMINI_LIVE_MODEL_ALIASES_ENV}).`);
    }
}

/** The row's overlay on the endpoint, or no avatar. */
function avatarFactsFor(row: GeminiLiveModelProfile, endpoint: GeminiLiveEndpoint): GeminiLiveAvatarFacts {
    const overlay = GEMINI_LIVE_ENDPOINT_OVERLAYS.find((o) => o.Endpoint === endpoint && o.ModelPrefix === row.MatchPrefix);
    if (!overlay) {
        return { SupportsAvatarOutput: false };
    }
    return { SupportsAvatarOutput: overlay.SupportsAvatarOutput, AvatarOutputEncoding: overlay.AvatarOutputEncoding, AvatarAudioMuxed: overlay.AvatarAudioMuxed };
}

/**
 * Picks the thinking level to send, or `undefined` for "send no thinkingConfig at all".
 *
 * Returns a `Warning` instead of throwing whenever a requested level cannot be honoured: a
 * misconfigured effort level must not cost the user their voice session, and a silent downgrade is
 * exactly the kind of thing that is discovered months later. Both outcomes are reported.
 *
 * @param requested The effort level from `ModelConfiguration.Realtime.Reasoning.Effort`, if any.
 * @param profile The resolved model profile.
 */
export function ResolveGeminiThinkingLevel(
    requested: string | null | undefined,
    profile: GeminiLiveModelProfile
): { Level?: GeminiThinkingLevel; Warning?: string } {
    const want = String(requested ?? '').trim().toLowerCase();

    if (!profile.SupportsThinkingLevel) {
        if (want.length === 0) {
            return {};
        }
        if (profile.MatchPrefix.length === 0) {
            return {
                Warning:
                    `Ignored reasoning effort "${want}": this model has no row in the Gemini Live profile table, so MJ sends ` +
                    `no thinkingLevel. Add its row to GEMINI_LIVE_MODEL_PROFILES, or map it to a known model with ${GEMINI_LIVE_MODEL_ALIASES_ENV}.`,
            };
        }
        return {
            Warning:
                `Ignored reasoning effort "${want}": ${profile.MatchPrefix} does not accept ` +
                `thinkingLevel and documents that thinkingConfig must be omitted entirely. It still reasons (interleaved).`,
        };
    }
    if (want.length === 0) {
        return {};
    }
    // 'none' and 'xhigh' exist in the neutral Effort vocabulary but have no Gemini equivalent.
    if (!profile.AllowedThinkingLevels.includes(want as GeminiThinkingLevel)) {
        return {
            Warning:
                `Ignored reasoning effort "${want}": ${profile.MatchPrefix || 'this model'} accepts only ` +
                `${profile.AllowedThinkingLevels.join(', ')}. Falling back to the configured default (${profile.DefaultThinkingLevel ?? 'model default'}).`,
        };
    }
    return { Level: want as GeminiThinkingLevel };
}

/** The coverage a session sends when it asks for none, or for one its endpoint doesn't accept: audio activity only. */
const FALLBACK_TURN_COVERAGE: RealtimeTurnCoverage = 'audioActivityOnly';

/** The turn coverage a session sends, and the configured one it doesn't send, if any. */
export interface GeminiTurnCoverageResolution {
    /** The coverage to send. */
    Coverage: RealtimeTurnCoverage;
    /** The configured coverage that is not sent: one the endpoint doesn't accept, or a value that is not a coverage. */
    Refused?: string;
}

/**
 * Picks the turn coverage to send on the profile's endpoint.
 *
 * Nothing configured gives audio only: video frames are billed and use context, so the costly coverage is asked for,
 * never inherited. A configured coverage the endpoint accepts is sent. Any other value (`audioActivityAndAllVideo` on
 * Gemini Enterprise, or one that is not a coverage) gives audio only as well and comes back as `Refused`, so the caller
 * can name both in its log line. Never throws: a coverage Google would refuse must not cost the user the session.
 *
 * @param requested The configured coverage (`ModelConfiguration.Realtime.TurnDetection.Coverage`), if any.
 * @param profile A profile resolved for the session's endpoint; its {@link GeminiLiveEndpointProfile.AcceptedTurnCoverages} decide.
 */
export function ResolveGeminiTurnCoverage(requested: string | null | undefined, profile: GeminiLiveEndpointProfile): GeminiTurnCoverageResolution {
    const want = String(requested ?? '').trim();
    if (want.length === 0) {
        return { Coverage: FALLBACK_TURN_COVERAGE };
    }
    const accepted = profile.AcceptedTurnCoverages.find((coverage) => coverage === want);
    return accepted ? { Coverage: accepted } : { Coverage: FALLBACK_TURN_COVERAGE, Refused: want };
}
