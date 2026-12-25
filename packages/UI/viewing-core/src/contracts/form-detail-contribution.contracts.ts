import type { CompositeKey, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RequiresSubclass } from '@memberjunction/global';
import type {
  DisplayRecord,
  GridDetailFormContributionPanelConfig,
  GridDetailFormContributionSource,
} from '@memberjunction/display-core';

/** ClassFactory registration key resolved by Grid Master-Detail hosts to list and mount form contributions without circular dependencies. */
export const FORM_DETAIL_CONTRIBUTION_DRIVER_KEY = 'FormDetailContributionDriver';

/** Visual category badge rendered in the Form Contribution picker and detail header. */
export type FormDetailContributionCategoryBadge =
  | 'BizApps Panel'
  | 'Overview'
  | 'Custom Widget'
  | 'Global Wildcard'
  | 'Form Panel';

/** Lightweight metadata describing a form contribution eligible for Grid Master-Detail embedding. */
export interface FormDetailContributionDescriptor {
  readonly ContributionKey: string;
  readonly RegistrationKey?: string;
  readonly RowId?: string;
  readonly Source: GridDetailFormContributionSource;
  readonly Title: string;
  readonly Icon: string;
  readonly Slot: string;
  readonly CategoryBadge: FormDetailContributionCategoryBadge;
  readonly RelatedEntity?: string;
  readonly DetailEligible: boolean;
  readonly IsWildcard: boolean;
}

/** Normalized record-navigation event emitted by an embedded form contribution panel. */
export interface FormDetailNavigationEvent {
  readonly EntityName: string;
  readonly RecordKey: string;
  readonly PrimaryKeyField?: string;
  readonly PrimaryKey?: CompositeKey;
}

/** Request payload passed to {@link BaseFormDetailContributionDriver.MountContribution}. */
export interface FormDetailContributionMountRequest<TRecord extends DisplayRecord = DisplayRecord> {
  readonly EntityName: string;
  readonly RowKey: string;
  readonly RawRecord: TRecord;
  readonly Provider: IMetadataProvider;
  readonly ContextUser?: UserInfo;
  readonly PanelConfig: GridDetailFormContributionPanelConfig;
  readonly OnNavigate?: (event: FormDetailNavigationEvent) => void;
  readonly OnRowCountChange?: (rowCount: number) => void;
}

/** Lifecycle handle returned by {@link BaseFormDetailContributionDriver.MountContribution}. */
export interface FormDetailContributionMountHandle {
  readonly Destroy: () => void;
  readonly UpdateRecord: (rawRecord: DisplayRecord, rowKey: string) => Promise<void>;
}

/**
 * Decoupled abstract ClassFactory driver contract bridging L2/L3 Grid Master-Detail surfaces
 * (`@memberjunction/ng-data-viewer`, `@memberjunction/ng-entity-viewer`) with higher-layer
 * form contribution hosts (`@memberjunction/ng-base-forms`) with zero circular dependencies.
 *
 * Mirrors MJ's `BaseRecordDrawerDriver` / `RECORD_DRAWER_DRIVER_KEY` pattern.
 */
@RequiresSubclass()
export abstract class BaseFormDetailContributionDriver<THost = unknown> {
  public abstract ListContributionsForEntity(
    entityName: string,
    provider: IMetadataProvider,
    contextUser?: UserInfo,
  ): Promise<FormDetailContributionDescriptor[]>;

  public abstract MountContribution(
    host: THost,
    request: FormDetailContributionMountRequest,
  ): Promise<FormDetailContributionMountHandle>;
}
