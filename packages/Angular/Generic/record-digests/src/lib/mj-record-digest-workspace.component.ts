import {
    AfterViewInit,
    ChangeDetectionStrategy,
    Component,
    ElementRef,
    EventEmitter,
    Input,
    OnChanges,
    OnDestroy,
    Output,
    SimpleChanges,
    ViewChild,
} from '@angular/core';
import {
    BuildSyntheticICFWorkspaceState,
    type RecordDigestWorkspaceCallbacks,
    type RecordDigestWorkspaceState,
    type RecordDigestWorkspaceTab,
    type StudioSurfaceData,
} from '@memberjunction/record-digests-core';
import { RecordDigestWorkspaceController } from '@memberjunction/record-digests-core/dom';

export interface RecordDigestOpenRecordEvent {
    EntityName: string;
    RecordID: string;
}

export interface RecordDigestDisambiguationEvent {
    CandidateID: string;
    Decision: 'ConfirmSame' | 'ConfirmDifferent';
}

export interface RecordDigestQueueControlEvent {
    Action: 'Resume' | 'Pause' | 'Cancel';
}

/**
 * Pure L1A standalone Angular wrapper over `@memberjunction/record-digests-core/dom`
 * {@link RecordDigestWorkspaceController}. Zero duplicated DOM markup, zero MJ Core, zero Router.
 */
@Component({
    standalone: true,
    selector: 'mj-record-digest-workspace',
    host: {
        'data-mj-ui-layer': 'L1A',
        'data-mj-ui-name': 'mj-record-digest-workspace',
        style: 'display:block;width:100%;height:100%;min-height:0;',
    },
    template: `<div #l1Host style="width:100%;height:100%;min-height:0;"></div>`,
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJRecordDigestWorkspaceComponent implements AfterViewInit, OnChanges, OnDestroy {
    @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;

    @Input() public State: RecordDigestWorkspaceState = BuildSyntheticICFWorkspaceState();
    @Input() public ActiveTab?: RecordDigestWorkspaceTab;
    @Input() public HideSubnav = false;
    @Input() public Mode: 'live' | 'preview' = 'preview';

    @Output() public TabChanged = new EventEmitter<RecordDigestWorkspaceTab>();
    @Output() public RefreshDigest = new EventEmitter<string>();
    @Output() public DigestTypeChanged = new EventEmitter<string>();
    @Output() public VersionChanged = new EventEmitter<number>();
    @Output() public DiffToggled = new EventEmitter<boolean>();
    @Output() public DisambiguationResolved = new EventEmitter<RecordDigestDisambiguationEvent>();
    @Output() public TypePolicySaved = new EventEmitter<StudioSurfaceData>();
    @Output() public StudioStateChanged = new EventEmitter<StudioSurfaceData>();
    @Output() public QueueControlRequested = new EventEmitter<RecordDigestQueueControlEvent>();
    @Output() public RecordOpenRequested = new EventEmitter<RecordDigestOpenRecordEvent>();

    private controller: RecordDigestWorkspaceController | null = null;

    public ngAfterViewInit(): void {
        const host = this.l1Host?.nativeElement;
        if (!host) return;

        const callbacks: RecordDigestWorkspaceCallbacks = {
            OnTabChanged: (tab) => this.TabChanged.emit(tab),
            OnRefreshDigest: (key) => this.RefreshDigest.emit(key),
            OnDigestTypeChanged: (key) => this.DigestTypeChanged.emit(key),
            OnVersionChanged: (ver) => this.VersionChanged.emit(ver),
            OnToggleDiff: (show) => this.DiffToggled.emit(show),
            OnResolveDisambiguation: (candidateId, decision) => {
                this.DisambiguationResolved.emit({ CandidateID: candidateId, Decision: decision });
            },
            OnSaveTypePolicy: (studio) => this.TypePolicySaved.emit(studio),
            OnStudioStateChanged: (studio) => this.StudioStateChanged.emit(studio),
            OnQueueControlAction: (action) => {
                this.QueueControlRequested.emit({ Action: action });
            },
            OnRecordOpenRequested: (entityName, recordId) => {
                this.RecordOpenRequested.emit({ EntityName: entityName, RecordID: recordId });
            },
        };

        const initialState: RecordDigestWorkspaceState = this.ActiveTab
            ? { ...this.State, ActiveTab: this.ActiveTab }
            : this.State;

        this.controller = new RecordDigestWorkspaceController({
            Container: host,
            InitialState: initialState,
            HideSubnav: this.HideSubnav,
            Mode: this.Mode,
            Callbacks: callbacks,
        });
    }

    public ngOnChanges(changes: SimpleChanges): void {
        if (!this.controller) return;
        if (changes['Mode'] && this.Mode) {
            this.controller.SetMode(this.Mode);
        }
        if (changes['State'] && this.State) {
            const nextState = this.ActiveTab
                ? { ...this.State, ActiveTab: this.ActiveTab }
                : this.State;
            this.controller.SetState(nextState);
        } else if (changes['ActiveTab'] && this.ActiveTab) {
            this.controller.SetActiveTab(this.ActiveTab);
        }
    }

    public ngOnDestroy(): void {
        this.controller?.Destroy();
        this.controller = null;
    }
}
