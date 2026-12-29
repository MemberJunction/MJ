import {
  BaseEngine,
  BaseEnginePropertyConfig,
  EntityInfo,
  IMetadataProvider,
  Metadata,
  UserInfo,
} from '@memberjunction/core';
import {
  BUILT_IN_VIEW_TYPE_NAMES,
  NormalizeBuiltInViewTypeName,
  VIEW_TYPE_DRIVER_BY_NAME,
  type BuiltInViewTypeDriverClass,
  type BuiltInViewTypeName,
  type DisplayAvailabilityMap,
  type IDatasetSchema,
} from '@memberjunction/display-core';
import { MJGlobal } from '@memberjunction/global';
import { MJViewTypeEntity } from '@memberjunction/core-entities';
import { EntitySchemaAdapter } from '../schema/entity-schema.adapter.js';
import { IsMJDatasetSchema } from '../schema/mj-dataset-schema.js';
import { EvaluateMJDisplayAvailability } from '../schema/smart-schema-defaults.js';
import type {
  IViewTypeMetadataDescriptor,
  ViewTypeAvailabilityContext,
} from '../types/view-metadata.types.js';

const BUILT_IN_VIEW_TYPE_ICONS: Readonly<Record<BuiltInViewTypeName, string>> = {
  Grid: 'fa-solid fa-table',
  Cards: 'fa-solid fa-grip',
  Kanban: 'fa-solid fa-columns',
  Chart: 'fa-solid fa-chart-column',
  Pivot: 'fa-solid fa-table-cells',
  Timeline: 'fa-solid fa-timeline',
  Gantt: 'fa-solid fa-chart-gantt',
  Calendar: 'fa-solid fa-calendar-days',
  Map: 'fa-solid fa-map-location-dot',
  Cluster: 'fa-solid fa-circle-nodes',
  TagCloud: 'fa-solid fa-tags',
  Graph: 'fa-solid fa-circle-nodes',
  Hierarchy: 'fa-solid fa-sitemap',
};

const BUILT_IN_VIEW_TYPE_DISPLAY_NAMES: Readonly<Record<BuiltInViewTypeName, string>> = {
  Grid: 'Grid',
  Cards: 'Cards',
  Kanban: 'Kanban',
  Chart: 'Chart',
  Pivot: 'Pivot',
  Timeline: 'Timeline',
  Gantt: 'Gantt',
  Calendar: 'Calendar',
  Map: 'Map',
  Cluster: 'Cluster',
  TagCloud: 'Tag Cloud',
  Graph: 'Graph',
  Hierarchy: 'Hierarchy',
};

/**
 * Abstract L2 base class for framework-agnostic view-type metadata descriptors.
 * Angular/React UI packages may register concrete UI-bound descriptors under their own base class
 * or register pure metadata descriptors via `@RegisterClass(BaseViewTypeMetadataDescriptor, '<DriverClass>')`.
 */
export abstract class BaseViewTypeMetadataDescriptor implements IViewTypeMetadataDescriptor {
  abstract readonly Name: string;
  abstract readonly DisplayName: string;
  abstract readonly Icon: string;
  readonly UsesCanonicalGridState: boolean = false;
  readonly ProvidesOwnExport: boolean = false;

  public IsAvailableFor(_entity: EntityInfo, _provider?: IMetadataProvider): boolean {
    return true;
  }

  public IsAvailableForSchema(
    schema: IDatasetSchema,
    context?: ViewTypeAvailabilityContext,
  ): boolean {
    if (IsMJDatasetSchema(schema) && schema.EntityInfo) {
      return this.IsAvailableFor(schema.EntityInfo, context?.Provider);
    }
    const builtIn = NormalizeBuiltInViewTypeName(this.Name);
    if (!builtIn) {
      return true;
    }
    return EvaluateMJDisplayAvailability(schema)[builtIn].Available;
  }

  public async EnsureAvailabilityData(_provider?: IMetadataProvider): Promise<void> {
    // Default no-op when availability is determined synchronously from schema/EntityInfo
  }
}

/**
 * Built-in schema-driven descriptor backed directly by `@memberjunction/display-core`'s
 * 13-modality {@link EvaluateDisplayAvailability} matrix (covering `Gantt`, `Graph`, `Hierarchy`, etc.).
 */
export class SchemaDrivenViewTypeDescriptor extends BaseViewTypeMetadataDescriptor {
  public readonly ViewTypeName: BuiltInViewTypeName;
  public readonly Name: BuiltInViewTypeDriverClass;
  public readonly DisplayName: string;
  public readonly Icon: string;
  public override readonly UsesCanonicalGridState: boolean;

  constructor(viewTypeName: BuiltInViewTypeName) {
    super();
    this.ViewTypeName = viewTypeName;
    this.Name = VIEW_TYPE_DRIVER_BY_NAME[viewTypeName];
    this.DisplayName = BUILT_IN_VIEW_TYPE_DISPLAY_NAMES[viewTypeName];
    this.Icon = BUILT_IN_VIEW_TYPE_ICONS[viewTypeName];
    this.UsesCanonicalGridState = viewTypeName === 'Grid';
  }

  public override IsAvailableFor(entity: EntityInfo, _provider?: IMetadataProvider): boolean {
    return this.IsAvailableForSchema(EntitySchemaAdapter.FromEntity(entity));
  }

  public override IsAvailableForSchema(
    schema: IDatasetSchema,
    _context?: ViewTypeAvailabilityContext,
  ): boolean {
    return EvaluateMJDisplayAvailability(schema)[this.ViewTypeName].Available;
  }
}

/** Creates default schema-driven descriptors for all 13 built-in ViewTypes. */
export function CreateBuiltInViewTypeDescriptors(): Map<BuiltInViewTypeDriverClass, SchemaDrivenViewTypeDescriptor> {
  const map = new Map<BuiltInViewTypeDriverClass, SchemaDrivenViewTypeDescriptor>();
  for (const name of BUILT_IN_VIEW_TYPE_NAMES) {
    const desc = new SchemaDrivenViewTypeDescriptor(name);
    map.set(desc.Name, desc);
  }
  return map;
}

const DEFAULT_BUILT_IN_DESCRIPTORS = CreateBuiltInViewTypeDescriptors();

/** Resolves the built-in schema-driven descriptor for any of the 13 ViewType names or DriverClasses. */
export function GetBuiltInSchemaDescriptor(
  driverClassOrName: string,
): SchemaDrivenViewTypeDescriptor | null {
  const builtIn = NormalizeBuiltInViewTypeName(driverClassOrName);
  if (!builtIn) {
    return null;
  }
  return DEFAULT_BUILT_IN_DESCRIPTORS.get(VIEW_TYPE_DRIVER_BY_NAME[builtIn]) ?? null;
}

/** Pair linking an `MJ: View Types` metadata row with its resolved descriptor. */
export interface ViewTypeMetadataRow<TDescriptor extends IViewTypeMetadataDescriptor = IViewTypeMetadataDescriptor> {
  /** Metadata row from `MJ: View Types`. */
  ViewType: MJViewTypeEntity;
  /** Resolved descriptor matching `ViewType.DriverClass`. */
  Descriptor: TDescriptor;
}

/** Function resolving a descriptor instance for a given `DriverClass` key. */
export type ViewTypeDescriptorResolver<TDescriptor extends IViewTypeMetadataDescriptor = IViewTypeMetadataDescriptor> = (
  driverClass: string
) => TDescriptor | null;

/**
 * Framework-agnostic L2 registry for `MJ: View Types` metadata and schema-driven availability
 * evaluation across all 13 display modalities (`Grid`, `Cards`, `Kanban`, `Chart`, `Pivot`,
 * `Timeline`, `Gantt`, `Calendar`, `Map`, `Cluster`, `TagCloud`, `Graph`, `Hierarchy`).
 */
export class ViewTypeRegistryCore extends BaseEngine<ViewTypeRegistryCore> {
  private _viewTypes: MJViewTypeEntity[] = [];

  /** Returns the global singleton instance. */
  public static get Instance(): ViewTypeRegistryCore {
    return super.getInstance<ViewTypeRegistryCore>();
  }

  /** Loads active `MJ: View Types` rows ordered by `Sequence ASC`. */
  public async Config(
    forceRefresh?: boolean,
    contextUser?: UserInfo,
    provider?: IMetadataProvider
  ): Promise<void> {
    const configs: Partial<BaseEnginePropertyConfig>[] = [
      {
        Type: 'entity',
        EntityName: 'MJ: View Types',
        PropertyName: '_viewTypes',
        Filter: 'IsActive = 1',
        OrderBy: 'Sequence ASC',
        CacheLocal: true,
      },
    ];
    await this.Load(configs, provider ?? Metadata.Provider, forceRefresh, contextUser);
  }

  /** Active view-type metadata rows ordered by `Sequence`. */
  public get ViewTypes(): MJViewTypeEntity[] {
    return this._viewTypes;
  }

  /**
   * Resolves a pure metadata descriptor from `MJGlobal.Instance.ClassFactory` by `DriverClass`.
   */
  public GetDescriptor(driverClass: string): BaseViewTypeMetadataDescriptor | null {
    if (!driverClass) {
      return null;
    }
    const registrations = MJGlobal.Instance.ClassFactory.GetAllRegistrations(
      BaseViewTypeMetadataDescriptor,
      driverClass
    );
    if (registrations.length === 0) {
      return null;
    }
    const descriptor = MJGlobal.Instance.ClassFactory.CreateInstance<BaseViewTypeMetadataDescriptor>(
      BaseViewTypeMetadataDescriptor,
      driverClass
    );
    if (!descriptor || descriptor.Name !== driverClass) {
      return null;
    }
    return descriptor;
  }

  /**
   * Resolves a ClassFactory-registered descriptor if present, falling back to the built-in
   * 13-modality {@link SchemaDrivenViewTypeDescriptor}.
   */
  public GetDescriptorOrBuiltIn(driverClass: string): BaseViewTypeMetadataDescriptor | null {
    return this.GetDescriptor(driverClass) ?? GetBuiltInSchemaDescriptor(driverClass);
  }

  /** Returns all available metadata descriptors for `entity` in metadata `Sequence` order. */
  public GetAvailableViewTypes(
    entity: EntityInfo | null | undefined,
    provider?: IMetadataProvider
  ): IViewTypeMetadataDescriptor[] {
    return this.GetAvailableViewTypeRows(entity, provider).map((entry) => entry.Descriptor);
  }

  /** Returns available `ViewType` rows paired with their resolved descriptors for `entity`. */
  public GetAvailableViewTypeRows(
    entity: EntityInfo | null | undefined,
    provider?: IMetadataProvider
  ): ViewTypeMetadataRow<BaseViewTypeMetadataDescriptor>[] {
    return ViewTypeRegistryCore.ResolveAvailableRows(
      this._viewTypes,
      entity,
      (driverClass) => this.GetDescriptor(driverClass),
      provider
    );
  }

  /**
   * Evaluates availability dynamically for any {@link IDatasetSchema} (Entity, Query, or Runtime)
   * across all 13 built-in View Types using `@memberjunction/display-core`.
   */
  public EvaluateAvailabilityForSchema(
    schema: IDatasetSchema,
    _context?: ViewTypeAvailabilityContext,
  ): DisplayAvailabilityMap {
    return EvaluateMJDisplayAvailability(schema);
  }

  /**
   * Evaluates whether a specific ViewType (by Name or DriverClass) is available for `schema`.
   */
  public IsAvailableFor(
    schema: IDatasetSchema | null | undefined,
    viewTypeNameOrDriverClass: string,
    context?: ViewTypeAvailabilityContext,
  ): boolean {
    if (!schema || !viewTypeNameOrDriverClass) {
      return false;
    }
    const builtIn = NormalizeBuiltInViewTypeName(viewTypeNameOrDriverClass);
    const lookupKey = builtIn ? VIEW_TYPE_DRIVER_BY_NAME[builtIn] : viewTypeNameOrDriverClass;
    const descriptor = this.GetDescriptorOrBuiltIn(lookupKey);
    if (!descriptor) {
      return false;
    }
    return descriptor.IsAvailableForSchema
      ? descriptor.IsAvailableForSchema(schema, context)
      : EvaluateMJDisplayAvailability(schema)[builtIn ?? 'Grid'].Available;
  }

  /**
   * Returns available descriptors for any {@link IDatasetSchema} (Entity, Query, or Runtime),
   * falling back to all 13 built-in schema-driven descriptors when no `MJ: View Types` rows are loaded.
   */
  public GetAvailableViewTypesForSchema(
    schema: IDatasetSchema | null | undefined,
    context?: ViewTypeAvailabilityContext,
  ): IViewTypeMetadataDescriptor[] {
    if (!schema) {
      return [];
    }
    if (this._viewTypes.length === 0) {
      const availability = EvaluateMJDisplayAvailability(schema);
      return BUILT_IN_VIEW_TYPE_NAMES
        .filter((name) => availability[name].Available)
        .map((name) => GetBuiltInSchemaDescriptor(name))
        .filter((d): d is SchemaDrivenViewTypeDescriptor => d !== null);
    }
    return this.GetAvailableViewTypeRowsForSchema(schema, context).map((entry) => entry.Descriptor);
  }

  /**
   * Returns available `MJ: View Types` rows paired with resolved descriptors for any {@link IDatasetSchema}.
   */
  public GetAvailableViewTypeRowsForSchema(
    schema: IDatasetSchema | null | undefined,
    context?: ViewTypeAvailabilityContext,
  ): ViewTypeMetadataRow<BaseViewTypeMetadataDescriptor>[] {
    return ViewTypeRegistryCore.ResolveAvailableRowsForSchema(
      this._viewTypes,
      schema,
      (driverClass) => this.GetDescriptorOrBuiltIn(driverClass),
      context,
    );
  }

  /** Awaits `EnsureAvailabilityData` once per unique `DriverClass` across loaded view types. */
  public async EnsureAvailabilityData(provider?: IMetadataProvider): Promise<void> {
    await ViewTypeRegistryCore.PrepareAvailabilityData(
      this._viewTypes,
      (driverClass) => this.GetDescriptor(driverClass),
      provider
    );
  }

  /**
   * Pure filtering/ordering helper preserving backward compatibility for `EntityInfo` callers.
   */
  public static ResolveAvailableRows<TDescriptor extends IViewTypeMetadataDescriptor>(
    rows: readonly MJViewTypeEntity[],
    entity: EntityInfo | null | undefined,
    resolver: ViewTypeDescriptorResolver<TDescriptor>,
    provider?: IMetadataProvider
  ): ViewTypeMetadataRow<TDescriptor>[] {
    if (!entity || !rows || rows.length === 0) {
      return [];
    }

    const available: ViewTypeMetadataRow<TDescriptor>[] = [];
    for (const row of rows) {
      if (row.IsActive === false) {
        continue;
      }
      const descriptor = resolver(row.DriverClass);
      if (descriptor && descriptor.IsAvailableFor(entity, provider)) {
        available.push({ ViewType: row, Descriptor: descriptor });
      }
    }
    return available;
  }

  /**
   * Pure schema-driven filtering/ordering helper evaluating `IsAvailableForSchema(schema, context)`
   * (with fallback to `EvaluateDisplayAvailability` / `IsAvailableFor(entity)`).
   */
  public static ResolveAvailableRowsForSchema<TDescriptor extends IViewTypeMetadataDescriptor>(
    rows: readonly MJViewTypeEntity[],
    schema: IDatasetSchema | null | undefined,
    resolver: ViewTypeDescriptorResolver<TDescriptor>,
    context?: ViewTypeAvailabilityContext,
  ): ViewTypeMetadataRow<TDescriptor>[];
  public static ResolveAvailableRowsForSchema(
    rows: readonly MJViewTypeEntity[],
    schema: IDatasetSchema | null | undefined,
    resolver?: ViewTypeDescriptorResolver<BaseViewTypeMetadataDescriptor>,
    context?: ViewTypeAvailabilityContext,
  ): ViewTypeMetadataRow<BaseViewTypeMetadataDescriptor>[];
  public static ResolveAvailableRowsForSchema(
    rows: readonly MJViewTypeEntity[],
    schema: IDatasetSchema | null | undefined,
    resolver?: ViewTypeDescriptorResolver<IViewTypeMetadataDescriptor>,
    context?: ViewTypeAvailabilityContext,
  ): ViewTypeMetadataRow<IViewTypeMetadataDescriptor>[] {
    if (!schema || !rows || rows.length === 0) {
      return [];
    }

    const available: ViewTypeMetadataRow<IViewTypeMetadataDescriptor>[] = [];
    for (const row of rows) {
      if (row.IsActive === false) {
        continue;
      }
      const descriptor = resolver
        ? resolver(row.DriverClass)
        : GetBuiltInSchemaDescriptor(row.DriverClass);
      if (!descriptor) {
        continue;
      }
      const isAvailable = descriptor.IsAvailableForSchema
        ? descriptor.IsAvailableForSchema(schema, context)
        : IsMJDatasetSchema(schema) && schema.EntityInfo
          ? descriptor.IsAvailableFor(schema.EntityInfo, context?.Provider)
          : (() => {
              const builtIn = NormalizeBuiltInViewTypeName(row.DriverClass);
              return builtIn ? EvaluateMJDisplayAvailability(schema)[builtIn].Available : true;
            })();
      if (isAvailable) {
        available.push({ ViewType: row, Descriptor: descriptor });
      }
    }
    return available;
  }

  /**
   * Pure async preparation helper invoking `EnsureAvailabilityData` at most once per unique `DriverClass`.
   */
  public static async PrepareAvailabilityData<TDescriptor extends IViewTypeMetadataDescriptor>(
    rows: readonly MJViewTypeEntity[],
    resolver: ViewTypeDescriptorResolver<TDescriptor>,
    provider?: IMetadataProvider
  ): Promise<void> {
    if (!rows || rows.length === 0) {
      return;
    }

    const prepared = new Set<string>();
    await Promise.all(
      rows.map(async (row) => {
        if (!row.DriverClass || prepared.has(row.DriverClass)) {
          return;
        }
        prepared.add(row.DriverClass);
        const descriptor = resolver(row.DriverClass);
        if (descriptor?.EnsureAvailabilityData) {
          try {
            await descriptor.EnsureAvailabilityData(provider);
          } catch {
            // Leave descriptor unavailable if its preload fails
          }
        }
      })
    );
  }
}
