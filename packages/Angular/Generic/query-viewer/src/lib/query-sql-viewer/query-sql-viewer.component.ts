import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    Output,
    inject,
} from '@angular/core';
import { MJQueryEntityExtended, QueryEngine } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { CompositionTokenClickEvent } from '@memberjunction/ng-code-editor';
import { OpenQueryRecordEvent } from '../query-info-panel/query-info-panel.component';
import { NormalizeCompositionPath, ResolveQueryByCompositionPath } from './query-composition-resolver';

/**
 * Reusable read-only SQL viewer wrapping `<mj-code-editor [language]="'sql'">` with
 * unified, interactive `{{query:"..."}}` composition link resolution.
 *
 * Clicking any `{{query:"..."}}` reference resolves the target `MJ: Queries` record
 * via `QueryEngine` (handling category paths and parameterized calls like `Name(Term=a)`),
 * lets the user inspect the referenced query's SQL inline with nested breadcrumb drill-in,
 * and offers a one-click action to open the full `MJ: Queries` record.
 */
@Component({
    standalone: false,
    selector: 'mj-query-sql-viewer',
    templateUrl: './query-sql-viewer.component.html',
    styleUrls: ['./query-sql-viewer.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QuerySqlViewerComponent extends BaseAngularComponent {
    private readonly cdr = inject(ChangeDetectorRef);

    @Input() SQL: string = '';
    @Input() Readonly: boolean = true;
    @Input() LineWrapping: boolean = true;
    /** When true, clicking a `{{query:"..."}}` opens an inline inspection drawer with breadcrumb stack. */
    @Input() EnableInlineInspection: boolean = true;

    @Output() OpenQueryRecord = new EventEmitter<OpenQueryRecordEvent>();
    @Output() CompositionTokenClick = new EventEmitter<CompositionTokenClickEvent>();

    /** Breadcrumb stack of inline-inspected referenced queries (supports nested composition links). */
    public InspectionStack: MJQueryEntityExtended[] = [];
    public ResolutionNotice: string | null = null;
    public IsResolving: boolean = false;

    public get ActiveInspectedQuery(): MJQueryEntityExtended | null {
        return this.InspectionStack.length > 0
            ? this.InspectionStack[this.InspectionStack.length - 1]
            : null;
    }

    private get queryEngine(): QueryEngine {
        return this.Provider
            ? (QueryEngine.GetProviderInstance<QueryEngine>(this.Provider, QueryEngine) as QueryEngine)
            : QueryEngine.Instance;
    }

    public async OnTokenClicked(event: CompositionTokenClickEvent): Promise<void> {
        this.CompositionTokenClick.emit(event);
        this.ResolutionNotice = null;

        const lookupPath = NormalizeCompositionPath(event.FullPath || event.QueryName);
        if (!lookupPath) {
            return;
        }

        const resolved = await this.resolveQuery(lookupPath);
        if (!resolved) {
            this.ResolutionNotice = `Referenced query "${lookupPath}" was not found in the query catalog.`;
            this.cdr.markForCheck();
            return;
        }

        if (!this.EnableInlineInspection) {
            this.OpenQueryRecord.emit({ queryId: resolved.ID, queryName: resolved.Name });
            return;
        }

        const existingIndex = this.InspectionStack.findIndex((q) => UUIDsEqual(q.ID, resolved.ID));
        if (existingIndex >= 0) {
            this.InspectionStack = this.InspectionStack.slice(0, existingIndex + 1);
        } else {
            this.InspectionStack = [...this.InspectionStack, resolved];
        }
        this.cdr.markForCheck();
    }

    public OnSelectBreadcrumb(index: number): void {
        if (index < 0 || index >= this.InspectionStack.length) {
            return;
        }
        this.InspectionStack = this.InspectionStack.slice(0, index + 1);
        this.ResolutionNotice = null;
        this.cdr.markForCheck();
    }

    public OnCloseInspector(): void {
        this.InspectionStack = [];
        this.ResolutionNotice = null;
        this.cdr.markForCheck();
    }

    public OnOpenInspectedQueryRecord(): void {
        const active = this.ActiveInspectedQuery;
        if (!active) {
            return;
        }
        this.OpenQueryRecord.emit({ queryId: active.ID, queryName: active.Name });
    }

    public OnDismissNotice(): void {
        this.ResolutionNotice = null;
        this.cdr.markForCheck();
    }

    private async resolveQuery(fullPath: string): Promise<MJQueryEntityExtended | null> {
        const engine = this.queryEngine;
        let match = ResolveQueryByCompositionPath(fullPath, engine.Queries);
        if (match) {
            return match;
        }
        this.IsResolving = true;
        this.cdr.markForCheck();
        try {
            await engine.Config(false);
            match = ResolveQueryByCompositionPath(fullPath, engine.Queries);
            return match;
        } catch {
            return null;
        } finally {
            this.IsResolving = false;
            this.cdr.markForCheck();
        }
    }
}
