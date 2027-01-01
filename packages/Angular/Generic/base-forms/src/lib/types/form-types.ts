import type { BaseEntity } from '@memberjunction/core';
import { ValidationErrorInfo } from '@memberjunction/global';

/**
 * Host-supplied callback for switching between the entity's default (custom) form
 * and its CodeGen standard form when a standard alternative exists.
 */
export interface FormModeSwitch {
  Mode: 'default' | 'standard';
  Switch: (mode: 'default' | 'standard') => boolean;
}

/**
 * Width mode for the form panels container.
 * - 'centered': Max-width constrained and centered (default, good for readability)
 * - 'full-width': No max-width constraint, uses full available width
 */
export type FormWidthMode = 'centered' | 'full-width';

/**
 * Variant for collapsible panel styling.
 * - 'default': Standard white card with accent border
 * - 'related-entity': Blue-accented card for related entity grid sections
 * - 'inherited': Purple-accented card for IS-A inherited field sections
 */
export type PanelVariant = 'default' | 'related-entity' | 'inherited';

/**
 * Information about a section within the form.
 * Used to initialize and track section state.
 *
 * @template M Optional metadata type for custom per-section data
 */
export interface FormSectionInfo<M = unknown> {
  /** Unique key for this section (used in state persistence) */
  SectionKey: string;
  /** Display name shown in the panel header */
  SectionName: string;
  /** Whether the section starts expanded. Default: true for field sections, false for related entities */
  IsExpanded: boolean;
  /** Row count for related entity sections (shown as badge) */
  RowCount?: number;
  /** Custom metadata attached to this section */
  Metadata?: M;
  /** Panel variant for styling */
  Variant?: PanelVariant;
  /** Font Awesome icon class for the section header */
  Icon?: string;
  /**
   * If set, indicates this section contains fields inherited from a parent entity.
   * The value is the parent entity name (e.g., "Products" for a Meeting IS-A Product).
   */
  InheritedFromEntity?: string;
}

/**
 * Event emitted when a panel drag-to-reorder operation starts.
 */
export interface PanelDragStartEvent {
  SectionKey: string;
  Event: DragEvent;
}

/**
 * Event emitted when a panel is dropped onto another panel for reordering.
 */
export interface PanelDropEvent {
  SourceSectionKey: string;
  TargetSectionKey: string;
}

/**
 * Context object passed from the form to all child components (panels, fields).
 * Eliminates the need for many individual @Input properties.
 *
 * Property names use camelCase to maintain structural compatibility with
 * {@link BaseFormContext} from `@memberjunction/ng-base-forms`. This allows
 * BaseFormComponent.formContext to be passed directly to ng-forms components.
 */
export interface FormContext {
  /** Current search filter string for highlighting/filtering sections and fields */
  sectionFilter?: string;
  /** Whether to show fields that have empty values in read-only mode */
  showEmptyFields?: boolean;
  /**
   * When true, all fields show their validation errors regardless of touched state.
   * Set to true after a failed save attempt; reset on successful save or cancel.
   */
  showValidation?: boolean;
  /**
   * Validation errors from the most recent full-record Validate() call.
   * Fields filter by `ValidationErrorInfo.Source === FieldName` to find their errors.
   */
  validationErrors?: ValidationErrorInfo[];
  /**
   * Increments every time the form publishes a fresh set of `validationErrors` (each failed save).
   * A field compares it with the revision current when the user last edited it: an edit made AFTER
   * the failure means the user is addressing the error, so the field goes back to its own live
   * validation; an edit made BEFORE it must not hide an error the save just reported — which is what
   * happened to a server-side `ValidateAsync()` refusal on the very field the user had just typed in.
   */
  validationRevision?: number;
  /** Whether drag-and-drop section reordering is allowed. Read by panels to show/hide drag handles. */
  allowSectionReorder?: boolean;
  /**
   * When true, the form panel is mounted inside an already-framed Grid Master-Detail row.
   * `<mj-collapsible-panel>` renders cleanly frameless (no duplicate outer card border,
   * header bar, toggle chevron, or 600px inner scroll cap) and stays permanently expanded.
   */
  EmbeddedInDetailRow?: boolean;
  /**
   * Whether section headers may collapse/expand. When false, panels render
   * always-expanded with no toggle chevron. Read by collapsible panels.
   * Undefined / true means collapsible (the default).
   */
  collapsibleSections?: boolean;
  /**
   * Whether in-form record (FK) links are interactive. When false, FK values
   * render as plain text instead of clickable links — used by dialog/slide-in
   * surfaces so a modal context doesn't navigate the user away. Undefined /
   * true means links are live (the default).
   */
  enableRecordLinks?: boolean;
  /**
   * Whether inline in-app **app** chips (`Kind: 'app'` navigation) are interactive. Hosts whose
   * navigation handler only understands record events (inspector drawer, embedded detail panels)
   * set this false so app chips render inert instead of silently doing nothing. Undefined / true
   * means live (requires {@link enableRecordLinks} too).
   */
  enableAppLinks?: boolean;
  /**
   * Section-visibility rules, propagated from {@link EntityFormConfig}. Read by
   * every collapsible panel — including slot-injected `BaseFormPanel`s — so
   * per-instance show/hide applies uniformly across generated, custom, and
   * injected sections. `showRelatedEntities === false` hides related-entity
   * panels; `hiddenSectionKeys` / `visibleSectionKeys` (allow-list) target
   * specific section keys.
   */
  showRelatedEntities?: boolean;
  hiddenSectionKeys?: string[];
  visibleSectionKeys?: string[];
  /**
   * Fields a form contribution stands in for, so no section draws them. The panel that
   * made the claim renders at the top of the section that held the field.
   *
   * Field-level, where `hiddenSectionKeys` is section-level: one removes an input from
   * inside a card, the other removes the card.
   */
  claimedFieldNames?: string[];
  /**
   * Field names to omit from the form. A draft evaluation uses this to hide
   * cohort figures until the viewer submits.
   */
  hiddenFieldNames?: string[];
}

/**
 * Result of a form save operation.
 */
export interface FormSaveResult {
  /** Whether the save was successful */
  Success: boolean;
  /** Error message if save failed */
  ErrorMessage?: string;
  /** Number of milliseconds the save took */
  DurationMs?: number;
}

/**
 * Event emitted after a record is saved.
 */
export interface RecordSavedEvent {
  EntityName: string;
  RecordId: string;
  /** The display name of the saved record (for tab title updates, etc.) */
  RecordDisplayName?: string;
  Result: FormSaveResult;
}

/**
 * Event emitted after a saved record is reloaded from the database in place.
 */
export interface RecordRefreshedEvent {
  EntityName: string;
  Record: BaseEntity;
}

/**
 * Event emitted after a record is deleted.
 */
export interface RecordDeletedEvent {
  EntityName: string;
  RecordId: string;
}

/**
 * Event emitted when a record save fails.
 */
export interface RecordSaveFailedEvent {
  EntityName: string;
  ErrorMessage: string;
}

/**
 * Event emitted when a record delete fails.
 */
export interface RecordDeleteFailedEvent {
  EntityName: string;
  ErrorMessage: string;
}

/**
 * Event emitted when validation fails before save.
 */
export interface ValidationFailedEvent {
  EntityName: string;
  Errors: string[];
}

/**
 * Notification event emitted by BaseFormComponent.
 * The host application subscribes and maps to its own notification system (toasts, snackbars, etc.).
 */
export interface FormNotificationEvent {
  /** The notification message text */
  Message: string;
  /** Notification severity */
  Type: 'success' | 'error' | 'warning' | 'info';
  /** Duration in milliseconds the notification should display */
  Duration: number;
}

/**
 * Backward-compatible alias for FormContext.
 * Explorer's BaseFormComponent used this name; new code should use FormContext.
 */
export type BaseFormContext = FormContext;

/**
 * Creates a default FormContext with sensible defaults.
 */
export function CreateDefaultFormContext(): FormContext {
  return {
    sectionFilter: '',
    showEmptyFields: false,
    showValidation: false,
    validationErrors: []
  };
}

/** @deprecated Use {@link CreateDefaultFormContext}. */
export function createDefaultFormContext(): FormContext {
  return CreateDefaultFormContext();
}
