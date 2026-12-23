import type { Type } from '@angular/core';
import {
  BUILT_IN_VIEW_TYPE_NAMES,
  NormalizeBuiltInViewTypeName,
  VIEW_TYPE_DRIVER_BY_NAME,
  type BuiltInViewTypeDriverClass,
  type BuiltInViewTypeName,
  type IDatasetSchema,
} from '@memberjunction/display-core';
import { MJGlobal, RequiresSubclass } from '@memberjunction/global';
import { EvaluateMJDisplayAvailability } from '@memberjunction/viewing-core';
import type {
  DataViewAvailabilityContext,
  DataViewTypeOption,
  IDataRenderer,
  IDataViewTypeDescriptor,
  ViewTypeRowLike,
} from '../contracts/data-renderer.contracts';
import {
  GetEffectiveViewTypeRows,
  IsViewTypeEnabled,
  ResolveViewTypeId,
  ResolveViewTypeNameFromKey,
} from '../helpers/display-config.helper';
import { CalendarDataRendererComponent } from '../renderers/calendar-data-renderer.component';
import { CardsDataRendererComponent } from '../renderers/cards-data-renderer.component';
import { ChartDataRendererComponent } from '../renderers/chart-data-renderer.component';
import { ClusterDataRendererComponent } from '../renderers/cluster-data-renderer.component';
import { GanttDataRendererComponent } from '../renderers/gantt-data-renderer.component';
import { GraphDataRendererComponent } from '../renderers/graph-data-renderer.component';
import { GridDataRendererComponent } from '../renderers/grid-data-renderer.component';
import { HierarchyDataRendererComponent } from '../renderers/hierarchy-data-renderer.component';
import { KanbanDataRendererComponent } from '../renderers/kanban-data-renderer.component';
import { MapDataRendererComponent } from '../renderers/map-data-renderer.component';
import { PivotDataRendererComponent } from '../renderers/pivot-data-renderer.component';
import { TagCloudDataRendererComponent } from '../renderers/tag-cloud-data-renderer.component';
import { TimelineDataRendererComponent } from '../renderers/timeline-data-renderer.component';

/**
 * Abstract ClassFactory base class for registering custom `IDataViewTypeDescriptor` plugins.
 */
@RequiresSubclass()
export abstract class BaseDataViewTypeDescriptor implements IDataViewTypeDescriptor {
  public abstract readonly ViewTypeName: BuiltInViewTypeName | string;
  public abstract readonly DriverClass: BuiltInViewTypeDriverClass | string;
  public abstract readonly DisplayName: string;
  public abstract readonly Icon: string;
  public abstract readonly Sequence: number;
  public abstract readonly RendererComponent: Type<IDataRenderer<unknown>>;
  public readonly RequiresAllRecords: boolean = false;
  public readonly ProvidesOwnExport: boolean = false;
  public readonly UsesCanonicalGridState: boolean = false;

  public IsAvailableForSchema(
    schema: IDatasetSchema | null | undefined,
    _context?: DataViewAvailabilityContext,
  ): boolean {
    if (!schema) {
      return this.ViewTypeName === 'Grid';
    }
    const builtIn = NormalizeBuiltInViewTypeName(this.ViewTypeName);
    if (!builtIn) {
      return true;
    }
    return EvaluateMJDisplayAvailability(schema)[builtIn].Available;
  }
}

interface BuiltInDescriptorMeta {
  DisplayName: string;
  Icon: string;
  Sequence: number;
  Component: Type<IDataRenderer<unknown>>;
  RequiresAllRecords?: boolean;
  UsesCanonicalGridState?: boolean;
}

const BUILT_IN_META: Readonly<Record<BuiltInViewTypeName, BuiltInDescriptorMeta>> = {
  Grid: {
    DisplayName: 'Grid',
    Icon: 'fa-solid fa-table',
    Sequence: 10,
    Component: GridDataRendererComponent as Type<IDataRenderer<unknown>>,
    UsesCanonicalGridState: true,
  },
  Cards: {
    DisplayName: 'Cards',
    Icon: 'fa-solid fa-grip',
    Sequence: 20,
    Component: CardsDataRendererComponent as Type<IDataRenderer<unknown>>,
  },
  Timeline: {
    DisplayName: 'Timeline',
    Icon: 'fa-solid fa-timeline',
    Sequence: 30,
    Component: TimelineDataRendererComponent as Type<IDataRenderer<unknown>>,
  },
  Gantt: {
    DisplayName: 'Gantt',
    Icon: 'fa-solid fa-chart-gantt',
    Sequence: 35,
    Component: GanttDataRendererComponent as Type<IDataRenderer<unknown>>,
    RequiresAllRecords: true,
  },
  Map: {
    DisplayName: 'Map',
    Icon: 'fa-solid fa-map-location-dot',
    Sequence: 40,
    Component: MapDataRendererComponent as Type<IDataRenderer<unknown>>,
    RequiresAllRecords: true,
  },
  Calendar: {
    DisplayName: 'Calendar',
    Icon: 'fa-solid fa-calendar-days',
    Sequence: 45,
    Component: CalendarDataRendererComponent as Type<IDataRenderer<unknown>>,
    RequiresAllRecords: true,
  },
  Cluster: {
    DisplayName: 'Cluster',
    Icon: 'fa-solid fa-circle-nodes',
    Sequence: 50,
    Component: ClusterDataRendererComponent as Type<IDataRenderer<unknown>>,
    RequiresAllRecords: true,
  },
  TagCloud: {
    DisplayName: 'Tag Cloud',
    Icon: 'fa-solid fa-tags',
    Sequence: 60,
    Component: TagCloudDataRendererComponent as Type<IDataRenderer<unknown>>,
    RequiresAllRecords: true,
  },
  Kanban: {
    DisplayName: 'Kanban',
    Icon: 'fa-solid fa-columns',
    Sequence: 70,
    Component: KanbanDataRendererComponent as Type<IDataRenderer<unknown>>,
    RequiresAllRecords: true,
  },
  Chart: {
    DisplayName: 'Chart',
    Icon: 'fa-solid fa-chart-column',
    Sequence: 80,
    Component: ChartDataRendererComponent as Type<IDataRenderer<unknown>>,
    RequiresAllRecords: true,
  },
  Pivot: {
    DisplayName: 'Pivot',
    Icon: 'fa-solid fa-table-cells',
    Sequence: 90,
    Component: PivotDataRendererComponent as Type<IDataRenderer<unknown>>,
    RequiresAllRecords: true,
  },
  Graph: {
    DisplayName: 'Graph',
    Icon: 'fa-solid fa-circle-nodes',
    Sequence: 100,
    Component: GraphDataRendererComponent as Type<IDataRenderer<unknown>>,
    RequiresAllRecords: true,
  },
  Hierarchy: {
    DisplayName: 'Hierarchy',
    Icon: 'fa-solid fa-sitemap',
    Sequence: 110,
    Component: HierarchyDataRendererComponent as Type<IDataRenderer<unknown>>,
    RequiresAllRecords: true,
  },
};

class BuiltInDataViewTypeDescriptor extends BaseDataViewTypeDescriptor {
  public readonly ViewTypeName: BuiltInViewTypeName;
  public readonly DriverClass: BuiltInViewTypeDriverClass;
  public readonly DisplayName: string;
  public readonly Icon: string;
  public readonly Sequence: number;
  public readonly RendererComponent: Type<IDataRenderer<unknown>>;
  public override readonly RequiresAllRecords: boolean;
  public override readonly UsesCanonicalGridState: boolean;

  constructor(name: BuiltInViewTypeName, meta: BuiltInDescriptorMeta) {
    super();
    this.ViewTypeName = name;
    this.DriverClass = VIEW_TYPE_DRIVER_BY_NAME[name];
    this.DisplayName = meta.DisplayName;
    this.Icon = meta.Icon;
    this.Sequence = meta.Sequence;
    this.RendererComponent = meta.Component;
    this.RequiresAllRecords = Boolean(meta.RequiresAllRecords);
    this.UsesCanonicalGridState = Boolean(meta.UsesCanonicalGridState);
  }
}

/** Ordered catalog of all 13 built-in L2A `IDataViewTypeDescriptor` instances. */
export const BUILTIN_DATA_VIEW_DESCRIPTORS: readonly IDataViewTypeDescriptor[] =
  BUILT_IN_VIEW_TYPE_NAMES.map(
    (name) => new BuiltInDataViewTypeDescriptor(name, BUILT_IN_META[name]),
  ).sort((a, b) => a.Sequence - b.Sequence);

const BUILTIN_BY_KEY = new Map<string, IDataViewTypeDescriptor>();
for (const desc of BUILTIN_DATA_VIEW_DESCRIPTORS) {
  BUILTIN_BY_KEY.set(desc.ViewTypeName.toLowerCase(), desc);
  BUILTIN_BY_KEY.set(desc.DriverClass.toLowerCase(), desc);
}

/**
 * L2A registry resolving all 13 built-in ViewType descriptors plus any custom
 * `BaseDataViewTypeDescriptor` plugins registered in `MJGlobal.Instance.ClassFactory`.
 */
export class DataViewTypeRegistry {
  /** Resolves a descriptor by `MJ: View Types` UUID, canonical ViewType name (`'Gantt'`), or `DriverClass` (`'GanttViewType'`). */
  public static GetDescriptor(
    nameOrDriverClassOrId: string | null | undefined,
    viewTypes?: readonly ViewTypeRowLike[] | null,
  ): IDataViewTypeDescriptor | null {
    if (!nameOrDriverClassOrId) {
      return null;
    }
    const trimmed = nameOrDriverClassOrId.trim();
    const resolvedName = ResolveViewTypeNameFromKey(trimmed, viewTypes);
    const builtInName = NormalizeBuiltInViewTypeName(resolvedName);
    const driverKey = builtInName ? VIEW_TYPE_DRIVER_BY_NAME[builtInName] : resolvedName;

    const regs = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseDataViewTypeDescriptor, driverKey);
    if (regs.length > 0) {
      const custom = MJGlobal.Instance.ClassFactory.CreateInstance<BaseDataViewTypeDescriptor>(
        BaseDataViewTypeDescriptor,
        driverKey,
      );
      if (custom && custom.RendererComponent) {
        return custom;
      }
    }

    return (
      BUILTIN_BY_KEY.get(trimmed.toLowerCase()) ??
      BUILTIN_BY_KEY.get(resolvedName.toLowerCase()) ??
      BUILTIN_BY_KEY.get(driverKey.toLowerCase()) ??
      null
    );
  }

  /** Returns all 13 built-in descriptors plus any extra descriptors supplied by the caller. */
  public static GetAllDescriptors(
    extraDescriptors?: readonly IDataViewTypeDescriptor[],
  ): IDataViewTypeDescriptor[] {
    const byDriver = new Map<string, IDataViewTypeDescriptor>();
    for (const desc of BUILTIN_DATA_VIEW_DESCRIPTORS) {
      byDriver.set(desc.DriverClass.toLowerCase(), desc);
    }
    for (const desc of extraDescriptors ?? []) {
      byDriver.set(desc.DriverClass.toLowerCase(), desc);
    }
    return Array.from(byDriver.values()).sort((a, b) => a.Sequence - b.Sequence);
  }

  /**
   * Evaluates schema availability + `enabledViewTypeIds` filtering and returns ordered switcher options.
   */
  public static GetAvailableOptions(
    schema: IDatasetSchema | null | undefined,
    context?: DataViewAvailabilityContext,
    extraDescriptors?: readonly IDataViewTypeDescriptor[],
  ): DataViewTypeOption[] {
    const descriptors = this.GetAllDescriptors(extraDescriptors);
    const viewTypeRows = GetEffectiveViewTypeRows(context?.ViewTypes);
    const availability = schema ? EvaluateMJDisplayAvailability(schema) : null;
    const options: DataViewTypeOption[] = [];

    for (const desc of descriptors) {
      const resolvedId =
        ResolveViewTypeId(desc.DriverClass, viewTypeRows) !== desc.DriverClass
          ? ResolveViewTypeId(desc.DriverClass, viewTypeRows)
          : ResolveViewTypeId(desc.ViewTypeName, viewTypeRows);
      if (
        !IsViewTypeEnabled(
          context?.EnabledViewTypeIds,
          resolvedId,
          desc.ViewTypeName,
          desc.DriverClass,
          viewTypeRows,
        )
      ) {
        continue;
      }
      const isAvailable = desc.IsAvailableForSchema(schema, context);
      if (!isAvailable) {
        continue;
      }
      const builtIn = NormalizeBuiltInViewTypeName(desc.ViewTypeName);
      const reason = builtIn && availability ? availability[builtIn].Reason : undefined;
      options.push({
        ViewTypeId: resolvedId,
        ViewTypeName: desc.ViewTypeName,
        DriverClass: desc.DriverClass,
        DisplayName: desc.DisplayName,
        Icon: desc.Icon,
        Sequence: desc.Sequence,
        Descriptor: desc,
        UnavailableReason: reason,
      });
    }

    return options;
  }
}

/** Tree-shaking guard ensuring all 13 built-in renderer classes stay bundled. */
export function LoadDataViewTypeDescriptors(): void {
  void BUILTIN_DATA_VIEW_DESCRIPTORS;
}
