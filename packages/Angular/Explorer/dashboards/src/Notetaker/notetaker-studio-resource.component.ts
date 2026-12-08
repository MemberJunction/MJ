import {
    AfterViewInit,
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    inject,
    OnInit,
    ViewChild,
} from '@angular/core';
import { CompositeKey } from '@memberjunction/core';
import { ResourceData } from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    NotetakerArtifactOpenRequestedEventArgs,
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

/**
 * Thin L3 MJ Explorer resource surface wrapping `<mj-notetaker-studio>`.
 *
 * Owns only Explorer shell concerns:
 * - Page chrome (`<mj-page-layout>` / `<mj-page-header>` / `<mj-page-body>`)
 * - `NotifyLoadComplete()` lifecycle signal
 * - `sessionId` query-param round-trip (`GetQueryParams` / `UpdateQueryParams` / `OnQueryParamsChanged`)
 * - Translating `ArtifactOpenRequested` into `NavigationService.OpenEntityRecord('MJ: Artifacts', ...)`
 * - Publishing read-only agent context and navigational client tools
 *
 * 🚨 SAFETY BOUNDARY 🚨
 * Exposes ONLY read-only navigational, filter, tab-switch, and refresh client tools to the co-agent.
 * Recording start/stop/cancel, mandatory participant disclosure confirmation, transcription,
 * note generation, scratchpad editing, and MJ Doc publishing remain strictly human-driven in the UI.
 */
@RegisterClass(BaseResourceComponent, 'NotetakerStudioResource')
@Component({
    standalone: false,
    selector: 'mj-notetaker-studio-resource',
    templateUrl: './notetaker-studio-resource.component.html',
    styleUrls: ['./notetaker-studio-resource.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NotetakerStudioResourceComponent extends BaseResourceComponent implements OnInit, AfterViewInit {
    private readonly cdr = inject(ChangeDetectorRef);

    @ViewChild(NotetakerStudioComponent)
    public StudioComponent?: NotetakerStudioComponent;

    /** Currently selected session ID bound downward to `<mj-notetaker-studio>` and synced with `?sessionId=`. */
    public SelectedSessionID: string | null = null;

    private lastStudioState: NotetakerStudioStateChangedEventArgs | null = null;

    public override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Notetaker';
    }

    public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-microphone-lines';
    }

    public override ngOnInit(): void {
        super.ngOnInit();
        const params = this.GetQueryParams();
        this.SelectedSessionID = params['sessionId']?.trim() || null;
    }

    public ngAfterViewInit(): void {
        this.registerAgentClientTools();
        this.publishAgentContext();
        this.NotifyLoadComplete();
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

    public async OnArtifactOpenRequested(event: NotetakerArtifactOpenRequestedEventArgs): Promise<void> {
        if (!event.ArtifactID) {
            return;
        }
        await this.navigationService.OpenEntityRecord('MJ: Artifacts', CompositeKey.FromID(event.ArtifactID));
    }

    public OnStudioStateChanged(event: NotetakerStudioStateChangedEventArgs): void {
        this.lastStudioState = event;
        this.publishAgentContext();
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

/** Tree-shaking anchor preserving `@RegisterClass(BaseResourceComponent, 'NotetakerStudioResource')`. */
export function LoadNotetakerStudioResource(): void {
    void NotetakerStudioResourceComponent;
}
