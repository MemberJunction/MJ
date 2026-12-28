import {
    Component,
    Input,
    Output,
    EventEmitter,
    ChangeDetectorRef,
    ChangeDetectionStrategy,
    OnInit,
    OnDestroy
} from '@angular/core';
import { trigger, transition, style, animate } from '@angular/animations';
import { Subject } from 'rxjs';
import { debounceTime, takeUntil } from 'rxjs/operators';
import { MJQueryEntityExtended, MJQueryFieldEntity, MJQueryParameterEntity, MJQueryDependencyEntity, QueryEngine } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { CompositionTokenClickEvent } from '@memberjunction/ng-code-editor';
import { UserInfoEngine } from '@memberjunction/core-entities';

/**
 * User Settings key for info panel width
 */
const INFO_PANEL_WIDTH_KEY = 'QueryViewer_InfoPanelWidth';

/**
 * Event emitted when opening the full query record
 */
export interface OpenQueryRecordEvent {
    queryId: string;
    queryName: string;
}

/**
 * A slide-in panel that displays detailed query information.
 * Features:
 * - Expandable sections for fields, parameters, and SQL
 * - Resizable width with persistence
 * - Open button to navigate to full record
 */
@Component({
  standalone: false,
    selector: 'mj-query-info-panel',
    templateUrl: './query-info-panel.component.html',
    styleUrls: ['./query-info-panel.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    animations: [
        trigger('slideIn', [
            transition(':enter', [
                style({ transform: 'translateX(100%)' }),
                animate('250ms ease-out', style({ transform: 'translateX(0)' }))
            ]),
            transition(':leave', [
                animate('200ms ease-in', style({ transform: 'translateX(100%)' }))
            ])
        ]),
        trigger('fadeIn', [
            transition(':enter', [
                style({ opacity: 0 }),
                animate('200ms ease-out', style({ opacity: 1 }))
            ]),
            transition(':leave', [
                animate('150ms ease-in', style({ opacity: 0 }))
            ])
        ])
    ]
})
export class QueryInfoPanelComponent extends BaseAngularComponent implements OnInit, OnDestroy {
    // ========================================
    // Inputs
    // ========================================

    @Input() QueryInfo: MJQueryEntityExtended | null = null;
    @Input() Visible: boolean = false;
    @Input() ShowOverlay: boolean = true;

    // ========================================
    // Outputs
    // ========================================

    @Output() Close = new EventEmitter<void>();
    @Output() OpenRecord = new EventEmitter<OpenQueryRecordEvent>();
    @Output() CompositionTokenClick = new EventEmitter<CompositionTokenClickEvent>();

    // ========================================
    // Internal State
    // ========================================

    public PanelWidth: number = 450;
    public ExpandedSections: Set<string> = new Set(['overview', 'fields']);

    private isResizing: boolean = false;
    private resizeListenersAttached: boolean = false;
    private readonly boundMouseMove = (event: MouseEvent): void => this.OnMouseMove(event);
    private readonly boundMouseUp = (): void => this.OnMouseUp();
    private destroy$ = new Subject<void>();
    private widthPersistSubject = new Subject<number>();

    constructor(private cdr: ChangeDetectorRef) {
        super();
        // Debounce width persistence
        this.widthPersistSubject.pipe(
            debounceTime(500),
            takeUntil(this.destroy$)
        ).subscribe(width => {
            this.persistPanelWidth(width);
        });
    }

    ngOnInit(): void {
        this.loadPanelWidth();
    }

    ngOnDestroy(): void {
        this.detachResizeListeners();
        this.destroy$.next();
        this.destroy$.complete();
    }

    // ========================================
    // Section Toggle
    // ========================================

    public ToggleSection(section: string): void {
        if (this.ExpandedSections.has(section)) {
            this.ExpandedSections.delete(section);
        } else {
            this.ExpandedSections.add(section);
        }
        this.cdr.markForCheck();
    }

    public IsSectionExpanded(section: string): boolean {
        return this.ExpandedSections.has(section);
    }

    // ========================================
    // Panel Actions
    // ========================================

    public OnClose(): void {
        this.Close.emit();
    }

    public OnCompositionTokenClick(event: CompositionTokenClickEvent): void {
        this.CompositionTokenClick.emit(event);
    }

    /**
     * The QueryEngine for this panel's provider: the global instance without a Provider input, as
     * before; otherwise the engine for that provider's connection, which the viewer has loaded.
     */
    private get queryEngine(): QueryEngine {
        return this.Provider ? QueryEngine.GetProviderInstance<QueryEngine>(this.Provider, QueryEngine) as QueryEngine : QueryEngine.Instance;
    }

    public OnDependentQueryClick(dep: MJQueryDependencyEntity): void {
        // Navigate to the dependent (referencing) query
        const depQuery = this.queryEngine.Queries.find(q => UUIDsEqual(q.ID, dep.QueryID));
        const queryName = dep.Query ?? depQuery?.Name;
        if (!queryName) return;
        const categoryPath = depQuery?.CategoryPath || '';
        const fullPath = categoryPath ? `${categoryPath}/${queryName}` : queryName;
        this.CompositionTokenClick.emit({
            FullToken: `{{query:"${fullPath}"}}`,
            QueryName: queryName,
            CategorySegments: categoryPath ? categoryPath.split('/') : [],
            FullPath: fullPath,
            MouseEvent: new MouseEvent('click')
        });
    }

    public OnOpenRecord(): void {
        if (this.QueryInfo) {
            this.OpenRecord.emit({
                queryId: this.QueryInfo.ID,
                queryName: this.QueryInfo.Name
            });
        }
    }

    // ========================================
    // Resize Handling
    // ========================================

    public OnResizeStart(event: MouseEvent): void {
        event.preventDefault();
        this.isResizing = true;
        this.attachResizeListeners();
    }

    OnMouseMove(event: MouseEvent): void {
        if (!this.isResizing) return;

        const newWidth = window.innerWidth - event.clientX;
        this.PanelWidth = Math.min(Math.max(newWidth, 350), 800);
        this.widthPersistSubject.next(this.PanelWidth);
        this.cdr.markForCheck();
    }

    OnMouseUp(): void {
        this.isResizing = false;
        this.detachResizeListeners();
    }

    private attachResizeListeners(): void {
        if (this.resizeListenersAttached || typeof document === 'undefined') {
            return;
        }
        document.addEventListener('mousemove', this.boundMouseMove);
        document.addEventListener('mouseup', this.boundMouseUp);
        this.resizeListenersAttached = true;
    }

    private detachResizeListeners(): void {
        if (!this.resizeListenersAttached || typeof document === 'undefined') {
            return;
        }
        document.removeEventListener('mousemove', this.boundMouseMove);
        document.removeEventListener('mouseup', this.boundMouseUp);
        this.resizeListenersAttached = false;
    }

    // ========================================
    // Width Persistence
    // ========================================

    private loadPanelWidth(): void {
        try {
            const saved = UserInfoEngine.Instance.GetSetting(INFO_PANEL_WIDTH_KEY);
            if (saved) {
                this.PanelWidth = parseInt(saved, 10) || 450;
            }
        } catch (error) {
            console.warn('[query-info-panel] Failed to load panel width:', error);
        }
    }

    private async persistPanelWidth(width: number): Promise<void> {
        try {
            await UserInfoEngine.Instance.SetSetting(INFO_PANEL_WIDTH_KEY, String(width));
        } catch (error) {
            console.warn('[query-info-panel] Failed to persist panel width:', error);
        }
    }

    // ========================================
    // Helpers
    // ========================================

    public GetFieldTypeDisplay(field: MJQueryFieldEntity): string {
        return field.SQLFullType || field.SQLBaseType || 'unknown';
    }

    public GetParamTypeDisplay(param: MJQueryParameterEntity): string {
        return param.Type || 'string';
    }

    /**
     * The query's fields the current user may see: a field whose source the user may not read is
     * left out of the results the user gets, so it is not listed or counted here either.
     */
    public get VisibleFields(): MJQueryFieldEntity[] {
        if (!this.QueryInfo) return [];
        const provider = this.ProviderToUse;
        return this.QueryInfo.QueryFieldsVisibleTo(provider?.CurrentUser, provider?.Entities ?? []);
    }

    public TrackByField(index: number, field: MJQueryFieldEntity): string {
        return field.Name;
    }

    public TrackByParam(index: number, param: MJQueryParameterEntity): string {
        return param.Name;
    }
}
