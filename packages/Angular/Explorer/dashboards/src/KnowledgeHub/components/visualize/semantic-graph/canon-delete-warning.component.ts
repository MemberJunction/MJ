/**
 * @fileoverview Canon D43 Interactive Pre-Delete Warning component (Wave 5 Slice 5.4).
 *
 * Shown before deleting a document/source record when it is the sole remaining `SourcedFrom`
 * source for one or more `Approved` concepts. Per D43, deletion is NEVER blocked — the warning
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
import { IMetadataProvider, RunView } from '@memberjunction/core';
import type { MJGraphConceptEntity, MJGraphEdgeEntity } from '@memberjunction/core-entities';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { EscapeSQLString, UUIDSet } from '@memberjunction/global';
import {
    CanonSoleSourceConceptItem,
    EvaluateSoleSourceApprovedConcepts,
} from './canon-review-queue.helpers';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';

type EdgeLookupRow = Pick<
    MJGraphEdgeEntity,
    'EdgeType' | 'SourceRecordID' | 'TargetEntityID' | 'TargetEntity' | 'TargetRecordID' | 'Status'
>;
type ConceptLookupRow = Pick<
    MJGraphConceptEntity,
    'ID' | 'Name' | 'GraphID' | 'Graph' | 'Status' | 'ApprovalMode'
>;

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
    @Input() Mode: 'dialog' | 'banner' = 'dialog';
    @Input() Visible = false;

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
        return this.AffectedConcepts.length > 0;
    }

    public async CheckSoleSourceConcepts(): Promise<void> {
        const entityName = this._documentEntityName.trim();
        const recordId = this._documentRecordID.trim();
        if (!entityName || !recordId) {
            this.AffectedConcepts = [];
            return;
        }

        this.IsChecking = true;
        this.CheckError = null;
        this.cdr.detectChanges();

        try {
            const provider = this.ProviderToUse;
            const user = provider.CurrentUser;
            const rv = RunView.FromMetadataProvider(provider);
            const docEntityId = provider.EntityByName?.(entityName)?.ID ?? null;
            const conceptEntityId = provider.EntityByName?.(GRAPH_CONCEPTS_ENTITY)?.ID ?? null;
            const targetClause = docEntityId
                ? ` AND [TargetEntityID] = '${EscapeSQLString(docEntityId)}'`
                : ` AND [TargetEntity] = '${EscapeSQLString(entityName)}'`;
            const sourceClause = conceptEntityId
                ? ` AND [SourceEntityID] = '${EscapeSQLString(conceptEntityId)}'`
                : ` AND [SourceEntity] = '${EscapeSQLString(GRAPH_CONCEPTS_ENTITY)}'`;

            const matchingRes = await rv.RunView<EdgeLookupRow>(
                {
                    EntityName: GRAPH_EDGES_ENTITY,
                    Fields: ['EdgeType', 'SourceRecordID', 'TargetEntityID', 'TargetEntity', 'TargetRecordID', 'Status'],
                    ExtraFilter:
                        `[EdgeType] = 'SourcedFrom' AND [Status] <> 'Rejected'` +
                        ` AND [TargetRecordID] = '${EscapeSQLString(recordId)}'${targetClause}${sourceClause}`,
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                },
                user,
            );
            if (!matchingRes.Success) {
                throw new Error(matchingRes.ErrorMessage || 'Failed to check SourcedFrom edges.');
            }

            const candidateIds: string[] = [];
            const seen = new UUIDSet();
            for (const edge of matchingRes.Results ?? []) {
                const cid = edge.SourceRecordID?.trim() ?? '';
                if (cid && !seen.Has(cid)) {
                    seen.Add(cid);
                    candidateIds.push(cid);
                }
            }
            if (candidateIds.length === 0) {
                this.AffectedConcepts = [];
                return;
            }

            const inClause = candidateIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            const [conceptsRes, allEdgesRes] = await Promise.all([
                rv.RunView<ConceptLookupRow>(
                    {
                        EntityName: GRAPH_CONCEPTS_ENTITY,
                        Fields: ['ID', 'Name', 'GraphID', 'Graph', 'Status', 'ApprovalMode'],
                        ExtraFilter: `[ID] IN (${inClause}) AND [Status] = 'Approved'`,
                        ResultType: 'simple',
                        IgnoreMaxRows: true,
                    },
                    user,
                ),
                rv.RunView<EdgeLookupRow>(
                    {
                        EntityName: GRAPH_EDGES_ENTITY,
                        Fields: ['EdgeType', 'SourceRecordID', 'TargetEntityID', 'TargetEntity', 'TargetRecordID', 'Status'],
                        ExtraFilter:
                            `[EdgeType] = 'SourcedFrom' AND [Status] <> 'Rejected'` +
                            ` AND [SourceRecordID] IN (${inClause})${sourceClause}`,
                        ResultType: 'simple',
                        IgnoreMaxRows: true,
                    },
                    user,
                ),
            ]);

            if (!conceptsRes.Success) {
                throw new Error(conceptsRes.ErrorMessage || 'Failed to load affected Approved concepts.');
            }
            if (!allEdgesRes.Success) {
                throw new Error(allEdgesRes.ErrorMessage || 'Failed to load remaining SourcedFrom edges.');
            }

            this.AffectedConcepts = EvaluateSoleSourceApprovedConcepts(
                entityName,
                docEntityId,
                recordId,
                conceptsRes.Results ?? [],
                allEdgesRes.Results ?? [],
            );
        } catch (err) {
            this.CheckError = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsChecking = false;
            this.cdr.detectChanges();
        }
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
