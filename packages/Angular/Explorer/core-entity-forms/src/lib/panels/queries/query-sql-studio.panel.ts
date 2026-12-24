import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
  ViewChild,
  inject,
} from '@angular/core';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { CompositeKey, RUN_QUERY_SQL_FILTERS, type IMetadataProvider } from '@memberjunction/core';
import {
  MJQueryEntityExtended,
  MJQueryFieldEntity,
  MJQueryParameterEntity,
  QueryEngine,
} from '@memberjunction/core-entities';
import { RegisterClassEx } from '@memberjunction/global';
import { BaseFormPanel } from '@memberjunction/ng-base-forms';
import { CodeEditorComponent, type CompositionTokenClickEvent } from '@memberjunction/ng-code-editor';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { ResolveQueryByCompositionPath } from '@memberjunction/ng-query-viewer';
import type { MJQueryFormComponentExtended } from '../../custom/Queries/query-form.component';
import {
  ExtractQueryCompositionReferences,
  QUERY_SECTION_KEYS,
  type ParsedQueryCompositionReference,
} from './query-form-section-keys';

/**
 * Primary left-nav `BaseFormPanel` contribution for `MJ: Queries` delivering a full-width
 * SQL & Composition Studio with clickable `{{query:"..."}}` dependency chips, SQL filter
 * reference, diagnostics with click-to-line navigation, and FLS-filtered Field lineage summary.
 */
@RegisterClassEx(BaseFormPanel, {
  key: 'queries:sql-studio',
  skipNullKeyWarning: true,
  metadata: {
    entity: 'MJ: Queries',
    slot: 'before-fields',
    sortKey: 220,
    contributionKey: QUERY_SECTION_KEYS.SqlStudio,
    sectionKey: QUERY_SECTION_KEYS.SqlStudio,
    inclusion: 'Primary',
    count: false,
    detailEligible: false,
  },
})
@Component({
  standalone: false,
  selector: 'mj-query-sql-studio-panel',
  templateUrl: './query-sql-studio.panel.html',
  styleUrls: ['./query-sql-studio.panel.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QuerySqlStudioPanel extends BaseFormPanel<MJQueryEntityExtended> implements OnInit, AfterViewInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy$ = new Subject<void>();
  private isUpdatingEditor = false;
  private lastEditorSql: string | null = null;

  @ViewChild('studioSqlEditor') public StudioSqlEditor?: CodeEditorComponent;

  public readonly SectionKeys = QUERY_SECTION_KEYS;
  public readonly SqlFilters = RUN_QUERY_SQL_FILTERS;
  public ShowFiltersHelp = false;

  public get HostForm(): MJQueryFormComponentExtended | null {
    return (this.FormComponent as unknown as MJQueryFormComponentExtended) ?? null;
  }

  public get ProviderToUse(): IMetadataProvider | null {
    return this.FormComponent?.ProviderToUse ?? null;
  }

  public get Query(): MJQueryEntityExtended | null {
    return this.Record ?? null;
  }

  public get CompositionReferences(): ParsedQueryCompositionReference[] {
    return ExtractQueryCompositionReferences(this.Query?.SQL);
  }

  public get Parameters(): readonly MJQueryParameterEntity[] {
    if (this.HostForm) {
      return this.HostForm.QueryParameters;
    }
    return this.Query?.QueryParameters ?? [];
  }

  /**
   * Returns strictly FLS-filtered output fields — never falls back to unfiltered
   * `Query.QueryFields` when the host has filtered every row out for a restricted user.
   */
  public get Fields(): readonly MJQueryFieldEntity[] {
    if (this.HostForm) {
      return this.HostForm.QueryFields;
    }
    const provider = this.ProviderToUse;
    if (!this.Query || !provider?.CurrentUser) {
      return [];
    }
    return this.Query.QueryFieldsVisibleTo(provider.CurrentUser, provider.Entities);
  }

  public ngOnInit(): void {
    this.HostForm?.StudioStateChanged$
      ?.pipe(takeUntil(this.destroy$))
      .subscribe(() => {
        this.syncEditorFromRecord();
        this.cdr.markForCheck();
      });
  }

  public ngAfterViewInit(): void {
    this.HostForm?.RegisterSqlStudioEditor(this.StudioSqlEditor ?? null);
    this.syncEditorFromRecord();
  }

  public ngOnDestroy(): void {
    this.HostForm?.RegisterSqlStudioEditor(null);
    this.destroy$.next();
    this.destroy$.complete();
  }

  public ToggleFiltersHelp(): void {
    this.ShowFiltersHelp = !this.ShowFiltersHelp;
    this.cdr.markForCheck();
  }

  public OnSqlChange(value: string): void {
    if (this.isUpdatingEditor || !this.Query) {
      return;
    }
    this.lastEditorSql = value;
    if (this.HostForm) {
      this.HostForm.OnSQLChange(value);
    } else {
      this.Query.SQL = value;
    }
    this.cdr.markForCheck();
  }

  public OnCompositionTokenClick(event: CompositionTokenClickEvent): void {
    this.NavigateToCompositionPath(event.FullPath);
  }

  public NavigateToCompositionPath(fullPath: string): void {
    const provider = this.ProviderToUse;
    const engine = provider ? (QueryEngine.GetProviderInstance<QueryEngine>(provider, QueryEngine) as QueryEngine) : QueryEngine.Instance;
    const resolved = ResolveQueryByCompositionPath(fullPath, engine.Queries);
    if (resolved?.ID) {
      this.FormComponent?.OnFormNavigate({
        Kind: 'record',
        EntityName: 'MJ: Queries',
        PrimaryKey: CompositeKey.FromID(resolved.ID),
      });
      return;
    }
    MJNotificationService.Instance?.CreateSimpleNotification(
      `Referenced query "${fullPath}" was not found.`,
      'warning',
      3500,
    );
  }

  private syncEditorFromRecord(): void {
    if (!this.StudioSqlEditor || !this.Query) {
      return;
    }
    const nextSql = this.Query.SQL ?? '';
    if (this.lastEditorSql === nextSql) {
      return;
    }
    this.isUpdatingEditor = true;
    try {
      this.StudioSqlEditor.setValue(nextSql);
      this.lastEditorSql = nextSql;
    } finally {
      this.isUpdatingEditor = false;
    }
  }
}

/** Tree-shaking anchor so `@RegisterClassEx(BaseFormPanel, ...)` runs at module load. */
export function LoadQuerySqlStudioPanel(): void {
  /* no-op marker */
}
