import type { Type } from '@angular/core';
import { BehaviorSubject, Observable, Subject, Subscription } from 'rxjs';
import type { JSONObject, JSONValue, RealtimeToolDefinition } from '@memberjunction/ai';
import {
    CARDS_CHANNEL_CLIENT_PLUGIN_CLASS,
    CARDS_CHANNEL_KEY,
    CARDS_TOOL_NAME_PREFIX,
    CanonicalCardEntityLinkKey,
    DEFAULT_MAX_ACTIVE_CARDS,
    ExtractCardEntityLinks,
    IsSafeRealtimeCardUrl,
    REALTIME_CHANNEL_CONTRACT_VERSION,
    type RealtimeCard,
    type RealtimeCardAppLink,
    type RealtimeCardEntityLink,
    type RealtimeCardField,
    type RealtimeCardFormat,
    type RealtimeCardKind,
    type RealtimeCardLinkVerificationResult,
    type RealtimeCardProposedAction,
    type RealtimeCardProposedActionKind,
    type RealtimeCardProposedActionStyle,
    type RealtimeCardSpeakerContext,
    type RealtimeChannelActor,
    type RealtimeChannelDescriptor,
    type RealtimeChannelVerb,
    type RealtimeOpenAppEvent,
    type RealtimeOpenEntityRecordEvent,
    type RealtimeOpenUrlEvent,
    type RealtimeRunProposedActionEvent,
    type ShowRealtimeCardInput,
    type UpdateRealtimeCardInput,
} from '@memberjunction/ai-core-plus';
import { IsPlainObject, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { SanitizeRealtimeCardHtml } from '@memberjunction/ng-shared-generic';
import {
    BaseRealtimeChannelClient,
    CardsChannelStateEngine,
    type ChannelOnboardingDetails,
    type RealtimeChannelVerbResult,
} from '@memberjunction/realtime-runtime';
import {
    RealtimeCardsSurfaceComponent,
    type RealtimeCardsWorkingState,
} from './realtime-cards-surface.component';

/** GraphQL query used to verify card entity links server-side against RLS + session provenance. */
export const VALIDATE_REALTIME_CARD_LINKS_QUERY = `
query ValidateRealtimeCardLinks($agentSessionId: String!, $links: [RealtimeCardLinkInput!]!) {
  ValidateRealtimeCardLinks(agentSessionId: $agentSessionId, links: $links) {
    EntityName
    RecordID
    Verified
    Reason
  }
}
`;

interface ValidateRealtimeCardLinksQueryResult {
    ValidateRealtimeCardLinks?: RealtimeCardLinkVerificationResult[];
}

/** Verbs restricted strictly to human users — the agent can never invoke them directly or via proxy. */
const USER_ONLY_VERBS = new Set<string>(['pincard', 'opencard', 'thumbsup', 'thumbsdown', 'executeproposedaction']);

/** Debounce interval (ms) for coalescing rapid card bursts before calling `Context.RequestSave`. */
const DEFAULT_SAVE_DEBOUNCE_MS = 400; // coalesces burst card/verification mutations into one persistence request

function readString(bag: JSONObject, ...keys: string[]): string | undefined {
    for (const key of keys) {
        const value = bag[key];
        if (typeof value === 'string' && value.trim().length > 0) {
            return value.trim();
        }
    }
    return undefined;
}

function readBoolean(bag: JSONObject, ...keys: string[]): boolean | undefined {
    for (const key of keys) {
        const value = bag[key];
        if (typeof value === 'boolean') {
            return value;
        }
    }
    return undefined;
}

function parseFields(raw: unknown): RealtimeCardField[] | undefined {
    if (!Array.isArray(raw)) {
        return undefined;
    }
    const fields: RealtimeCardField[] = [];
    for (const item of raw) {
        if (!IsPlainObject(item)) {
            continue;
        }
        const label = readString(item as JSONObject, 'label', 'Label');
        const value = readString(item as JSONObject, 'value', 'Value');
        if (label && value) {
            fields.push({
                Label: label,
                Value: value,
                ...(item['copyable'] === true || item['Copyable'] === true ? { Copyable: true } : {}),
            });
        }
    }
    return fields.length > 0 ? fields : undefined;
}

function parseEntityLink(raw: unknown): RealtimeCardEntityLink | undefined {
    if (!IsPlainObject(raw)) {
        return undefined;
    }
    const obj = raw as JSONObject;
    const entityName = readString(obj, 'entityName', 'EntityName');
    const recordID = readString(obj, 'recordId', 'recordID', 'RecordID');
    if (!entityName || !recordID) {
        return undefined;
    }
    const displayText = readString(obj, 'displayText', 'DisplayText');
    // Never trust agent-supplied Verified: true — always starts false until server verification confirms.
    return {
        EntityName: entityName,
        RecordID: recordID,
        ...(displayText ? { DisplayText: displayText } : {}),
        Verified: false,
    };
}

function parseAppLink(raw: unknown): RealtimeCardAppLink | undefined {
    if (!IsPlainObject(raw)) {
        return undefined;
    }
    const obj = raw as JSONObject;
    const appNameOrID = readString(obj, 'appNameOrId', 'appNameOrID', 'AppNameOrID');
    const label = readString(obj, 'label', 'Label');
    if (!appNameOrID || !label) {
        return undefined;
    }
    const navItemName = readString(obj, 'navItemName', 'NavItemName');
    const params = obj['params'] ?? obj['Params'];
    return {
        AppNameOrID: appNameOrID,
        Label: label,
        ...(navItemName ? { NavItemName: navItemName } : {}),
        ...(IsPlainObject(params) ? { Params: params as JSONObject } : {}),
    };
}

function parseProposedActions(raw: unknown): RealtimeCardProposedAction[] | undefined {
    if (!Array.isArray(raw)) {
        return undefined;
    }
    const actions: RealtimeCardProposedAction[] = [];
    for (const item of raw) {
        if (!IsPlainObject(item)) {
            continue;
        }
        const obj = item as JSONObject;
        const id = readString(obj, 'id', 'ID');
        const label = readString(obj, 'label', 'Label');
        const kind = readString(obj, 'kind', 'Kind') as RealtimeCardProposedActionKind | undefined;
        if (!id || !label || !kind) {
            continue;
        }
        if (
            kind !== 'open-entity' &&
            kind !== 'open-app' &&
            kind !== 'open-url' &&
            kind !== 'ask-agent' &&
            kind !== 'execute-action'
        ) {
            continue;
        }
        const rawStyle = readString(obj, 'style', 'Style');
        const style: RealtimeCardProposedActionStyle | undefined =
            rawStyle === 'primary' || rawStyle === 'secondary' || rawStyle === 'danger' ? rawStyle : undefined;
        const rawParams = obj['params'] ?? obj['Params'];
        const action: RealtimeCardProposedAction = {
            ID: id,
            Label: label,
            Kind: kind,
            ...(style ? { Style: style } : {}),
            ...(readString(obj, 'icon', 'Icon') ? { Icon: readString(obj, 'icon', 'Icon') } : {}),
            ...(readString(obj, 'entityName', 'EntityName') ? { EntityName: readString(obj, 'entityName', 'EntityName') } : {}),
            ...(readString(obj, 'recordId', 'recordID', 'RecordID')
                ? { RecordID: readString(obj, 'recordId', 'recordID', 'RecordID') }
                : {}),
            // Entity links inside proposed actions also start unverified until server confirms.
            ...(kind === 'open-entity' ? { Verified: false } : {}),
            ...(readString(obj, 'appNameOrId', 'appNameOrID', 'AppNameOrID')
                ? { AppNameOrID: readString(obj, 'appNameOrId', 'appNameOrID', 'AppNameOrID') }
                : {}),
            ...(readString(obj, 'navItemName', 'NavItemName') ? { NavItemName: readString(obj, 'navItemName', 'NavItemName') } : {}),
            ...(readString(obj, 'url', 'Url') ? { Url: readString(obj, 'url', 'Url') } : {}),
            ...(readString(obj, 'actionName', 'ActionName') ? { ActionName: readString(obj, 'actionName', 'ActionName') } : {}),
            ...(IsPlainObject(rawParams) ? { Params: rawParams as JSONObject } : {}),
            ...(obj['requiresConfirmation'] === true || obj['RequiresConfirmation'] === true
                ? { RequiresConfirmation: true }
                : {}),
        };
        actions.push(action);
    }
    return actions.length > 0 ? actions : undefined;
}

function parseBullets(raw: unknown): string[] | undefined {
    if (!Array.isArray(raw)) {
        return undefined;
    }
    const bullets = raw.filter((b): b is string => typeof b === 'string' && b.trim().length > 0).map((b) => b.trim());
    return bullets.length > 0 ? bullets : undefined;
}

function parseKind(raw: string | undefined): RealtimeCardKind | undefined {
    return raw === 'info' || raw === 'suggestion' || raw === 'coaching' || raw === 'warning' ? raw : undefined;
}

function parseFormat(raw: string | undefined): RealtimeCardFormat | undefined {
    return raw === 'structured' || raw === 'html' ? raw : undefined;
}

function parseSpeakerContext(raw: string | undefined): RealtimeCardSpeakerContext | undefined {
    return raw === 'user' || raw === 'remote' || raw === 'call' ? raw : undefined;
}

function toStringRecord(params: JSONObject | undefined): Record<string, string> | undefined {
    if (!params) {
        return undefined;
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(params)) {
        if (v !== null && v !== undefined) {
            out[k] = typeof v === 'string' ? v : String(v);
        }
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Reusable Two-Level `Cards` realtime channel client plugin (Descriptor v2).
 *
 * - Default scoping: `DisplayPolicy: 'on-demand'`, `DefaultAvailability: 'all-sessions'`, `MaxExposure: 'state'`.
 * - Hosts like Notetaker Studio opt in with `HostDisplayPolicy: 'open-on-start'` and `Channels.Only: ['Cards']`.
 * - Enforces `InvokableBy: 'user'` on user-only verbs (`PinCard`, `OpenCard`, `ThumbsUp`, `ThumbsDown`,
 *   `ExecuteProposedAction`) so the realtime model can never self-pin, self-upvote, or self-click actions.
 * - Verifies incoming `EntityLink`s via server `ValidateRealtimeCardLinks` before enabling one-click navigation.
 * - Emits router-free semantic navigation/action observables forwarded up through `<mj-realtime-session-overlay>`
 *   and `<mj-realtime-widget>`.
 */
@RegisterClass(BaseRealtimeChannelClient, CARDS_CHANNEL_CLIENT_PLUGIN_CLASS)
export class RealtimeCardsChannel extends BaseRealtimeChannelClient<RealtimeCardsSurfaceComponent> {
    public readonly Engine: CardsChannelStateEngine;

    private surface: RealtimeCardsSurfaceComponent | null = null;
    private surfaceSubs = new Subscription();
    private saveTimer: ReturnType<typeof setTimeout> | null = null;
    private disposed = false;

    private readonly openEntityRecordSubject = new Subject<RealtimeOpenEntityRecordEvent>();
    private readonly openAppSubject = new Subject<RealtimeOpenAppEvent>();
    private readonly openUrlSubject = new Subject<RealtimeOpenUrlEvent>();
    private readonly runProposedActionSubject = new Subject<RealtimeRunProposedActionEvent>();
    private readonly workingStateSubject = new BehaviorSubject<RealtimeCardsWorkingState | null>(null);

    /** Live working/delegation state forwarded into the mounted `RealtimeCardsSurfaceComponent`. */
    public readonly WorkingState$: Observable<RealtimeCardsWorkingState | null> = this.workingStateSubject.asObservable();

    /** Updates the in-progress working indicator rendered at the top of the Cards rail. */
    public SetWorkingState(state: RealtimeCardsWorkingState | null): void {
        this.workingStateSubject.next(state);
    }

    /** Router-free stream emitted when the user clicks a server-verified entity link. */
    public readonly OpenEntityRecord$: Observable<RealtimeOpenEntityRecordEvent> = this.openEntityRecordSubject.asObservable();

    /** Router-free stream emitted when the user clicks an app navigation link. */
    public readonly OpenApp$: Observable<RealtimeOpenAppEvent> = this.openAppSubject.asObservable();

    /** Router-free stream emitted when the user clicks a validated `https:`/`http:` URL action. */
    public readonly OpenUrl$: Observable<RealtimeOpenUrlEvent> = this.openUrlSubject.asObservable();

    /** Router-free stream emitted when the user clicks a validated proposed action. */
    public readonly RunProposedAction$: Observable<RealtimeRunProposedActionEvent> = this.runProposedActionSubject.asObservable();

    constructor(maxCards: number = DEFAULT_MAX_ACTIVE_CARDS) {
        super();
        this.Engine = new CardsChannelStateEngine({ MaxCards: maxCards });
    }

    public get ChannelName(): string {
        return CARDS_CHANNEL_KEY;
    }

    public override get ToolNamePrefix(): string {
        return CARDS_TOOL_NAME_PREFIX;
    }

    public override get TabTitle(): string {
        return 'Live Cards';
    }

    public override get TabIcon(): string {
        return 'fa-solid fa-layer-group';
    }

    public override GetSurfaceComponent(): Type<RealtimeCardsSurfaceComponent> {
        return RealtimeCardsSurfaceComponent;
    }

    public override GetOnboardingDetails(): ChannelOnboardingDetails {
        return {
            Heading: 'Live Cards',
            Description: 'Contextual cards, coaching notes, and verified record links surfaced alongside your call.',
            Tips: [
                'Pin useful cards to keep them at the top across refreshes.',
                'Use thumbs up or down to teach the assistant what helps most.',
            ],
            IconClass: 'fa-solid fa-layer-group',
        };
    }

    public override GetToolDefinitions(): RealtimeToolDefinition[] {
        return this.buildAgentVerbs().map((verb) => ({
            Name: verb.NativeToolName ?? `${CARDS_TOOL_NAME_PREFIX}${verb.Name}`,
            Description: verb.Description,
            ParametersSchema: verb.ParametersSchema,
        }));
    }

    public override GetDescriptor(): RealtimeChannelDescriptor {
        return {
            Key: this.ChannelName,
            Version: REALTIME_CHANNEL_CONTRACT_VERSION,
            DisplayName: this.TabTitle,
            OwningPackage: '@memberjunction/ng-conversations',
            Instructions:
                'Surface concise, high-value live assistance cards (Level 1 structured fields by default, or Level 2 ' +
                'sanitized HTML when rich layout is genuinely needed). Prefer dedupeKey to update existing cards in place ' +
                'instead of spamming duplicates. Only reference entity records verified during this session.',
            Nouns: [
                {
                    Name: 'cards',
                    Description: 'Active live assistance cards (pinned first, then newest first) and dismissedCount.',
                    Schema: {
                        type: 'object',
                        properties: {
                            cards: { type: 'array', items: { type: 'object' } },
                            dismissedCount: { type: 'number' },
                        },
                    },
                },
            ],
            Verbs: [...this.buildAgentVerbs(), ...this.buildUserOnlyVerbs()],
            Events: [
                { Name: 'card_shown', Description: 'A card was created or updated.' },
                { Name: 'card_pinned', Description: 'The user pinned a card.' },
                { Name: 'card_unpinned', Description: 'The user unpinned a card.' },
                { Name: 'card_dismissed', Description: 'A card was dismissed.' },
                { Name: 'card_opened', Description: 'The user opened or clicked a card link.' },
                { Name: 'card_feedback', Description: 'The user gave thumbs-up or thumbs-down feedback on a card.' },
                { Name: 'proposed_action_triggered', Description: 'The user clicked a card proposed action.' },
            ],
            DisplayPolicy: 'on-demand',
            DefaultAvailability: 'all-sessions',
            MaxExposure: 'state',
            MultiInstance: false,
        };
    }

    public override GetState(): JSONObject {
        return this.Engine.GetDescriptorState();
    }

    public override SerializeState(): string {
        return this.Engine.Serialize();
    }

    public override RestoreState(stateJson: string): boolean {
        return this.Engine.Restore(stateJson);
    }

    public override BindSurface(instance: RealtimeCardsSurfaceComponent): void {
        this.UnbindSurface();
        this.surface = instance;
        instance.Engine = this.Engine;
        instance.AgentName = this.Context?.AgentName ?? 'Assistant';
        instance.WorkingState = this.workingStateSubject.value;
        this.surfaceSubs = new Subscription();
        this.surfaceSubs.add(
            this.workingStateSubject.subscribe((working) => {
                instance.WorkingState = working;
            }),
        );
        this.surfaceSubs.add(
            instance.CardPinToggled.subscribe(({ CardID, Pinned }) => {
                void this.ApplyVerb('PinCard', { cardId: CardID, pinned: Pinned }, 'user');
            }),
        );
        this.surfaceSubs.add(
            instance.CardDismissed.subscribe((cardID) => {
                void this.ApplyVerb('DismissCard', { cardId: cardID }, 'user');
            }),
        );
        this.surfaceSubs.add(
            instance.CardFeedback.subscribe(({ CardID, Feedback }) => {
                void this.ApplyVerb(Feedback === 'up' ? 'ThumbsUp' : 'ThumbsDown', { cardId: CardID }, 'user');
            }),
        );
        this.surfaceSubs.add(
            instance.CardOpened.subscribe((cardID) => {
                void this.ApplyVerb('OpenCard', { cardId: cardID }, 'user');
            }),
        );
        this.surfaceSubs.add(
            instance.EntityLinkClicked.subscribe(({ CardID, Link }) => {
                if (Link.Verified === true) {
                    this.openEntityRecordSubject.next({
                        EntityName: Link.EntityName,
                        RecordID: Link.RecordID,
                        CardID,
                        SourceChannel: this.ChannelName,
                    });
                }
            }),
        );
        this.surfaceSubs.add(
            instance.AppLinkClicked.subscribe(({ CardID, Link }) => {
                this.openAppSubject.next({
                    AppNameOrID: Link.AppNameOrID,
                    ...(Link.NavItemName ? { NavItemName: Link.NavItemName } : {}),
                    ...(toStringRecord(Link.Params) ? { RouteParams: toStringRecord(Link.Params) } : {}),
                    CardID,
                    SourceChannel: this.ChannelName,
                });
            }),
        );
        this.surfaceSubs.add(
            instance.ProposedActionClicked.subscribe(({ CardID, Action }) => {
                void this.ApplyVerb('ExecuteProposedAction', { cardId: CardID, actionId: Action.ID }, 'user');
            }),
        );
    }

    public override UnbindSurface(): void {
        this.surfaceSubs.unsubscribe();
        this.surfaceSubs = new Subscription();
        this.surface = null;
    }

    public override async ApplyVerb(
        verbName: string,
        params: JSONObject,
        actor: RealtimeChannelActor,
    ): Promise<RealtimeChannelVerbResult> {
        const key = verbName.trim().toLowerCase();
        if (actor === 'agent' && USER_ONLY_VERBS.has(key)) {
            return {
                Success: false,
                ErrorCode: 'not_invokable_by_agent',
                Error: `"${verbName}" can only be performed by the user, not by the agent.`,
            };
        }

        switch (key) {
            case 'showcard':
                return this.handleShowCard(params);
            case 'updatecard':
                return this.handleUpdateCard(params);
            case 'dismisscard':
                return this.handleDismissCard(params, actor);
            case 'clearcards':
                return this.handleClearCards();
            case 'pincard':
                return this.handlePinCard(params);
            case 'opencard':
                return this.handleOpenCard(params);
            case 'thumbsup':
                return this.handleFeedback(params, 'up');
            case 'thumbsdown':
                return this.handleFeedback(params, 'down');
            case 'executeproposedaction':
                return this.handleExecuteProposedAction(params);
            default:
                return {
                    Success: false,
                    ErrorCode: 'unknown_verb',
                    Error: `Cards channel does not support verb "${verbName}".`,
                };
        }
    }

    public override Dispose(): void {
        this.disposed = true;
        if (this.saveTimer !== null) {
            clearTimeout(this.saveTimer);
            this.saveTimer = null;
            // Flush final save synchronously before context detaches
            this.Context?.RequestSave(this.SerializeState());
        }
        this.UnbindSurface();
        this.openEntityRecordSubject.complete();
        this.openAppSubject.complete();
        this.openUrlSubject.complete();
        this.runProposedActionSubject.complete();
        this.workingStateSubject.complete();
        this.Engine.Dispose();
        super.Dispose();
    }

    // ── Verb handlers ────────────────────────────────────────────────────────

    private handleShowCard(params: JSONObject): RealtimeChannelVerbResult {
        const title = readString(params, 'title', 'Title');
        if (!title) {
            return { Success: false, ErrorCode: 'invalid_params', Error: 'ShowCard requires a non-empty "title".' };
        }
        const rawHtml = readString(params, 'html', 'Html');
        const format = parseFormat(readString(params, 'format', 'Format')) ?? (rawHtml ? 'html' : 'structured');
        const sanitizedHtml = format === 'html' && rawHtml ? SanitizeRealtimeCardHtml(rawHtml) : undefined;

        const input: ShowRealtimeCardInput = {
            ...(readString(params, 'id', 'ID') ? { ID: readString(params, 'id', 'ID') } : {}),
            ...(readString(params, 'dedupeKey', 'DedupeKey') ? { DedupeKey: readString(params, 'dedupeKey', 'DedupeKey') } : {}),
            Kind: parseKind(readString(params, 'kind', 'Kind')) ?? 'info',
            Format: format,
            Title: title,
            ...(readString(params, 'subtitle', 'Subtitle') ? { Subtitle: readString(params, 'subtitle', 'Subtitle') } : {}),
            ...(readString(params, 'body', 'Body') ? { Body: readString(params, 'body', 'Body') } : {}),
            ...(parseFields(params['fields'] ?? params['Fields'])
                ? { Fields: parseFields(params['fields'] ?? params['Fields']) }
                : {}),
            ...(parseBullets(params['bullets'] ?? params['Bullets'])
                ? { Bullets: parseBullets(params['bullets'] ?? params['Bullets']) }
                : {}),
            ...(parseEntityLink(params['entityLink'] ?? params['EntityLink'])
                ? { EntityLink: parseEntityLink(params['entityLink'] ?? params['EntityLink']) }
                : {}),
            ...(parseAppLink(params['appLink'] ?? params['AppLink'])
                ? { AppLink: parseAppLink(params['appLink'] ?? params['AppLink']) }
                : {}),
            ...(parseProposedActions(params['proposedActions'] ?? params['ProposedActions'])
                ? { ProposedActions: parseProposedActions(params['proposedActions'] ?? params['ProposedActions']) }
                : {}),
            ...(sanitizedHtml !== undefined ? { Html: sanitizedHtml } : {}),
            ...(readString(params, 'reason', 'Reason') ? { Reason: readString(params, 'reason', 'Reason') } : {}),
            ...(parseSpeakerContext(readString(params, 'speakerContext', 'SpeakerContext'))
                ? { SpeakerContext: parseSpeakerContext(readString(params, 'speakerContext', 'SpeakerContext')) }
                : {}),
            ...(readString(params, 'sourceAgentName', 'SourceAgentName')
                ? { SourceAgentName: readString(params, 'sourceAgentName', 'SourceAgentName') }
                : {}),
        };

        const { Card, Created } = this.Engine.ShowCard(input);
        this.requestDebouncedSave();
        this.EmitChannelEvent('card_shown', { cardId: Card.ID, title: Card.Title, created: Created });
        void this.verifyCardLinksAsync(Card);
        return {
            Success: true,
            Result: { cardId: Card.ID, created: Created, activeCount: this.Engine.ActiveCards.length },
        };
    }

    private handleUpdateCard(params: JSONObject): RealtimeChannelVerbResult {
        const cardID = readString(params, 'id', 'cardId', 'ID');
        if (!cardID) {
            return { Success: false, ErrorCode: 'invalid_params', Error: 'UpdateCard requires "id" (or "cardId").' };
        }
        const rawHtml = readString(params, 'html', 'Html');
        const patch: UpdateRealtimeCardInput = {
            ...(parseKind(readString(params, 'kind', 'Kind')) ? { Kind: parseKind(readString(params, 'kind', 'Kind')) } : {}),
            ...(parseFormat(readString(params, 'format', 'Format'))
                ? { Format: parseFormat(readString(params, 'format', 'Format')) }
                : {}),
            ...(readString(params, 'title', 'Title') ? { Title: readString(params, 'title', 'Title') } : {}),
            ...(readString(params, 'subtitle', 'Subtitle') ? { Subtitle: readString(params, 'subtitle', 'Subtitle') } : {}),
            ...(readString(params, 'body', 'Body') ? { Body: readString(params, 'body', 'Body') } : {}),
            ...(parseFields(params['fields'] ?? params['Fields'])
                ? { Fields: parseFields(params['fields'] ?? params['Fields']) }
                : {}),
            ...(parseBullets(params['bullets'] ?? params['Bullets'])
                ? { Bullets: parseBullets(params['bullets'] ?? params['Bullets']) }
                : {}),
            ...(params['entityLink'] === null || params['EntityLink'] === null
                ? { EntityLink: null }
                : parseEntityLink(params['entityLink'] ?? params['EntityLink'])
                  ? { EntityLink: parseEntityLink(params['entityLink'] ?? params['EntityLink']) }
                  : {}),
            ...(params['appLink'] === null || params['AppLink'] === null
                ? { AppLink: null }
                : parseAppLink(params['appLink'] ?? params['AppLink'])
                  ? { AppLink: parseAppLink(params['appLink'] ?? params['AppLink']) }
                  : {}),
            ...(parseProposedActions(params['proposedActions'] ?? params['ProposedActions'])
                ? { ProposedActions: parseProposedActions(params['proposedActions'] ?? params['ProposedActions']) }
                : {}),
            ...(rawHtml !== undefined ? { Html: SanitizeRealtimeCardHtml(rawHtml) } : {}),
            ...(readString(params, 'reason', 'Reason') ? { Reason: readString(params, 'reason', 'Reason') } : {}),
            ...(parseSpeakerContext(readString(params, 'speakerContext', 'SpeakerContext'))
                ? { SpeakerContext: parseSpeakerContext(readString(params, 'speakerContext', 'SpeakerContext')) }
                : {}),
            ...(readString(params, 'sourceAgentName', 'SourceAgentName')
                ? { SourceAgentName: readString(params, 'sourceAgentName', 'SourceAgentName') }
                : {}),
        };

        const { Card } = this.Engine.UpdateCard(cardID, patch);
        if (!Card) {
            return { Success: false, ErrorCode: 'card_not_found', Error: `No active card found with id "${cardID}".` };
        }
        this.requestDebouncedSave();
        this.EmitChannelEvent('card_shown', { cardId: Card.ID, title: Card.Title, created: false });
        void this.verifyCardLinksAsync(Card);
        return { Success: true, Result: { cardId: Card.ID, updated: true } };
    }

    private handleDismissCard(params: JSONObject, actor: RealtimeChannelActor): RealtimeChannelVerbResult {
        const cardID = readString(params, 'id', 'cardId', 'ID');
        if (!cardID) {
            return { Success: false, ErrorCode: 'invalid_params', Error: 'DismissCard requires "id" (or "cardId").' };
        }
        const { Card } = this.Engine.DismissCard(cardID);
        if (!Card) {
            return { Success: false, ErrorCode: 'card_not_found', Error: `No active card found with id "${cardID}".` };
        }
        this.requestDebouncedSave();
        this.EmitChannelEvent('card_dismissed', { cardId: Card.ID, title: Card.Title, actor });
        if (actor === 'user') {
            this.sendUserContextNote(`[cards] user dismissed card "${Card.Title}"`);
        }
        return { Success: true, Result: { cardId: Card.ID, dismissed: true } };
    }

    private handleClearCards(): RealtimeChannelVerbResult {
        const { ClearedCount } = this.Engine.ClearCards();
        if (ClearedCount > 0) {
            this.requestDebouncedSave();
        }
        return {
            Success: true,
            Result: { clearedCount: ClearedCount, remainingCount: this.Engine.ActiveCards.length },
        };
    }

    private handlePinCard(params: JSONObject): RealtimeChannelVerbResult {
        const cardID = readString(params, 'cardId', 'id', 'ID');
        const pinned = readBoolean(params, 'pinned', 'Pinned');
        if (!cardID || pinned === undefined) {
            return { Success: false, ErrorCode: 'invalid_params', Error: 'PinCard requires "cardId" and boolean "pinned".' };
        }
        const { Card } = this.Engine.PinCard(cardID, pinned);
        if (!Card) {
            return { Success: false, ErrorCode: 'card_not_found', Error: `No active card found with id "${cardID}".` };
        }
        this.requestDebouncedSave();
        this.EmitChannelEvent(pinned ? 'card_pinned' : 'card_unpinned', { cardId: Card.ID, title: Card.Title, pinned });
        this.sendUserContextNote(`[cards] user ${pinned ? 'pinned' : 'unpinned'} card "${Card.Title}"`);
        return { Success: true, Result: { cardId: Card.ID, pinned } };
    }

    private handleOpenCard(params: JSONObject): RealtimeChannelVerbResult {
        const cardID = readString(params, 'cardId', 'id', 'ID');
        if (!cardID) {
            return { Success: false, ErrorCode: 'invalid_params', Error: 'OpenCard requires "cardId".' };
        }
        const card = this.Engine.GetCard(cardID);
        if (!card || card.Dismissed) {
            return { Success: false, ErrorCode: 'card_not_found', Error: `No active card found with id "${cardID}".` };
        }
        this.EmitChannelEvent('card_opened', { cardId: card.ID, title: card.Title });
        this.sendUserContextNote(`[cards] user opened card "${card.Title}"`);
        return { Success: true, Result: { cardId: card.ID, opened: true } };
    }

    private handleFeedback(params: JSONObject, feedback: 'up' | 'down'): RealtimeChannelVerbResult {
        const cardID = readString(params, 'cardId', 'id', 'ID');
        if (!cardID) {
            return { Success: false, ErrorCode: 'invalid_params', Error: 'Feedback verb requires "cardId".' };
        }
        const reason = readString(params, 'reason', 'comment', 'Reason', 'Comment');
        const { Card } = this.Engine.SetFeedback(cardID, feedback, reason);
        if (!Card) {
            return { Success: false, ErrorCode: 'card_not_found', Error: `No active card found with id "${cardID}".` };
        }
        this.requestDebouncedSave();
        this.EmitChannelEvent('card_feedback', {
            cardId: Card.ID,
            title: Card.Title,
            feedback,
            ...(reason ? { reason } : {}),
        });
        const suffix = reason ? ` (reason: ${reason})` : '';
        this.sendUserContextNote(
            `[cards] user gave ${feedback === 'up' ? 'thumbs-up' : 'thumbs-down'} to "${Card.Title}"${suffix}`,
        );
        return { Success: true, Result: { cardId: Card.ID, feedback } };
    }

    private handleExecuteProposedAction(params: JSONObject): RealtimeChannelVerbResult {
        const cardID = readString(params, 'cardId', 'id', 'ID');
        const actionID = readString(params, 'actionId', 'ActionID');
        if (!cardID || !actionID) {
            return {
                Success: false,
                ErrorCode: 'invalid_params',
                Error: 'ExecuteProposedAction requires "cardId" and "actionId".',
            };
        }
        const card = this.Engine.GetCard(cardID);
        if (!card || card.Dismissed) {
            return { Success: false, ErrorCode: 'card_not_found', Error: `No active card found with id "${cardID}".` };
        }
        const action = (card.ProposedActions ?? []).find((a) => UUIDsEqual(a.ID, actionID));
        if (!action) {
            return {
                Success: false,
                ErrorCode: 'action_not_found',
                Error: `Card "${cardID}" has no proposed action "${actionID}".`,
            };
        }

        if (action.Kind === 'open-entity') {
            if (action.Verified !== true || !action.EntityName || !action.RecordID) {
                return {
                    Success: false,
                    ErrorCode: 'unverified_entity_link',
                    Error: 'Entity link has not been verified by the server.',
                };
            }
            this.openEntityRecordSubject.next({
                EntityName: action.EntityName,
                RecordID: action.RecordID,
                CardID: card.ID,
                SourceChannel: this.ChannelName,
            });
        } else if (action.Kind === 'open-app' && action.AppNameOrID) {
            this.openAppSubject.next({
                AppNameOrID: action.AppNameOrID,
                ...(action.NavItemName ? { NavItemName: action.NavItemName } : {}),
                ...(toStringRecord(action.Params) ? { RouteParams: toStringRecord(action.Params) } : {}),
                CardID: card.ID,
                SourceChannel: this.ChannelName,
            });
        } else if (action.Kind === 'open-url') {
            if (!IsSafeRealtimeCardUrl(action.Url) || !action.Url) {
                return { Success: false, ErrorCode: 'unsafe_url', Error: 'Only http: and https: URLs are permitted.' };
            }
            this.openUrlSubject.next({
                Url: action.Url.trim(),
                Label: action.Label,
                CardID: card.ID,
                SourceChannel: this.ChannelName,
            });
        }

        this.runProposedActionSubject.next({
            CardID: card.ID,
            ActionID: action.ID,
            ActionType: action.Kind,
            ...(action.ActionName ? { ActionName: action.ActionName } : {}),
            ...(action.Params ? { Params: action.Params } : {}),
            RequiresConfirmation: action.RequiresConfirmation === true || action.Kind === 'execute-action',
            SourceChannel: this.ChannelName,
        });

        this.EmitChannelEvent('proposed_action_triggered', {
            cardId: card.ID,
            actionId: action.ID,
            actionKind: action.Kind,
            label: action.Label,
        });
        this.sendUserContextNote(`[cards] user triggered action "${action.Label}" on card "${card.Title}"`);
        return { Success: true, Result: { cardId: card.ID, actionId: action.ID, triggered: true } };
    }

    // ── Live server-side link verification & debounced persistence ───────────

    private async verifyCardLinksAsync(card: RealtimeCard): Promise<void> {
        const links = ExtractCardEntityLinks(card);
        if (links.length === 0 || !this.Context) {
            return;
        }
        const sessionID = await this.ResolveAgentSessionId();
        if (!sessionID || this.disposed || !this.Context) {
            return;
        }
        const variables: Record<string, JSONValue> = {
            agentSessionId: sessionID,
            links: links.map((l) => ({ EntityName: l.EntityName, RecordID: l.RecordID })),
        };
        const response = await this.Context.ExecuteServerAction<ValidateRealtimeCardLinksQueryResult>(
            VALIDATE_REALTIME_CARD_LINKS_QUERY,
            variables,
        );
        if (this.disposed || !response?.ValidateRealtimeCardLinks) {
            return;
        }
        const verificationMap = new Map<string, boolean>();
        for (const outcome of response.ValidateRealtimeCardLinks) {
            verificationMap.set(CanonicalCardEntityLinkKey(outcome.EntityName, outcome.RecordID), outcome.Verified === true);
        }
        // Also key by the original link entity name casing in case server normalized casing.
        for (let i = 0; i < links.length && i < response.ValidateRealtimeCardLinks.length; i++) {
            const raw = links[i];
            verificationMap.set(
                CanonicalCardEntityLinkKey(raw.EntityName, raw.RecordID),
                response.ValidateRealtimeCardLinks[i].Verified === true,
            );
        }
        this.Engine.ApplyLinkVerifications(verificationMap, false);
        this.requestDebouncedSave();
    }

    private requestDebouncedSave(): void {
        if (!this.Context || this.disposed) {
            return;
        }
        if (this.saveTimer !== null) {
            clearTimeout(this.saveTimer);
        }
        this.saveTimer = setTimeout(() => {
            this.saveTimer = null;
            if (!this.disposed) {
                this.Context?.RequestSave(this.SerializeState());
            }
        }, DEFAULT_SAVE_DEBOUNCE_MS);
    }

    private sendUserContextNote(note: string): void {
        if (this.Context && this.Exposure !== 'none') {
            this.Context.SendContextNote(note);
        }
    }

    // ── Descriptor verb definitions ──────────────────────────────────────────

    private buildAgentVerbs(): RealtimeChannelVerb[] {
        return [
            {
                Name: 'ShowCard',
                NativeToolName: `${CARDS_TOOL_NAME_PREFIX}ShowCard`,
                Description:
                    'Create and display a live assistance card (Level 1 structured fields by default, or Level 2 sanitized HTML). ' +
                    'Pass dedupeKey to update an existing card in place instead of creating duplicates. ' +
                    'For Level 2 HTML cards (format="html"), use built-in themed utility classes (.mj-card-banner, .mj-card-grid, ' +
                    '.mj-card-metric, .mj-card-metric-label, .mj-card-metric-value, .mj-card-pills, .mj-card-pill, .mj-card-badge, ' +
                    '.mj-card-bar, .mj-card-bar-fill, .mj-card-divider, .mj-card-shimmer, .mj-card-pulse), inline styles using ' +
                    'var(--mj-*) design tokens (including color-mix(in srgb, ...), linear-gradient()/radial-gradient(), repeat()/minmax(), ' +
                    'and tokenized box-shadow — never raw hex/rgb), and safe inline <svg> visuals with var(--mj-*)/currentColor/none fills.',
                ParametersSchema: {
                    type: 'object',
                    properties: {
                        title: { type: 'string', description: 'Concise card headline.' },
                        dedupeKey: { type: 'string', description: 'Optional idempotency key to upsert in place.' },
                        kind: { type: 'string', enum: ['info', 'suggestion', 'coaching', 'warning'] },
                        format: { type: 'string', enum: ['structured', 'html'] },
                        subtitle: { type: 'string' },
                        body: { type: 'string' },
                        fields: {
                            type: 'array',
                            items: {
                                type: 'object',
                                properties: {
                                    label: { type: 'string' },
                                    value: { type: 'string' },
                                    copyable: { type: 'boolean' },
                                },
                                required: ['label', 'value'],
                            },
                        },
                        bullets: { type: 'array', items: { type: 'string' } },
                        entityLink: {
                            type: 'object',
                            properties: {
                                entityName: { type: 'string' },
                                recordId: { type: 'string' },
                                displayText: { type: 'string' },
                            },
                            required: ['entityName', 'recordId'],
                        },
                        appLink: {
                            type: 'object',
                            properties: {
                                appNameOrId: { type: 'string' },
                                navItemName: { type: 'string' },
                                label: { type: 'string' },
                            },
                            required: ['appNameOrId', 'label'],
                        },
                        proposedActions: { type: 'array', items: { type: 'object' } },
                        html: {
                            type: 'string',
                            description:
                                'Sanitized Level 2 HTML body using .mj-card-* utilities, --mj-* CSS tokens (var(--mj-*), color-mix, linear/radial-gradient), and safe inline <svg> visuals.',
                        },
                        reason: { type: 'string', description: 'Brief explanation of why this card surfaced.' },
                        speakerContext: { type: 'string', enum: ['user', 'remote', 'call'] },
                        sourceAgentName: { type: 'string' },
                    },
                    required: ['title'],
                },
                InvokableBy: 'agent',
            },
            {
                Name: 'UpdateCard',
                NativeToolName: `${CARDS_TOOL_NAME_PREFIX}UpdateCard`,
                Description: 'Patch an existing active card by id without disturbing pinned state or user feedback.',
                ParametersSchema: {
                    type: 'object',
                    properties: {
                        id: { type: 'string', description: 'ID of the card to update.' },
                        kind: { type: 'string', enum: ['info', 'suggestion', 'coaching', 'warning'] },
                        format: { type: 'string', enum: ['structured', 'html'] },
                        title: { type: 'string' },
                        subtitle: { type: 'string' },
                        body: { type: 'string' },
                        fields: { type: 'array', items: { type: 'object' } },
                        bullets: { type: 'array', items: { type: 'string' } },
                        entityLink: { type: 'object' },
                        appLink: { type: 'object' },
                        proposedActions: { type: 'array', items: { type: 'object' } },
                        html: { type: 'string' },
                        reason: { type: 'string' },
                    },
                    required: ['id'],
                },
                InvokableBy: 'agent',
            },
            {
                Name: 'DismissCard',
                NativeToolName: `${CARDS_TOOL_NAME_PREFIX}DismissCard`,
                Description: 'Retire a stale card by id.',
                ParametersSchema: {
                    type: 'object',
                    properties: {
                        id: { type: 'string', description: 'ID of the card to dismiss.' },
                    },
                    required: ['id'],
                },
                InvokableBy: 'both',
            },
            {
                Name: 'ClearCards',
                NativeToolName: `${CARDS_TOOL_NAME_PREFIX}ClearCards`,
                Description: 'Clear unpinned transient cards while preserving all user-pinned cards.',
                ParametersSchema: {
                    type: 'object',
                    properties: {},
                },
                InvokableBy: 'agent',
            },
        ];
    }

    private buildUserOnlyVerbs(): RealtimeChannelVerb[] {
        return [
            {
                Name: 'PinCard',
                Description: 'User-only: pin or unpin a card.',
                ParametersSchema: { type: 'object', properties: { cardId: { type: 'string' }, pinned: { type: 'boolean' } }, required: ['cardId', 'pinned'] },
                InvokableBy: 'user',
            },
            {
                Name: 'OpenCard',
                Description: 'User-only: open/inspect a card or its linked record.',
                ParametersSchema: { type: 'object', properties: { cardId: { type: 'string' } }, required: ['cardId'] },
                InvokableBy: 'user',
            },
            {
                Name: 'ThumbsUp',
                Description: 'User-only: mark a card as helpful.',
                ParametersSchema: { type: 'object', properties: { cardId: { type: 'string' }, comment: { type: 'string' } }, required: ['cardId'] },
                InvokableBy: 'user',
            },
            {
                Name: 'ThumbsDown',
                Description: 'User-only: mark a card as unhelpful.',
                ParametersSchema: { type: 'object', properties: { cardId: { type: 'string' }, reason: { type: 'string' } }, required: ['cardId'] },
                InvokableBy: 'user',
            },
            {
                Name: 'ExecuteProposedAction',
                Description: 'User-only: execute a validated proposed action button on a card.',
                ParametersSchema: { type: 'object', properties: { cardId: { type: 'string' }, actionId: { type: 'string' } }, required: ['cardId', 'actionId'] },
                InvokableBy: 'user',
            },
        ];
    }
}

/**
 * Tree-shaking prevention for {@link RealtimeCardsChannel}'s `@RegisterClass` registration.
 */
export function LoadRealtimeCardsChannel(): void {
    // no-op — static reference ensures bundlers keep the @RegisterClass decorator
}
