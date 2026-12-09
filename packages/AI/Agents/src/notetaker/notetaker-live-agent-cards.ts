import {
    CARDS_CHANNEL_KEY,
    CanonicalCardEntityLinkKey,
    NormalizeCardsChannelState,
    type RealtimeCard,
} from '@memberjunction/ai-core-plus';
import { type IMetadataProvider, RunView, type UserInfo } from '@memberjunction/core';
import type { MJAIAgentSessionEntity, MJNotetakerSessionEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, IsPlainObject, IsValidUUID, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { LoadOwnedNotetakerSession } from './notetaker-validation';
import { type NotetakerDomainContext, NotetakerPolicyError } from './notetaker-types';

/** Entity name for live realtime agent sessions. */
export const AI_AGENT_SESSION_ENTITY = 'MJ: AI Agent Sessions';

/** Entity name for persisted per-channel state rows of a live agent session. */
export const AI_AGENT_SESSION_CHANNEL_ENTITY = 'MJ: AI Agent Session Channels';

/** JSON key inside `NotetakerSession.ConfigurationJSON` storing the attached live agent session ID until Phase 4 adds a dedicated column. */
export const NOTETAKER_LIVE_AGENT_SESSION_CONFIG_KEY = 'liveAgentSessionId';

/** Maximum characters emitted into the note-enhancement prompt for live call card context. */
export const DEFAULT_MAX_CARD_CONTEXT_CHARS = 6_000; // Bounds live card context well inside note-enhancement LLM prompt budgets

/** Maximum number of prioritized cards included in post-call note citations. */
export const DEFAULT_MAX_CARD_CITATIONS = 25; // Keeps post-call card citations concise and scannable

/** A verified MJ entity link preserved from a Live Call Agent card for post-call note back-references. */
export interface NotetakerVerifiedCardEntityLink {
    EntityName: string;
    RecordID: string;
    DisplayText?: string;
}

/** Structured post-call citation derived from a prioritized Live Call Agent card. */
export interface NotetakerCardCitation {
    CardID: string;
    Title: string;
    Kind: RealtimeCard['Kind'];
    Subtitle?: string;
    Reason?: string;
    Pinned: boolean;
    Opened: boolean;
    Feedback?: 'up';
    SourceAgentName?: string;
    VerifiedEntityLinks: NotetakerVerifiedCardEntityLink[];
}

/** Result of {@link LoadNotetakerSessionCardContext}. */
export interface NotetakerSessionCardContextResult {
    LiveAgentSessionID: string;
    PromptContextSection: string;
    CardCitations: NotetakerCardCitation[];
    ExcludedCardCount: number;
}

/** Options controlling {@link LoadNotetakerSessionCardContext}. */
export interface LoadNotetakerCardContextOptions {
    MaxChars?: number;
    MaxCards?: number;
}

/** Input to {@link AttachNotetakerLiveAgentSession}. */
export interface AttachNotetakerLiveAgentSessionInput {
    SessionID: string;
    LiveAgentSessionID: string;
}

/** Result of {@link AttachNotetakerLiveAgentSession}. */
export interface AttachNotetakerLiveAgentSessionResult {
    SessionID: string;
    LiveAgentSessionID: string;
    Attached: boolean;
}

interface SessionChannelRow {
    Channel?: string | null;
    Config?: string | null;
}

interface RankedCardEntry {
    Card: RealtimeCard;
    Opened: boolean;
    PriorityScore: number;
}

/**
 * Verifies that `contextUser` owns the specified `MJ: AI Agent Sessions` record by loading it
 * strictly as `contextUser` and confirming `UserID === contextUser.ID`.
 */
export async function VerifyOwnedAIAgentSession(
    liveAgentSessionId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJAIAgentSessionEntity> {
    if (!contextUser?.ID?.trim()) {
        throw new NotetakerPolicyError('UNAUTHORIZED', 'Authenticated user context is required.');
    }
    const trimmedId = liveAgentSessionId?.trim() ?? '';
    if (!IsValidUUID(trimmedId)) {
        throw new NotetakerPolicyError('INVALID_STATE', `Invalid LiveAgentSessionID '${liveAgentSessionId}'.`);
    }
    const agentSession = await provider.GetEntityObject<MJAIAgentSessionEntity>(
        AI_AGENT_SESSION_ENTITY,
        contextUser,
    );
    const loaded = await agentSession.Load(trimmedId);
    if (!loaded || !UUIDsEqual(agentSession.UserID, contextUser.ID)) {
        throw new NotetakerPolicyError(
            'UNAUTHORIZED',
            `Live Call Agent session '${trimmedId}' was not found or is not owned by the caller.`,
        );
    }
    return agentSession;
}

/**
 * Reads an attached `LiveAgentSessionID` from a `NotetakerSession`, preferring the dedicated
 * `LiveAgentSessionID` FK column (Phase 4) and falling back to `ConfigurationJSON.liveAgentSessionId`
 * for sessions created prior to Phase 4.
 */
export function ReadAttachedLiveAgentSessionId(
    session: Partial<Pick<MJNotetakerSessionEntity, 'LiveAgentSessionID' | 'ConfigurationJSON'>> | null | undefined,
): string | null {
    const columnValue = session?.LiveAgentSessionID;
    if (typeof columnValue === 'string' && IsValidUUID(columnValue.trim())) {
        return columnValue.trim();
    }
    const raw = session?.ConfigurationJSON;
    if (!raw || typeof raw !== 'string') {
        return null;
    }
    const parsed = SafeJSONParse<Record<string, unknown>>(raw, false);
    if (!IsPlainObject(parsed)) {
        return null;
    }
    const candidate = parsed[NOTETAKER_LIVE_AGENT_SESSION_CONFIG_KEY];
    if (typeof candidate === 'string' && IsValidUUID(candidate.trim())) {
        return candidate.trim();
    }
    return null;
}

/**
 * Verifies caller owns both the `MJ: Notetaker Sessions` record (in `'Recording'` or `'Paused'`
 * status) and the `MJ: AI Agent Sessions` record, then persists `session.LiveAgentSessionID`
 * (under server-managed System authority) and mirrors the link on `ConfigurationJSON` so post-call
 * note enhancement automatically pulls Live Call Agent cards.
 */
export async function AttachNotetakerLiveAgentSession(
    input: AttachNotetakerLiveAgentSessionInput,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    systemUser: UserInfo,
): Promise<AttachNotetakerLiveAgentSessionResult> {
    const session = await LoadOwnedNotetakerSession(provider, input.SessionID, contextUser, systemUser);
    if (session.Status !== 'Recording' && session.Status !== 'Paused') {
        throw new NotetakerPolicyError(
            'INVALID_STATE',
            `Cannot attach a Live Call Agent session to NotetakerSession '${session.ID}' in status '${session.Status}' (allowed: Recording or Paused).`,
        );
    }
    const agentSession = await VerifyOwnedAIAgentSession(input.LiveAgentSessionID, contextUser, provider);

    session.LiveAgentSessionID = agentSession.ID;
    const existingConfig = SafeJSONParse<Record<string, unknown>>(session.ConfigurationJSON ?? '', false);
    const nextConfig: Record<string, unknown> = IsPlainObject(existingConfig) ? { ...existingConfig } : {};
    nextConfig[NOTETAKER_LIVE_AGENT_SESSION_CONFIG_KEY] = agentSession.ID;
    session.ConfigurationJSON = JSON.stringify(nextConfig);

    if (!(await session.Save())) {
        throw new Error(
            `Failed to attach LiveAgentSession '${agentSession.ID}' to NotetakerSession '${session.ID}': ${
                session.LatestResult?.CompleteMessage || session.LatestResult?.Message || 'Save returned false'
            }`,
        );
    }
    return {
        SessionID: session.ID,
        LiveAgentSessionID: agentSession.ID,
        Attached: true,
    };
}

/**
 * Loads persisted `Cards` channel state from `MJ: AI Agent Session Channels` for an owned
 * `liveAgentSessionId`, prioritizes Pinned / Upvoted / Opened cards, strictly excludes Dismissed
 * and Downvoted cards, strips every unverified `EntityLink` (`Verified !== true`), and builds
 * a bounded prompt context section + structured `CardCitations`.
 */
export async function LoadNotetakerSessionCardContext(
    liveAgentSessionId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options: LoadNotetakerCardContextOptions = {},
): Promise<NotetakerSessionCardContextResult> {
    const agentSession = await VerifyOwnedAIAgentSession(liveAgentSessionId, contextUser, provider);

    const rv = RunView.FromMetadataProvider(provider);
    const channelRes = await rv.RunView<SessionChannelRow>(
        {
            EntityName: AI_AGENT_SESSION_CHANNEL_ENTITY,
            ExtraFilter: `AgentSessionID = '${EscapeSQLString(agentSession.ID)}'`,
            Fields: ['Channel', 'Config'],
            ResultType: 'simple',
        },
        contextUser,
    );

    if (!channelRes.Success) {
        throw new Error(`Failed to load Live Call Agent channel state: ${channelRes.ErrorMessage ?? 'Unknown error'}`);
    }

    const cardsRows = (channelRes.Results ?? []).filter(
        (row) => (row.Channel ?? '').trim().toLowerCase() === CARDS_CHANNEL_KEY.toLowerCase(),
    );

    const maxCards = options.MaxCards && options.MaxCards > 0 ? Math.floor(options.MaxCards) : DEFAULT_MAX_CARD_CITATIONS;
    const maxChars = options.MaxChars && options.MaxChars > 0 ? Math.floor(options.MaxChars) : DEFAULT_MAX_CARD_CONTEXT_CHARS;

    const { Ranked, ExcludedCount } = extractRankedCards(cardsRows);
    const selected = Ranked.slice(0, maxCards);
    const citations = selected.map((entry) => buildCardCitation(entry.Card, entry.Opened));
    const promptSection = formatCardContextPromptSection(selected, citations, maxChars);

    return {
        LiveAgentSessionID: agentSession.ID,
        PromptContextSection: promptSection,
        CardCitations: citations,
        ExcludedCardCount: ExcludedCount,
    };
}

/**
 * Resolves optional Live Call Agent card context for {@link BaseNotetaker.GenerateEnhancedNotes},
 * checking explicit `inputLiveAgentSessionId` first, then `session.LiveAgentSessionID`, and finally
 * falling back to `session.ConfigurationJSON.liveAgentSessionId`. Merges non-empty card context
 * into `DomainContext.AdditionalPromptContext`.
 */
export async function ResolveNotetakerCardEnhancementContext(
    session: Partial<Pick<MJNotetakerSessionEntity, 'LiveAgentSessionID' | 'ConfigurationJSON'>>,
    inputLiveAgentSessionId: string | null | undefined,
    domainContext: NotetakerDomainContext,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{
    DomainContext: NotetakerDomainContext;
    LiveCallCardContext: string | null;
    CardCitations: NotetakerCardCitation[] | undefined;
}> {
    const resolvedId = inputLiveAgentSessionId?.trim() || ReadAttachedLiveAgentSessionId(session);
    if (!resolvedId) {
        return { DomainContext: domainContext, LiveCallCardContext: null, CardCitations: undefined };
    }
    const cardContext = await LoadNotetakerSessionCardContext(resolvedId, contextUser, provider);
    if (!cardContext.PromptContextSection) {
        return {
            DomainContext: domainContext,
            LiveCallCardContext: null,
            CardCitations: cardContext.CardCitations,
        };
    }
    const mergedAdditional = domainContext.AdditionalPromptContext?.trim()
        ? `${domainContext.AdditionalPromptContext.trim()}\n\n${cardContext.PromptContextSection}`
        : cardContext.PromptContextSection;
    return {
        DomainContext: { ...domainContext, AdditionalPromptContext: mergedAdditional },
        LiveCallCardContext: cardContext.PromptContextSection,
        CardCitations: cardContext.CardCitations,
    };
}

function extractRankedCards(rows: ReadonlyArray<SessionChannelRow>): {
    Ranked: RankedCardEntry[];
    ExcludedCount: number;
} {
    const dedupedById = new Map<string, RankedCardEntry>();
    let excludedCount = 0;

    for (const row of rows) {
        if (!row.Config || typeof row.Config !== 'string') {
            continue;
        }
        const rawParsed = SafeJSONParse<unknown>(row.Config, false);
        const normalized = NormalizeCardsChannelState(rawParsed);
        if (!normalized) {
            continue;
        }
        const openedSet = collectOpenedCardIds(rawParsed);

        for (const card of normalized.Cards) {
            if (card.Dismissed || card.Feedback === 'down') {
                excludedCount += 1;
                continue;
            }
            const opened = openedSet.has(card.ID);
            const score = computeCardPriorityScore(card, opened);
            const existing = dedupedById.get(card.ID);
            if (!existing || score > existing.PriorityScore || card.TimestampMs > existing.Card.TimestampMs) {
                dedupedById.set(card.ID, { Card: card, Opened: opened, PriorityScore: score });
            }
        }
    }

    const ranked = [...dedupedById.values()].sort((a, b) => {
        if (b.PriorityScore !== a.PriorityScore) {
            return b.PriorityScore - a.PriorityScore;
        }
        return b.Card.TimestampMs - a.Card.TimestampMs;
    });
    return { Ranked: ranked, ExcludedCount: excludedCount };
}

function collectOpenedCardIds(rawState: unknown): Set<string> {
    const opened = new Set<string>();
    if (!IsPlainObject(rawState)) {
        return opened;
    }
    const rawCards = rawState['Cards'] ?? rawState['cards'];
    if (!Array.isArray(rawCards)) {
        return opened;
    }
    for (const item of rawCards) {
        if (!IsPlainObject(item)) {
            continue;
        }
        const id = typeof item['ID'] === 'string' ? item['ID'] : typeof item['id'] === 'string' ? item['id'] : null;
        const isOpened =
            item['Opened'] === true ||
            item['opened'] === true ||
            (typeof item['OpenedCount'] === 'number' && item['OpenedCount'] > 0) ||
            (typeof item['openedCount'] === 'number' && item['openedCount'] > 0);
        if (id && isOpened) {
            opened.add(id);
        }
    }
    return opened;
}

function computeCardPriorityScore(card: RealtimeCard, opened: boolean): number {
    let score = 0;
    if (card.Pinned) {
        score += 4;
    }
    if (card.Feedback === 'up') {
        score += 2;
    }
    if (opened) {
        score += 1;
    }
    return score;
}

function extractVerifiedEntityLinks(card: RealtimeCard): NotetakerVerifiedCardEntityLink[] {
    const links: NotetakerVerifiedCardEntityLink[] = [];
    const seen = new Set<string>();

    if (card.EntityLink && card.EntityLink.Verified === true) {
        const entityName = card.EntityLink.EntityName.trim();
        const recordID = card.EntityLink.RecordID.trim();
        if (entityName && recordID) {
            const key = CanonicalCardEntityLinkKey(entityName, recordID);
            seen.add(key);
            links.push({
                EntityName: entityName,
                RecordID: recordID,
                ...(card.EntityLink.DisplayText ? { DisplayText: card.EntityLink.DisplayText } : {}),
            });
        }
    }

    if (Array.isArray(card.ProposedActions)) {
        for (const action of card.ProposedActions) {
            if (action.Kind !== 'open-entity' || action.Verified !== true) {
                continue;
            }
            const entityName = action.EntityName?.trim();
            const recordID = action.RecordID?.trim();
            if (!entityName || !recordID) {
                continue;
            }
            const key = CanonicalCardEntityLinkKey(entityName, recordID);
            if (seen.has(key)) {
                continue;
            }
            seen.add(key);
            links.push({
                EntityName: entityName,
                RecordID: recordID,
                ...(action.Label ? { DisplayText: action.Label } : {}),
            });
        }
    }

    return links;
}

function buildCardCitation(card: RealtimeCard, opened: boolean): NotetakerCardCitation {
    return {
        CardID: card.ID,
        Title: card.Title,
        Kind: card.Kind,
        ...(card.Subtitle ? { Subtitle: card.Subtitle } : {}),
        ...(card.Reason ? { Reason: card.Reason } : {}),
        Pinned: card.Pinned,
        Opened: opened,
        ...(card.Feedback === 'up' ? { Feedback: 'up' } : {}),
        ...(card.SourceAgentName ? { SourceAgentName: card.SourceAgentName } : {}),
        VerifiedEntityLinks: extractVerifiedEntityLinks(card),
    };
}

function formatCardContextPromptSection(
    ranked: ReadonlyArray<RankedCardEntry>,
    citations: ReadonlyArray<NotetakerCardCitation>,
    maxChars: number,
): string {
    if (citations.length === 0) {
        return '';
    }
    const header =
        '### Live Call Agent Cards Surfaced During Call (Prioritized; Verified Links Only)\n' +
        'Reference high-signal pinned/upvoted/opened cards where relevant and preserve verified record references:\n';
    const blocks: string[] = [];
    let length = header.length;

    for (let i = 0; i < citations.length; i++) {
        const citation = citations[i];
        const card = ranked[i].Card;
        const block = formatSingleCardPromptBlock(card, citation);
        if (length + block.length > maxChars) {
            break;
        }
        blocks.push(block);
        length += block.length;
    }

    return blocks.length > 0 ? `${header}${blocks.join('\n')}` : '';
}

function formatSingleCardPromptBlock(card: RealtimeCard, citation: NotetakerCardCitation): string {
    const signals: string[] = [];
    if (citation.Pinned) signals.push('PINNED');
    if (citation.Feedback === 'up') signals.push('UPVOTED');
    if (citation.Opened) signals.push('OPENED');
    const signalPrefix = signals.length > 0 ? `[${signals.join(', ')}] ` : '';
    const agentSuffix = citation.SourceAgentName ? ` (by ${citation.SourceAgentName})` : '';

    const lines: string[] = [`- ${signalPrefix}**${citation.Title}** (${citation.Kind})${agentSuffix}`];
    if (card.Subtitle) {
        lines.push(`  - Subtitle: ${card.Subtitle}`);
    }
    if (card.Body) {
        lines.push(`  - Summary: ${card.Body}`);
    }
    if (card.Fields && card.Fields.length > 0) {
        const fieldSummary = card.Fields.map((f) => `${f.Label}: ${f.Value}`).join('; ');
        lines.push(`  - Fields: ${fieldSummary}`);
    }
    if (card.Bullets && card.Bullets.length > 0) {
        lines.push(`  - Key points: ${card.Bullets.join(' | ')}`);
    }
    if (citation.Reason) {
        lines.push(`  - Reason surfaced: ${citation.Reason}`);
    }
    if (citation.VerifiedEntityLinks.length > 0) {
        const linkList = citation.VerifiedEntityLinks.map((l) =>
            l.DisplayText ? `${l.DisplayText} [${l.EntityName}:${l.RecordID}]` : `[${l.EntityName}:${l.RecordID}]`,
        ).join(', ');
        lines.push(`  - Verified MJ records: ${linkList}`);
    }
    return lines.join('\n');
}
