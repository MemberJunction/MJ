import {
  BaseEngine,
  BaseEnginePropertyConfig,
  EntityInfo,
  IMetadataProvider,
  Metadata,
  UserInfo,
} from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { MJViewTypeEntity } from '@memberjunction/core-entities';
import type { IViewTypeMetadataDescriptor } from '../types/view-metadata.types.js';

/**
 * Abstract L0 base class for framework-agnostic view-type metadata descriptors.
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

  public async EnsureAvailabilityData(_provider?: IMetadataProvider): Promise<void> {
    // Default no-op when availability is determined synchronously from EntityInfo
  }
}

/**
 * Pair linking an `MJ: View Types` metadata row with its resolved descriptor.
 */
export interface ViewTypeMetadataRow<TDescriptor extends IViewTypeMetadataDescriptor = IViewTypeMetadataDescriptor> {
  /** Metadata row from `MJ: View Types`. */
  ViewType: MJViewTypeEntity;
  /** Resolved descriptor matching `ViewType.DriverClass`. */
  Descriptor: TDescriptor;
}

/**
 * Function resolving a descriptor instance for a given `DriverClass` key.
 */
export type ViewTypeDescriptorResolver<TDescriptor extends IViewTypeMetadataDescriptor = IViewTypeMetadataDescriptor> = (
  driverClass: string
) => TDescriptor | null;

/**
 * Framework-agnostic L0 registry for `MJ: View Types` metadata and availability filtering.
 *
 * Provides both:
 * - Pure static helpers (`ResolveAvailableRows`, `PrepareAvailabilityData`) for stateless/unit-test usage
 *   and for UI-layer wrappers such as Angular's `ViewTypeEngine`.
 * - A `BaseEngine` singleton (`ViewTypeRegistryCore.Instance`) that loads active `MJ: View Types` rows
 *   and resolves descriptors registered on `BaseViewTypeMetadataDescriptor`.
 */
export class ViewTypeRegistryCore extends BaseEngine<ViewTypeRegistryCore> {
  private _viewTypes: MJViewTypeEntity[] = [];

  /**
   * Returns the global singleton instance.
   */
  public static get Instance(): ViewTypeRegistryCore {
    return super.getInstance<ViewTypeRegistryCore>();
  }

  /**
   * Loads active `MJ: View Types` rows ordered by `Sequence ASC`.
   */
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

  /**
   * Active view-type metadata rows ordered by `Sequence`.
   */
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
   * Returns all available metadata descriptors for `entity` in metadata `Sequence` order.
   */
  public GetAvailableViewTypes(
    entity: EntityInfo | null | undefined,
    provider?: IMetadataProvider
  ): IViewTypeMetadataDescriptor[] {
    return this.GetAvailableViewTypeRows(entity, provider).map((entry) => entry.Descriptor);
  }

  /**
   * Returns available `ViewType` rows paired with their resolved descriptors for `entity`.
   */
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
   * Awaits `EnsureAvailabilityData` once per unique `DriverClass` across loaded view types.
   */
  public async EnsureAvailabilityData(provider?: IMetadataProvider): Promise<void> {
    await ViewTypeRegistryCore.PrepareAvailabilityData(
      this._viewTypes,
      (driverClass) => this.GetDescriptor(driverClass),
      provider
    );
  }

  /**
   * Pure filtering/ordering helper shared by L0 and framework-specific engines.
   * Preserves `rows` sequence order, ignores inactive rows, and keeps only rows whose
   * resolved descriptor returns `true` for `IsAvailableFor(entity, provider)`.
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
   * Pure async preparation helper that invokes `EnsureAvailabilityData` at most once per
   * unique `DriverClass`, isolating individual descriptor preload failures.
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
