import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  Output,
  SimpleChanges,
  inject,
} from '@angular/core';
import { EntityInfo, RunView, type CompositeFilterDescriptor } from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, NormalizeUUID } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  CollectListFilterIds,
  FilterPillAdapter,
  type ExtendedCompositeFilterDescriptor,
  type FilterPill,
} from '@memberjunction/viewing-core';

interface ListRowSummary {
  ID: string;
  Name: string;
}

/**
 * Interactive Filter Pill Bar powered by `@memberjunction/viewing-core`'s `FilterPillAdapter`
 * and `CollectListFilterIds`. Resolves `MJ: Lists` display names via metadata-scoped `RunView`,
 * distinguishes rule pills from locked Custom SQL / AI Smart Filter indicators, and exposes
 * draft persistence controls (`Save` gated on `UserCanEdit`, `Save as New`, and `Discard`).
 */
@Component({
  standalone: false,
  selector: 'mj-filter-pill-bar',
  templateUrl: './filter-pill-bar.component.html',
  styleUrls: ['./filter-pill-bar.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FilterPillBarComponent extends BaseAngularComponent implements OnChanges {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly resolvedListNames = new Map<string, string>();
  private readonly inflightListIds = new Set<string>();

  @Input() Entity: EntityInfo | null = null;
  @Input() FilterState: CompositeFilterDescriptor | ExtendedCompositeFilterDescriptor | null = null;
  @Input() CustomWhereClause: boolean = false;
  @Input() SmartFilterEnabled: boolean = false;
  @Input() SmartFilterPrompt: string = '';
  @Input() HasDraftChanges: boolean = false;
  @Input() HasSavedView: boolean = false;
  @Input() UserCanEdit: boolean = false;
  @Input() IsSaving: boolean = false;

  @Output() FilterChange = new EventEmitter<CompositeFilterDescriptor | ExtendedCompositeFilterDescriptor | null>();
  @Output() OpenFilterBuilder = new EventEmitter<void>();
  @Output() ClearAllFilters = new EventEmitter<void>();
  @Output() ClearCustomOrSmartFilter = new EventEmitter<void>();
  @Output() SaveView = new EventEmitter<void>();
  @Output() SaveAsNewView = new EventEmitter<void>();
  @Output() DiscardChanges = new EventEmitter<void>();

  public Pills: FilterPill[] = [];

  public get ShowSaveButton(): boolean {
    return this.HasSavedView && this.UserCanEdit;
  }

  public get HasAnyActiveFilter(): boolean {
    return this.Pills.length > 0 || this.CustomWhereClause || this.SmartFilterEnabled;
  }

  public get ShowBar(): boolean {
    return Boolean(this.Entity && (this.HasAnyActiveFilter || this.HasDraftChanges));
  }

  public ngOnChanges(changes: SimpleChanges): void {
    if (changes['FilterState'] || changes['Entity'] || changes['Provider']) {
      this.rebuildPills();
      void this.resolveMissingListNames();
    }
  }

  public OnRemovePill(pill: FilterPill): void {
    if (!pill.Removable || !this.FilterState) {
      return;
    }
    const updated = FilterPillAdapter.RemovePill(this.FilterState, pill.Path);
    this.FilterChange.emit(updated);
  }

  public OnClearAll(): void {
    this.ClearAllFilters.emit();
  }

  public OnOpenFilterBuilder(): void {
    this.OpenFilterBuilder.emit();
  }

  public OnClearCustomOrSmartFilter(): void {
    this.ClearCustomOrSmartFilter.emit();
  }

  public OnSaveView(): void {
    if (!this.ShowSaveButton || this.IsSaving) {
      return;
    }
    this.SaveView.emit();
  }

  public OnSaveAsNewView(): void {
    if (this.IsSaving) {
      return;
    }
    this.SaveAsNewView.emit();
  }

  public OnDiscardChanges(): void {
    if (this.IsSaving) {
      return;
    }
    this.DiscardChanges.emit();
  }

  private rebuildPills(): void {
    if (!this.FilterState) {
      this.Pills = [];
      return;
    }
    this.Pills = FilterPillAdapter.ToPills(this.FilterState, {
      EntityInfo: this.Entity,
      User: this.ProviderToUse?.CurrentUser ?? null,
      ResolveListName: (listId: string) => this.resolvedListNames.get(NormalizeUUID(listId)),
    });
  }

  private async resolveMissingListNames(): Promise<void> {
    if (!this.FilterState) {
      return;
    }
    const listIds = CollectListFilterIds(this.FilterState);
    if (listIds.length === 0) {
      return;
    }

    const missingIds: string[] = [];
    for (const rawId of listIds) {
      const normalized = NormalizeUUID(rawId);
      if (
        normalized &&
        IsValidUUID(normalized) &&
        !this.resolvedListNames.has(normalized) &&
        !this.inflightListIds.has(normalized)
      ) {
        this.inflightListIds.add(normalized);
        missingIds.push(normalized);
      }
    }

    if (missingIds.length === 0) {
      return;
    }

    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const inClause = missingIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      const result = await rv.RunView<ListRowSummary>({
        EntityName: 'MJ: Lists',
        Fields: ['ID', 'Name'],
        ExtraFilter: `ID IN (${inClause})`,
        ResultType: 'simple',
      });

      if (result.Success && Array.isArray(result.Results)) {
        for (const row of result.Results) {
          if (row.ID && row.Name) {
            this.resolvedListNames.set(NormalizeUUID(row.ID), row.Name);
          }
        }
        this.rebuildPills();
        this.cdr.markForCheck();
      }
    } finally {
      for (const id of missingIds) {
        this.inflightListIds.delete(id);
      }
    }
  }
}
