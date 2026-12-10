import {
    AfterViewInit,
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    inject,
    OnDestroy,
    OnInit,
    ViewChild,
} from '@angular/core';
import type {
    RealtimeOpenAppEvent,
    RealtimeOpenEntityRecordEvent,
    RealtimeOpenUrlEvent,
    RealtimeRunProposedActionEvent,
} from '@memberjunction/ai-core-plus';
import { CompositeKey } from '@memberjunction/core';
import { InstanceConfigEngine, ResourceData } from '@memberjunction/core-entities';
import { IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    ApplicationManager,
    NOTETAKER_ENABLED_CONFIG_KEY,
    NotetakerActiveSessionService,
} from '@memberjunction/ng-base-application';
import {
    NotetakerArtifactOpenRequestedEventArgs,
    NotetakerRecordingStateChangedEventArgs,
    NotetakerSessionSelectedEventArgs,
    NotetakerStudioComponent,
    NotetakerStudioStateChangedEventArgs,
} from '@memberjunction/ng-conversations';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { ValidateEnumParam, ValidateStringParam } from '../shared/agent-tool-validation';
import {
    BuildNotetakerStudioAgentContext,
    VALID_NOTETAKER_DETAIL_TABS,
} from './notetaker-studio-agent-context';

/** Validates that an external URL strictly uses the `https:` protocol before opening in a new tab. */
export function IsSafeHttpsExternalUrl(rawUrl: string | null | undefined): boolean {
    if (!rawUrl || typeof rawUrl !== 'string') {
        return false;
    }
    try {
        const parsed = new URL(rawUrl.trim());
        return parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

/**
 * Thin L3 MJ Explorer resource surface wrapping `<mj-notetaker-studio>`.
 *
 * Owns only Explorer shell concerns:
 * - Page chrome (`<mj-page-layout>` / `<mj-page-header>` / `<mj-page-body>`)
 * - `NotifyLoadComplete()` lifecycle signal
 * - `sessionId` query-param round-trip (`GetQueryParams` / `UpdateQueryParams` / `OnQueryParamsChanged`)
 * - Translating `ArtifactOpenRequested` & Live Call Agent card events (`OpenEntityRecord`, `OpenApp`,
 *   `OpenUrl`, `RunProposedAction`) into `NavigationService`, safe `https://` new-tab open, and
 *   human-confirmed proposed action handling
 * - Publishing read-only agent context and navigational client tools
 *
 * 🚨 SAFETY BOUNDARY 🚨
 * Exposes ONLY read-only navigational, filter, tab-switch, and refresh client tools to the co-agent.
 * Recording start/stop/cancel, mandatory participant disclosure confirmation, transcription,
 * note generation, scratchpad editing, MJ Doc publishing, and any proposed action execution
 * remain strictly human-driven in the UI.
 */
@RegisterClass(BaseResourceComponent, 'NotetakerStudioResource')
@Component({
    standalone: false,
    selector: 'mj-notetaker-studio-resource',
    templateUrl: './notetaker-studio-resource.component.html',
    styleUrls: ['./notetaker-studio-resource.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NotetakerStudioResourceComponent extends BaseResourceComponent implements OnInit, AfterViewInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly appManager = inject(ApplicationManager, { optional: true });
    private readonly activeRecordingService = inject(NotetakerActiveSessionService, { optional: true });
    private ownsActiveRecording = false;

    @ViewChild(NotetakerStudioComponent)
    public StudioComponent?: NotetakerStudioComponent;

    /** Currently selected session ID bound downward to `<mj-notetaker-studio>` and synced with `?sessionId=`. */
    public SelectedSessionID: string | null = null;

    /** False when `Notetaker.Enabled` is explicitly set to `false` in `MJ: Instance Configurations`. */
    public IsNotetakerEnabledByOrg = true;

    /** Proposed action awaiting explicit human confirmation in the confirmation dialog. */
    public PendingProposedAction: RealtimeRunProposedActionEvent | null = null;

    /** Injectable external-window opener (defaults to `window.open(..., '_blank', 'noopener,noreferrer')`). */
    public OpenExternalUrl: (url: string) => void = (url: string) => {
        if (typeof window !== 'undefined' && typeof window.open === 'function') {
            window.open(url, '_blank', 'noopener,noreferrer');
        }
    };

    /** Optional callback invoked ONLY after a human explicitly confirms a proposed action in the dialog. */
    public OnProposedActionConfirmed?: (action: RealtimeRunProposedActionEvent) => Promise<void> | void;

    private lastStudioState: NotetakerStudioStateChangedEventArgs | null = null;

    public override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Notetaker';
    }

    public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-microphone-lines';
    }

    public override ngOnInit(): void {
        super.ngOnInit();
        this.IsNotetakerEnabledByOrg = this.resolveNotetakerEnabledByOrg();
        const params = this.GetQueryParams();
        this.SelectedSessionID = params['sessionId']?.trim() || null;
    }

    /** Re-evaluates the org-level `Notetaker.Enabled` switch from `InstanceConfigEngine`. */
    public RefreshOrgEnabledState(): boolean {
        this.IsNotetakerEnabledByOrg = this.resolveNotetakerEnabledByOrg();
        this.cdr.markForCheck();
        return this.IsNotetakerEnabledByOrg;
    }

    private resolveNotetakerEnabledByOrg(): boolean {
        try {
            const provider = this.ProviderToUse;
            const engine =
                provider && typeof InstanceConfigEngine.GetProviderInstance === 'function'
                    ? (InstanceConfigEngine.GetProviderInstance<InstanceConfigEngine>(
                          provider,
                          InstanceConfigEngine,
                      ) as InstanceConfigEngine)
                    : InstanceConfigEngine.Instance;
            if (!engine || typeof engine.GetBoolean !== 'function') {
                return true;
            }
            return engine.GetBoolean(NOTETAKER_ENABLED_CONFIG_KEY, true);
        } catch {
            return true;
        }
    }

    public ngAfterViewInit(): void {
        this.registerAgentClientTools();
        this.publishAgentContext();
        this.NotifyLoadComplete();
    }

    public override ngOnDestroy(): void {
        if (this.ownsActiveRecording) {
            this.ownsActiveRecording = false;
            this.activeRecordingService?.ClearRecording();
        }
        super.ngOnDestroy();
    }

    protected override OnQueryParamsChanged(
        params: Record<string, string>,
        _source: 'popstate' | 'deeplink',
    ): void {
        const incoming = params['sessionId']?.trim() || null;
        if (incoming === this.SelectedSessionID) {
            return;
        }
        this.SelectedSessionID = incoming;
        this.cdr.markForCheck();
    }

    public OnSessionSelected(event: NotetakerSessionSelectedEventArgs): void {
        const nextId = event.SessionID?.trim() || null;
        if (nextId !== this.SelectedSessionID) {
            this.SelectedSessionID = nextId;
            this.UpdateQueryParams({ sessionId: nextId });
        }
    }

    public OnArtifactOpenRequested(event: NotetakerArtifactOpenRequestedEventArgs): void {
        const artifactId = event.ArtifactID?.trim();
        if (!artifactId) {
            return;
        }
        this.navigationService.OpenArtifact(artifactId, event.Title?.trim() || 'MJ Doc');
    }

    /** Routes Live Call Agent card `OpenEntityRecord` events through Explorer's `NavigationService`. */
    public async OnOpenEntityRecord(event: RealtimeOpenEntityRecordEvent): Promise<void> {
        const entityName = event.EntityName?.trim();
        const recordId = event.RecordID?.trim();
        if (!entityName || !recordId) {
            return;
        }
        const entityInfo = this.ProviderToUse?.EntityByName(entityName);
        if (!entityInfo) {
            return;
        }
        const key = CompositeKey.FromURLSegment(entityInfo, recordId);
        if (!key.HasValue) {
            return;
        }
        await this.navigationService.OpenEntityRecord(entityInfo.Name, key);
    }

    /** Routes Live Call Agent card `OpenApp` events through Explorer's `NavigationService.SwitchToApp`. */
    public async OnOpenApp(event: RealtimeOpenAppEvent): Promise<void> {
        const rawTarget = event.AppNameOrID?.trim();
        if (!rawTarget) {
            return;
        }
        const appId = this.resolveTargetAppId(rawTarget);
        if (!appId) {
            return;
        }
        await this.navigationService.SwitchToApp(appId, event.NavItemName, event.RouteParams);
    }

    /** Opens strictly validated `https://` URLs from Live Call Agent cards in a safe new tab. */
    public OnOpenUrl(event: RealtimeOpenUrlEvent): void {
        const url = event.Url?.trim();
        if (!IsSafeHttpsExternalUrl(url)) {
            return;
        }
        this.OpenExternalUrl(url);
    }

    /**
     * Handles human-clicked proposed actions from Live Call Agent cards.
     * Navigational/read intents route immediately; action execution requires explicit confirmation.
     */
    public async OnRunProposedAction(event: RealtimeRunProposedActionEvent): Promise<void> {
        const params = event.Params ?? {};
        switch (event.ActionType) {
            case 'open-entity': {
                const entityName = readStringParam(params, 'EntityName', 'entityName');
                const recordId = readStringParam(params, 'RecordID', 'recordID', 'recordId');
                if (entityName && recordId) {
                    await this.OnOpenEntityRecord({
                        EntityName: entityName,
                        RecordID: recordId,
                        CardID: event.CardID,
                        SourceChannel: event.SourceChannel ?? 'Cards',
                    });
                }
                return;
            }
            case 'open-app': {
                const appNameOrId = readStringParam(params, 'AppNameOrID', 'appNameOrID', 'appNameOrId');
                const navItemName = readStringParam(params, 'NavItemName', 'navItemName') ?? undefined;
                if (appNameOrId) {
                    await this.OnOpenApp({
                        AppNameOrID: appNameOrId,
                        NavItemName: navItemName,
                        CardID: event.CardID,
                        SourceChannel: event.SourceChannel ?? 'Cards',
                    });
                }
                return;
            }
            case 'open-url': {
                const url = readStringParam(params, 'Url', 'url');
                if (url) {
                    this.OnOpenUrl({
                        Url: url,
                        CardID: event.CardID,
                        SourceChannel: event.SourceChannel ?? 'Cards',
                    });
                }
                return;
            }
            case 'ask-agent': {
                const prompt = event.ActionName?.trim() || readStringParam(params, 'Prompt', 'prompt');
                if (prompt) {
                    this.StudioComponent?.SubmitAskLiveAgent(prompt);
                }
                return;
            }
            case 'execute-action':
            default: {
                this.PendingProposedAction = event;
                this.cdr.markForCheck();
                return;
            }
        }
    }

    /** Confirms and dispatches a pending proposed action after explicit human click in the dialog. */
    public async ConfirmPendingProposedAction(): Promise<void> {
        const pending = this.PendingProposedAction;
        if (!pending) {
            return;
        }
        this.PendingProposedAction = null;
        this.cdr.markForCheck();
        if (this.OnProposedActionConfirmed) {
            await this.OnProposedActionConfirmed(pending);
        }
    }

    /** Cancels a pending proposed action confirmation dialog without executing anything. */
    public CancelPendingProposedAction(): void {
        if (!this.PendingProposedAction) {
            return;
        }
        this.PendingProposedAction = null;
        this.cdr.markForCheck();
    }

    public OnStudioStateChanged(event: NotetakerStudioStateChangedEventArgs): void {
        this.lastStudioState = event;
        this.publishAgentContext();
    }

    /** Relays active browser recording state to Explorer's global header indicator. */
    public OnRecordingStateChanged(event: NotetakerRecordingStateChangedEventArgs): void {
        if (event.IsRecording) {
            this.ownsActiveRecording = true;
            this.activeRecordingService?.SetRecording({
                IsRecording: true,
                SessionID: event.SessionID,
                Title: event.Title,
                StartedAtMs: event.StartedAtMs ?? Date.now() - Math.max(0, event.ElapsedMs),
            });
        } else {
            this.ownsActiveRecording = false;
            this.activeRecordingService?.ClearRecording();
        }
    }

    private resolveTargetAppId(appNameOrId: string): string | null {
        const apps = this.appManager?.GetAllApps?.() ?? [];
        const lower = appNameOrId.toLowerCase();
        const matched =
            apps.find((a) => UUIDsEqual(a.ID, appNameOrId)) ??
            apps.find((a) => (a.Name ?? '').trim().toLowerCase() === lower);
        if (matched) {
            return matched.ID;
        }
        const metadataApps = this.ProviderToUse?.Applications ?? [];
        const metaMatch =
            metadataApps.find((a) => UUIDsEqual(a.ID, appNameOrId)) ??
            metadataApps.find((a) => (a.Name ?? '').trim().toLowerCase() === lower);
        if (metaMatch) {
            return metaMatch.ID;
        }
        return IsValidUUID(appNameOrId) ? appNameOrId : null;
    }

    private publishAgentContext(): void {
        const ctx = BuildNotetakerStudioAgentContext(this.lastStudioState);
        this.navigationService.SetAgentContext(this, {
            ...ctx,
        });
    }

    private registerAgentClientTools(): void {
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'RefreshNotetakerSessions',
                Description: 'Reloads the list of recent Notetaker sessions for the current user.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    if (!this.StudioComponent) {
                        return { Success: false, ErrorMessage: 'Notetaker Studio is not ready.' };
                    }
                    await this.StudioComponent.RefreshSessions();
                    return { Success: true, SessionCount: this.StudioComponent.Sessions.length };
                },
            },
            {
                Name: 'SelectNotetakerSession',
                Description: 'Selects an existing Notetaker session by ID or title to view its transcript, notes, and scratchpad.',
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        SessionIdOrTitle: {
                            type: 'string',
                            description: 'The session UUID or full/partial session title.',
                        },
                    },
                    required: ['SessionIdOrTitle'],
                },
                Handler: async (params: Record<string, unknown>) => {
                    if (!this.StudioComponent) {
                        return { Success: false, ErrorMessage: 'Notetaker Studio is not ready.' };
                    }
                    if (this.StudioComponent.IsRecording) {
                        return {
                            Success: false,
                            ErrorMessage: 'Cannot switch sessions or search transcript while a recording is active.',
                        };
                    }
                    const check = ValidateStringParam(params['SessionIdOrTitle'], 'SessionIdOrTitle');
                    if (!check.ok) {
                        return check.result;
                    }
                    const query = check.value.trim();
                    if (!query) {
                        return { Success: false, ErrorMessage: 'SessionIdOrTitle cannot be empty.' };
                    }
                    const target = this.resolveLoadedSession(query);
                    if (!target) {
                        return {
                            Success: false,
                            ErrorMessage: `No loaded Notetaker session matched "${query}".`,
                        };
                    }
                    await this.StudioComponent.SelectSession(target);
                    return { Success: true, SessionID: target.ID, Title: target.Title };
                },
            },
            {
                Name: 'SwitchNotetakerTab',
                Description: 'Switches the post-session Notetaker detail tab (notes, transcript, or scratchpad).',
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        Tab: {
                            type: 'string',
                            enum: [...VALID_NOTETAKER_DETAIL_TABS],
                            description: 'Target detail tab.',
                        },
                    },
                    required: ['Tab'],
                },
                Handler: async (params: Record<string, unknown>) => {
                    if (!this.StudioComponent) {
                        return { Success: false, ErrorMessage: 'Notetaker Studio is not ready.' };
                    }
                    const check = ValidateEnumParam(params['Tab'], VALID_NOTETAKER_DETAIL_TABS, 'Tab');
                    if (!check.ok) {
                        return check.result;
                    }
                    this.StudioComponent.SetActiveDetailTab(check.value);
                    return { Success: true, ActiveDetailTab: check.value };
                },
            },
            {
                Name: 'SearchNotetakerSessions',
                Description: 'Filters the recent Notetaker sessions list by title or status.',
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        Query: { type: 'string', description: 'Search string (empty clears the filter).' },
                    },
                    required: ['Query'],
                },
                Handler: async (params: Record<string, unknown>) => {
                    if (!this.StudioComponent) {
                        return { Success: false, ErrorMessage: 'Notetaker Studio is not ready.' };
                    }
                    const check = ValidateStringParam(params['Query'], 'Query');
                    if (!check.ok) {
                        return check.result;
                    }
                    this.StudioComponent.SetSessionSearchQuery(check.value);
                    return {
                        Success: true,
                        FilteredCount: this.StudioComponent.FilteredSessions.length,
                    };
                },
            },
            {
                Name: 'SearchNotetakerTranscript',
                Description: 'Filters the currently open session transcript segments by speaker or text.',
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        Query: { type: 'string', description: 'Search string (empty clears the filter).' },
                    },
                    required: ['Query'],
                },
                Handler: async (params: Record<string, unknown>) => {
                    if (!this.StudioComponent) {
                        return { Success: false, ErrorMessage: 'Notetaker Studio is not ready.' };
                    }
                    if (this.StudioComponent.IsRecording) {
                        return {
                            Success: false,
                            ErrorMessage: 'Cannot switch sessions or search transcript while a recording is active.',
                        };
                    }
                    const check = ValidateStringParam(params['Query'], 'Query');
                    if (!check.ok) {
                        return check.result;
                    }
                    this.StudioComponent.SetActiveDetailTab('transcript');
                    this.StudioComponent.SetTranscriptSearchQuery(check.value);
                    return {
                        Success: true,
                        MatchingSegmentCount: this.StudioComponent.FilteredTranscriptSegments.length,
                    };
                },
            },
        ]);
    }

    private resolveLoadedSession(query: string) {
        const sessions = this.StudioComponent?.Sessions ?? [];
        const lower = query.toLowerCase();
        return (
            sessions.find((s) => UUIDsEqual(s.ID, query)) ??
            sessions.find((s) => (s.Title ?? '').trim().toLowerCase() === lower) ??
            sessions.find((s) => (s.Title ?? '').toLowerCase().includes(lower)) ??
            null
        );
    }
}

function readStringParam(params: Record<string, unknown>, ...keys: string[]): string | null {
    for (const key of keys) {
        const value = params[key];
        if (typeof value === 'string' && value.trim().length > 0) {
            return value.trim();
        }
    }
    return null;
}

/** Tree-shaking anchor preserving `@RegisterClass(BaseResourceComponent, 'NotetakerStudioResource')`. */
export function LoadNotetakerStudioResource(): void {
    void NotetakerStudioResourceComponent;
}
