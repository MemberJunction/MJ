/**
 * @fileoverview Two-level `Cards` realtime channel contracts, pure state reducers,
 * and router-free semantic navigation/action event types.
 *
 * Everything here is pure TypeScript, JSON-serializable, and framework-free so the
 * exact same card model and state transitions run identically in the browser runtime
 * (`@memberjunction/realtime-runtime`), Angular widgets (`@memberjunction/ng-conversations`,
 * `@memberjunction/ng-realtime-widget`), and server validation (`@memberjunction/ai-agents`,
 * `@memberjunction/server`).
 *
 * @module @memberjunction/ai-core-plus
 */

import type { JSONObject, JSONValue } from '@memberjunction/ai';
import { IsPlainObject } from '@memberjunction/global';

/** Stable channel key matching the `MJ: AI Agent Channels` registry row and Descriptor v2 key. */
export const CARDS_CHANNEL_KEY = 'Cards';

/** Client ClassFactory registration key for {@link RealtimeCardsChannel}. */
export const CARDS_CHANNEL_CLIENT_PLUGIN_CLASS = 'CardsChannel';

/** Server ClassFactory registration key for {@link CardsChannelServer}. */
export const CARDS_CHANNEL_SERVER_PLUGIN_CLASS = 'CardsChannelServer';

/** Native provider tool prefix when the Cards channel is mounted `open-on-start`. */
export const CARDS_TOOL_NAME_PREFIX = 'Cards_';

/**
 * Default maximum number of active (non-dismissed) cards retained in a single session.
 * Keeps side rails scannable and persisted channel state well within `SaveSessionChannelState`
 * payload budgets; callers can override per engine via {@link CardsChannelStateOptions.MaxCards}.
 */
export const DEFAULT_MAX_ACTIVE_CARDS = 50;

/** Current serialized schema version of {@link CardsChannelState}. */
export const CARDS_STATE_SCHEMA_VERSION = 1;

/** Visual/semantic classification of a realtime card. */
export type RealtimeCardKind = 'info' | 'suggestion' | 'coaching' | 'warning';

/** Rendering level: `'structured'` (Level 1 typed fields) or `'html'` (Level 2 strictly sanitized HTML). */
export type RealtimeCardFormat = 'structured' | 'html';

/** User quality feedback recorded on a card. */
export type RealtimeCardFeedback = 'up' | 'down';

/** Optional speaker attribution describing whose utterance triggered a card. */
export type RealtimeCardSpeakerContext = 'user' | 'remote' | 'call';

/** Supported kinds of human-triggered proposed actions attached to a card. */
export type RealtimeCardProposedActionKind =
    | 'open-entity'
    | 'open-app'
    | 'open-url'
    | 'ask-agent'
    | 'execute-action';

/** Visual emphasis for a proposed action button. */
export type RealtimeCardProposedActionStyle = 'primary' | 'secondary' | 'danger';

/** Valid {@link RealtimeCardKind} values for runtime validation. */
export const REALTIME_CARD_KINDS: readonly RealtimeCardKind[] = ['info', 'suggestion', 'coaching', 'warning'];

/** Valid {@link RealtimeCardFormat} values for runtime validation. */
export const REALTIME_CARD_FORMATS: readonly RealtimeCardFormat[] = ['structured', 'html'];

/** Valid {@link RealtimeCardProposedActionKind} values for runtime validation. */
export const REALTIME_CARD_PROPOSED_ACTION_KINDS: readonly RealtimeCardProposedActionKind[] = [
    'open-entity',
    'open-app',
    'open-url',
    'ask-agent',
    'execute-action',
];

/** Key-value field rendered inside a Level 1 structured card. */
export interface RealtimeCardField {
    /** Short human label (e.g. `'Renewal Date'`). */
    Label: string;
    /** Display value (e.g. `'2026-12-31'`). */
    Value: string;
    /** When `true`, renders a quick copy-to-clipboard button beside the value. */
    Copyable?: boolean;
}

/** Reference to a MemberJunction entity record surfaced on a card. */
export interface RealtimeCardEntityLink {
    /** Full MemberJunction entity name (e.g. `'MJ: Users'`). */
    EntityName: string;
    /** Compact record key / ID (supports single-column or composite URL segment). */
    RecordID: string;
    /** Optional human-friendly label for the record link pill. */
    DisplayText?: string;
    /**
     * Populated after server-side `EntityByName` + `CanRead` + live RLS + session-provenance verification.
     * Links without `Verified === true` must never render as active one-click navigation.
     */
    Verified?: boolean;
}

/** Reference to a MemberJunction application/nav item surfaced on a card. */
export interface RealtimeCardAppLink {
    /** Application name or ID. */
    AppNameOrID: string;
    /** Optional target navigation item inside the application. */
    NavItemName?: string;
    /** Button/link display label. */
    Label: string;
    /** Optional route/query parameters. */
    Params?: JSONObject;
}

/** A human-only action button attached to a card (invoked exclusively by user clicks, never by the agent). */
export interface RealtimeCardProposedAction {
    /** Stable action identifier unique within the card (matched by `[data-mj-action-id]` in Level 2 HTML). */
    ID: string;
    /** Button text shown to the user. */
    Label: string;
    /** Optional Font Awesome icon class (e.g. `'fa-solid fa-arrow-up-right-from-square'`). */
    Icon?: string;
    /** Visual style mapped to `mjButton` variants. */
    Style?: RealtimeCardProposedActionStyle;
    /** Semantic behavior when the human clicks this action. */
    Kind: RealtimeCardProposedActionKind;
    /** Target entity name when `Kind === 'open-entity'`. */
    EntityName?: string;
    /** Target record ID when `Kind === 'open-entity'`. */
    RecordID?: string;
    /** Verification flag for `Kind === 'open-entity'` links (populated server-side). */
    Verified?: boolean;
    /** Target application when `Kind === 'open-app'`. */
    AppNameOrID?: string;
    /** Target nav item when `Kind === 'open-app'`. */
    NavItemName?: string;
    /** Target external `https:`/`http:` URL when `Kind === 'open-url'`. */
    Url?: string;
    /** Action name or prompt text when `Kind === 'execute-action'` or `'ask-agent'`. */
    ActionName?: string;
    /** Optional structured parameters for the action. */
    Params?: JSONObject;
    /** When `true`, the host should require explicit human confirmation before execution. */
    RequiresConfirmation?: boolean;
}

/** One live assistance card inside the `Cards` realtime channel. */
export interface RealtimeCard {
    /** Stable card identifier unique within the session. */
    ID: string;
    /** Optional idempotency key; repeated `ShowCard` calls with the same key update in place. */
    DedupeKey?: string;
    /** Visual/semantic card kind. */
    Kind: RealtimeCardKind;
    /** Rendering format: `'structured'` (Level 1 default) or `'html'` (Level 2 sanitized HTML). */
    Format: RealtimeCardFormat;
    /** Primary headline of the card. */
    Title: string;
    /** Optional secondary headline. */
    Subtitle?: string;
    /** Plain/formatted body copy for Level 1 cards. */
    Body?: string;
    /** Key-value fields for Level 1 cards. */
    Fields?: RealtimeCardField[];
    /** Scannable bullet points for Level 1 cards. */
    Bullets?: string[];
    /** Optional verified MJ entity record reference. */
    EntityLink?: RealtimeCardEntityLink;
    /** Optional MJ application reference. */
    AppLink?: RealtimeCardAppLink;
    /** Optional human-invokable action buttons. */
    ProposedActions?: RealtimeCardProposedAction[];
    /** Raw or sanitized HTML markup for Level 2 (`Format === 'html'`) cards. */
    Html?: string;
    /** Brief attribution explaining why this card surfaced. */
    Reason?: string;
    /** Whose speech/context prompted the card. */
    SpeakerContext?: RealtimeCardSpeakerContext;
    /** Epoch timestamp (ms) when the card was created or most recently updated. */
    TimestampMs: number;
    /** Whether the user pinned the card to keep it visible across clears and evictions. */
    Pinned: boolean;
    /** Whether the card has been dismissed. */
    Dismissed: boolean;
    /** Optional user quality rating. */
    Feedback?: RealtimeCardFeedback;
    /** Optional user-supplied reason/comment accompanying feedback. */
    FeedbackReason?: string;
    /** Name of the specialist/lead agent that produced this card. */
    SourceAgentName?: string;
}

/** Serializable state of record for the `Cards` realtime channel. */
export interface CardsChannelState {
    /** Envelope version for forward-compatible persistence. */
    SchemaVersion: number;
    /** Cards tracked by the session (active + bounded dismissed history). */
    Cards: RealtimeCard[];
    /** Total number of cards dismissed in this session. */
    DismissedCount: number;
}

/** Input payload accepted by {@link UpsertRealtimeCard} / `ShowCard`. */
export interface ShowRealtimeCardInput {
    ID?: string;
    DedupeKey?: string;
    Kind?: RealtimeCardKind;
    Format?: RealtimeCardFormat;
    Title: string;
    Subtitle?: string;
    Body?: string;
    Fields?: RealtimeCardField[];
    Bullets?: string[];
    EntityLink?: RealtimeCardEntityLink;
    AppLink?: RealtimeCardAppLink;
    ProposedActions?: RealtimeCardProposedAction[];
    Html?: string;
    Reason?: string;
    SpeakerContext?: RealtimeCardSpeakerContext;
    SourceAgentName?: string;
}

/** Patch payload accepted by {@link UpdateRealtimeCard} / `UpdateCard`. */
export interface UpdateRealtimeCardInput {
    Kind?: RealtimeCardKind;
    Format?: RealtimeCardFormat;
    Title?: string;
    Subtitle?: string;
    Body?: string;
    Fields?: RealtimeCardField[];
    Bullets?: string[];
    EntityLink?: RealtimeCardEntityLink | null;
    AppLink?: RealtimeCardAppLink | null;
    ProposedActions?: RealtimeCardProposedAction[];
    Html?: string;
    Reason?: string;
    SpeakerContext?: RealtimeCardSpeakerContext;
    SourceAgentName?: string;
}

/** Optional deterministic overrides for {@link UpsertRealtimeCard} and sibling reducers. */
export interface CardsChannelStateOptions {
    /** Maximum active (non-dismissed) cards retained before oldest unpinned cards evict. Default {@link DEFAULT_MAX_ACTIVE_CARDS}. */
    MaxCards?: number;
    /** Clock function returning epoch ms (defaults to `Date.now`). */
    Now?: () => number;
    /** ID generator for newly created cards. */
    GenerateID?: () => string;
}

/** Result of {@link UpsertRealtimeCard}. */
export interface UpsertRealtimeCardResult {
    State: CardsChannelState;
    Card: RealtimeCard;
    Created: boolean;
}

/** Result of updating, dismissing, pinning, or rating a single card. */
export interface UpdateRealtimeCardResult {
    State: CardsChannelState;
    Card: RealtimeCard | null;
}

/** Result of {@link ClearUnpinnedRealtimeCards}. */
export interface ClearRealtimeCardsResult {
    State: CardsChannelState;
    ClearedCount: number;
}

/** Entity-record link reference extracted from a card or state for server-side verification. */
export interface RealtimeCardLinkReference {
    EntityName: string;
    RecordID: string;
}

/** Verification outcome for one `(EntityName, RecordID)` link reference. */
export interface RealtimeCardLinkVerificationResult {
    EntityName: string;
    RecordID: string;
    Verified: boolean;
    Reason?: string;
}

// ── Router-free semantic host events (shared by overlay, cards channel, and widget) ──

/** Semantic request to open an MJ entity record (no Router dependency). */
export interface RealtimeOpenEntityRecordEvent {
    EntityName: string;
    RecordID: string;
    CardID?: string;
    SourceChannel: string;
}

/** Semantic request to navigate to an MJ application / nav item (no Router dependency). */
export interface RealtimeOpenAppEvent {
    AppNameOrID: string;
    NavItemName?: string;
    RouteParams?: Record<string, string>;
    CardID?: string;
    SourceChannel?: string;
}

/** Semantic request to open a safe external `http:`/`https:` URL (no Router dependency). */
export interface RealtimeOpenUrlEvent {
    Url: string;
    Label?: string;
    CardID?: string;
    SourceChannel?: string;
}

/** Semantic request emitted when a human clicks a card's proposed action. */
export interface RealtimeRunProposedActionEvent {
    CardID: string;
    ActionID: string;
    ActionType: RealtimeCardProposedActionKind;
    ActionName?: string;
    Params?: JSONObject;
    RequiresConfirmation: boolean;
    SourceChannel?: string;
}

// ── Helpers & pure state reducers ────────────────────────────────────────────

/** Generates a fallback unique card ID when none is supplied. */
function defaultGenerateCardID(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `card-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Resolves a positive integer max-cards bound from options. */
function resolveMaxCards(maxCards?: number): number {
    if (typeof maxCards === 'number' && Number.isFinite(maxCards) && maxCards >= 1) {
        return Math.floor(maxCards);
    }
    return DEFAULT_MAX_ACTIVE_CARDS;
}

/** Canonicalizes a string key for case-insensitive matching. */
function canonicalKey(value: string | null | undefined): string {
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/** Canonicalizes an `(EntityName, RecordID)` pair for O(1) verification lookups. */
export function CanonicalCardEntityLinkKey(entityName: string, recordID: string): string {
    return `${canonicalKey(entityName)}::${canonicalKey(recordID)}`;
}

/**
 * Validates that a URL uses strictly `https:` or `http:` (blocking `javascript:`, `data:`,
 * `vbscript:`, `file:`, and malformed strings).
 */
export function IsSafeRealtimeCardUrl(url: string | null | undefined): boolean {
    if (typeof url !== 'string') {
        return false;
    }
    const trimmed = url.trim();
    if (trimmed.length === 0) {
        return false;
    }
    try {
        const parsed = new URL(trimmed);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
        return false;
    }
}

/** Returns a fresh, empty {@link CardsChannelState}. */
export function CreateEmptyCardsChannelState(): CardsChannelState {
    return {
        SchemaVersion: CARDS_STATE_SCHEMA_VERSION,
        Cards: [],
        DismissedCount: 0,
    };
}

/**
 * Returns active (non-dismissed) cards ordered with pinned cards first (newest pinned first),
 * followed by unpinned cards (newest first).
 */
export function GetActiveRealtimeCards(state: CardsChannelState): RealtimeCard[] {
    return state.Cards
        .filter((card) => !card.Dismissed)
        .sort((a, b) => {
            if (a.Pinned !== b.Pinned) {
                return a.Pinned ? -1 : 1;
            }
            return b.TimestampMs - a.TimestampMs;
        });
}

/** Enforces bounded active cards (evicting oldest unpinned active cards) and bounded dismissed history. */
function enforceCardBounds(cards: RealtimeCard[], maxCards: number): RealtimeCard[] {
    const active = cards.filter((c) => !c.Dismissed);
    const dismissed = cards.filter((c) => c.Dismissed);

    let keptActive = active;
    if (active.length > maxCards) {
        const pinned = active.filter((c) => c.Pinned);
        const unpinned = active.filter((c) => !c.Pinned).sort((a, b) => b.TimestampMs - a.TimestampMs);
        const remainingSlots = Math.max(0, maxCards - pinned.length);
        keptActive = [...pinned, ...unpinned.slice(0, remainingSlots)];
    }

    const keptDismissed = dismissed.length > maxCards
        ? [...dismissed].sort((a, b) => b.TimestampMs - a.TimestampMs).slice(0, maxCards)
        : dismissed;

    return [...keptActive, ...keptDismissed];
}

/**
 * Creates a new card or updates an existing active card matching `input.DedupeKey` in place.
 * Updating via `DedupeKey` preserves `ID`, `Pinned`, `Feedback`, and `FeedbackReason` so a user's
 * pin or rating is never overwritten by a refreshed card payload.
 */
export function UpsertRealtimeCard(
    state: CardsChannelState,
    input: ShowRealtimeCardInput,
    options: CardsChannelStateOptions = {},
): UpsertRealtimeCardResult {
    const now = options.Now ? options.Now() : Date.now();
    const maxCards = resolveMaxCards(options.MaxCards);
    const dedupeNorm = canonicalKey(input.DedupeKey);

    if (dedupeNorm.length > 0) {
        const existingIndex = state.Cards.findIndex(
            (c) => !c.Dismissed && canonicalKey(c.DedupeKey) === dedupeNorm,
        );
        if (existingIndex >= 0) {
            const existing = state.Cards[existingIndex];
            const updated: RealtimeCard = {
                ...existing,
                Kind: input.Kind ?? existing.Kind,
                Format: input.Format ?? existing.Format,
                Title: input.Title.trim(),
                Subtitle: input.Subtitle !== undefined ? input.Subtitle : existing.Subtitle,
                Body: input.Body !== undefined ? input.Body : existing.Body,
                Fields: input.Fields !== undefined ? [...input.Fields] : existing.Fields,
                Bullets: input.Bullets !== undefined ? [...input.Bullets] : existing.Bullets,
                EntityLink: input.EntityLink !== undefined ? { ...input.EntityLink } : existing.EntityLink,
                AppLink: input.AppLink !== undefined ? { ...input.AppLink } : existing.AppLink,
                ProposedActions: input.ProposedActions !== undefined
                    ? input.ProposedActions.map((a) => ({ ...a }))
                    : existing.ProposedActions,
                Html: input.Html !== undefined ? input.Html : existing.Html,
                Reason: input.Reason !== undefined ? input.Reason : existing.Reason,
                SpeakerContext: input.SpeakerContext !== undefined ? input.SpeakerContext : existing.SpeakerContext,
                SourceAgentName: input.SourceAgentName !== undefined ? input.SourceAgentName : existing.SourceAgentName,
                TimestampMs: now,
            };
            const nextCards = [...state.Cards];
            nextCards[existingIndex] = updated;
            return {
                State: {
                    ...state,
                    Cards: enforceCardBounds(nextCards, maxCards),
                },
                Card: updated,
                Created: false,
            };
        }
    }

    const card: RealtimeCard = {
        ID: input.ID?.trim() || (options.GenerateID ? options.GenerateID() : defaultGenerateCardID()),
        ...(input.DedupeKey?.trim() ? { DedupeKey: input.DedupeKey.trim() } : {}),
        Kind: input.Kind ?? 'info',
        Format: input.Format ?? 'structured',
        Title: input.Title.trim(),
        ...(input.Subtitle !== undefined ? { Subtitle: input.Subtitle } : {}),
        ...(input.Body !== undefined ? { Body: input.Body } : {}),
        ...(input.Fields !== undefined ? { Fields: input.Fields.map((f) => ({ ...f })) } : {}),
        ...(input.Bullets !== undefined ? { Bullets: [...input.Bullets] } : {}),
        ...(input.EntityLink !== undefined ? { EntityLink: { ...input.EntityLink } } : {}),
        ...(input.AppLink !== undefined ? { AppLink: { ...input.AppLink } } : {}),
        ...(input.ProposedActions !== undefined
            ? { ProposedActions: input.ProposedActions.map((a) => ({ ...a })) }
            : {}),
        ...(input.Html !== undefined ? { Html: input.Html } : {}),
        ...(input.Reason !== undefined ? { Reason: input.Reason } : {}),
        ...(input.SpeakerContext !== undefined ? { SpeakerContext: input.SpeakerContext } : {}),
        ...(input.SourceAgentName !== undefined ? { SourceAgentName: input.SourceAgentName } : {}),
        TimestampMs: now,
        Pinned: false,
        Dismissed: false,
    };

    return {
        State: {
            ...state,
            Cards: enforceCardBounds([...state.Cards, card], maxCards),
        },
        Card: card,
        Created: true,
    };
}

/** Patches an existing active card by `ID`, preserving its `Pinned` status and feedback. */
export function UpdateRealtimeCard(
    state: CardsChannelState,
    cardID: string,
    patch: UpdateRealtimeCardInput,
    options: CardsChannelStateOptions = {},
): UpdateRealtimeCardResult {
    const targetKey = canonicalKey(cardID);
    const index = state.Cards.findIndex((c) => !c.Dismissed && canonicalKey(c.ID) === targetKey);
    if (index < 0) {
        return { State: state, Card: null };
    }
    const existing = state.Cards[index];
    const now = options.Now ? options.Now() : Date.now();
    const updated: RealtimeCard = {
        ...existing,
        ...(patch.Kind !== undefined ? { Kind: patch.Kind } : {}),
        ...(patch.Format !== undefined ? { Format: patch.Format } : {}),
        ...(patch.Title !== undefined ? { Title: patch.Title.trim() } : {}),
        ...(patch.Subtitle !== undefined ? { Subtitle: patch.Subtitle } : {}),
        ...(patch.Body !== undefined ? { Body: patch.Body } : {}),
        ...(patch.Fields !== undefined ? { Fields: patch.Fields.map((f) => ({ ...f })) } : {}),
        ...(patch.Bullets !== undefined ? { Bullets: [...patch.Bullets] } : {}),
        ...(patch.EntityLink === null
            ? { EntityLink: undefined }
            : patch.EntityLink !== undefined
              ? { EntityLink: { ...patch.EntityLink } }
              : {}),
        ...(patch.AppLink === null
            ? { AppLink: undefined }
            : patch.AppLink !== undefined
              ? { AppLink: { ...patch.AppLink } }
              : {}),
        ...(patch.ProposedActions !== undefined
            ? { ProposedActions: patch.ProposedActions.map((a) => ({ ...a })) }
            : {}),
        ...(patch.Html !== undefined ? { Html: patch.Html } : {}),
        ...(patch.Reason !== undefined ? { Reason: patch.Reason } : {}),
        ...(patch.SpeakerContext !== undefined ? { SpeakerContext: patch.SpeakerContext } : {}),
        ...(patch.SourceAgentName !== undefined ? { SourceAgentName: patch.SourceAgentName } : {}),
        TimestampMs: existing.Pinned ? existing.TimestampMs : now,
    };
    const nextCards = [...state.Cards];
    nextCards[index] = updated;
    return {
        State: { ...state, Cards: nextCards },
        Card: updated,
    };
}

/** Dismisses an active card by `ID` and increments `DismissedCount`. */
export function DismissRealtimeCard(
    state: CardsChannelState,
    cardID: string,
    options: CardsChannelStateOptions = {},
): UpdateRealtimeCardResult {
    const targetKey = canonicalKey(cardID);
    const index = state.Cards.findIndex((c) => !c.Dismissed && canonicalKey(c.ID) === targetKey);
    if (index < 0) {
        return { State: state, Card: null };
    }
    const dismissedCard: RealtimeCard = {
        ...state.Cards[index],
        Dismissed: true,
        Pinned: false,
    };
    const nextCards = [...state.Cards];
    nextCards[index] = dismissedCard;
    return {
        State: {
            ...state,
            Cards: enforceCardBounds(nextCards, resolveMaxCards(options.MaxCards)),
            DismissedCount: state.DismissedCount + 1,
        },
        Card: dismissedCard,
    };
}

/** Dismisses all unpinned active cards while keeping user-pinned cards intact. */
export function ClearUnpinnedRealtimeCards(
    state: CardsChannelState,
    options: CardsChannelStateOptions = {},
): ClearRealtimeCardsResult {
    let clearedCount = 0;
    const nextCards = state.Cards.map((card) => {
        if (!card.Dismissed && !card.Pinned) {
            clearedCount++;
            return { ...card, Dismissed: true };
        }
        return card;
    });
    if (clearedCount === 0) {
        return { State: state, ClearedCount: 0 };
    }
    return {
        State: {
            ...state,
            Cards: enforceCardBounds(nextCards, resolveMaxCards(options.MaxCards)),
            DismissedCount: state.DismissedCount + clearedCount,
        },
        ClearedCount: clearedCount,
    };
}

/** Sets or clears the user-pinned state of an active card. */
export function SetRealtimeCardPinned(
    state: CardsChannelState,
    cardID: string,
    pinned: boolean,
): UpdateRealtimeCardResult {
    const targetKey = canonicalKey(cardID);
    const index = state.Cards.findIndex((c) => !c.Dismissed && canonicalKey(c.ID) === targetKey);
    if (index < 0) {
        return { State: state, Card: null };
    }
    const updated: RealtimeCard = { ...state.Cards[index], Pinned: pinned };
    const nextCards = [...state.Cards];
    nextCards[index] = updated;
    return { State: { ...state, Cards: nextCards }, Card: updated };
}

/** Records user thumbs-up or thumbs-down feedback (with optional reason/comment) on an active card. */
export function SetRealtimeCardFeedback(
    state: CardsChannelState,
    cardID: string,
    feedback: RealtimeCardFeedback,
    reason?: string,
): UpdateRealtimeCardResult {
    const targetKey = canonicalKey(cardID);
    const index = state.Cards.findIndex((c) => !c.Dismissed && canonicalKey(c.ID) === targetKey);
    if (index < 0) {
        return { State: state, Card: null };
    }
    const trimmedReason = reason?.trim();
    const updated: RealtimeCard = {
        ...state.Cards[index],
        Feedback: feedback,
        ...(trimmedReason ? { FeedbackReason: trimmedReason } : {}),
    };
    const nextCards = [...state.Cards];
    nextCards[index] = updated;
    return { State: { ...state, Cards: nextCards }, Card: updated };
}

/** Collects every `(EntityName, RecordID)` reference from a single card's `EntityLink` and `ProposedActions`. */
export function ExtractCardEntityLinks(card: RealtimeCard): RealtimeCardLinkReference[] {
    const refs: RealtimeCardLinkReference[] = [];
    const seen = new Set<string>();
    const add = (entityName?: string, recordID?: string): void => {
        const e = entityName?.trim() ?? '';
        const r = recordID?.trim() ?? '';
        if (e.length === 0 || r.length === 0) {
            return;
        }
        const key = CanonicalCardEntityLinkKey(e, r);
        if (!seen.has(key)) {
            seen.add(key);
            refs.push({ EntityName: e, RecordID: r });
        }
    };

    if (card.EntityLink) {
        add(card.EntityLink.EntityName, card.EntityLink.RecordID);
    }
    for (const action of card.ProposedActions ?? []) {
        if (action.Kind === 'open-entity') {
            add(action.EntityName, action.RecordID);
        }
    }
    return refs;
}

/**
 * Applies server-side link verification decisions onto a {@link CardsChannelState}.
 * When `stripUnverified` is `true` (used by `CardsChannelServer` before persistence), unverified
 * `EntityLink` values and unverified `'open-entity'` proposed actions are removed completely.
 * When `stripUnverified` is `false` (used by client UI), `Verified` is stamped `true` or `false`
 * so the UI can display verified vs unverified badges clearly.
 */
export function ApplyCardLinkVerifications(
    state: CardsChannelState,
    verifications: ReadonlyMap<string, boolean>,
    stripUnverified: boolean,
): CardsChannelState {
    const nextCards = state.Cards.map((card) => applyVerificationToCard(card, verifications, stripUnverified));
    return { ...state, Cards: nextCards };
}

/** Applies verification map to a single card. */
function applyVerificationToCard(
    card: RealtimeCard,
    verifications: ReadonlyMap<string, boolean>,
    stripUnverified: boolean,
): RealtimeCard {
    let nextEntityLink = card.EntityLink;
    if (card.EntityLink) {
        const key = CanonicalCardEntityLinkKey(card.EntityLink.EntityName, card.EntityLink.RecordID);
        const verified = verifications.get(key) === true;
        if (stripUnverified && !verified) {
            nextEntityLink = undefined;
        } else {
            nextEntityLink = { ...card.EntityLink, Verified: verified };
        }
    }

    let nextActions = card.ProposedActions;
    if (card.ProposedActions) {
        const updatedActions: RealtimeCardProposedAction[] = [];
        for (const action of card.ProposedActions) {
            if (action.Kind !== 'open-entity') {
                updatedActions.push(action);
                continue;
            }
            const key = CanonicalCardEntityLinkKey(action.EntityName ?? '', action.RecordID ?? '');
            const verified = Boolean(action.EntityName && action.RecordID && verifications.get(key) === true);
            if (stripUnverified && !verified) {
                continue;
            }
            updatedActions.push({ ...action, Verified: verified });
        }
        nextActions = updatedActions;
    }

    return {
        ...card,
        ...(nextEntityLink !== undefined ? { EntityLink: nextEntityLink } : { EntityLink: undefined }),
        ...(nextActions !== undefined ? { ProposedActions: nextActions } : {}),
    };
}

/** Produces the compact JSON noun snapshot exposed to the model via `GetState()`. */
export function BuildCardsDescriptorSummary(state: CardsChannelState): JSONObject {
    const activeCards = GetActiveRealtimeCards(state).map<JSONObject>((card) => ({
        id: card.ID,
        ...(card.DedupeKey ? { dedupeKey: card.DedupeKey } : {}),
        kind: card.Kind,
        format: card.Format,
        title: card.Title,
        ...(card.Subtitle ? { subtitle: card.Subtitle } : {}),
        pinned: card.Pinned,
        ...(card.Feedback ? { feedback: card.Feedback } : {}),
        ...(card.Reason ? { reason: card.Reason } : {}),
        ...(card.EntityLink
            ? {
                  entityLink: {
                      entityName: card.EntityLink.EntityName,
                      recordId: card.EntityLink.RecordID,
                      verified: card.EntityLink.Verified === true,
                  },
              }
            : {}),
        timestampMs: card.TimestampMs,
    }));

    return {
        cards: activeCards as unknown as JSONValue,
        dismissedCount: state.DismissedCount,
    };
}

// ── Tolerant state deserialization / normalization ───────────────────────────

function readOptionalString(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
    for (const key of keys) {
        const val = obj[key];
        if (typeof val === 'string' && val.trim().length > 0) {
            return val.trim();
        }
    }
    return undefined;
}

function normalizeCardFields(raw: unknown): RealtimeCardField[] | undefined {
    if (!Array.isArray(raw)) {
        return undefined;
    }
    const fields: RealtimeCardField[] = [];
    for (const item of raw) {
        if (!IsPlainObject(item)) {
            continue;
        }
        const label = readOptionalString(item, 'Label', 'label');
        const value = readOptionalString(item, 'Value', 'value');
        if (label && value) {
            fields.push({
                Label: label,
                Value: value,
                ...(item['Copyable'] === true || item['copyable'] === true ? { Copyable: true } : {}),
            });
        }
    }
    return fields.length > 0 ? fields : undefined;
}

function normalizeEntityLink(raw: unknown): RealtimeCardEntityLink | undefined {
    if (!IsPlainObject(raw)) {
        return undefined;
    }
    const entityName = readOptionalString(raw, 'EntityName', 'entityName');
    const recordID = readOptionalString(raw, 'RecordID', 'recordID', 'recordId');
    if (!entityName || !recordID) {
        return undefined;
    }
    const displayText = readOptionalString(raw, 'DisplayText', 'displayText');
    const verified = raw['Verified'] === true || raw['verified'] === true;
    return {
        EntityName: entityName,
        RecordID: recordID,
        ...(displayText ? { DisplayText: displayText } : {}),
        Verified: verified,
    };
}

function normalizeAppLink(raw: unknown): RealtimeCardAppLink | undefined {
    if (!IsPlainObject(raw)) {
        return undefined;
    }
    const appNameOrID = readOptionalString(raw, 'AppNameOrID', 'appNameOrID', 'appNameOrId');
    const label = readOptionalString(raw, 'Label', 'label');
    if (!appNameOrID || !label) {
        return undefined;
    }
    const navItemName = readOptionalString(raw, 'NavItemName', 'navItemName');
    const rawParams = raw['Params'] ?? raw['params'];
    return {
        AppNameOrID: appNameOrID,
        Label: label,
        ...(navItemName ? { NavItemName: navItemName } : {}),
        ...(IsPlainObject(rawParams) ? { Params: rawParams as JSONObject } : {}),
    };
}

function normalizeProposedActions(raw: unknown): RealtimeCardProposedAction[] | undefined {
    if (!Array.isArray(raw)) {
        return undefined;
    }
    const actions: RealtimeCardProposedAction[] = [];
    for (const item of raw) {
        if (!IsPlainObject(item)) {
            continue;
        }
        const id = readOptionalString(item, 'ID', 'id');
        const label = readOptionalString(item, 'Label', 'label');
        const kind = readOptionalString(item, 'Kind', 'kind');
        if (!id || !label || !kind || !(REALTIME_CARD_PROPOSED_ACTION_KINDS as readonly string[]).includes(kind)) {
            continue;
        }
        const rawStyle = readOptionalString(item, 'Style', 'style');
        const style: RealtimeCardProposedActionStyle | undefined =
            rawStyle === 'primary' || rawStyle === 'secondary' || rawStyle === 'danger' ? rawStyle : undefined;
        const rawParams = item['Params'] ?? item['params'];
        const action: RealtimeCardProposedAction = {
            ID: id,
            Label: label,
            Kind: kind as RealtimeCardProposedActionKind,
            ...(style ? { Style: style } : {}),
            ...(readOptionalString(item, 'Icon', 'icon') ? { Icon: readOptionalString(item, 'Icon', 'icon') } : {}),
            ...(readOptionalString(item, 'EntityName', 'entityName')
                ? { EntityName: readOptionalString(item, 'EntityName', 'entityName') }
                : {}),
            ...(readOptionalString(item, 'RecordID', 'recordID', 'recordId')
                ? { RecordID: readOptionalString(item, 'RecordID', 'recordID', 'recordId') }
                : {}),
            ...(item['Verified'] === true || item['verified'] === true ? { Verified: true } : {}),
            ...(readOptionalString(item, 'AppNameOrID', 'appNameOrID', 'appNameOrId')
                ? { AppNameOrID: readOptionalString(item, 'AppNameOrID', 'appNameOrID', 'appNameOrId') }
                : {}),
            ...(readOptionalString(item, 'NavItemName', 'navItemName')
                ? { NavItemName: readOptionalString(item, 'NavItemName', 'navItemName') }
                : {}),
            ...(readOptionalString(item, 'Url', 'url') ? { Url: readOptionalString(item, 'Url', 'url') } : {}),
            ...(readOptionalString(item, 'ActionName', 'actionName')
                ? { ActionName: readOptionalString(item, 'ActionName', 'actionName') }
                : {}),
            ...(IsPlainObject(rawParams) ? { Params: rawParams as JSONObject } : {}),
            ...(item['RequiresConfirmation'] === true || item['requiresConfirmation'] === true
                ? { RequiresConfirmation: true }
                : {}),
        };
        actions.push(action);
    }
    return actions.length > 0 ? actions : undefined;
}

function normalizeSingleCard(raw: unknown): RealtimeCard | null {
    if (!IsPlainObject(raw)) {
        return null;
    }
    const id = readOptionalString(raw, 'ID', 'id');
    const title = readOptionalString(raw, 'Title', 'title');
    if (!id || !title) {
        return null;
    }
    const rawKind = readOptionalString(raw, 'Kind', 'kind');
    const kind: RealtimeCardKind =
        rawKind && (REALTIME_CARD_KINDS as readonly string[]).includes(rawKind)
            ? (rawKind as RealtimeCardKind)
            : 'info';
    const rawFormat = readOptionalString(raw, 'Format', 'format');
    const format: RealtimeCardFormat =
        rawFormat && (REALTIME_CARD_FORMATS as readonly string[]).includes(rawFormat)
            ? (rawFormat as RealtimeCardFormat)
            : 'structured';
    const rawSpeaker = readOptionalString(raw, 'SpeakerContext', 'speakerContext');
    const speakerContext: RealtimeCardSpeakerContext | undefined =
        rawSpeaker === 'user' || rawSpeaker === 'remote' || rawSpeaker === 'call' ? rawSpeaker : undefined;
    const rawFeedback = readOptionalString(raw, 'Feedback', 'feedback');
    const feedback: RealtimeCardFeedback | undefined =
        rawFeedback === 'up' || rawFeedback === 'down' ? rawFeedback : undefined;
    const rawTimestamp = raw['TimestampMs'] ?? raw['timestampMs'];
    const timestampMs = typeof rawTimestamp === 'number' && Number.isFinite(rawTimestamp) ? rawTimestamp : Date.now();
    const rawBullets = raw['Bullets'] ?? raw['bullets'];
    const bullets = Array.isArray(rawBullets)
        ? rawBullets.filter((b): b is string => typeof b === 'string' && b.trim().length > 0).map((b) => b.trim())
        : undefined;

    const entityLink = normalizeEntityLink(raw['EntityLink'] ?? raw['entityLink']);
    const appLink = normalizeAppLink(raw['AppLink'] ?? raw['appLink']);
    const fields = normalizeCardFields(raw['Fields'] ?? raw['fields']);
    const proposedActions = normalizeProposedActions(raw['ProposedActions'] ?? raw['proposedActions']);

    return {
        ID: id,
        ...(readOptionalString(raw, 'DedupeKey', 'dedupeKey')
            ? { DedupeKey: readOptionalString(raw, 'DedupeKey', 'dedupeKey') }
            : {}),
        Kind: kind,
        Format: format,
        Title: title,
        ...(readOptionalString(raw, 'Subtitle', 'subtitle')
            ? { Subtitle: readOptionalString(raw, 'Subtitle', 'subtitle') }
            : {}),
        ...(readOptionalString(raw, 'Body', 'body') ? { Body: readOptionalString(raw, 'Body', 'body') } : {}),
        ...(fields ? { Fields: fields } : {}),
        ...(bullets && bullets.length > 0 ? { Bullets: bullets } : {}),
        ...(entityLink ? { EntityLink: entityLink } : {}),
        ...(appLink ? { AppLink: appLink } : {}),
        ...(proposedActions ? { ProposedActions: proposedActions } : {}),
        ...(readOptionalString(raw, 'Html', 'html') ? { Html: readOptionalString(raw, 'Html', 'html') } : {}),
        ...(readOptionalString(raw, 'Reason', 'reason') ? { Reason: readOptionalString(raw, 'Reason', 'reason') } : {}),
        ...(speakerContext ? { SpeakerContext: speakerContext } : {}),
        TimestampMs: timestampMs,
        Pinned: raw['Pinned'] === true || raw['pinned'] === true,
        Dismissed: raw['Dismissed'] === true || raw['dismissed'] === true,
        ...(feedback ? { Feedback: feedback } : {}),
        ...(readOptionalString(raw, 'FeedbackReason', 'feedbackReason')
            ? { FeedbackReason: readOptionalString(raw, 'FeedbackReason', 'feedbackReason') }
            : {}),
        ...(readOptionalString(raw, 'SourceAgentName', 'sourceAgentName')
            ? { SourceAgentName: readOptionalString(raw, 'SourceAgentName', 'sourceAgentName') }
            : {}),
    };
}

/**
 * Tolerantly parses and normalizes an untyped {@link CardsChannelState} payload (accepts PascalCase
 * or camelCase), returning `null` when the payload is not a valid object.
 */
export function NormalizeCardsChannelState(
    raw: unknown,
    maxCards: number = DEFAULT_MAX_ACTIVE_CARDS,
): CardsChannelState | null {
    if (!IsPlainObject(raw)) {
        return null;
    }
    const rawCards = raw['Cards'] ?? raw['cards'];
    if (!Array.isArray(rawCards)) {
        return null;
    }
    const cards: RealtimeCard[] = [];
    for (const entry of rawCards) {
        const normalized = normalizeSingleCard(entry);
        if (normalized) {
            cards.push(normalized);
        }
    }
    const rawDismissed = raw['DismissedCount'] ?? raw['dismissedCount'];
    const dismissedCount =
        typeof rawDismissed === 'number' && Number.isFinite(rawDismissed) && rawDismissed >= 0
            ? Math.floor(rawDismissed)
            : cards.filter((c) => c.Dismissed).length;
    return {
        SchemaVersion: CARDS_STATE_SCHEMA_VERSION,
        Cards: enforceCardBounds(cards, resolveMaxCards(maxCards)),
        DismissedCount: dismissedCount,
    };
}
