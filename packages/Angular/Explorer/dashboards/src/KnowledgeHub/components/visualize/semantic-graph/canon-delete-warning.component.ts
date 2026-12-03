/**
 * @fileoverview Canon D43 Interactive Pre-Delete Warning component (Wave 5 Slice 5.4, Finding 599).
 *
 * Shown before deleting a Content Source or Document/Content Item when it is the sole remaining
 * `SourcedFrom` source for one or more `Approved` concepts. Delegates the sole-source check to
 * the server via `GraphQLCanonStewardClient.CheckDocumentSoleSourceApprovedConcepts` (ONE canonical
 * implementation on the server, Finding 601). Per D43, deletion is NEVER blocked — the warning
 * informs the user which concepts will lose their last source and enter steward review, while
 * allowing the user to proceed with deletion or cancel.
 */

import {
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    OnInit,
    Output,
    inject,
} from '@angular/core';
import { IMetadataProvider } from '@memberjunction/core';
import {
    GraphQLCanonStewardClient,
    GraphQLDataProvider,
    type CanonSoleSourceWarningClientResult,
} from '@memberjunction/graphql-dataprovider';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { CanonSoleSourceConceptItem } from './canon-review-queue.helpers';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';

@Component({
    standalone: false,
    selector: 'app-kh-canon-delete-warning',
    templateUrl: './canon-delete-warning.component.html',
    styleUrls: ['./canon-delete-warning.component.css'],
})
export class CanonDeleteWarningComponent extends BaseAngularComponent implements OnInit {
    private readonly cdr = inject(ChangeDetectorRef);
    private isInitialized = false;
    private _documentEntityName = '';
    private _documentRecordID = '';
    private _preloadedAffectedConcepts: readonly CanonSoleSourceConceptItem[] | null = null;

    @Input() override Provider: IMetadataProvider | null = null;
    @Input() DocumentDisplayName = '';
    /** Resource label rendered in the dialog/banner (e.g. `'Document'` or `'Content Source'`, Finding 1017). */
    @Input() ResourceTypeLabel = 'Document';
    /** Count-only tally of sole-source concepts in unreadable graphs (zero names leaked, Finding 984). */
    @Input() UnreadableAffectedConceptCount = 0;
    @Input() Mode: 'dialog' | 'banner' = 'dialog';
    @Input() Visible = false;
    /** Optional override handler for the server D43 check in unit tests / custom hosts. */
    @Input() CheckSoleSourceHandler:
        | ((entityName: string, recordId: string) => Promise<CanonSoleSourceWarningClientResult>)
        | null = null;

    @Input()
    set PreloadedCheckError(value: string | null) {
        this.CheckError = value;
        if (value) {
            this.IsChecking = false;
        }
        this.cdr.detectChanges();
    }
    get PreloadedCheckError(): string | null {
        return this.CheckError;
    }

    @Input()
    set DocumentEntityName(value: string) {
        if (value !== this._documentEntityName) {
            this._documentEntityName = value;
            if (this.isInitialized && this._preloadedAffectedConcepts === null) {
                void this.CheckSoleSourceConcepts();
            }
        }
    }
    get DocumentEntityName(): string {
        return this._documentEntityName;
    }

    @Input()
    set DocumentRecordID(value: string) {
        if (value !== this._documentRecordID) {
            this._documentRecordID = value;
            if (this.isInitialized && this._preloadedAffectedConcepts === null) {
                void this.CheckSoleSourceConcepts();
            }
        }
    }
    get DocumentRecordID(): string {
        return this._documentRecordID;
    }

    @Input()
    set PreloadedAffectedConcepts(value: readonly CanonSoleSourceConceptItem[] | null) {
        this._preloadedAffectedConcepts = value;
        if (value !== null) {
            this.AffectedConcepts = [...value];
            this.IsChecking = false;
            this.cdr.detectChanges();
        }
    }
    get PreloadedAffectedConcepts(): readonly CanonSoleSourceConceptItem[] | null {
        return this._preloadedAffectedConcepts;
    }

    @Output() VisibleChange = new EventEmitter<boolean>();
    @Output() ProceedWithDelete = new EventEmitter<void>();
    @Output() CancelDelete = new EventEmitter<void>();
    @Output() OpenConceptRequested = new EventEmitter<{ EntityName: string; RecordID: string }>();

    public IsChecking = false;
    public CheckError: string | null = null;
    public AffectedConcepts: CanonSoleSourceConceptItem[] = [];

    async ngOnInit(): Promise<void> {
        this.isInitialized = true;
        if (this._preloadedAffectedConcepts !== null) {
            this.AffectedConcepts = [...this._preloadedAffectedConcepts];
            return;
        }
        if (this._documentEntityName && this._documentRecordID) {
            await this.CheckSoleSourceConcepts();
        }
    }

    public get HasWarnings(): boolean {
        return this.AffectedConcepts.length > 0 || this.UnreadableAffectedConceptCount > 0;
    }

    public get TotalAffectedConceptCount(): number {
        return this.AffectedConcepts.length + Math.max(0, this.UnreadableAffectedConceptCount);
    }

    public async CheckSoleSourceConcepts(): Promise<void> {
        const entityName = this._documentEntityName.trim();
        const recordId = this._documentRecordID.trim();
        if (!entityName || !recordId) {
            this.AffectedConcepts = [];
            this.UnreadableAffectedConceptCount = 0;
            return;
        }

        this.IsChecking = true;
        this.CheckError = null;
        this.cdr.detectChanges();

        try {
            const response = await this.invokeServerSoleSourceCheck(entityName, recordId);
            if (!response.Success) {
                throw new Error(response.ErrorMessage || 'Failed checking Canon sole-source references.');
            }
            this.UnreadableAffectedConceptCount = response.UnreadableAffectedConceptCount ?? 0;
            this.AffectedConcepts = response.AffectedConcepts.map((c) => ({
                ConceptID: c.ConceptID,
                ConceptName: c.ConceptName,
                GraphID: c.GraphID,
                GraphName: c.GraphName,
                ApprovalMode: c.ApprovalMode,
                WarningMessage: c.WarningMessage,
            }));
        } catch (err) {
            this.CheckError = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsChecking = false;
            this.cdr.detectChanges();
        }
    }

    private async invokeServerSoleSourceCheck(
        entityName: string,
        recordId: string,
    ): Promise<CanonSoleSourceWarningClientResult> {
        if (this.CheckSoleSourceHandler) {
            return this.CheckSoleSourceHandler(entityName, recordId);
        }
        const provider = this.ProviderToUse;
        if (!provider || typeof (provider as Partial<GraphQLDataProvider>).ExecuteGQL !== 'function') {
            return {
                Success: false,
                ErrorMessage: 'GraphQL provider is required to run the server D43 sole-source check.',
                HasWarnings: false,
                UnreadableAffectedConceptCount: 0,
                SummaryMessage: null,
                AffectedConcepts: [],
            };
        }
        const client = new GraphQLCanonStewardClient(provider as GraphQLDataProvider);
        return client.CheckDocumentSoleSourceApprovedConcepts(entityName, recordId);
    }

    public OnConfirmDelete(): void {
        this.Visible = false;
        this.VisibleChange.emit(false);
        this.ProceedWithDelete.emit();
    }

    public OnCancelDelete(): void {
        this.Visible = false;
        this.VisibleChange.emit(false);
        this.CancelDelete.emit();
    }

    public OnOpenConcept(conceptId: string): void {
        this.OpenConceptRequested.emit({ EntityName: GRAPH_CONCEPTS_ENTITY, RecordID: conceptId });
    }
}

export function LoadCanonDeleteWarningComponent(): void {
    // Prevents tree-shaking of the component
}
