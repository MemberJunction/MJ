import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  Output,
  inject,
} from '@angular/core';
import { EntityInfo, RunView } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import {
  BaseDashboardPart,
  BuildWidgetDiscoveryFromCompiledClass,
  WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';
import { NavigationService } from '@memberjunction/ng-shared';
import {
  MJBadgeComponent,
  MJCardComponent,
  MJIconComponent,
  MJRowComponent,
  MJRowContentDirective,
  MJRowLeadingDirective,
  MJRowTrailingDirective,
  MJStatTileComponent,
  MJSurfaceComponent,
} from '@memberjunction/ui-primitives-core/angular';

/** Registered ClassFactory key for {@link DataExplorerEntitiesWidgetComponent}. */
export const DATA_EXPLORER_ENTITIES_WIDGET_CLASS = 'DataExplorerEntitiesWidget';

/** Default maximum number of entities shown inside {@link DataExplorerEntitiesWidgetComponent}. */
const DEFAULT_MAX_ENTITIES = 6; // Keeps the Data Explorer launcher widget scannable in Home/Dashboard cards

/** Projected row returned by `RunView` on `MJ: Entities` (`ResultType: 'simple'`). */
interface EntityCatalogRow {
  ID: string;
  Name: string;
  DisplayName?: string | null;
  SchemaName?: string | null;
  IncludeInAPI?: boolean | null;
}

/** Display model for one entity entry rendered in {@link DataExplorerEntitiesWidgetComponent}. */
export interface DataExplorerEntityItem {
  ID: string;
  Name: string;
  DisplayName: string;
  SchemaName: string;
}

/**
 * Standalone compiled Angular dashboard widget surfacing accessible Data Explorer
 * record types and schema counts for rapid navigation on Home and Dashboard surfaces.
 */
@RegisterClass(BaseDashboardPart, DATA_EXPLORER_ENTITIES_WIDGET_CLASS)
@Component({
  standalone: true,
  selector: 'mj-data-explorer-entities-widget',
  imports: [
    CommonModule,
    MJSurfaceComponent,
    MJCardComponent,
    MJStatTileComponent,
    MJBadgeComponent,
    MJRowComponent,
    MJRowLeadingDirective,
    MJRowContentDirective,
    MJRowTrailingDirective,
    MJIconComponent,
  ],
  templateUrl: './data-explorer-entities-widget.component.html',
  styleUrls: ['./data-explorer-entities-widget.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DataExplorerEntitiesWidgetComponent extends BaseDashboardPart {
  public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
    DATA_EXPLORER_ENTITIES_WIDGET_CLASS,
    {
      Title: 'Data Explorer Entities',
      Description: 'Quick launcher for accessible record types and schemas in Data Explorer.',
      Icon: 'fa-solid fa-database',
      SupportedSurfaces: ['home', 'dashboard'],
      DefaultSizeClass: 'md',
      DefaultColSpan: 6, // Half-width card pairing cleanly on Home and Dashboard grids
      DefaultRowSpan: 2, // Fits summary stat tiles plus up to 6 entity rows
      Properties: [
        {
          name: 'maxEntities',
          type: 'number',
          required: false,
          defaultValue: DEFAULT_MAX_ENTITIES,
          description: 'Maximum number of entities displayed.',
        },
      ],
      SettingsSchema: {
        type: 'object',
        title: 'Data Explorer Entities Settings',
        properties: {
          maxEntities: {
            type: 'number',
            title: 'Maximum entities shown',
            default: DEFAULT_MAX_ENTITIES,
          },
        },
        additionalProperties: false,
      },
    },
  );

  @Input() WidgetHostProps: WidgetHostProps | null = null;
  @Input() UserStateScope: string | null = null;
  @Input() MaxEntities: number = DEFAULT_MAX_ENTITIES;
  @Output() UserSettingsChanged = new EventEmitter<JsonObject>();

  public TotalEntities = 0;
  public SchemaCount = 0;
  public Entities: DataExplorerEntityItem[] = [];

  private readonly navigationService = inject(NavigationService, { optional: true });

  constructor(cdr: ChangeDetectorRef) {
    super(cdr);
  }

  public get EffectiveMaxEntities(): number {
    const settingVal = this.WidgetHostProps?.userSettings?.['maxEntities'];
    if (typeof settingVal === 'number' && Number.isInteger(settingVal) && settingVal >= 1) {
      return settingVal;
    }
    const panelProps = this.Panel?.config?.['props'];
    if (panelProps && typeof panelProps === 'object' && !Array.isArray(panelProps)) {
      const configured = (panelProps as Record<string, JsonObject | string | number | boolean | null>)['maxEntities'];
      if (typeof configured === 'number' && Number.isInteger(configured) && configured >= 1) {
        return configured;
      }
    }
    return this.MaxEntities;
  }

  protected override initialize(): void {
    queueMicrotask(() => {
      void this.loadContent();
    });
  }

  public async loadContent(): Promise<void> {
    this.ErrorMessage = null;
    const provider = this.ProviderToUse;
    if (!provider) {
      this.resetCatalog();
      return;
    }

    this.IsLoading = true;
    this.cdr.markForCheck();

    try {
      const metadataEntities = Array.isArray(provider.Entities) ? provider.Entities : [];
      if (metadataEntities.length > 0) {
        this.applyEntityInfos(metadataEntities, provider.CurrentUser);
        return;
      }

      if (typeof provider.EntityByName === 'function' && provider.EntityByName('MJ: Entities')) {
        const rv = RunView.FromMetadataProvider(provider);
        const result = await rv.RunView<EntityCatalogRow>({
          EntityName: 'MJ: Entities',
          ExtraFilter: 'IncludeInAPI = 1',
          Fields: ['ID', 'Name', 'DisplayName', 'SchemaName', 'IncludeInAPI'],
          OrderBy: 'Name ASC',
          ResultType: 'simple',
        });
        if (result.Success) {
          this.applyCatalogRows(result.Results);
          return;
        }
      }

      this.resetCatalog();
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Unable to load Data Explorer entities.';
      this.resetCatalog();
    } finally {
      this.IsLoading = false;
      this.cdr.markForCheck();
    }
  }

  public OnOpenEntity(item: DataExplorerEntityItem): void {
    if (this.Panel && this.NavigationRequested.observers.length > 0) {
      this.RequestOpenNavItem('Data Explorer', undefined, { entity: item.Name });
      return;
    }
    if (this.navigationService) {
      void this.navigationService.SwitchToApp('Data Explorer', undefined, { entity: item.Name });
    }
  }

  private applyEntityInfos(entities: readonly EntityInfo[], currentUser: typeof this.ProviderToUse.CurrentUser): void {
    const accessible = entities.filter(entity => {
      if (!entity.IncludeInAPI) return false;
      if (typeof entity.GetUserPermisions === 'function' && currentUser) {
        return entity.GetUserPermisions(currentUser).CanRead;
      }
      return true;
    });
    const schemas = new Set(accessible.map(e => e.SchemaName || 'dbo'));
    this.TotalEntities = accessible.length;
    this.SchemaCount = schemas.size;
    this.Entities = accessible
      .slice()
      .sort((a, b) => a.DisplayNameOrName.localeCompare(b.DisplayNameOrName))
      .slice(0, this.EffectiveMaxEntities)
      .map(entity => ({
        ID: entity.ID,
        Name: entity.Name,
        DisplayName: entity.DisplayNameOrName,
        SchemaName: entity.SchemaName || 'dbo',
      }));
  }

  private applyCatalogRows(rows: readonly EntityCatalogRow[]): void {
    const accessible = rows.filter(r => r.IncludeInAPI !== false);
    const schemas = new Set(accessible.map(r => r.SchemaName || 'dbo'));
    this.TotalEntities = accessible.length;
    this.SchemaCount = schemas.size;
    this.Entities = accessible
      .slice(0, this.EffectiveMaxEntities)
      .map(row => ({
        ID: row.ID,
        Name: row.Name,
        DisplayName: row.DisplayName?.trim() || row.Name,
        SchemaName: row.SchemaName || 'dbo',
      }));
  }

  private resetCatalog(): void {
    this.TotalEntities = 0;
    this.SchemaCount = 0;
    this.Entities = [];
    this.cdr.markForCheck();
  }
}

/**
 * Tree-shaking retention helper so `@RegisterClass(BaseDashboardPart, 'DataExplorerEntitiesWidget')`
 * remains active in production ESBuild bundles.
 */
export function LoadDataExplorerEntitiesWidget(): void {
  void DataExplorerEntitiesWidgetComponent;
}
