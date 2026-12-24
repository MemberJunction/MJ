import type { CompositeKey, EntityInfo, FilterDescriptor, IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { IDatasetSchema } from '@memberjunction/display-core';

/**
 * Runtime field or JSON value handled by L0 viewing primitives.
 * Derived from `FilterDescriptor['value']` for structural parity with `@memberjunction/core`.
 */
export type ViewingFieldValue = FilterDescriptor['value'];

/**
 * Plain entity data row keyed by field name (`ResultType: 'simple'` or `BaseEntity.GetAll()` snapshot).
 * Derived from `CompositeKey.FromEntityRecord` for zero-cast compatibility with `@memberjunction/core`.
 */
export type ViewingRecord = Parameters<typeof CompositeKey.FromEntityRecord>[1];

/**
 * Column pinning side for tabular view layouts.
 */
export type ViewColumnPinned = 'left' | 'right' | null;

/**
 * Sort direction for server-side or client-side sorting.
 */
export type SortDirection = 'asc' | 'desc' | null;

/**
 * Sort state for a single column/field.
 */
export interface SortState {
  /** Field name to sort by. */
  field: string; // case-violation-ok-legacy-back-compat: public input/state shape shared with ViewGridSortSetting
  /** Sort direction (`'asc'`, `'desc'`, or `null`). */
  direction: SortDirection; // case-violation-ok-legacy-back-compat: public input/state shape shared with ViewGridSortSetting
}

/**
 * Pagination state tracked by a viewing host.
 */
export interface PaginationState {
  /** Zero-based current page index. */
  currentPage: number; // case-violation-ok-legacy-back-compat: public state shape shared across ng-entity-viewer hosts
  /** Number of rows per page. */
  pageSize: number; // case-violation-ok-legacy-back-compat: public state shape shared across ng-entity-viewer hosts
  /** Total matching records reported by the server or local set. */
  totalRecords: number; // case-violation-ok-legacy-back-compat: public state shape shared across ng-entity-viewer hosts
  /** Whether additional rows exist beyond the loaded window. */
  hasMore: boolean; // case-violation-ok-legacy-back-compat: public state shape shared across ng-entity-viewer hosts
  /** Whether a page request is currently in flight. */
  isLoading: boolean; // case-violation-ok-legacy-back-compat: public state shape shared across ng-entity-viewer hosts
}

/**
 * Field display type used by card template generation and formatting.
 */
export type CardFieldType = 'number' | 'boolean' | 'text' | 'date';

/**
 * Semantic color category for status/category pills.
 */
export type PillColorType = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

/**
 * Metadata for a field rendered inside a card.
 */
export interface CardDisplayField {
  /** Entity field name. */
  name: string; // case-violation-ok-legacy-back-compat: serialized card template JSON field name
  /** Display type for smart rendering. */
  type: CardFieldType; // case-violation-ok-legacy-back-compat: serialized card template JSON field name
  /** Human-readable field label. */
  label: string; // case-violation-ok-legacy-back-compat: serialized card template JSON field name
}

/**
 * Auto-generated or host-supplied card layout template.
 */
export interface CardTemplate {
  /** Ordered field names combined into the card title. */
  titleFields: string[]; // case-violation-ok-legacy-back-compat: serialized card template JSON field name
  /** Optional subtitle field name. */
  subtitleField: string | null; // case-violation-ok-legacy-back-compat: serialized card template JSON field name
  /** Optional description/notes field name. */
  descriptionField: string | null; // case-violation-ok-legacy-back-compat: serialized card template JSON field name
  /** Up to four secondary display fields. */
  displayFields: CardDisplayField[]; // case-violation-ok-legacy-back-compat: serialized card template JSON field name
  /** Thumbnail field names in priority order. */
  thumbnailFields: string[]; // case-violation-ok-legacy-back-compat: serialized card template JSON field name
  /** Optional badge/priority field name. */
  badgeField: string | null; // case-violation-ok-legacy-back-compat: serialized card template JSON field name
}

/**
 * Optional runtime context passed when evaluating view-type availability against an {@link IDatasetSchema}.
 */
export interface ViewTypeAvailabilityContext {
  /** Owning metadata provider (multi-provider safe). */
  Provider?: IMetadataProvider;
  /** Active user whose permissions/FLS apply during availability evaluation. */
  User?: UserInfo;
}

/**
 * Framework-agnostic view-type metadata descriptor contract.
 * Decoupled from Angular `Type<unknown>` and `EventEmitter` so L0/L2/Node/React/Angular hosts
 * can evaluate view-type metadata, capabilities, and schema availability uniformly across all 13 modalities.
 */
export interface IViewTypeMetadataDescriptor {
  /** Stable internal key matching `MJ: View Types.DriverClass` (e.g. `'GridViewType'`). */
  readonly Name: string;
  /** User-facing label shown in view-type switchers (e.g. `'Grid'`). */
  readonly DisplayName: string;
  /** Icon class shown in view-type switchers (e.g. `'fa-solid fa-table'`). */
  readonly Icon: string;
  /** When true, this view type's grid state maps to canonical `UserView.GridState`. */
  readonly UsesCanonicalGridState?: boolean;
  /** When true, this view type renders its own export affordance. */
  readonly ProvidesOwnExport?: boolean;
  /** Decides whether this view type is available for `entity`. */
  IsAvailableFor(entity: EntityInfo, provider?: IMetadataProvider): boolean;
  /** Optional schema-driven availability check covering Entity, Query, and Runtime datasets. */
  IsAvailableForSchema?(schema: IDatasetSchema, context?: ViewTypeAvailabilityContext): boolean;
  /** Optional async preload hook run before evaluating `IsAvailableFor`. */
  EnsureAvailabilityData?(provider?: IMetadataProvider): Promise<void>;
}

/**
 * Alias for framework-agnostic view-type metadata descriptors.
 */
export type ViewTypeMetadata = IViewTypeMetadataDescriptor;
