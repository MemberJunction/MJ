import { Component, Input, Output, EventEmitter, ChangeDetectionStrategy, ChangeDetectorRef, inject, OnChanges, SimpleChanges, OnDestroy, ElementRef, Renderer2, HostBinding, ViewChild } from '@angular/core';
import { Subscription } from 'rxjs';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { HtmlEditorComponent, HtmlEditorConfig, HtmlEditorContentChangeEvent, HtmlEditorPasteImageEvent } from '@memberjunction/ng-html-editor';
import { ViewToggleOption } from '@memberjunction/ng-ui-components';
import { BaseEntity, EntityInfo, EntityFieldInfo, EntityFieldTSType, CompositeKey, KeyValuePair, RunView, LogError, CoerceImageSrc, IsInlineImageDataUri, CoerceRawImageBase64ToDataUri, MaxStoredImageChars, MaxInlineImageBytes, FormatByteSize, ParseCssHexColor, PrettyPrintJson, IsDateOnlySQLType, FormatDateOnly, DocumentNumberingEngine } from '@memberjunction/core';
import { BaseEngineRegistry } from '@memberjunction/core';
import { ValidationErrorInfo, HighlightSearchMatches, detectRichTextFormat, RichTextFormat, UUIDsEqual, HasInAppLinkTokens, SplitInAppLinkSegments, ParseInAppLinkTokens } from '@memberjunction/global';
import { FormContext } from '../types/form-types';
import { FormNavigationEvent } from '../types/navigation-events';
import { MjInlineLinkEditorComponent } from '../inline-links/inline-link-editor.component';
import type { AppChipClickedEventArgs, RecordChipClickedEventArgs } from '@memberjunction/entity-forms-core';
import { IsPlainCharKey } from '@memberjunction/inline-links-core';
import { FORM_SECTION_FIELD_HOST, SectionRelevantFormContextChanged } from '../section-indicators/form-section-field-host';
import { FormFieldEditCoordinator } from '../form-field-edit.coordinator';
import {
  FormRecordRefreshCoordinator,
  type FormFieldConflict,
  type FormVersionPreviewFieldDiff,
  type FormVersionPreviewState
} from '../form-record-refresh.coordinator';
import {
  type RecordPreviewAnchorRect,
  type RecordPreviewUpdatedEvent
} from '../preview-popover/record-preview-popover.component';
import { MjRecordPreviewPopoverService } from '../preview-popover/record-preview-popover.service';
import { FormRecordCommentsCoordinatorService } from '../comments/form-record-comments-coordinator.service';
import type { CoalescedFieldSuggestionGroup } from '../comments/field-suggestion-coalescing';
import type { MJFieldSuggestionEntity } from '@memberjunction/core-entities';
import {
  ApplyQuickEditToHostRecord,
  ResolveRecordLinkTarget
} from '../links/record-link-utils';
import { FormatFKCell, FilterCachedFKRows, QuoteSqlIdList, FKSearchTimeoutError, WithFKSearchTimeout } from './fk-search-utils';
import { LinkedFieldOptionsStore } from './linked-field-options';
import {
  FKLookupStrategy,
  ResolveFKLookupStrategy,
  type FKLookupChip,
  type FKLookupContext,
  type FKLookupGroup,
  type FKLookupRow,
  type FKLookupScope,
  type FKLookupScopeLabels,
} from './fk-lookup-strategy';
import { CombineFilters, DefaultFKLookupStrategy } from './default-fk-lookup-strategy';

/**
 * Rows a foreign-key lookup returns by default. Module scope because the `FKMaxRows` input's
 * initializer runs before the component's own statics are available.
 */
const FK_DB_SEARCH_LIMIT = 20;

/**
 * How long the dropdown waits on a lookup before it shows an error with Retry. A lookup normally
 * answers in well under a second; this bounds the wait when a request is never answered at all
 * (a gateway timeout, a dropped connection), which otherwise left the field on "Searching…".
 */
const FK_SEARCH_TIMEOUT_MS = 20_000;

/** What one lookup produced: rows to render, or the message for the error row. */
type FKLookupOutcome = { Groups: FKLookupGroup[]; Recent: FKLookupRow[] } | { Failure: string };

/**
 * How a field's value should be rendered/edited beyond a plain input.
 * - `markdown` / `html`: render formatted in read mode, code editor in edit mode
 * - `code`: source code (uses the field's CodeType as the editor language)
 * - `plain`: standard text rendering (default)
 */
export type FieldRichTextMode = 'markdown' | 'html' | 'code' | 'plain';

/** How an HTML field is edited: a WYSIWYG surface, or the raw markup in a code editor. */
export type HtmlEditorMode = 'visual' | 'source';

/**
 * Markup a WYSIWYG editor should not silently normalize by default: whole documents
 * (`<!DOCTYPE>`, `<html>`, `<head>`, `<body>`), fragments carrying embedded `<style>`
 * blocks, and template expressions (`{{`, `{%`, `{#`) whose operators (e.g. `<`) would
 * be HTML-escaped on first edit. Opening these in Source mode by default keeps author
 * markup intact.
 */
const SOURCE_DEFAULT_HTML_PATTERN =
  /<!doctype|<html[\s>]|<head[\s>]|<body[\s>]|<style[\s>]|\{\{|\{%|\{#/i;

/**
 * One extra (non-name, non-PK) column rendered in an FK suggestion row.
 * Built from the related entity's fields where `DefaultInView === true`.
 */
export interface FKSuggestionColumn {
  /** Field code name on the related entity. */
  FieldName: string;
  /** Friendly column header (the field's DisplayNameOrName). */
  Header: string;
  /** Pre-formatted display value for this row+column. */
  Value: string;
  /**
   * {@link Value} with the query substring highlighted when this column is the one
   * being searched (else plain, still HTML-escaped). Bound to `[innerHTML]`.
   */
  HighlightedValue: string;
}

/**
 * A field the user can scope the FK search to, shown in the scope-picker menu.
 * `Group` separates the columns visible in the grid ('shown') from other
 * searchable fields like ID/Status ('other').
 */
export interface FKSearchableField {
  /** Related-entity field code name to search against. */
  FieldName: string;
  /** Friendly label (DisplayNameOrName) shown in the menu + scope pill. */
  Label: string;
  /** FontAwesome icon class for the menu row. */
  Icon: string;
  /** Which menu group this field belongs to. */
  Group: 'shown' | 'other';
}

/**
 * Represents a suggestion item for FK autocomplete search results.
 */
export interface FKSuggestion {
  /** Primary-key value used as the FK value when selected. */
  PrimaryKeyValue: unknown;
  /** The related entity's NameField value — the primary clickable label. */
  DisplayName: string;
  /** {@link DisplayName} with the typed query substring wrapped in a highlight mark. Bound to `[innerHTML]`. */
  HighlightedName: string;
  /** Additional DefaultInView columns shown to the right of the name (multi-column rows). */
  ExtraColumns: FKSuggestionColumn[];
  /**
   * Leading icon for this row — a FontAwesome class. Per-row when the related
   * entity has an `ExtendedType = 'Icon'` field; otherwise the entity-level
   * icon; null when neither exists.
   */
  Icon: string | null;
  /**
   * Which {@link FKLookupGroup} this row belongs to. Rows render under their group's header,
   * in group order. `'results'` for the ungrouped default.
   */
  GroupKey: string;
  /**
   * Second line under the name, supplied by the lookup strategy to tell look-alikes apart —
   * "Springfield, IL · northwind.example.org". Absent for the default strategy, which has nothing to add.
   */
  Secondary?: string;
  /** Small markers beside the name, e.g. "4 orders". Supplied by the lookup strategy. */
  Chips?: FKLookupChip[];
  /**
   * The row the strategy returned, so {@link FKLookupStrategy.BeforeSelect} sees every value it
   * supplied rather than a rebuilt key + name. Absent on the cached path, which has no strategy row.
   */
  Row?: FKLookupRow;
}

/**
 * Describes the column layout (besides the name column) for the FK suggestion
 * dropdown of the current related entity. Recomputed when the related entity changes.
 */
interface FKColumnPlan {
  /** Code name of the related entity's NameField (or PK fallback). */
  NameFieldName: string;
  /** Code name of the related entity's PK field used as the FK value. */
  PkFieldName: string;
  /**
   * The ordered list of ALL display columns INCLUDING the name field — this is the
   * user-reorderable column order. The name field is always present (can't be hidden)
   * but may sit anywhere in the order.
   */
  ColumnFields: string[];
  /** Non-name display columns (ColumnFields minus the name field), for cell building. */
  ExtraFieldNames: string[];
  /** Friendly headers for the extra columns, index-aligned with ExtraFieldNames. */
  ExtraHeaders: string[];
  /**
   * Code name of the related entity's `ExtendedType = 'Icon'` field, whose
   * per-row value is a FontAwesome class — or null if the entity has no such
   * field (then {@link EntityIcon} is used as a uniform fallback).
   */
  IconFieldName: string | null;
  /** Entity-level icon (`EntityInfo.Icon`) used when there's no per-row icon field. */
  EntityIcon: string | null;
}

/** `text` with every in-app link token replaced by a space (for content-format detection only). */
function withoutInAppLinkTokens(text: string): string {
  return SplitInAppLinkSegments(ParseInAppLinkTokens(text)).map(seg => (seg.Kind === 'text' ? seg.Text : ' ')).join('');
}

/**
 * Modern form field component that renders entity fields in both read-only and edit modes.
 *
 * **Read mode**: Clean text display with optional hyperlinks (email, URL, record).
 * **Edit mode**: Native HTML inputs with custom-built select and autocomplete components.
 *
 * Uses:
 * - Native `<input>` for text, number, date
 * - Custom styled dropdown for value list selections
 * - Custom autocomplete with floating dropdown for foreign key search
 * - Custom-styled `<input type="checkbox">` for booleans
 *
 * All navigation (clicking FK links, email links, URL links) is emitted as events.
 *
 * @example
 * ```html
 * <mj-form-field
 *   [Record]="record"
 *   [EditMode]="editMode"
 *   FieldName="CustomerName"
 *   Type="textbox"
 *   [FormContext]="formContext"
 *   (Navigate)="onNavigate($event)"
 *   (ValueChange)="onValueChange($event)">
 * </mj-form-field>
 * ```
 */
@Component({
  standalone: false,
  selector: 'mj-form-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './form-field.component.html',
  styleUrls: ['./form-field.component.css']
})
export class MjFormFieldComponent extends BaseAngularComponent implements OnChanges, OnDestroy  {
  /**
   * The field's own name on the element, so a form's field layout can be read from the DOM.
   *
   * The placement dialog probes a form offscreen to find out what it really draws; reading
   * this needs no injector access, which is what lets the probe stay a DOM sweep. Mirrors
   * `data-section-key` on the collapsible panel.
   */
  @HostBinding('attr.data-field-name')
  get HostFieldName(): string {
    return this.FieldName;
  }

  /** The label the field would show, for the same DOM sweep. Present even when hidden. */
  @HostBinding('attr.data-field-label')
  get HostFieldLabel(): string {
    return this.DisplayNameOverride || this.FieldInfo?.DisplayNameOrName || this.FieldName;
  }

  private cdr = inject(ChangeDetectorRef);
  private renderer = inject(Renderer2);
  private hostRef = inject(ElementRef<HTMLElement>);
  /**
   * The section this field renders inside, when there is one. Resolved through the element
   * injector, so it is found across component view boundaries a content query cannot cross —
   * a field declared in a widget's own template still reaches the panel the widget is projected
   * into. Absent for a field rendered outside any `mj-collapsible-panel`.
   */
  private sectionHost = inject(FORM_SECTION_FIELD_HOST, { optional: true });
  /**
   * The form's field-edit broadcast, provided by `mj-record-form-container`. Absent for a field
   * rendered outside a record form.
   */
  private fieldEdits = inject(FormFieldEditCoordinator, { optional: true });
  private recordRefresh = inject(FormRecordRefreshCoordinator, { optional: true });
  private previewPopoverService = inject(MjRecordPreviewPopoverService, { optional: true });
  private commentsCoordinator = inject(FormRecordCommentsCoordinatorService, { optional: true });
  private _coordinatorSubs: Subscription[] = [];
  private _remoteHighlightTimer: ReturnType<typeof setTimeout> | null = null;
  private _lastPolymorphicEntityRef: string | null | undefined = undefined;

  /**
   * Brief visual highlight applied when this field's value was updated remotely
   * (e.g. saved in another browser tab) and auto-refreshed on the open form.
   */
  @HostBinding('class.mj-forms-field--remotely-updated')
  public IsRemotelyUpdated = false;

  /**
   * Host class applied when this field has an unresolved remote edit conflict.
   */
  @HostBinding('class.mj-forms-field--conflict')
  public get HasActiveConflict(): boolean {
    return this.ActiveConflict !== null;
  }

  /** Whether the original-value popover is currently open */
  public ShowOriginalValuePopover = false;

  /** Whether the fixed original-value popover is flipped above its trigger button */
  public OriginalValuePopoverAbove = false;

  /** Inline `position: fixed` viewport coordinates for the original-value popover */
  public OriginalValuePopoverStyle: Record<string, string> = {};

  private static readonly HISTORY_POPOVER_GAP_PX = 6; // Visual spacing between rewind trigger and fixed popover
  private static readonly HISTORY_POPOVER_ESTIMATED_HEIGHT_PX = 120; // Height threshold to flip popover above trigger near viewport bottom
  private static readonly HISTORY_POPOVER_MAX_WIDTH_PX = 300; // Matches .mj-forms-field__history-popover max-width for horizontal clamping
  private static readonly HISTORY_POPOVER_VIEWPORT_MARGIN_PX = 8; // Minimum clearance from viewport edges for fixed popover
  private static readonly HISTORY_POPOVER_CLOSE_DELAY_MS = 120; // Grace period so pointer can move from trigger into fixed popover without closing

  private _historyPopoverCloseTimer: ReturnType<typeof setTimeout> | null = null;
  private _historyPopoverDismissCleanup: (() => void) | null = null;
  private _historyPopoverPinned = false;
  private _portaledHistoryPopoverEl: HTMLElement | null = null;

  /** Previous server value when this clean field was auto-merged live during edit mode */
  public AutoMergedPreviousValue: unknown = undefined;

  /** Active remote edit conflict for this field, if any */
  public ActiveConflict: FormFieldConflict | null = null;

  /** Active In-Form Time-Travel version preview state, if any */
  public ActiveVersionPreview: FormVersionPreviewState | null = null;

  /**
   * Host class applied when this field's value in the previewed historical version
   * differs from the current live record value.
   */
  @HostBinding('class.mj-forms-field--time-travel-diff')
  public get HasTimeTravelDiff(): boolean {
    return this.VersionPreviewDiff !== null && this.VersionPreviewDiff.IsChanged !== false;
  }

  /** Whether the FK record hover preview popover is currently open */
  public ShowFKHoverPreview = false;

  /** Viewport anchor rectangle for the FK record hover preview popover */
  public FKHoverAnchorRect: RecordPreviewAnchorRect | null = null;

  /** Target CompositeKey for the FK record hover preview popover */
  public FKHoverTargetKey: CompositeKey | null = null;

  private _hoverPreviewOpenTimer: ReturnType<typeof setTimeout> | null = null;
  private _hoverPreviewCloseTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    super();
    // Registered at construction (the creation pass), not in a lifecycle hook: the section's host
    // bindings read its field set during the first update pass, and a registration landing
    // mid-pass would change an already-checked binding.
    this.sectionHost?.RegisterField(this);

    if (this.fieldEdits) {
      this._coordinatorSubs.push(
        this.fieldEdits.Edited$.subscribe(edit => {
          const entityIdField = this.FieldInfo?.EntityIDFieldName?.trim();
          if (entityIdField && edit.FieldName.trim().toLowerCase() === entityIdField.toLowerCase()) {
            this.onPolymorphicSiblingEntityChanged();
          }
        })
      );
    }

    if (this.recordRefresh) {
      this.ActiveVersionPreview = this.recordRefresh.ActiveVersionPreview;
      this._coordinatorSubs.push(
        this.recordRefresh.RemoteUpdated$.subscribe(evt => {
          if (!this.Record || evt.record !== this.Record) return;
          // Invalidate cached FK label & rich-text format so refreshed values render immediately
          this.invalidateFKNameCache();
          this._detectCacheValue = null;
          this.sectionHost?.NotifyFieldChanged(this);
          const ownFieldLower = (this.FieldName || '').trim().toLowerCase();
          const fieldInfoNameLower = (this.FieldInfo?.Name || '').trim().toLowerCase();
          const siblingEntityFieldLower = (this.FieldInfo?.EntityIDFieldName || '').trim().toLowerCase();

          // Check for auto-merged clean field baseline
          if (evt.autoMergedPreviousValues) {
            if (ownFieldLower && evt.autoMergedPreviousValues.has(ownFieldLower)) {
              this.AutoMergedPreviousValue = evt.autoMergedPreviousValues.get(ownFieldLower);
            } else if (fieldInfoNameLower && evt.autoMergedPreviousValues.has(fieldInfoNameLower)) {
              this.AutoMergedPreviousValue = evt.autoMergedPreviousValues.get(fieldInfoNameLower);
            }
          }

          // Check for dirty-field conflict
          if (evt.conflicts) {
            const conflict =
              (ownFieldLower ? evt.conflicts.get(ownFieldLower) : undefined) ??
              (fieldInfoNameLower ? evt.conflicts.get(fieldInfoNameLower) : undefined);
            if (conflict) {
              this.ActiveConflict = conflict;
              this.closeOriginalValuePopover();
            }
          }

          if (
            (ownFieldLower && evt.changedFieldNames.has(ownFieldLower)) ||
            (fieldInfoNameLower && evt.changedFieldNames.has(fieldInfoNameLower)) ||
            (siblingEntityFieldLower && evt.changedFieldNames.has(siblingEntityFieldLower))
          ) {
            this.triggerRemoteUpdateHighlight();
          } else {
            this.cdr.detectChanges();
          }
        }),
        this.recordRefresh.ConflictsChanged$.subscribe(conflicts => {
          const ownFieldLower = (this.FieldName || '').trim().toLowerCase();
          const fieldInfoNameLower = (this.FieldInfo?.Name || '').trim().toLowerCase();
          const current =
            (ownFieldLower ? conflicts.get(ownFieldLower) : undefined) ??
            (fieldInfoNameLower ? conflicts.get(fieldInfoNameLower) : undefined) ??
            null;
          if (this.ActiveConflict !== current) {
            this.ActiveConflict = current;
            if (current) {
              this.closeOriginalValuePopover();
            }
            this.cdr.markForCheck();
          }
        }),
        this.recordRefresh.VersionPreviewChanged$.subscribe(preview => {
          this.ActiveVersionPreview = preview;
          this.invalidateFKNameCache();
          this._detectCacheValue = null;
          this.sectionHost?.NotifyFieldChanged(this);
          this.cdr.markForCheck();
        })
      );
    }

    if (this.commentsCoordinator) {
      this._coordinatorSubs.push(
        this.commentsCoordinator.Changed$.subscribe(() => {
          this.sectionHost?.NotifyFieldChanged(this);
          this.cdr.markForCheck();
        })
      );
    }
  }

  /** Total number of open (unresolved) anchored threads (notes + suggestions) targeting this field. */
  public get FieldOpenCommentCount(): number {
    return this.commentsCoordinator?.GetFieldOpenCommentCount(this.FieldName) ?? 0;
  }

  /** Number of open non-suggestion note threads targeting this field. */
  public get FieldOpenNoteCount(): number {
    return this.commentsCoordinator?.GetFieldOpenNoteCount(this.FieldName) ?? 0;
  }

  /** Number of open `FIELD_SUGGESTION` threads targeting this field. */
  public get FieldOpenSuggestionCount(): number {
    return this.commentsCoordinator?.GetFieldOpenSuggestionCount(this.FieldName) ?? 0;
  }

  /** Whether inline field commenting is available on this field. */
  public get CanCommentOnField(): boolean {
    return Boolean(
      this.commentsCoordinator &&
      this.Record?.IsSaved &&
      this.Record?.EntityInfo?.AllowRecordComments !== false &&
      this.IsFieldReadableByUser &&
      this.FieldName
    );
  }

  /** Busy state for quick inline accept/reject buttons on the field suggestion chip. */
  public InlineSuggestionAction: 'accept' | 'reject' | null = null;

  /** Coalesced pending `MJ: Field Suggestions` group targeting this field, if any. */
  public get PendingSuggestionGroup(): CoalescedFieldSuggestionGroup | null {
    if (!this.commentsCoordinator || !this.FieldName || typeof this.commentsCoordinator.GetCoalescedPendingSuggestionsForField !== 'function') {
      return null;
    }
    return this.commentsCoordinator.GetCoalescedPendingSuggestionsForField(this.FieldName);
  }

  /** Highest-ranked pending suggestion targeting this field, if any. */
  public get PrimaryPendingSuggestion(): MJFieldSuggestionEntity | null {
    const group = this.PendingSuggestionGroup;
    return group && group.Options.length > 0 ? group.Options[0].PrimarySuggestion : null;
  }

  /** Number of additional corroborating or competing pending suggestions beyond the primary one. */
  public get InlineSuggestionAdditionalCount(): number {
    const group = this.PendingSuggestionGroup;
    return group && group.TotalPendingCount > 1 ? group.TotalPendingCount - 1 : 0;
  }

  /** Formatted confidence percentage (e.g. `92%`) for the primary pending suggestion. */
  public get InlineSuggestionConfidenceLabel(): string | null {
    const group = this.PendingSuggestionGroup;
    const conf = group?.Options[0]?.HighestConfidence ?? this.PrimaryPendingSuggestion?.Confidence;
    if (conf === null || conf === undefined || !Number.isFinite(conf)) {
      return null;
    }
    const pct = conf <= 1 ? Math.round(conf * 100) : Math.round(conf);
    return `${Math.max(0, Math.min(100, pct))}%`;
  }

  /** Display text for the field's current live value shown in the inline diff chip. */
  public get InlineSuggestionCurrentDisplay(): string {
    const isProtected = Boolean(this.FieldInfo?.HasFieldPermissions || this.FieldInfo?.Encrypt);
    if (isProtected) {
      return '(protected)';
    }
    const val = this.FormatValue();
    return val && val.trim().length > 0 ? val.trim() : '(empty)';
  }

  /** Display text for the proposed suggested value shown in the inline diff chip. */
  public get InlineSuggestionProposedDisplay(): string {
    const raw = this.PrimaryPendingSuggestion?.SuggestedValue;
    if (raw === null || raw === undefined || String(raw).trim() === '') {
      return '(clear value)';
    }
    return String(raw).trim();
  }

  /** Whether the active user can quick-accept/reject the inline pending suggestion. */
  public get CanQuickActOnInlineSuggestion(): boolean {
    if (!this.PrimaryPendingSuggestion?.ID || !this.commentsCoordinator) {
      return false;
    }
    const entityInfo = this.Record?.EntityInfo;
    if (!entityInfo) {
      return true;
    }
    if (entityInfo.AllowUpdateAPI === false) {
      return false;
    }
    const user = this.commentsCoordinator.CurrentUser ?? this.ProviderToUse?.CurrentUser ?? null;
    if (!user) {
      return true;
    }
    if (typeof entityInfo.GetUserPermisions === 'function') {
      const perms = entityInfo.GetUserPermisions(user);
      if (perms && perms.CanUpdate === false) {
        return false;
      }
    }
    if (this.FieldName && typeof entityInfo.IsFieldUpdatableByUser === 'function') {
      return entityInfo.IsFieldUpdatableByUser(this.FieldName, user);
    }
    return true;
  }

  /** Opens the anchored popover focused on `FIELD_SUGGESTION` threads for this field. */
  public OnReviewInlineSuggestion(event: MouseEvent): void {
    this.OnOpenFieldComments(event, 'FIELD_SUGGESTION');
  }

  /** Applies the primary pending suggestion for this field directly from the inline preview chip. */
  public async OnQuickAcceptInlineSuggestion(event: MouseEvent): Promise<void> {
    event.stopPropagation();
    event.preventDefault();
    const suggestionId = this.PrimaryPendingSuggestion?.ID;
    if (!suggestionId || !this.commentsCoordinator || !this.CanQuickActOnInlineSuggestion || this.InlineSuggestionAction) {
      return;
    }
    this.InlineSuggestionAction = 'accept';
    this.cdr.markForCheck();
    try {
      await this.commentsCoordinator.AcceptFieldSuggestion(suggestionId);
    } catch (error) {
      LogError(
        `MjFormFieldComponent.OnQuickAcceptInlineSuggestion failed: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    } finally {
      this.InlineSuggestionAction = null;
      this.cdr.markForCheck();
    }
  }

  /** Rejects the primary pending suggestion for this field directly from the inline preview chip. */
  public async OnQuickRejectInlineSuggestion(event: MouseEvent): Promise<void> {
    event.stopPropagation();
    event.preventDefault();
    const suggestionId = this.PrimaryPendingSuggestion?.ID;
    if (!suggestionId || !this.commentsCoordinator || !this.CanQuickActOnInlineSuggestion || this.InlineSuggestionAction) {
      return;
    }
    this.InlineSuggestionAction = 'reject';
    this.cdr.markForCheck();
    try {
      await this.commentsCoordinator.RejectFieldSuggestion(suggestionId);
    } catch (error) {
      LogError(
        `MjFormFieldComponent.OnQuickRejectInlineSuggestion failed: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    } finally {
      this.InlineSuggestionAction = null;
      this.cdr.markForCheck();
    }
  }

  /** Opens the inline anchored comment popover (or drawer) targeted at this field. */
  public OnOpenFieldComments(event: MouseEvent, preferredTypeFilter?: string): void {
    event.stopPropagation();
    event.preventDefault();
    if (!this.commentsCoordinator || !this.FieldName) return;

    const btn = event.currentTarget as HTMLElement | null;
    const rect = btn?.getBoundingClientRect();
    const hostPanel = this.sectionHost as { SectionKey?: string; SectionName?: string } | null;
    // Never snapshot restricted (FLS) or encrypted field values into plain AnchorMetadata JSON
    const isProtectedField = Boolean(this.FieldInfo?.HasFieldPermissions || this.FieldInfo?.Encrypt);
    const formattedVal = isProtectedField ? '' : this.FormatValue();

    this.commentsCoordinator.OpenPopoverForTarget({
      AnchorType: 'Field',
      AnchorKey: this.FieldName,
      Label: this.DisplayName,
      QuotedValue: formattedVal && formattedVal.trim().length > 0 ? formattedVal : undefined,
      SectionKey: hostPanel?.SectionKey || undefined,
      SectionDisplayName: hostPanel?.SectionName || undefined,
      PreferredTypeFilter: preferredTypeFilter ?? null,
      AnchorRect: rect
        ? {
            top: rect.top,
            left: rect.left,
            right: rect.right,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height
          }
        : undefined
    });
  }

  /** This component's host element — what a section uses to confirm the field is inside it. */
  public get HostElement(): HTMLElement {
    return this.hostRef.nativeElement;
  }

  private _inputsBound = false;

  /**
   * False until the first `ngOnChanges`, i.e. until `Record`, `FieldName`, `EditMode` and the
   * rest have been bound. A section must not read a field before then: with no inputs a field
   * reports itself hidden (read mode, empty value) and not required-and-empty, which would hide
   * a section whose fields all sit behind a view boundary before they ever bind.
   */
  public get InputsBound(): boolean {
    return this._inputsBound;
  }

  /** The entity record containing this field */
  @Input() Record!: BaseEntity;

  /** Whether the form is in edit mode */
  @Input() EditMode = false;

  /** The field code name (must match a field on the entity) */
  @Input() FieldName = '';

  /**
   * The control type to render in edit mode.
   * Determines which input component is used.
   *
   * Also accepts these deprecated legacy type names for backward compatibility:
   * - `'dropdownlist'` → `'select'`
   * - `'numerictextbox'` → `'number'`
   */
  @Input()
  set Type(value: 'textbox' | 'textarea' | 'number' | 'datepicker' | 'checkbox' | 'select' | 'autocomplete' | 'code' | 'dropdownlist' | 'numerictextbox') {
    // Normalize deprecated legacy type names to modern equivalents
    switch (value) {
      case 'dropdownlist':  this._type = 'select'; break;
      case 'numerictextbox': this._type = 'number'; break;
      default:              this._type = value; break;
    }
  }
  get Type(): 'textbox' | 'textarea' | 'number' | 'datepicker' | 'checkbox' | 'select' | 'autocomplete' | 'code' {
    // Polymorphic FK columns (where EntityField.EntityIDFieldName is populated) are often
    // wide nvarchar(450..700) columns so they can store composite keys; CodeGen emits
    // Type="textarea" for wide strings, but a polymorphic FK should render as a single-line
    // FK picker / smart link rather than a multi-line textarea.
    if (this._type === 'textarea' && this.IsPolymorphicFK) {
      return 'textbox';
    }
    return this._type;
  }
  private _type: 'textbox' | 'textarea' | 'number' | 'datepicker' | 'checkbox' | 'select' | 'autocomplete' | 'code' = 'textbox';

  /**
   * Link type for read-only rendering.
   * - 'Email': renders as mailto link
   * - 'URL': renders as external hyperlink
   * - 'Record': renders as FK link to related entity record
   * - 'None': renders as plain text
   */
  @Input() LinkType: 'Email' | 'URL' | 'Record' | 'None' = 'None';

  /** Whether to show the field label */
  @Input() ShowLabel = true;

  /** Form-level context (search filter, showEmptyFields) */
  @Input() FormContext?: FormContext;

  /**
   * Whether FK / record links are interactive. Driven by
   * `FormContext.enableRecordLinks`; false renders FK values as plain text
   * (dialog/slide-in surfaces). Undefined / true means links are live.
   */
  get RecordLinksEnabled(): boolean {
    return this.FormContext?.enableRecordLinks !== false;
  }

  /** Whether inline app-navigation chips are interactive (host must route `Kind: 'app'`). */
  get AppLinksEnabled(): boolean {
    return this.RecordLinksEnabled && this.FormContext?.enableAppLinks !== false;
  }

  // ---- Deprecated camelCase aliases (backward compat) ----

  /** @deprecated Use [Record] instead */
  @Input('record') set _deprecatedRecord(value: BaseEntity) { this.Record = value; }

  /** @deprecated Use [FormContext] instead */
  @Input('formContext') set _deprecatedFormContext(value: FormContext | undefined) { this.FormContext = value; }

  /** Whether to hide this field when empty in read-only mode. Default: true */
  @Input() HideWhenEmptyInReadOnlyMode = true;

  /** Override display name (defaults to entity field metadata DisplayName) */
  @Input() DisplayNameOverride = '';

  /** Override possible values for select/autocomplete */
  @Input() PossibleValuesOverride: string[] | null = null;

  /** Emitted when the field value changes */
  @Output() ValueChange = new EventEmitter<{ FieldName: string; OldValue: unknown; NewValue: unknown }>();

  /** Emitted when a navigation action is triggered (FK link click, email click, etc.) */
  @Output() Navigate = new EventEmitter<FormNavigationEvent>();

  // ---- Computed Properties ----

  /** Get EntityFieldInfo metadata for this field */
  get FieldInfo(): EntityFieldInfo | undefined {
    return this.Record?.EntityInfo?.Fields?.find(f => f.Name === this.FieldName);
  }

  /** Memoized answer for {@link IsFieldReadableByUser}; invalidated in ngOnChanges. */
  private _isReadableByUser: boolean | undefined;

  /** Memoized answer for {@link IsFieldWritableByUser}; invalidated in ngOnChanges. */
  private _isWritableByUser: boolean | undefined;

  /** The `Record.IsSaved` state {@link _isWritableByUser} was computed against. */
  private _isWritableForSavedState: boolean | undefined;

  /**
   * Whether field-level security permits the current user to READ this field.
   *
   * The template gates the whole field on this BEFORE anything reads a value, because
   * `BaseEntity.Get()` throws for a denied field — so rendering one at all would take out the
   * entire form rather than hiding a column. Everything downstream (`Value`, `ShouldHideField`,
   * FK resolution) is safe only because this check runs first.
   *
   * Memoized: template getters are evaluated on every change-detection cycle, and
   * `GetEffectiveDeniedReadFields` walks every field on the entity and aggregates permissions across the
   * user's roles. `ngOnChanges` clears the memo when `Record` or `FieldName` changes.
   *
   * A declared column hidden from the user counts as denied, exactly as the server
   * withholds it.
   *
   * Fails OPEN — on a missing entity, missing user, or an entity neither field security nor a
   * declared column applies to (its own flag off and, for an IS-A child, every
   * ancestor's flag off too) — matching
   * `BaseEntity`'s own gate. A form that hid fields because no user had resolved
   * yet would be worse than one that shows them, since the server is the real boundary.
   */
  get IsFieldReadableByUser(): boolean {
    if (this._isReadableByUser === undefined) {
      this._isReadableByUser = this.computeIsFieldReadableByUser();
    }
    return this._isReadableByUser;
  }

  private computeIsFieldReadableByUser(): boolean {
    const entityInfo = this.Record?.EntityInfo;
    if (!entityInfo?.EffectiveReadFieldSecurityApplies) {
      return true; // one boolean for the overwhelming majority of entities
    }
    const user = this.ProviderToUse?.CurrentUser;
    if (!user || !this.FieldName) {
      return true;
    }
    return !entityInfo.GetEffectiveDeniedReadFields(user).has(this.FieldName.trim().toLowerCase());
  }

  /** Display name from metadata or override */
  get DisplayName(): string {
    if (this.DisplayNameOverride) return this.DisplayNameOverride;

    // Friendly labels for standard MJ timestamp fields
    if (this.FieldName === '__mj_CreatedAt') return 'Created';
    if (this.FieldName === '__mj_UpdatedAt') return 'Updated';

    // For FK fields that have a mapped name field, use the name field's
    // friendly label (e.g., show "Parent" instead of "Parent ID")
    const nameFieldMap = this.FieldInfo?.RelatedEntityNameFieldMap;
    if (nameFieldMap) {
      const nameField = this.Record?.EntityInfo?.Fields?.find(f => f.Name === nameFieldMap);
      if (nameField) {
        return nameField.DisplayNameOrName;
      }
    }

    return this.FieldInfo?.DisplayNameOrName ?? this.FieldName;
  }

  /** Display name with search highlighting applied. Output is bound to `[innerHTML]`. */
  get HighlightedDisplayName(): string {
    return HighlightSearchMatches(this.DisplayName, this.FormContext?.sectionFilter ?? '', 'mj-forms-search-highlight');
  }

  /** Current field value (or historical snapshot value when in Time-Travel version preview mode) */
  get Value(): unknown {
    if (this.ActiveVersionPreview) {
      const snapshot = this.ActiveVersionPreview.SnapshotValues ?? this.ActiveVersionPreview.Snapshot;
      if (snapshot) {
        const fieldInfoName = this.FieldInfo?.Name;
        if (fieldInfoName && Object.prototype.hasOwnProperty.call(snapshot, fieldInfoName)) {
          return snapshot[fieldInfoName];
        }
        if (fieldInfoName && Object.prototype.hasOwnProperty.call(snapshot, fieldInfoName.toLowerCase())) {
          return snapshot[fieldInfoName.toLowerCase()];
        }
        if (this.FieldName && Object.prototype.hasOwnProperty.call(snapshot, this.FieldName)) {
          return snapshot[this.FieldName];
        }
        if (this.FieldName && Object.prototype.hasOwnProperty.call(snapshot, this.FieldName.toLowerCase())) {
          return snapshot[this.FieldName.toLowerCase()];
        }
      }
      const diff = this.VersionPreviewDiff;
      if (diff) {
        return diff.HistoricalValue;
      }
    }
    return this.Record?.Get(this.FieldName);
  }

  /** Set field value, mark touched, run validation, and emit change event */
  set Value(newValue: unknown) {
    if (!this.Record || this.ActiveVersionPreview) return;
    const oldValue = this.Record.Get(this.FieldName);
    this.Record.Set(this.FieldName, newValue);
    this.AutoMergedPreviousValue = undefined;
    this.markTouched();
    this.runFieldValidation();
    this.ValueChange.emit({ FieldName: this.FieldName, OldValue: oldValue, NewValue: newValue });
    this.fieldEdits?.Notify({ FieldName: this.FieldName });
    this.cdr.markForCheck();
  }

  /** Whether this field is read-only based on entity metadata or active Time-Travel preview */
  get IsFieldReadOnly(): boolean {
    if (this.ActiveVersionPreview !== null) return true;
    if (!this.FieldInfo) return false;
    return this.FieldInfo.ReadOnly || !this.IsFieldWritableByUser;
  }

  /**
   * Diff descriptor for this field when In-Form Time-Travel version preview is active.
   */
  public get VersionPreviewDiff(): FormVersionPreviewFieldDiff | null {
    const preview = this.ActiveVersionPreview;
    const diffMap = preview?.FieldDiffs ?? preview?.ChangedFields;
    if (!diffMap) return null;
    const ownLower = (this.FieldName || '').trim().toLowerCase();
    const infoLower = (this.FieldInfo?.Name || '').trim().toLowerCase();
    return (ownLower ? diffMap.get(ownLower) : undefined)
      ?? (infoLower ? diffMap.get(infoLower) : undefined)
      ?? null;
  }

  /**
   * Formatted representation of the current live record value (shown in the Time-Travel comparison bar).
   */
  public get FormattedCurrentLiveValue(): string {
    const diff = this.VersionPreviewDiff;
    if (!diff) return 'Empty';
    return this.FormatFieldValue(diff.CurrentLiveValue);
  }

  /**
   * Request restoring only this single field from the active Time-Travel historical version.
   */
  public OnRestoreSingleFieldFromPreview(event: Event): void {
    event.stopPropagation();
    event.preventDefault();
    const preview = this.ActiveVersionPreview;
    const diff = this.VersionPreviewDiff;
    if (!preview || !diff || !this.recordRefresh) {
      return;
    }
    this.recordRefresh.RequestRestoreSingleField({
      FieldName: this.FieldInfo?.Name || this.FieldName,
      HistoricalValue: diff.HistoricalValue,
      SourceChangeID: preview.ChangeID,
      ChangeID: preview.ChangeID,
      ChangedAt: preview.ChangedAt,
      ChangedByUser: preview.ChangedByUser ?? preview.UserName ?? ''
    });
  }

  /**
   * Whether field-level security permits the current user to WRITE this field, against the verb
   * that actually applies to the record in hand: Create on a new record, Update on a saved one.
   *
   * Read access is handled separately and earlier ({@link IsFieldReadableByUser}) — a field the
   * user cannot see is not rendered at all. This is the narrower case of a field they CAN see
   * but may not change, which should render as a read-only value rather than an editable control.
   *
   * Both verbs matter and they fail differently, which is why this picks by record state rather
   * than checking update alone:
   *
   * - **Update denied** — the server rejects the save. Without this, the user types, saves, and
   *   gets an error naming a field they had every reason to think was editable.
   * - **Create denied** — the server does NOT reject. It silently drops the value and takes the
   *   column default, matching the read path where a denied field is simply absent. So an
   *   editable control on a new record quietly discards what was typed, with no error anywhere.
   *   That is the worse of the two, and the only signal the user gets is this.
   *
   * Memoized alongside the read check and invalidated by the same `ngOnChanges`, for the same
   * reason: template getters run every change-detection cycle and the underlying walk covers
   * every field on the entity.
   */
  get IsFieldWritableByUser(): boolean {
    // Keyed on IsSaved as well as memoized: the answer switches from the Create rules to the
    // Update rules the moment a new record is saved, and that happens WITHOUT ngOnChanges firing
    // — the Record input is the same object, only its state changed. A plain memo would keep
    // answering with the create-time verb for the rest of the form's life.
    const isSaved = this.Record?.IsSaved === true;
    if (this._isWritableByUser === undefined || this._isWritableForSavedState !== isSaved) {
      this._isWritableByUser = this.computeIsFieldWritableByUser();
      this._isWritableForSavedState = isSaved;
    }
    return this._isWritableByUser;
  }

  private computeIsFieldWritableByUser(): boolean {
    const entityInfo = this.Record?.EntityInfo;
    if (!entityInfo?.FieldLevelSecurityApplies) {
      return true; // one boolean for the overwhelming majority of entities
    }
    const user = this.ProviderToUse?.CurrentUser;
    if (!user || !this.FieldName) {
      return true; // fail open, matching the read gate
    }
    return this.Record?.IsSaved
      ? entityInfo.IsFieldUpdatableByUser(this.FieldName, user)
      : entityInfo.IsFieldCreatableByUser(this.FieldName, user);
  }

  /** Whether this field has been modified (dirty). Only shown for saved records (not new). */
  get IsDirty(): boolean {
    if (!this.Record || !this.Record.IsSaved) return false;
    return this.IsFieldDirty;
  }

  /**
   * Whether the underlying EntityField is currently marked dirty (modified compared to its baseline `OldValue`).
   */
  public get IsFieldDirty(): boolean {
    const field = this.getEntityField();
    return field?.Dirty ?? false;
  }

  /**
   * Formatted representation of the field's baseline `OldValue` (or `'Empty'` when null/empty).
   */
  public get FormattedOriginalValue(): string {
    const field = this.getEntityField();
    return this.FormatFieldValue(field?.OldValue);
  }

  /**
   * Formatted representation of `AutoMergedPreviousValue` (when a clean field was updated live during Edit Mode).
   */
  public get FormattedAutoMergedPreviousValue(): string {
    return this.FormatFieldValue(this.AutoMergedPreviousValue);
  }

  /**
   * Formats an arbitrary field value cleanly for display in original-value popovers and conflict cards.
   * Returns `'Empty'` when the value is null, undefined, or blank string.
   */
  public FormatFieldValue(val: unknown): string {
    if (val === null || val === undefined) {
      return 'Empty';
    }
    if (val instanceof Date) {
      if (isNaN(val.getTime())) {
        return 'Empty';
      }
      return this.isDateOnlyField ? FormatDateOnly(val) : val.toLocaleString();
    }
    const str = String(val);
    return str.trim() === '' ? 'Empty' : str;
  }

  private get canShowOriginalValuePopover(): boolean {
    return this.EditMode && this.IsDirty && this.ActiveConflict === null;
  }

  /**
   * Open the floating Original Value popover when hovering the rewind trigger button.
   */
  public OnOriginalValueMouseEnter(triggerEl?: HTMLElement): void {
    if (!this.canShowOriginalValuePopover) {
      return;
    }
    this.cancelHistoryPopoverCloseTimer();
    this.openOriginalValuePopover(triggerEl ?? this.findHistoryTriggerElement());
  }

  /**
   * Schedule closing the Original Value popover when the pointer leaves the trigger button.
   */
  public OnOriginalValueMouseLeave(): void {
    if (this._historyPopoverPinned) {
      return;
    }
    this.scheduleHistoryPopoverClose();
  }

  /**
   * Keep the floating Original Value popover open while the pointer is over it.
   */
  public OnOriginalValuePopoverMouseEnter(): void {
    this.cancelHistoryPopoverCloseTimer();
  }

  /**
   * Schedule closing the Original Value popover when the pointer leaves the popover.
   */
  public OnOriginalValuePopoverMouseLeave(): void {
    if (this._historyPopoverPinned) {
      return;
    }
    this.scheduleHistoryPopoverClose();
  }

  /**
   * Toggle (pin or dismiss) the floating Original Value popover on a modified saved-record field.
   */
  public ToggleOriginalValuePopover(event?: Event, triggerEl?: HTMLElement): void {
    event?.stopPropagation();
    if (!this.canShowOriginalValuePopover) {
      this.closeOriginalValuePopover();
      return;
    }
    if (this.ShowOriginalValuePopover && this._historyPopoverPinned) {
      this.closeOriginalValuePopover();
      return;
    }
    this._historyPopoverPinned = true;
    this.cancelHistoryPopoverCloseTimer();
    const anchor =
      triggerEl ??
      (event?.currentTarget instanceof HTMLElement ? event.currentTarget : this.findHistoryTriggerElement());
    this.openOriginalValuePopover(anchor);
  }

  private openOriginalValuePopover(triggerEl: HTMLElement | null): void {
    this.updateOriginalValuePopoverPosition(triggerEl);
    this.ShowOriginalValuePopover = true;
    this.startHistoryPopoverDismissListeners();
    this.cdr.markForCheck();
    this.portalHistoryPopoverToBody();
  }

  private closeOriginalValuePopover(): void {
    this.cancelHistoryPopoverCloseTimer();
    this.stopHistoryPopoverDismissListeners();
    this._historyPopoverPinned = false;
    if (
      this._portaledHistoryPopoverEl &&
      typeof document !== 'undefined' &&
      this._portaledHistoryPopoverEl.parentElement === document.body
    ) {
      this.renderer.removeChild(document.body, this._portaledHistoryPopoverEl);
    }
    this._portaledHistoryPopoverEl = null;
    if (this.ShowOriginalValuePopover) {
      this.ShowOriginalValuePopover = false;
      this.cdr.markForCheck();
    }
  }

  /**
   * Relocate the fixed-position original-value popover to `document.body` while open so
   * transformed overlay ancestors (`<mj-form-window>`, `<mj-slide-panel Mode="dialog">`)
   * do not trap its containing block or clip it at the window boundary.
   */
  private portalHistoryPopoverToBody(): void {
    if (typeof document === 'undefined' || !document.body) {
      return;
    }
    if (this._portaledHistoryPopoverEl?.isConnected) {
      return;
    }
    const tryPortal = (retriesLeft: number): void => {
      if (this._destroyed || !this.ShowOriginalValuePopover) {
        return;
      }
      const host = this.hostRef?.nativeElement;
      if (!host) {
        return;
      }
      const popover = host.querySelector('.mj-forms-field__history-popover') as HTMLElement | null;
      if (popover) {
        if (popover.parentElement !== document.body) {
          this.renderer.appendChild(document.body, popover);
        }
        this._portaledHistoryPopoverEl = popover;
      } else if (retriesLeft > 0) {
        setTimeout(() => tryPortal(retriesLeft - 1), 0);
      }
    };
    Promise.resolve().then(() => tryPortal(5));
  }

  private findHistoryTriggerElement(): HTMLElement | null {
    return (this.hostRef?.nativeElement?.querySelector('.mj-forms-field__history-trigger') as HTMLElement | null) ?? null;
  }

  private updateOriginalValuePopoverPosition(triggerEl: HTMLElement | null): void {
    const viewportWidth = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1024;
    const viewportHeight = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 768;
    const gap = MjFormFieldComponent.HISTORY_POPOVER_GAP_PX;
    const margin = MjFormFieldComponent.HISTORY_POPOVER_VIEWPORT_MARGIN_PX;
    const effectiveMaxWidth = Math.min(
      MjFormFieldComponent.HISTORY_POPOVER_MAX_WIDTH_PX,
      Math.max(160, viewportWidth - margin * 2)
    );
    const rect = triggerEl?.getBoundingClientRect() ?? { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };

    const spaceBelow = viewportHeight - rect.bottom;
    const spaceAbove = rect.top;
    const openAbove =
      spaceBelow < MjFormFieldComponent.HISTORY_POPOVER_ESTIMATED_HEIGHT_PX && spaceAbove > spaceBelow;
    this.OriginalValuePopoverAbove = openAbove;

    const maxLeft = Math.max(margin, viewportWidth - effectiveMaxWidth - margin);
    const clampedLeft = Math.min(Math.max(rect.left, margin), maxLeft);

    if (openAbove) {
      this.OriginalValuePopoverStyle = {
        position: 'fixed',
        top: 'auto',
        bottom: `${Math.max(margin, viewportHeight - rect.top + gap)}px`,
        left: `${clampedLeft}px`,
        'z-index': '10000'
      };
    } else {
      this.OriginalValuePopoverStyle = {
        position: 'fixed',
        top: `${Math.max(margin, rect.bottom + gap)}px`,
        bottom: 'auto',
        left: `${clampedLeft}px`,
        'z-index': '10000'
      };
    }
  }

  private scheduleHistoryPopoverClose(): void {
    this.cancelHistoryPopoverCloseTimer();
    this._historyPopoverCloseTimer = setTimeout(() => {
      this._historyPopoverCloseTimer = null;
      this.closeOriginalValuePopover();
    }, MjFormFieldComponent.HISTORY_POPOVER_CLOSE_DELAY_MS);
  }

  private cancelHistoryPopoverCloseTimer(): void {
    if (this._historyPopoverCloseTimer) {
      clearTimeout(this._historyPopoverCloseTimer);
      this._historyPopoverCloseTimer = null;
    }
  }

  private startHistoryPopoverDismissListeners(): void {
    this.stopHistoryPopoverDismissListeners();
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      return;
    }

    const onScroll = (e: Event): void => {
      const target = e.target as Node | null;
      const popoverEl =
        this._portaledHistoryPopoverEl ??
        (this.hostRef?.nativeElement?.querySelector('.mj-forms-field__history-popover') as HTMLElement | null);
      if (popoverEl && target && popoverEl.contains(target)) {
        return;
      }
      this.closeOriginalValuePopover();
    };
    const onResize = (): void => {
      this.closeOriginalValuePopover();
    };
    // Listen on window in capture phase so Escape is consumed before document-level
    // dialog/window/slide-in Escape handlers close the parent overlay.
    const onKeydown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && this.ShowOriginalValuePopover) {
        e.preventDefault();
        e.stopPropagation();
        this.closeOriginalValuePopover();
      }
    };
    const onMouseDown = (e: Event): void => {
      const target = e.target as Node | null;
      if (!target) {
        return;
      }
      if (this._portaledHistoryPopoverEl?.contains(target)) {
        return;
      }
      const wrapEl = this.hostRef?.nativeElement?.querySelector('.mj-forms-field__history-wrap') as HTMLElement | null;
      if (wrapEl?.contains(target)) {
        return;
      }
      this.closeOriginalValuePopover();
    };

    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKeydown, true);
    document.addEventListener('mousedown', onMouseDown, true);

    this._historyPopoverDismissCleanup = () => {
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeydown, true);
      document.removeEventListener('mousedown', onMouseDown, true);
    };
  }

  private stopHistoryPopoverDismissListeners(): void {
    if (this._historyPopoverDismissCleanup) {
      this._historyPopoverDismissCleanup();
      this._historyPopoverDismissCleanup = null;
    }
  }

  /**
   * Restore this field's value back to its baseline `OldValue`, clearing its dirty state
   * and notifying the form's field-edit coordinator.
   */
  public RestoreOriginalValue(event?: Event): void {
    event?.stopPropagation();
    event?.preventDefault();
    const field = this.getEntityField();
    if (!field) {
      return;
    }
    const previousCurrentValue = this.Record?.Get ? this.Record.Get(this.FieldName) : field.Value;
    const originalValue = field.OldValue;
    if (typeof this.Record?.Set === 'function') {
      this.Record.Set(this.FieldName, originalValue);
    }
    field.Value = originalValue;
    this._fkInputText = null;
    this._fkSelectSeq++;
    this.invalidateFKNameCache();
    this.closeOriginalValuePopover();
    this.runFieldValidation();
    this.ValueChange.emit({
      FieldName: this.FieldName,
      OldValue: previousCurrentValue,
      NewValue: originalValue
    });
    this.fieldEdits?.Notify({ FieldName: this.FieldName });
    this.sectionHost?.NotifyFieldChanged(this);
    this.cdr.markForCheck();
  }

  /**
   * Resolve an active conflict by keeping the user's local edit (`localEditedValue`) while
   * ensuring the field's baseline `OldValue` matches the incoming server value.
   */
  public AcceptLocalConflictValue(event?: Event): void {
    event?.stopPropagation();
    const conflict = this.ActiveConflict;
    if (!conflict) {
      return;
    }
    const field = this.getEntityField();
    const localValue = conflict.localEditedValue;
    if (field) {
      field.Value = conflict.incomingServerValue;
      field.ResetOldValue?.();
      field.Value = localValue;
    }
    if (typeof this.Record?.Set === 'function') {
      this.Record.Set(this.FieldName, localValue);
    }
    this.ActiveConflict = null;
    this.recordRefresh?.ResolveConflict(this.FieldName);
    this.sectionHost?.NotifyFieldChanged(this);
    this.cdr.markForCheck();
  }

  /**
   * Resolve an active conflict by adopting the new server value (`incomingServerValue`),
   * resetting the field's baseline `OldValue`, and notifying the field-edit coordinator.
   */
  public AcceptRemoteConflictValue(event?: Event): void {
    event?.stopPropagation();
    const conflict = this.ActiveConflict;
    if (!conflict) {
      return;
    }
    const previousLocal = conflict.localEditedValue;
    const incomingVal = conflict.incomingServerValue;
    const field = this.getEntityField();
    if (typeof this.Record?.Set === 'function') {
      this.Record.Set(this.FieldName, incomingVal);
    }
    if (field) {
      field.Value = incomingVal;
      field.ResetOldValue?.();
    }
    this._fkInputText = null;
    this._fkSelectSeq++;
    this.invalidateFKNameCache();
    this.ActiveConflict = null;
    this.runFieldValidation();
    this.ValueChange.emit({
      FieldName: this.FieldName,
      OldValue: previousLocal,
      NewValue: incomingVal
    });
    this.fieldEdits?.Notify({ FieldName: this.FieldName });
    this.recordRefresh?.ResolveConflict(this.FieldName);
    this.sectionHost?.NotifyFieldChanged(this);
    this.cdr.markForCheck();
  }

  private getEntityField(): { Name: string; Value: unknown; OldValue: unknown; Dirty: boolean; ResetOldValue?: () => void } | undefined {
    if (!this.Record || !this.FieldName) {
      return undefined;
    }
    const recWithGetter = this.Record as BaseEntity & {
      GetFieldByName?: (name: string) => { Name: string; Value: unknown; OldValue: unknown; Dirty: boolean; ResetOldValue?: () => void } | undefined;
    };
    if (typeof recWithGetter.GetFieldByName === 'function') {
      const byMethod = recWithGetter.GetFieldByName(this.FieldName);
      if (byMethod) {
        return byMethod;
      }
    }
    return this.Record.Fields?.find(
      f => f.Name.trim().toLowerCase() === this.FieldName.trim().toLowerCase()
    );
  }

  /**
   * Whether this field is required (not nullable). A field an AutoNumber policy fills (#4001, the
   * document numbering added in #6203) is not required on a new record: the number is assigned
   * during Save(), and `BaseEntity.Validate()` already accepts it blank until then.
   */
  get IsRequired(): boolean {
    if (this.FieldInfo?.AllowsNull !== false) return false;
    return !this.IsAutoNumberedOnCreate;
  }

  /** True on a new (unsaved) record when an AutoNumber policy assigns this field during Save(). */
  get IsAutoNumberedOnCreate(): boolean {
    if (!this.Record || this.Record.IsSaved || !this.FieldName) return false;
    return DocumentNumberingEngine.Instance.WillAutoPopulateOnCreate(this.Record.EntityInfo, this.FieldName);
  }

  /**
   * Whether this is a required field that is currently empty (for validation styling).
   *
   * "Empty" means null/undefined ONLY — an empty string is a VALUE, not absence (MJ #4359).
   * `IsRequired` here is derived from `AllowsNull === false`, i.e. the column's nullability, and a
   * NOT NULL string column accepts `''` in both SQL Server and `EntityField.Validate()`. Counting
   * `''` as empty therefore painted a field red that would save perfectly well — the form and the
   * save disagreed about the same value, and the section indicators inherited the disagreement.
   *
   * Requiring actual text is a separate, deliberate constraint (an `IsRequired`-style flag of the
   * kind `ActionParam` / `TemplateParam` carry, or a CHECK constraint), not something to infer from
   * nullability. Until such a flag exists for entity fields, this getter mirrors what the save will
   * actually refuse.
   */
  get IsRequiredEmpty(): boolean {
    // Defer to the validation system when it has active errors for this field
    if (this.ShowErrors) return false;
    if (!this.IsRequired || !this.EditMode) return false;
    const val = this.Value;
    return val === null || val === undefined;
  }

  // ---- INLINE VALIDATION ----

  /** Whether the user has interacted with (changed) this field */
  private _touched = false;

  /**
   * `FormContext.validationRevision` as it stood when the user last edited this field. Compared with
   * the current revision in {@link FieldErrors}: equal means the edit came AFTER the last failed
   * save, so the user is addressing it and live local validation is the truth; lower means the
   * failure is newer than the edit, so the form-level errors must win.
   */
  private _touchedAtRevision = 0;

  /** Set when an image upload is rejected (type/size) — shown with field validation. */
  private imageUploadError: string | null = null;

  /** Locally computed validation errors for this field */
  private _fieldErrors: ValidationErrorInfo[] = [];

  /**
   * The ONE way a user interaction marks this field touched: every site must also stamp the
   * revision, or a field touched after a failed save would keep showing the stale form-level error.
   */
  private markTouched(): void {
    this._touched = true;
    this._touchedAtRevision = this.FormContext?.validationRevision ?? 0;
  }

  /**
   * True when the user has edited this field since the form last published validation errors.
   *
   * Plain `_touched` was the wrong test: it stayed true from the moment the user typed, so after a
   * failed save the field returned its own — necessarily local, synchronous — validation, and an
   * error the SERVER had just reported for that very field (a `ValidateAsync()` refusal, which the
   * client cannot compute) never showed on the one field the user had just been in.
   */
  private get editedSinceLastValidationFailure(): boolean {
    return this._touched && this._touchedAtRevision === (this.FormContext?.validationRevision ?? 0);
  }

  /** Validation errors for this field from the best available source */
  get FieldErrors(): ValidationErrorInfo[] {
    // Edited after the last failure: fresh local validation (real-time feedback, and how a
    // server-reported error clears — a later valid edit yields no local errors).
    if (this.editedSinceLastValidationFailure) {
      return this._fieldErrors;
    }
    // Otherwise the form-level errors from the failed save — whether this field was never touched,
    // or was touched before the save that failed.
    const contextErrors = this.FormContext?.validationErrors;
    if (contextErrors && contextErrors.length > 0) {
      return contextErrors.filter(e => e.Source === this.FieldName);
    }
    return [];
  }

  /** Whether to show validation messages (touched OR form-level showValidation) */
  get ShowValidation(): boolean {
    if (!this.EditMode || this.IsFieldReadOnly) return false;
    return this._touched || (this.FormContext?.showValidation === true);
  }

  /** Whether this field has active error-level validation failures to display */
  get ShowErrors(): boolean {
    if (this.imageUploadError) return true;
    return this.ShowValidation && this.FieldErrors.some(e => e.Type === 'Failure');
  }

  /** Whether this field has active warning-level validation issues to display */
  get ShowWarnings(): boolean {
    return this.ShowValidation && !this.ShowErrors && this.FieldErrors.some(e => e.Type === 'Warning');
  }

  /** Error messages to render in the template */
  get DisplayErrors(): ValidationErrorInfo[] {
    const errors = this.ShowValidation
      ? this.FieldErrors.filter(e => e.Type === 'Failure')
      : [];
    if (this.imageUploadError) {
      return [
        ...errors,
        new ValidationErrorInfo(this.FieldName, this.imageUploadError, this.Value),
      ];
    }
    return errors;
  }

  /** Warning messages to render in the template */
  get DisplayWarnings(): ValidationErrorInfo[] {
    if (!this.ShowValidation) return [];
    return this.FieldErrors.filter(e => e.Type === 'Warning');
  }

  /**
   * Runs validation for this field using the full Record.Validate() method.
   * This captures both built-in field checks and custom Validate() overrides
   * (including cross-field rules). Results are filtered to this field only.
   */
  private runFieldValidation(): void {
    if (!this.Record || !this.EditMode) {
      this._fieldErrors = [];
      return;
    }
    try {
      const result = this.Record.Validate();
      this._fieldErrors = result.Errors.filter(e => e.Source === this.FieldName);
    } catch {
      this._fieldErrors = [];
    }
    this.cdr.markForCheck();
  }

  /**
   * Whether a form contribution stands in for this field.
   *
   * Such a field is not drawn at all, in either mode: a panel is rendering in its place at
   * the top of the section, so drawing the field too would show the same value twice.
   */
  get IsClaimedByContribution(): boolean {
    const claimed = this.FormContext?.claimedFieldNames;
    if (!claimed || claimed.length === 0) return false;
    return claimed.includes(this.FieldName);
  }

  /**
   * Whether the field metadata is marked `Deprecated` or `Disabled`.
   *
   * Accessing a deprecated or disabled field via `BaseEntity.Get()` emits a runtime
   * console warning (or throws for disabled fields), so `ShouldHideField` and the
   * template short-circuit before reading `Value`.
   */
  get IsFieldDeprecatedOrDisabled(): boolean {
    const status = this.FieldInfo?.Status;
    return status === 'Deprecated' || status === 'Disabled';
  }

  /** Whether this field should be hidden (empty in read-only mode) */
  get ShouldHideField(): boolean {
    if (this.IsClaimedByContribution) return true;
    if (this.IsFieldDeprecatedOrDisabled) return true;
    // A read-denied field is always hidden. This must run before Value is touched: the
    // template's own @if guards rendering behind IsFieldReadableByUser, but programmatic
    // callers (MjCollapsiblePanelComponent.hasRenderableContent sweeps ShouldHideField to
    // decide section visibility) reach this getter directly, and BaseEntity.Get() THROWS for
    // a denied field. Returning true here is also what lets a section whose fields are all
    // denied collapse away instead of rendering an empty card.
    if (!this.IsFieldReadableByUser) return true;
    if (this.FormContext?.hiddenFieldNames?.includes(this.FieldName)) return true;
    if (this.HasTimeTravelDiff) return false;
    if (this.FieldOpenCommentCount > 0) return false;
    if (this.EditMode && !this.ActiveVersionPreview) return false;
    if (!this.HideWhenEmptyInReadOnlyMode) return false;
    if (this.FormContext?.showEmptyFields) return false;
    const val = this.Value;
    return val === null || val === undefined || val === '';
  }

  /** Possible values for select/autocomplete from entity metadata or override */
  get PossibleValues(): string[] {
    if (this.PossibleValuesOverride) return this.PossibleValuesOverride;
    const values = this.FieldInfo?.EntityFieldValues;
    if (values && values.length > 0) {
      return values.map(v => v.Value);
    }
    return [];
  }

  /**
   * Whether this field is a polymorphic foreign key (configured via the hard metadata link
   * `EntityField.EntityIDFieldName` pointing at a sibling column on the same entity that
   * stores the target `EntityID` or entity name). Never falls back to field-name heuristics.
   */
  get IsPolymorphicFK(): boolean {
    const entityIdField = this.FieldInfo?.EntityIDFieldName;
    return typeof entityIdField === 'string' && entityIdField.trim().length > 0;
  }

  /**
   * Reads the raw value of the sibling `EntityIDFieldName` column on the bound record.
   */
  private get polymorphicEntityRefValue(): string | null {
    const entityIdFieldName = this.FieldInfo?.EntityIDFieldName?.trim();
    if (!entityIdFieldName || !this.Record) return null;
    const snap = this.ActiveVersionPreview?.SnapshotValues ?? this.ActiveVersionPreview?.Snapshot;
    const raw = snap && Object.prototype.hasOwnProperty.call(snap, entityIdFieldName)
      ? snap[entityIdFieldName]
      : this.Record.Get(entityIdFieldName);
    if (raw == null) return null;
    const str = String(raw).trim();
    return str.length > 0 ? str : null;
  }

  /**
   * Resolves the target `EntityInfo` for a polymorphic FK field using the sibling
   * `EntityIDFieldName` value (supports both UUID `EntityID` and entity `Name`).
   */
  private resolvePolymorphicTargetEntityInfo(): EntityInfo | undefined {
    const entityRef = this.polymorphicEntityRefValue;
    if (!entityRef) return undefined;
    const md = this.ProviderToUse;
    if (!md) return undefined;
    return md.EntityByID(entityRef) ?? md.EntityByName(entityRef);
  }

  /** Effective related entity name (static FK `RelatedEntity` or polymorphic target entity name). */
  get EffectiveRelatedEntityName(): string | null {
    const re = this.FieldInfo?.RelatedEntity;
    if (re != null && re.trim().length > 0) return re;
    return this.resolvePolymorphicTargetEntityInfo()?.Name ?? null;
  }

  /** Effective related entity icon for polymorphic FK link rendering. */
  get EffectiveRelatedEntityIcon(): string | null {
    const targetEntity = this.getRelatedEntityInfo();
    return targetEntity?.Icon || null;
  }

  public CopiedRawID = false;
  private copyRawIDTimer: ReturnType<typeof setTimeout> | null = null;

  /** Whether to show the subtle copy-ID button beside a resolved FK / polymorphic FK link. */
  get ShowPolymorphicRawIDBadge(): boolean {
    if (!this.HasRelatedEntity) return false;
    const displayName = this.FKDisplayName;
    const rawVal = this.FormatValue().trim();
    return !!displayName && !!rawVal && displayName !== rawVal;
  }

  /** Compact display string for the raw polymorphic RecordID badge (e.g., `44FA6C…1E324C`). */
  get CompactPolymorphicRawID(): string {
    const rawVal = this.FormatValue().trim();
    if (rawVal.length <= 16) return rawVal;
    return `${rawVal.slice(0, 6)}…${rawVal.slice(-6)}`;
  }

  public OnCopyRawID(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    const rawVal = this.FormatValue().trim();
    if (!rawVal) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(rawVal);
      }
    } catch {
      // Ignore clipboard errors in restricted environments
    }
    this.CopiedRawID = true;
    this.cdr.markForCheck();
    if (this.copyRawIDTimer) {
      clearTimeout(this.copyRawIDTimer);
    }
    this.copyRawIDTimer = setTimeout(() => {
      this.copyRawIDTimer = null;
      this.CopiedRawID = false;
      this.cdr.markForCheck();
    }, 1500);
  }

  /** Whether this field has a related entity (static foreign key or resolved polymorphic foreign key) */
  get HasRelatedEntity(): boolean {
    const re = this.FieldInfo?.RelatedEntity;
    if (re != null && re.length > 0) return true;
    return this.IsPolymorphicFK && this.resolvePolymorphicTargetEntityInfo() != null;
  }

  /**
   * For FK fields (including polymorphic FK fields via `EntityIDFieldName`), returns the
   * human-readable name to display instead of the raw ID.
   *
   * Resolution order:
   * 1. If `RelatedEntityNameFieldMap` exists, read the name from the joined field on the record (sync).
   * 2. Otherwise, fall back to an async `GetEntityRecordName` lookup (result cached in `_resolvedFKName`).
   */
  get FKDisplayName(): string | null {
    if (!this.Record || !this.HasRelatedEntity) return null;

    // If the FK value itself is null/empty, there's nothing to display
    // (the joined name field may still hold a stale cached value from the view)
    const fkValue = this.Value;
    if (fkValue == null || fkValue === '') {
      this.invalidateFKNameCache();
      return null;
    }

    const currentEntityRef = this.IsPolymorphicFK ? this.polymorphicEntityRefValue : null;
    const valueChanged = !this.sameFKValue(this._resolvedFKValue, fkValue) ||
      (this.IsPolymorphicFK && !this.sameFKValue(this._resolvedFKEntityRef, currentEntityRef));

    if (valueChanged) {
      this.invalidateFKNameCache();
      this._resolvedFKValue = fkValue;
      this._resolvedFKEntityRef = currentEntityRef;
    }

    // Fast path: name field is joined into our record's view.
    //
    // The joined display column is a SEPARATE EntityField from the FK it accompanies, and can be
    // denied independently — CompanyID readable while Company is not. `IsFieldReadableByUser`
    // gates this component on its OWN field name, so it does not cover this read; without the
    // check here, Get() throws and takes out the form. Falling through to the async lookup is
    // right: that path reads the related record, which has its own permissions.
    const nameFieldMap = this.FieldInfo?.RelatedEntityNameFieldMap;
    if (nameFieldMap && this.Record.EntityInfo?.IsFieldReadableByUser(nameFieldMap, this.ProviderToUse?.CurrentUser)) {
      let joinedName: unknown = null;
      if (this.ActiveVersionPreview) {
        const snap = this.ActiveVersionPreview.SnapshotValues ?? this.ActiveVersionPreview.Snapshot;
        if (snap && Object.prototype.hasOwnProperty.call(snap, nameFieldMap)) {
          joinedName = snap[nameFieldMap];
        } else if (!this.HasTimeTravelDiff) {
          joinedName = this.Record.Get(nameFieldMap);
        }
      } else {
        joinedName = this.Record.Get(nameFieldMap);
      }
      if (joinedName != null && joinedName !== '') {
        this._fkNameFailed = false;
        return String(joinedName);
      }
    }

    // Async fallback: resolved via GetEntityRecordName
    if (this._resolvedFKName !== undefined) {
      return this._resolvedFKName;
    }

    // Kick off async resolution if not already in flight
    this.resolveFKNameAsync();
    return null; // will render once resolved
  }

  /**
   * Whether this FK field should display the related entity name (or polymorphic target link)
   * with a hyperlink instead of plain text.
   */
  get IsFKWithNameField(): boolean {
    if (!this.HasRelatedEntity) return false;
    const displayName = this.FKDisplayName;
    if (displayName != null) return true;
    if (this.IsPolymorphicFK) {
      const val = this.Value;
      return val != null && String(val).trim().length > 0;
    }
    return false;
  }

  // ---- Async FK name resolution ----

  /** Cached result from GetEntityRecordName. undefined = not yet resolved. */
  private _resolvedFKName: string | null | undefined = undefined;

  /** Whether the last name lookup failed, as opposed to answering that the record has no name to show */
  private _fkNameFailed = false;

  /** True while the linked record's name could not be loaded; the field shows its key and a Retry. */
  get FKNameLookupFailed(): boolean {
    return this._fkNameFailed && this._resolvedFKName === null;
  }

  /** Looks the linked record's name up again after a failure. */
  OnFKNameRetryClick(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this._resolvedFKName = undefined;
    this.resolveFKNameAsync();
  }

  /** Tracks which FK value we resolved so we can invalidate on record change */
  private _resolvedFKValue: unknown = undefined;

  /** Tracks which polymorphic sibling EntityID value we resolved against */
  private _resolvedFKEntityRef: string | null | undefined = undefined;

  /** Whether an async lookup is in flight */
  private _fkNameLoading = false;

  /** Monotonic request sequence so out-of-order FK name completions never overwrite newer values */
  private _fkResolveSeq = 0;

  /** Monotonic selection sequence so stale async selections never mutate newer records or states */
  private _fkSelectSeq = 0;

  private invalidateFKNameCache(): void {
    this._fkResolveSeq++;
    this._fkNameLoading = false;
    this._fkNameFailed = false;
    this._resolvedFKName = undefined;
    this._resolvedFKValue = undefined;
    this._resolvedFKEntityRef = undefined;
  }

  private setResolvedFKName(value: unknown, displayName: string | null): void {
    this._fkResolveSeq++;
    this._fkNameLoading = false;
    this._fkNameFailed = false;
    this._resolvedFKValue = value;
    this._resolvedFKName = displayName;
    this._resolvedFKEntityRef = this.IsPolymorphicFK ? this.polymorphicEntityRefValue : null;
  }

  private sameFKValue(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a == null && b == null) return true;
    if (a == null || b == null) return false;
    if (typeof a === 'string' && typeof b === 'string') {
      return UUIDsEqual(a, b) || a.trim().toLowerCase() === b.trim().toLowerCase();
    }
    return String(a) === String(b);
  }

  /**
   * Asynchronously resolves the display name for an FK field (or polymorphic FK field)
   * that lacks a RelatedEntityNameFieldMap by calling Metadata.GetEntityRecordName.
   */
  private resolveFKNameAsync(): void {
    if (this._fkNameLoading) return;

    const fkValue = this.Value;
    if (fkValue == null || fkValue === '') return;

    const fieldInfo = this.FieldInfo;
    if (!fieldInfo) return;

    const relatedEntity = this.getRelatedEntityInfo();
    const relatedEntityName = relatedEntity?.Name || fieldInfo.RelatedEntity;
    if (!relatedEntityName) return;

    let pk: CompositeKey;
    if (this.IsPolymorphicFK) {
      pk = CompositeKey.FromURLSegment(relatedEntity, String(fkValue));
    } else {
      const pkFieldName = fieldInfo.RelatedEntityFieldName || relatedEntity?.FirstPrimaryKey?.Name; // first-pk-ok: foreign-key target, single-column by design (polymorphic FKs take the FromURLSegment branch)
      if (!pkFieldName) return;
      pk = new CompositeKey([{
        FieldName: pkFieldName,
        Value: fkValue
      }]);
    }

    const currentEntityRef = this.IsPolymorphicFK ? this.polymorphicEntityRefValue : null;
    const seq = ++this._fkResolveSeq;
    this._fkNameLoading = true;
    this._fkNameFailed = false;
    this._resolvedFKValue = fkValue;
    this._resolvedFKEntityRef = currentEntityRef;

    const md = this.ProviderToUse;
    md.GetEntityRecordName(relatedEntityName, pk)
      .then(name => {
        if (this._destroyed || seq !== this._fkResolveSeq || !this.sameFKValue(this.Value, fkValue)) return;
        this._resolvedFKName = name || null;
        this._fkNameLoading = false;
        this.cdr.markForCheck();
        Promise.resolve().then(() => {
          if (!this._destroyed) {
            this.cdr.detectChanges();
          }
        });
      })
      .catch(() => {
        if (this._destroyed || seq !== this._fkResolveSeq || !this.sameFKValue(this.Value, fkValue)) return;
        this._resolvedFKName = null;
        this._fkNameFailed = true;
        this._fkNameLoading = false;
        this.cdr.markForCheck();
      });
  }

  /**
   * Called when the sibling `EntityIDFieldName` field is edited on the form.
   * Re-scopes the polymorphic FK picker to the newly selected target entity.
   */
  private onPolymorphicSiblingEntityChanged(): void {
    const newRef = this.polymorphicEntityRefValue;
    const prevRef = this._lastPolymorphicEntityRef;
    this._lastPolymorphicEntityRef = newRef;

    this._fkColumnPlan = null;
    this._fkStrategy = null;
    this._fkStrategyIsRegistered = false;
    this._fkPrefKey = null;
    this._fkColWidths = {};
    this._fkSelectSeq++;
    this.invalidateFKNameCache();
    this.FKSuggestions = [];
    this._fkSuggestionsNatural = [];
    this.FKGroups = [];
    this.FKSearchableFields = [];
    this.closeFKDropdown();

    if (this.EditMode && prevRef !== undefined && prevRef !== newRef) {
      this._fkInputText = null;
      this.FKIsMatched = false;
      if (this.Value != null && this.Value !== '') {
        this.Value = null;
      }
    }
    this.cdr.markForCheck();
  }

  /**
   * Briefly illuminates this field when its value was updated by a remote/cross-tab save.
   */
  private triggerRemoteUpdateHighlight(): void {
    if (this._remoteHighlightTimer) {
      clearTimeout(this._remoteHighlightTimer);
    }
    this.IsRemotelyUpdated = true;
    this.cdr.detectChanges();
    this._remoteHighlightTimer = setTimeout(() => {
      this._remoteHighlightTimer = null;
      if (!this._destroyed) {
        this.IsRemotelyUpdated = false;
        this.cdr.detectChanges();
      }
    }, 2600);
  }

  // ============================================
  // DROPDOWN POSITIONING (shared by FK, value list, select)
  // ============================================

  /** Calculated position for fixed-position dropdowns */
  DropdownTop = 0;
  DropdownLeft = 0;
  /** Computed: dropdown is at least the trigger width, at most {@link DropdownMaxWidth}. */
  DropdownMinWidth = 0;
  DropdownMaxWidth = 0;
  OpenAbove = false;

  /**
   * Max width (px) of the FK suggestion dropdown. The panel grows to fit its
   * columns up to this cap (then scrolls horizontally). When null, defaults to
   * 2× the trigger width so multi-column rows aren't cramped by a narrow field.
   * Always additionally bounded by the viewport's right edge.
   */
  @Input() FKDropdownMaxWidth: number | null = null;

  /**
   * Whether to highlight the typed query substring within each suggestion's name
   * in the FK dropdown. On by default — uses the muted, theme-aware
   * `--mj-status-warning` highlight (not the old bright yellow). Set false for
   * plain, un-marked names.
   */
  @Input() FKHighlightMatches = true;

  /**
   * Whether to offer inline "create new" for the related record when the one you need
   * isn't found. The affordance only renders when this is true AND the current user can
   * create records of the related entity (entity allows creation + role permits it).
   */
  @Input() AllowFKCreate = true;

  /** Surface used for the inline create form: a modal dialog (default) or a slide-in. */
  @Input() FKCreatePresentation: 'dialog' | 'slide-in' = 'dialog';

  /**
   * Extra WHERE fragment applied to every lookup on this field, AND-ed with the related
   * entity's `RelatedEntityFilter` metadata. Use this for a
   * scope only this instance of the form knows about; prefer the metadata column when the
   * rule is true of the field everywhere it appears.
   */
  @Input() FKExtraFilter: string | null = null;

  /**
   * ORDER BY for the empty-query browse list, overriding the field's `RelatedEntityOrderBy`
   * metadata. Defaults to the related entity's name field. Does not affect a typed query,
   * which is ordered by relevance.
   */
  @Input() FKOrderBy: string | null = null;

  /** Rows requested from a lookup. */
  @Input() FKMaxRows = FK_DB_SEARCH_LIMIT;

  /**
   * Milliseconds a lookup may take before the dropdown shows an error with Retry. Zero or less
   * waits indefinitely.
   */
  @Input() FKSearchTimeoutMs = FK_SEARCH_TIMEOUT_MS;

  /**
   * Opaque options handed to the resolved {@link FKLookupStrategy} — e.g.
   * `{ ScopeField: 'BillToOrganizationID' }` to tell a person picker which organization's
   * people to offer first. Each strategy documents its own keys.
   */
  @Input() FKLookupOptions: Record<string, unknown> = {};

  /** Cleanup function for the scroll/resize/outside-press listeners armed while a dropdown is open */
  private _scrollCleanup: (() => void) | null = null;

  /** Inline style for the fixed-position dropdown */
  get DropdownPositionStyle(): Record<string, string> {
    // min-width floors at the trigger width; max-width caps growth; the auto
    // intrinsic width then shrink-to-fits the columns between the two, and
    // `.mj-fk-options` scrolls horizontally once content exceeds the cap.
    const sizing = {
      'min-width': this.DropdownMinWidth + 'px',
      'max-width': this.DropdownMaxWidth + 'px',
      'width': 'max-content',
    };
    if (this.OpenAbove) {
      return {
        'position': 'fixed',
        'bottom': (window.innerHeight - this.DropdownTop) + 'px',
        'top': 'auto',
        'left': this.DropdownLeft + 'px',
        ...sizing,
        'z-index': '10000'
      };
    }
    return {
      'position': 'fixed',
      'top': this.DropdownTop + 'px',
      'bottom': 'auto',
      'left': this.DropdownLeft + 'px',
      ...sizing,
      'z-index': '10000'
    };
  }

  /** Calculate dropdown position relative to viewport from anchor element */
  private updateDropdownPosition(anchorEl: HTMLElement): void {
    const rect = anchorEl.getBoundingClientRect();
    const dropdownMaxHeight = 240;
    const gap = 4;
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;

    if (spaceBelow < dropdownMaxHeight && spaceAbove > spaceBelow) {
      this.OpenAbove = true;
      this.DropdownTop = rect.top - gap;
    } else {
      this.OpenAbove = false;
      this.DropdownTop = rect.bottom + gap;
    }
    this.DropdownLeft = rect.left;
    // At least the trigger width; up to FKDropdownMaxWidth (default 2×), but never
    // past the viewport's right edge. Content fills between min and max; overflow
    // scrolls horizontally.
    this.DropdownMinWidth = rect.width;
    const desiredMax = this.FKDropdownMaxWidth ?? rect.width * 2;
    this.DropdownMaxWidth = Math.max(rect.width, Math.min(desiredMax, window.innerWidth - rect.left - 8));
  }

  // ---- Dropdown portal (escape transformed ancestors) ----

  /**
   * The dropdown is `position: fixed` with viewport coords. Inside the slide-in /
   * dialog overlays (which use CSS `transform`), a `fixed` descendant is positioned
   * relative to the transformed ancestor instead of the viewport, so it renders
   * off-screen. Re-parenting the dropdown element to `document.body` removes it from
   * any transformed containing block, restoring true viewport-fixed positioning.
   *
   * Call after change detection has rendered the dropdown (microtask). Angular still
   * owns the node — when the structural `@if` tears it down it removes the node by
   * reference regardless of where it currently lives, so no manual cleanup is needed
   * beyond clearing our tracking pointer.
   */
  private portalDropdownToBody(): void {
    // Already portaled and still in the DOM → nothing to do (e.g. typing while open).
    if (this._portaledDropdownEl?.isConnected) return;

    // The dropdown is rendered by `@if (ShowFKDropdown)`. On the synchronous cached
    // path (focus → searchCachedEntity → applySuggestions) the element may not be in
    // the DOM yet when we first look, so retry across a few frames until it renders.
    // (The async DB path lands here post-render, so it succeeds on the first try.)
    const tryPortal = (retriesLeft: number): void => {
      // The portal runs a tick after the open. If the field was destroyed or the panel
      // dismissed in between, moving the node to <body> now would orphan it there: a destroyed
      // component has no ngOnDestroy left to remove it, and a closed panel's @if has already
      // let go of it.
      if (this._destroyed || !this.ShowFKDropdown) return;
      const host = this.hostRef?.nativeElement;
      if (!host) return;
      const dropdown = host.querySelector('.mj-fk-dropdown') as HTMLElement | null;
      if (dropdown) {
        if (dropdown.parentElement !== document.body) {
          this.renderer.appendChild(document.body, dropdown);
          this._portaledDropdownEl = dropdown;
        }
      } else if (retriesLeft > 0) {
        setTimeout(() => tryPortal(retriesLeft - 1), 0);
      }
    };
    Promise.resolve().then(() => tryPortal(5));
  }

  /** Tracks a dropdown element we relocated to body so we can drop the reference on close. */
  private _portaledDropdownEl: HTMLElement | null = null;

  /** Set in ngOnDestroy so deferred work (the portal microtask) knows not to touch the DOM. */
  private _destroyed = false;

  /**
   * Arm the listeners that dismiss an open dropdown from outside the field: an ancestor scroll,
   * a resize, and a pointer press anywhere but the field or its panel.
   */
  private startScrollListener(): void {
    this.stopScrollListener();

    const onScroll = (e: Event) => {
      // Scrolling WITHIN the dropdown (vertical list or horizontal column scroll)
      // must not close it — only an ancestor/page scroll, which would detach the
      // fixed-position panel from its trigger, should.
      const target = e.target as Node | null;
      if (this._portaledDropdownEl && target && this._portaledDropdownEl.contains(target)) return;
      this.closeAllDropdowns();
      this.cdr.markForCheck();
    };
    const onResize = () => {
      this.closeAllDropdowns();
      this.cdr.markForCheck();
    };

    // A press outside the field and its panel dismisses, whether or not the input has focus.
    // The input's blur covers the ordinary case, but the panel is portaled to <body> and must
    // own its dismissal: a panel that is open while nothing has focus has no blur to come, and
    // the input's Escape handler cannot hear a key it is not focused for.
    const onPointerDown = (e: Event) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (this.hostRef.nativeElement.contains(target)) return;
      if (this._portaledDropdownEl?.contains(target)) return;
      this.closeAllDropdowns();
      this.cdr.markForCheck();
    };

    document.addEventListener('scroll', onScroll, true); // capture phase catches all scrollable ancestors
    window.addEventListener('resize', onResize);
    document.addEventListener('mousedown', onPointerDown, true);

    this._scrollCleanup = () => {
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('mousedown', onPointerDown, true);
    };
  }

  /** Remove scroll/resize listeners */
  private stopScrollListener(): void {
    if (this._scrollCleanup) {
      this._scrollCleanup();
      this._scrollCleanup = null;
    }
  }

  /** Close all dropdown types */
  private closeAllDropdowns(): void {
    this.ShowFKDropdown = false;
    this.FKActiveIndex = -1;
    this.FKLoading = false;
    this.FKNoMatches = false;
    this.FKSearchError = null;
    this._portaledDropdownEl = null;
    this.ShowValueListDropdown = false;
    this.ShowSelectDropdown = false;
    this.cancelPendingFKSearch();
    this.stopScrollListener();
  }

  /**
   * Nothing started before a dismiss may reopen the panel. Retiring the sequence orphans a
   * lookup still in flight (its result is dropped at the sequence check), and cancelling the
   * debounce stops a keystroke's pending search from firing after the user has left the field.
   * Without this, a lookup slower than the blur grace period reopened the list with nothing
   * focused, and neither Escape nor clicking away could reach it — only picking a row could.
   */
  private cancelPendingFKSearch(): void {
    this._fkSearchSeq++;
    if (this._fkSearchTimeout) {
      clearTimeout(this._fkSearchTimeout);
      this._fkSearchTimeout = null;
    }
  }

  // ============================================
  // FK AUTOCOMPLETE (custom implementation)
  // ============================================

  /** Max rows shown on an empty-input focus-show (cached fast path only). */
  private static readonly FK_FOCUS_SHOW_LIMIT = 50;

  /** Group key for the user's recent picks, which the field prepends itself. */
  private static readonly FK_RECENT_GROUP = '__recent';

  /** Group key used whenever rows arrive ungrouped (the cached path, the default strategy). */
  private static readonly FK_RESULTS_GROUP = 'results';

  /** How many recent picks the dropdown offers before the strategy's own rows. */
  private static readonly FK_RECENT_SHOWN = 5;

  /** Suggestions returned from the FK entity search */
  FKSuggestions: FKSuggestion[] = [];

  /**
   * Group headers in render order, from the last lookup. Rows are matched to a group by
   * {@link FKSuggestion.GroupKey}; a null `Label` renders its rows with no header.
   */
  FKGroups: { Key: string; Label: string | null }[] = [];

  /**
   * Labels for the population toggle supplied by the resolved strategy — e.g. Customers vs
   * All organizations. Null hides the toggle, which is the case for most fields.
   */
  FKScopeLabels: FKLookupScopeLabels | null = null;

  /** Which population the dropdown is currently showing. */
  FKScope: FKLookupScope = 'primary';

  /** The resolved lookup strategy for this field, memoized until the field changes. */
  private _fkStrategy: FKLookupStrategy | null = null;

  /**
   * Whether {@link _fkStrategy} came from a registration rather than being MJ's default. Tracked
   * separately because a registered strategy may legitimately subclass `DefaultFKLookupStrategy`
   * to reuse its querying — an `instanceof` test would call that one "the default" and let the
   * cached path bypass it.
   */
  private _fkStrategyIsRegistered = false;

  /**
   * The currently-linked record, pinned as a sticky "Currently selected" section at the
   * top of the dropdown (browse mode only). Null when there's no selection or the user is
   * actively filtering. Removed from {@link FKSuggestions} so it isn't listed twice.
   */
  FKSelectedSuggestion: FKSuggestion | null = null;

  /** Whether the current FK value is a confirmed match (user selected from dropdown) */
  FKIsMatched = false;

  /** Whether the FK dropdown is visible */
  ShowFKDropdown = false;

  /** Whether a DB search is currently in flight (drives the loading indicator). */
  FKLoading = false;

  /** True when a search completed with zero results (drives the "No matches" row). */
  FKNoMatches = false;

  /**
   * Set when the last lookup failed or timed out (drives the error row with Retry). Kept apart
   * from {@link FKNoMatches}: "No matches" tells the user the record does not exist, which a
   * failed request does not establish.
   */
  FKSearchError: string | null = null;

  /** Index of the keyboard-highlighted active suggestion (-1 = none). */
  FKActiveIndex = -1;

  /** Headers for the extra (DefaultInView) columns shown in the dropdown. */
  FKColumnHeaders: string[] = [];

  /** Field code names for the extra columns, index-aligned with {@link FKColumnHeaders}. */
  FKColumnFields: string[] = [];

  /** Code name of the name column (used as its sort key). */
  FKNameField = '';

  /** Whether rows render a leading icon column (drives the header's empty icon cell). */
  FKHasIconColumn = false;

  /** Active sort column (field code name), or null for natural (unsorted) order. */
  FKSortField: string | null = null;

  /** Active sort direction; only meaningful when {@link FKSortField} is set. */
  FKSortDir: 'asc' | 'desc' = 'asc';

  /** Unsorted snapshot of the current suggestions, used to restore natural order. */
  private _fkSuggestionsNatural: FKSuggestion[] = [];

  /** Text the user is currently typing in the FK search input. null = use display name. */
  private _fkInputText: string | null = null;

  /**
   * The active search query that produced the current results — `''` on a focus/clear
   * browse (full list), the typed text when filtering. Distinct from {@link _fkInputText},
   * which holds the *displayed* text (the selected record's name when not typing). This is
   * the correct signal for "browse mode" and for the create-footer label.
   */
  private _fkQuery = '';

  /** Debounce timer for FK search */
  private _fkSearchTimeout: ReturnType<typeof setTimeout> | null = null;

  /** The blur grace timer, so a refocus inside the grace window can cancel the close it scheduled. */
  private _fkBlurTimeout: ReturnType<typeof setTimeout> | null = null;

  /** Last known FK input element for position recalculation */
  private _lastFKInputEl: HTMLElement | null = null;

  /**
   * Monotonic token so a slow lookup response cannot clobber a newer one — and, because every
   * dismiss retires it, cannot reopen a panel the user has already closed.
   */
  private _fkSearchSeq = 0;

  /** Cached column plan for the current related entity (rebuilt on demand). */
  private _fkColumnPlan: FKColumnPlan | null = null;

  // ---- Scope / search-field picker (Option B) ----

  /** Related-entity field code name currently searched against (defaults to the name field). */
  FKSearchField = '';

  /** Friendly label of {@link FKSearchField}, shown on the scope pill. */
  FKSearchFieldLabel = '';

  /** Whether the scope-picker menu is open. */
  FKShowScopeMenu = false;

  /** Whether the FK input is focused — the scope pill only appears while focused. */
  FKFocused = false;

  /** Fields the user can scope the search to (name + shown columns + other fields). */
  FKSearchableFields: FKSearchableField[] = [];

  // ---- Per-user persisted prefs (scope / sort / column widths) ----

  /** User-resized column widths in px, keyed by related-entity field code name. */
  private _fkColWidths: Record<string, number> = {};

  /** The (host entity|field) pref key currently loaded; reload when it changes. */
  private _fkPrefKey: string | null = null;

  /** Active column-resize drag, or null when not resizing. */
  private _fkResize: { field: string; startX: number; startWidth: number } | null = null;
  private _fkResizeMove: ((e: MouseEvent) => void) | null = null;
  private _fkResizeUp: (() => void) | null = null;

  /** The display text shown in the FK search input */
  get FKSearchText(): string {
    if (this._fkInputText !== null) return this._fkInputText;
    return this.FKDisplayName || '';
  }

  /**
   * True when this FK currently points at a real record (has a value AND we can show
   * its name). Drives the "linked" affordance — the chain icon + accent — so the user
   * can tell at a glance this is a resolved link, not free text.
   */
  get FKHasLinkedValue(): boolean {
    return this.Value != null && this.Value !== '' && this.FKDisplayName != null;
  }

  /** Whether a dropdown row is the record currently linked by this FK (UUID-safe compare). */
  IsFKRowSelected(suggestion: FKSuggestion): boolean {
    const v = this.Value;
    const pk = suggestion.PrimaryKeyValue;
    if (v == null || pk == null) return false;
    return UUIDsEqual(String(v), String(pk));
  }

  /**
   * Resolves the related `EntityInfo` for this FK field (or polymorphic FK field)
   * via the instance provider (multi-provider safe — never the global `Metadata`).
   */
  private getRelatedEntityInfo(): EntityInfo | undefined {
    const relatedName = this.FieldInfo?.RelatedEntity;
    if (relatedName && relatedName.trim().length > 0) {
      return this.ProviderToUse.EntityByName(relatedName);
    }
    if (this.IsPolymorphicFK) {
      return this.resolvePolymorphicTargetEntityInfo();
    }
    return undefined;
  }

  /**
   * The lookup strategy for this field: a registration for `<HostEntity>.<FieldName>`, else one
   * for the related entity, else MJ's own. Memoized — resolution walks the class factory and the
   * answer cannot change while the field is bound to the same record and column.
   */
  private resolveStrategy(): FKLookupStrategy {
    if (!this._fkStrategy) {
      const relatedName = this.getRelatedEntityInfo()?.Name ?? this.FieldInfo?.RelatedEntity ?? '';
      const registered = ResolveFKLookupStrategy(
        this.Record?.EntityInfo?.Name ?? '',
        this.FieldName,
        relatedName
      );
      this._fkStrategyIsRegistered = registered !== null;
      this._fkStrategy = registered ?? new DefaultFKLookupStrategy();
    }
    return this._fkStrategy;
  }

  /**
   * True when an app registered a strategy for this field. The in-memory cached path answers a
   * different question from the one such a strategy exists to answer, so it must not short-circuit
   * past it — see {@link getCachedRecordsForRelatedEntity}.
   */
  private hasCustomStrategy(): boolean {
    this.resolveStrategy();
    return this._fkStrategyIsRegistered;
  }

  /** True when metadata or this instance's inputs scope or order the related rows. */
  private hasFKScoping(): boolean {
    return !!(
      this.FieldInfo?.RelatedEntityFilter ||
      this.FieldInfo?.RelatedEntityOrderBy ||
      this.FKExtraFilter ||
      this.FKOrderBy
    );
  }

  /** Everything the strategy needs for one lookup. Null when the field is not fully resolved. */
  private buildLookupContext(plan: FKColumnPlan, query: string): FKLookupContext | null {
    const relatedEntity = this.getRelatedEntityInfo();
    if (!relatedEntity || !this.FieldInfo || !this.Record) return null;
    const searchField = this.FKSearchField || plan.NameFieldName;
    const fields = Array.from(new Set([
      plan.PkFieldName, plan.NameFieldName, ...plan.ExtraFieldNames, searchField,
      ...(plan.IconFieldName ? [plan.IconFieldName] : [])
    ]));
    return {
      Record: this.Record,
      FieldInfo: this.FieldInfo,
      RelatedEntity: relatedEntity,
      Provider: this.ProviderToUse,
      Fields: fields,
      PkField: plan.PkFieldName,
      NameField: plan.NameFieldName,
      SearchField: searchField,
      Query: query,
      Scope: this.FKScope,
      MaxRows: this.FKMaxRows,
      Options: {
        ...this.FKLookupOptions,
        ExtraFilter: this.FKExtraFilter ?? '',
        OrderBy: this.FKOrderBy ?? '',
      },
    };
  }

  /**
   * Returns the LIVE cached array of records for the related entity IF a loaded
   * engine holds the full (unfiltered) set; otherwise null. Records are read-only —
   * never mutate. Wraps {@link BaseEngineRegistry.TryGetCachedRecords}.
   *
   * A registered strategy always wins: it exists precisely because "every row of the related
   * entity, filtered by name" is the wrong answer for this field, and filtering a cache in memory
   * would silently reinstate that answer. So does any scoping the default strategy would apply
   * (`RelatedEntityFilter`, `RelatedEntityOrderBy`, `[FKExtraFilter]`, `[FKOrderBy]`): the cache
   * cannot honour it, and the answer must not depend on which engines a page happened to load.
   */
  private getCachedRecordsForRelatedEntity(): BaseEntity[] | null {
    const relatedName = this.getRelatedEntityInfo()?.Name ?? this.FieldInfo?.RelatedEntity;
    if (!relatedName || this.hasCustomStrategy() || this.hasFKScoping()) return null;
    const registry = BaseEngineRegistry.Instance;
    const records = registry.TryGetCachedRecords<BaseEntity>(relatedName, { unfilteredOnly: true });
    // Treat an empty (or absent) cache as "no usable cache" so callers fall through
    // to the DB path and still show options on focus — never a blank dropdown.
    return records && records.length > 0 ? records : null;
  }

  /**
   * Builds (and memoizes) the column plan for the related entity: the name field,
   * the PK field used as the FK value, and the extra `DefaultInView` columns
   * (excluding the name + PK). Returns null when the related entity can't be resolved
   * or has no usable name/PK.
   */
  private buildColumnPlan(): FKColumnPlan | null {
    if (this._fkColumnPlan) {
      this.ensureLinkedFieldPrefsLoaded(this._fkColumnPlan);
      return this._fkColumnPlan;
    }

    const relatedEntity = this.getRelatedEntityInfo();
    if (!relatedEntity) return null;

    const pkFields = relatedEntity.PrimaryKeys;
    // Field-level security applies to the RELATED entity here, not this record's. A name field
    // the user cannot read would throw from every downstream Get() — so drop to the primary key,
    // which is unrestrictable by construction. This plan is the single chokepoint for every
    // related-record read the FK control makes (dropdown rows, search, create-and-select), so
    // filtering here is what keeps those safe rather than four separate guards.
    const user = this.ProviderToUse?.CurrentUser;
    const nameField = relatedEntity.NameField && relatedEntity.IsFieldReadableByUser(relatedEntity.NameField.Name, user)
        ? relatedEntity.NameField
        : null;
    if (!nameField && (!pkFields || pkFields.length !== 1)) return null;

    const nameFieldName = nameField ? nameField.Name : pkFields[0].Name;
    const pkFieldName = this.FieldInfo?.RelatedEntityFieldName || (pkFields?.[0]?.Name ?? 'ID');

    // A field flagged ExtendedType='Icon' holds a per-row icon class — render it
    // as the row's leading glyph, not as a text column.
    const iconField = relatedEntity.Fields.find(f => f.ExtendedType === 'Icon' && relatedEntity.IsFieldReadableByUser(f.Name, user));
    const iconFieldName = iconField?.Name ?? null;

    const columnFields = this.computeOrderedColumns(relatedEntity, nameFieldName, pkFieldName, iconFieldName)
        .filter(c => relatedEntity.IsFieldReadableByUser(c, user));
    const extraFieldNames = columnFields.filter(c => c !== nameFieldName);

    this._fkColumnPlan = {
      NameFieldName: nameFieldName,
      PkFieldName: pkFieldName,
      ColumnFields: columnFields,
      ExtraFieldNames: extraFieldNames,
      ExtraHeaders: extraFieldNames.map(n => this.labelForRelatedField(n)),
      IconFieldName: iconFieldName,
      EntityIcon: relatedEntity.Icon || null
    };
    this.FKSearchableFields = this.buildSearchableFields(this._fkColumnPlan);
    this.ensureLinkedFieldPrefsLoaded(this._fkColumnPlan);
    return this._fkColumnPlan;
  }

  /**
   * Whether a `DefaultInView` field is worth showing as an extra dropdown column.
   * Excludes columns that read as opaque noise to a human picking a record:
   *   • Primary keys (UUIDs/identities).
   *   • Foreign-key columns — these hold the related record's raw ID (e.g. `ParentID`
   *     → a GUID), not a human-readable label. The view's joined *name* field (if it's
   *     itself `DefaultInView`) is the readable substitute and is kept.
   */
  private isUsefulExtraColumn(f: EntityFieldInfo): boolean {
    if (f.IsPrimaryKey) return false;
    if (f.RelatedEntityID && f.RelatedEntityID.length > 0) return false; // foreign key → raw ID
    return true;
  }

  /**
   * The ordered list of display columns INCLUDING the name field — the user-reorderable
   * column order. Honors a user `visibleFields` override (exact set + order, letting them
   * add fields like ID, drop defaults, or move the name field); otherwise falls back to
   * `[name, ...DefaultInView columns]`. The name field is always guaranteed present, and
   * the icon field is never a text column.
   */
  private computeOrderedColumns(
    relatedEntity: EntityInfo, nameFieldName: string, pkFieldName: string, iconFieldName: string | null
  ): string[] {
    const exists = (n: string) => n !== iconFieldName && !!relatedEntity.Fields.find(f => f.Name === n);

    const saved = this.fkHostEntityName && this.fkFieldCodeName
      ? LinkedFieldOptionsStore.Instance.Get(this.fkHostEntityName, this.fkFieldCodeName) : undefined;

    let cols: string[];
    if (saved?.visibleFields) {
      cols = saved.visibleFields.filter(exists);
      // Migrate older prefs (stored extras-only, without the name field) and guarantee
      // the name field is always present.
      if (!cols.includes(nameFieldName)) cols = [nameFieldName, ...cols];
    } else {
      const defaults = relatedEntity.Fields
        .filter(f => f.DefaultInView && f.Name !== nameFieldName && f.Name !== pkFieldName
          && f.Name !== iconFieldName && this.isUsefulExtraColumn(f))
        .map(f => f.Name);
      cols = [nameFieldName, ...defaults];
    }

    // De-dupe (preserve order) and ensure the name field is present.
    const seen = new Set<string>();
    const ordered = cols.filter(c => (seen.has(c) ? false : (seen.add(c), true)));
    if (!ordered.includes(nameFieldName)) ordered.unshift(nameFieldName);
    return ordered;
  }

  // ============================================
  // SCOPE PICKER + PER-USER PREFS
  // ============================================

  /** Host entity name (the entity whose form this field belongs to), or null. */
  private get fkHostEntityName(): string | null {
    return this.Record?.EntityInfo?.Name ?? null;
  }

  /** This FK field's code name on the host entity, or null. */
  private get fkFieldCodeName(): string | null {
    return this.FieldInfo?.Name ?? null;
  }

  /** Whether the active search column is the name field (drives where we highlight). */
  private isSearchingNameField(plan: FKColumnPlan): boolean {
    return !this.FKSearchField || this.FKSearchField === plan.NameFieldName;
  }

  /** A field is scope-searchable if it's a string column (LIKE-able) and not a system column. */
  private isScopeSearchableField(f: EntityFieldInfo): boolean {
    if (f.TSType !== EntityFieldTSType.String) return false;
    if (f.Name.startsWith('__mj_')) return false;
    return true;
  }

  /** Friendly label for a related-entity field code name. */
  private labelForRelatedField(name: string): string {
    return this.getRelatedEntityInfo()?.Fields.find(x => x.Name === name)?.DisplayNameOrName ?? name;
  }

  /** Whether a field code name exists on the related entity (guards stale saved prefs). */
  private isValidRelatedField(name: string): boolean {
    return !!this.getRelatedEntityInfo()?.Fields.find(x => x.Name === name);
  }

  /**
   * Build the scope-picker field list: the name + shown columns ('shown' group),
   * then any other searchable string fields like ID/Status ('other' group).
   */
  private buildSearchableFields(plan: FKColumnPlan): FKSearchableField[] {
    const re = this.getRelatedEntityInfo();
    if (!re) return [];
    const iconFor = (fieldName: string) => {
      if (fieldName === plan.NameFieldName) return 'fa-solid fa-font';
      return re.Fields.find(x => x.Name === fieldName)?.IsPrimaryKey ? 'fa-solid fa-hashtag' : 'fa-solid fa-tag';
    };
    // 'shown' group rendered in the actual column order so the menu matches the grid
    // (and so the up/down arrows hide correctly on the true first/last columns).
    const shown = new Set(plan.ColumnFields);
    const list: FKSearchableField[] = plan.ColumnFields.map(fieldName => ({
      FieldName: fieldName,
      Label: this.labelForRelatedField(fieldName),
      Icon: iconFor(fieldName),
      Group: 'shown' as const
    }));
    for (const f of re.Fields) {
      if (shown.has(f.Name) || f.Name === plan.IconFieldName) continue;
      if (!this.isScopeSearchableField(f)) continue;
      list.push({
        FieldName: f.Name,
        Label: f.DisplayNameOrName,
        Icon: f.IsPrimaryKey ? 'fa-solid fa-hashtag' : 'fa-solid fa-font',
        Group: 'other'
      });
    }
    return list;
  }

  /**
   * Load this (host entity, FK field)'s saved prefs — search scope, sort, column
   * widths — once per field. No-ops when the field hasn't changed. Falls back to
   * defaults (search the name field, natural sort, content-sized columns) and only
   * applies a saved value when it still resolves to a real field.
   */
  private ensureLinkedFieldPrefsLoaded(plan: FKColumnPlan): void {
    const key = this.fkHostEntityName && this.fkFieldCodeName
      ? `${this.fkHostEntityName}|${this.fkFieldCodeName}` : null;
    if (key === this._fkPrefKey) return;
    this._fkPrefKey = key;

    // Defaults
    this.FKSearchField = plan.NameFieldName;
    this._fkColWidths = {};

    const saved = this.fkHostEntityName && this.fkFieldCodeName
      ? LinkedFieldOptionsStore.Instance.Get(this.fkHostEntityName, this.fkFieldCodeName) : undefined;
    if (saved) {
      if (saved.searchField && this.isValidRelatedField(saved.searchField)) {
        this.FKSearchField = saved.searchField;
      }
      if (saved.sortField !== undefined && (saved.sortField === null || this.isValidRelatedField(saved.sortField))) {
        this.FKSortField = saved.sortField;
        this.FKSortDir = saved.sortDir ?? 'asc';
      }
      if (saved.colWidths) this._fkColWidths = { ...saved.colWidths };
    }
    this.FKSearchFieldLabel = this.labelForRelatedField(this.FKSearchField);
  }

  /**
   * Format a raw cell value for display in the dropdown (delegates to the pure helper). The
   * related entity's column type lets a SQL `date` render as its stored day (MJ#4210).
   */
  private formatCell(val: unknown, fieldName?: string): string {
    const sqlType = fieldName ? this.getRelatedEntityInfo()?.Fields.find(f => f.Name === fieldName)?.Type : undefined;
    return FormatFKCell(val, sqlType);
  }

  /**
   * Build the suggestion view-models from a set of plain rows (cached or DB),
   * applying the typed-query substring highlight to the name column.
   * `getField` abstracts cached BaseEntity rows (`.Get(name)`) vs simple objects.
   */
  private buildSuggestions(
    rows: ReadonlyArray<{ get: (field: string) => unknown }>,
    plan: FKColumnPlan,
    query: string,
    groupKey: string = MjFormFieldComponent.FK_RESULTS_GROUP,
    decoration: ReadonlyArray<FKLookupRow> = []
  ): FKSuggestion[] {
    const searchField = this.FKSearchField || plan.NameFieldName;
    // Only highlight the column actually being searched, and only when enabled.
    const nameQuery = (this.FKHighlightMatches && this.isSearchingNameField(plan)) ? query : '';
    return rows.map((row, index) => {
      const name = this.formatCell(row.get(plan.NameFieldName), plan.NameFieldName);
      // Per-row icon from the entity's ExtendedType='Icon' field; else the
      // entity-level icon; else none.
      const rowIcon = plan.IconFieldName ? this.formatCell(row.get(plan.IconFieldName), plan.IconFieldName).trim() : '';
      return {
        PrimaryKeyValue: row.get(plan.PkFieldName),
        DisplayName: name,
        // Empty query yields the (still HTML-escaped) plain name — no marks.
        HighlightedName: HighlightSearchMatches(name, nameQuery, 'mj-forms-search-highlight'),
        ExtraColumns: plan.ExtraFieldNames.map((fieldName, i) => {
          const value = this.formatCell(row.get(fieldName), fieldName);
          const colQuery = (this.FKHighlightMatches && fieldName === searchField) ? query : '';
          return {
            FieldName: fieldName,
            Header: plan.ExtraHeaders[i],
            Value: value,
            HighlightedValue: HighlightSearchMatches(value, colQuery, 'mj-forms-search-highlight')
          };
        }),
        Icon: (rowIcon || plan.EntityIcon) || null,
        GroupKey: groupKey,
        Secondary: decoration[index]?.Secondary,
        Chips: decoration[index]?.Chips,
        Row: decoration[index]
      };
    });
  }

  /** Rows belonging to one group, in the dropdown's overall (sorted) order. */
  FKSuggestionsInGroup(groupKey: string): FKSuggestion[] {
    return this.FKSuggestions.filter(s => s.GroupKey === groupKey);
  }

  /** Index of a row within the flat, keyboard-navigable list. */
  FKIndexOf(suggestion: FKSuggestion): number {
    return this.FKSuggestions.indexOf(suggestion);
  }

  /** Apply a freshly-built suggestion list to the dropdown state + reposition + portal. */
  private applySuggestions(suggestions: FKSuggestion[], plan: FKColumnPlan): void {
    // Pinned "currently selected" row: in browse mode (empty query) with a valid linked
    // value, lift the selected record into a sticky section and remove it from the list so
    // the user can keep it or pick another without clearing first.
    this.FKSelectedSuggestion = null;
    const browseMode = this._fkQuery.trim().length === 0;
    if (browseMode && this.FKHasLinkedValue) {
      const idx = suggestions.findIndex(s => this.IsFKRowSelected(s));
      if (idx >= 0) {
        this.FKSelectedSuggestion = suggestions[idx];
        suggestions = suggestions.filter((_, i) => i !== idx);
      } else {
        // Selected record isn't in the (first-N) result — show a lightweight pinned row.
        this.FKSelectedSuggestion = this.buildSelectedFallbackSuggestion(plan);
      }
    }

    this._fkSuggestionsNatural = suggestions;
    this.FKNameField = plan.NameFieldName;
    // Full ordered column list (incl. the name field) + matching headers.
    this.FKColumnFields = plan.ColumnFields;
    this.FKColumnHeaders = plan.ColumnFields.map(c => c === plan.NameFieldName ? 'Name' : this.labelForRelatedField(c));
    this.FKHasIconColumn = (this.FKSelectedSuggestion?.Icon != null) || suggestions.some(s => s.Icon != null);
    this.FKSuggestions = this.sortSuggestions(suggestions);
    this.FKActiveIndex = this.FKSuggestions.length > 0 ? 0 : -1;
    this.FKSearchError = null;
    this.FKNoMatches = suggestions.length === 0 && !this.FKSelectedSuggestion;

    // Show the dropdown for rows, a "no matches" state, or just the pinned selection.
    this.ShowFKDropdown = suggestions.length > 0 || this.FKNoMatches || !!this.FKSelectedSuggestion;
    if (this.ShowFKDropdown && this._lastFKInputEl) {
      this.updateDropdownPosition(this._lastFKInputEl);
      this.startScrollListener();
      this.portalDropdownToBody();
    }
    this.cdr.markForCheck();
  }

  /**
   * Build a lightweight pinned row for the selected record when it isn't present in the
   * current result set (DB beyond first-N, or cached beyond the focus-show limit). We have
   * its display name from the FK name resolution; extra-column values are left blank.
   */
  private buildSelectedFallbackSuggestion(plan: FKColumnPlan): FKSuggestion | null {
    const name = this.FKDisplayName;
    if (this.Value == null || this.Value === '' || !name) return null;
    return {
      PrimaryKeyValue: this.Value,
      DisplayName: name,
      HighlightedName: HighlightSearchMatches(name, '', 'mj-forms-search-highlight'),
      ExtraColumns: plan.ExtraFieldNames.map((fn, i) => ({
        FieldName: fn, Header: plan.ExtraHeaders[i], Value: '', HighlightedValue: ''
      })),
      Icon: plan.EntityIcon ?? null,
      // Rendered in its own pinned section above the grid, never inside a group.
      GroupKey: MjFormFieldComponent.FK_RESULTS_GROUP
    };
  }

  /**
   * Returns a sorted copy of the suggestions per the active sort column/direction, sorting
   * WITHIN each group and preserving group order. Null sort field → natural order (original
   * array, untouched). Sorts on the name column's `DisplayName` or the matching extra column's
   * formatted `Value`, case-insensitively.
   *
   * Sorting the flat concatenation instead would break two things, and `FKSortField` is restored
   * from saved preferences — so a user who once sorted a column would get both on every open:
   * "Recent" is ordered by recency and a global sort alphabetizes that away, and the template
   * renders group by group while the keyboard walks the flat array, so the two orders diverge and
   * arrow keys skip rows the user can see.
   */
  private sortSuggestions(suggestions: FKSuggestion[]): FKSuggestion[] {
    const field = this.FKSortField;
    if (!field) return suggestions;
    const keyOf = (s: FKSuggestion): string => {
      if (field === this.FKNameField) return s.DisplayName ?? '';
      return s.ExtraColumns.find(c => c.FieldName === field)?.Value ?? '';
    };
    const dir = this.FKSortDir === 'desc' ? -1 : 1;
    const compare = (a: FKSuggestion, b: FKSuggestion): number =>
      dir * keyOf(a).localeCompare(keyOf(b), undefined, { numeric: true, sensitivity: 'base' });

    // Group order is the render order; only the rows inside a group move.
    const order: string[] = [];
    const byGroup = new Map<string, FKSuggestion[]>();
    for (const suggestion of suggestions) {
      let rows = byGroup.get(suggestion.GroupKey);
      if (!rows) {
        rows = [];
        byGroup.set(suggestion.GroupKey, rows);
        order.push(suggestion.GroupKey);
      }
      rows.push(suggestion);
    }
    return order.flatMap(key => [...(byGroup.get(key) ?? [])].sort(compare));
  }

  /**
   * Toggle the sort on a column header: same column cycles asc → desc → none;
   * a new column starts at asc. Re-derives the visible list from the natural snapshot.
   */
  OnFKSortToggle(fieldName: string): void {
    if (this.FKSortField === fieldName) {
      if (this.FKSortDir === 'asc') this.FKSortDir = 'desc';
      else { this.FKSortField = null; this.FKSortDir = 'asc'; } // desc → cleared
    } else {
      this.FKSortField = fieldName;
      this.FKSortDir = 'asc';
    }
    this.FKSuggestions = this.sortSuggestions(this._fkSuggestionsNatural);
    this.FKActiveIndex = this.FKSuggestions.length > 0 ? 0 : -1;
    this.persistLinkedFieldSort();
    this.cdr.markForCheck();
  }

  /** Persist the active sort for this (host entity, FK field) pair. */
  private persistLinkedFieldSort(): void {
    if (this.fkHostEntityName && this.fkFieldCodeName) {
      LinkedFieldOptionsStore.Instance.SetSort(
        this.fkHostEntityName, this.fkFieldCodeName, this.FKSortField, this.FKSortDir
      );
    }
  }

  /** FontAwesome class for a column header's sort indicator (idle / asc / desc). */
  FKSortIcon(fieldName: string): string {
    if (this.FKSortField !== fieldName) return 'fa-solid fa-sort mj-fk-sort-icon mj-fk-sort-icon--idle';
    return this.FKSortDir === 'asc'
      ? 'fa-solid fa-sort-up mj-fk-sort-icon'
      : 'fa-solid fa-sort-down mj-fk-sort-icon';
  }

  // ---- Scope pill (search-field picker) ----

  /** Toggle the scope-picker menu. mousedown+preventDefault keeps the input focused. */
  OnFKScopeToggle(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.FKShowScopeMenu = !this.FKShowScopeMenu;
    this.cdr.markForCheck();
  }

  /** Whether a scope-menu row is the active search field. */
  IsFKScopeActive(field: FKSearchableField): boolean {
    return field.FieldName === (this.FKSearchField || this.FKNameField);
  }

  /** Whether there are non-visible searchable fields (drives the "Other fields" group). */
  get FKHasOtherSearchableFields(): boolean {
    return this.FKSearchableFields.some(f => f.Group === 'other');
  }

  /** User picked a field to search by — persist the override and re-run the search. */
  OnFKScopeSelect(event: MouseEvent, field: FKSearchableField): void {
    event.preventDefault();
    this.selectScope(field);
  }

  /** Set the active search field (used by click + the no-drag path of menu drag). */
  private selectScope(field: FKSearchableField): void {
    this.FKSearchField = field.FieldName;
    this.FKSearchFieldLabel = field.Label;
    this.FKShowScopeMenu = false;
    if (this.fkHostEntityName && this.fkFieldCodeName) {
      LinkedFieldOptionsStore.Instance.SetSearchField(this.fkHostEntityName, this.fkFieldCodeName, field.FieldName);
    }
    this.rerunCurrentFKSearch();
    this.cdr.markForCheck();
  }

  /** Re-run the active query against the (possibly newly-chosen) search field. */
  private rerunCurrentFKSearch(): void {
    const query = this._fkQuery;
    const cached = this.getCachedRecordsForRelatedEntity();
    if (cached) this.searchCachedEntity(cached, query);
    else void this.searchRelatedEntity(query);
  }

  // ---- Column visibility (show/hide a field as a column) ----

  /** Whether a field is currently rendered as a column (the Name column is always shown). */
  IsFKColumnVisible(field: FKSearchableField): boolean {
    return field.FieldName === this.FKNameField || this.FKColumnFields.includes(field.FieldName);
  }

  /** Whether this field's column visibility can be toggled (Name is always shown). */
  CanToggleFKColumn(field: FKSearchableField): boolean {
    return field.FieldName !== this.FKNameField;
  }

  /**
   * Toggle whether a field shows as a column. Persists the full visible set, then
   * rebuilds the column plan + re-runs the search so the grid reflects it live.
   * stopPropagation so the row's search-scope click doesn't also fire.
   */
  OnFKColumnToggle(event: MouseEvent, field: FKSearchableField): void {
    event.preventDefault();
    event.stopPropagation();
    if (!this.CanToggleFKColumn(field)) return;

    const next = [...this.FKColumnFields];
    const idx = next.indexOf(field.FieldName);
    if (idx >= 0) next.splice(idx, 1);
    else next.push(field.FieldName);
    this.applyVisibleColumns(next);
  }

  /** Persist a new visible-column set/order and rebuild the grid live. */
  private applyVisibleColumns(cols: string[]): void {
    if (this.fkHostEntityName && this.fkFieldCodeName) {
      LinkedFieldOptionsStore.Instance.SetVisibleFields(this.fkHostEntityName, this.fkFieldCodeName, cols);
    }
    this._fkColumnPlan = null; // force rebuild with the new column set/order
    this.rerunCurrentFKSearch();
    this.cdr.markForCheck();
  }

  // ---- Column reorder (up/down arrows in the field-selector menu) ----

  /** Whether the column can move up (it's a column and not already first). */
  CanMoveFKColumnUp(field: string): boolean {
    return this.FKColumnFields.indexOf(field) > 0;
  }

  /** Whether the column can move down (it's a column and not already last). */
  CanMoveFKColumnDown(field: string): boolean {
    const i = this.FKColumnFields.indexOf(field);
    return i >= 0 && i < this.FKColumnFields.length - 1;
  }

  /**
   * Move a column one slot up (delta -1) or down (delta +1) and persist. mousedown +
   * stopPropagation so the row's select-scope handler doesn't fire and the menu stays open.
   */
  MoveFKColumn(event: MouseEvent, field: string, delta: -1 | 1): void {
    event.preventDefault();
    event.stopPropagation();
    const cols = [...this.FKColumnFields];
    const i = cols.indexOf(field);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= cols.length) return;
    [cols[i], cols[j]] = [cols[j], cols[i]];
    this.applyVisibleColumns(cols);
  }

  /**
   * CSS `grid-template-columns` for the dropdown grid: optional icon column, then one
   * track per ordered column. The LAST column grows to fill any remaining width (`1fr`)
   * so the grid never leaves dead space on the right; earlier columns size to content.
   * A user-resized column uses its saved pixel width as the floor.
   */
  get FKGridTemplateColumns(): string {
    const cols: string[] = [];
    if (this.FKHasIconColumn) cols.push('min-content');
    const lastIdx = this.FKColumnFields.length - 1;
    this.FKColumnFields.forEach((field, i) => cols.push(this.fkColumnTrack(field, i === lastIdx)));
    return cols.join(' ');
  }

  /**
   * Track sizing for one column. Resized → fixed px (the last column still grows past it
   * via `1fr` when there's room). Default → content-sized, except the last column which
   * fills remaining space.
   */
  private fkColumnTrack(field: string, isLast: boolean): string {
    const w = this._fkColWidths[field];
    const min = field === this.FKNameField ? 120 : 80;
    if (w) return isLast ? `minmax(${w}px, 1fr)` : `${w}px`;
    return isLast ? `minmax(${min}px, 1fr)` : `minmax(${min}px, max-content)`;
  }

  /** Whether a column's cells should stretch to fill their track (last column or resized). */
  FKColumnFillsTrack(field: string, isLast: boolean): boolean {
    return isLast || this._fkColWidths[field] != null;
  }

  /** The built cell (value + highlighted html) for a non-name column of a suggestion. */
  FKCellFor(suggestion: FKSuggestion, field: string): FKSuggestionColumn | undefined {
    return suggestion.ExtraColumns.find(c => c.FieldName === field);
  }

  /** Header sort handler (grid headers click-to-sort only; drag-reorder is menu-only). */
  OnFKHeaderSort(event: MouseEvent, field: string): void {
    event.preventDefault(); // keep input focus so the body-portaled dropdown stays open
    this.OnFKSortToggle(field);
  }

  // ---- Column resize (drag a header's right edge) ----

  /** Begin resizing a column. stopPropagation so the header's sort handler doesn't fire. */
  OnFKColResizeStart(event: MouseEvent, field: string): void {
    event.preventDefault();
    event.stopPropagation();
    const headerCell = (event.target as HTMLElement).closest('.mj-fk-hcell') as HTMLElement | null;
    const startWidth = headerCell ? headerCell.offsetWidth : 120;
    this._fkResize = { field, startX: event.clientX, startWidth };
    this._fkResizeMove = (e: MouseEvent) => this.onFKColResizeMove(e);
    this._fkResizeUp = () => this.onFKColResizeEnd();
    document.addEventListener('mousemove', this._fkResizeMove);
    document.addEventListener('mouseup', this._fkResizeUp);
  }

  private onFKColResizeMove(e: MouseEvent): void {
    if (!this._fkResize) return;
    const width = Math.max(60, Math.round(this._fkResize.startWidth + (e.clientX - this._fkResize.startX)));
    this._fkColWidths = { ...this._fkColWidths, [this._fkResize.field]: width };
    this.cdr.markForCheck();
  }

  private onFKColResizeEnd(): void {
    if (this._fkResize) {
      const width = this._fkColWidths[this._fkResize.field];
      if (width && this.fkHostEntityName && this.fkFieldCodeName) {
        LinkedFieldOptionsStore.Instance.SetColWidth(
          this.fkHostEntityName, this.fkFieldCodeName, this._fkResize.field, width
        );
      }
    }
    this.teardownFKResizeListeners();
    this.cdr.markForCheck();
  }

  private teardownFKResizeListeners(): void {
    if (this._fkResizeMove) document.removeEventListener('mousemove', this._fkResizeMove);
    if (this._fkResizeUp) document.removeEventListener('mouseup', this._fkResizeUp);
    this._fkResize = null;
    this._fkResizeMove = null;
    this._fkResizeUp = null;
  }

  /**
   * Flip between the strategy's narrow population and its wide one — "Customers" versus
   * "All organizations" — and re-run the current lookup in the new scope.
   */
  OnFKScopeChange(event: MouseEvent): void {
    event.preventDefault(); // keep focus on the input so the dropdown stays open
    this.FKScope = this.FKScope === 'primary' ? 'all' : 'primary';
    void this.searchRelatedEntity(this._fkQuery);
  }

  /** Handle typing in the FK search input */
  OnFKInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    this._fkInputText = input.value;
    this._lastFKInputEl = input;
    this.FKIsMatched = false;

    const query = this._fkInputText;

    // Cached fast path: filter the in-memory array immediately (no DB, no debounce).
    const cached = this.getCachedRecordsForRelatedEntity();
    if (cached) {
      if (this._fkSearchTimeout) { clearTimeout(this._fkSearchTimeout); this._fkSearchTimeout = null; }
      this.searchCachedEntity(cached, query);
      return;
    }

    // DB path: debounce a RunView search. Empty query (cleared field) → first N,
    // so clearing the field reveals the list rather than closing it.
    if (this._fkSearchTimeout) clearTimeout(this._fkSearchTimeout);
    this._fkSearchTimeout = setTimeout(() => {
      void this.searchRelatedEntity(this._fkInputText ?? '');
    }, 300);
  }

  /**
   * Show dropdown on focus. With a cached-unfiltered entity we immediately show the
   * first N rows (sorted by name) even on empty input — zero DB round-trips. Without
   * a cache we keep prior behavior: only re-open if we already have suggestions.
   */
  OnFKFocus(event: FocusEvent): void {
    const input = event.target as HTMLInputElement;
    this._lastFKInputEl = input;
    // Focus regained inside the blur grace window: that blur must not close the panel this
    // focus is about to open, nor retire the lookup it starts.
    this.cancelPendingFKBlur();
    this.FKFocused = true; // reveal the scope pill while focused
    // Select any pre-filled (linked) text so the first keystroke replaces it instead
    // of appending — matches how a searchable dropdown behaves.
    if (input.value) input.select();
    this.showInitialFKSuggestions();
  }

  /**
   * Show the initial suggestion list (no/empty query): the full set from a cached
   * unfiltered engine, otherwise the first N rows via a DB query. Used on focus and
   * when the field is cleared, so the user always sees options without typing.
   */
  private showInitialFKSuggestions(): void {
    // Always show the FULL list (empty query) on focus/clear — even when a value is
    // already selected — so the user can browse and re-pick like a normal dropdown.
    // Filtering only kicks in once they actually type (OnFKInput).
    const cached = this.getCachedRecordsForRelatedEntity();
    if (cached) {
      if (this._fkSearchTimeout) { clearTimeout(this._fkSearchTimeout); this._fkSearchTimeout = null; }
      this.searchCachedEntity(cached, '');
      return;
    }
    void this.searchRelatedEntity('');
  }

  /**
   * In-memory search over a cached-unfiltered entity array. Case-insensitive substring
   * on the name field. Empty query → first N rows sorted by name (focus-show). Instant,
   * no spinner, no DB.
   */
  private searchCachedEntity(records: ReadonlyArray<BaseEntity>, query: string): void {
    const plan = this.buildColumnPlan();
    if (!plan) { this.closeFKDropdown(); this.cdr.markForCheck(); return; }

    this._fkQuery = query;
    const accessor = (r: BaseEntity) => ({ get: (field: string) => r.Get(field) });
    // plan.NameFieldName is already vetted for readability by buildColumnPlan; FKSearchField is
    // caller-supplied and is not, so it falls back rather than throwing on the first row.
    const relatedInfo = records[0]?.EntityInfo;
    const searchField =
      this.FKSearchField && relatedInfo?.IsFieldReadableByUser(this.FKSearchField, this.ProviderToUse?.CurrentUser) !== false
        ? this.FKSearchField
        : plan.NameFieldName;
    const matches = FilterCachedFKRows(
      records,
      query,
      MjFormFieldComponent.FK_FOCUS_SHOW_LIMIT,
      r => r.Get(searchField)
    );

    this.FKLoading = false;
    // The cached path is only reached for the default strategy, so there is one ungrouped,
    // unlabelled group and no scope toggle.
    this.FKGroups = [{ Key: MjFormFieldComponent.FK_RESULTS_GROUP, Label: null }];
    this.FKScopeLabels = null;
    this.applySuggestions(this.buildSuggestions(matches.map(accessor), plan, query), plan);
  }

  /** Hide dropdown on blur, revert to matched name if user didn't select */
  OnFKBlur(): void {
    // Small delay so mousedown on dropdown items / scope menu fires first
    this.cancelPendingFKBlur();
    this._fkBlurTimeout = setTimeout(() => {
      this._fkBlurTimeout = null;
      this.closeFKDropdown();
      this.FKShowScopeMenu = false;
      this.FKFocused = false; // hide the scope pill
      // If user was typing but didn't select, revert to display name
      if (!this.FKIsMatched && this._fkInputText !== null) {
        this._fkInputText = null;
      }
      this.cdr.markForCheck();
    }, 200);
  }

  private cancelPendingFKBlur(): void {
    if (this._fkBlurTimeout) {
      clearTimeout(this._fkBlurTimeout);
      this._fkBlurTimeout = null;
    }
  }

  /**
   * Keyboard navigation in the FK input: ArrowDown/ArrowUp move the active row,
   * Enter selects it, Escape closes the dropdown.
   */
  OnFKKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      // Escape closes the panel and is consumed: the same key reaching the document would
      // also close a dialog hosting the form (mj-dialog listens for document Escape), and
      // dismissing a picker must not take the whole form with it. With no panel open the key
      // is left alone, so it still closes the dialog when that is what the user means.
      if (this.ShowFKDropdown) {
        event.preventDefault();
        event.stopPropagation();
        this.closeFKDropdown();
        this.cdr.markForCheck();
      }
      return;
    }
    if (!this.ShowFKDropdown || this.FKSuggestions.length === 0) return;
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        this.FKActiveIndex = Math.min(this.FKActiveIndex + 1, this.FKSuggestions.length - 1);
        this.scrollActiveOptionIntoView();
        this.cdr.markForCheck();
        break;
      case 'ArrowUp':
        event.preventDefault();
        this.FKActiveIndex = Math.max(this.FKActiveIndex - 1, 0);
        this.scrollActiveOptionIntoView();
        this.cdr.markForCheck();
        break;
      case 'Enter': {
        const active = this.FKSuggestions[this.FKActiveIndex];
        if (active) {
          event.preventDefault();
          void this.selectFKSuggestion(active);
        }
        break;
      }
    }
  }

  /** Scroll the keyboard-active option into view inside the (possibly portaled) dropdown. */
  private scrollActiveOptionIntoView(): void {
    Promise.resolve().then(() => {
      const dropdown = this._portaledDropdownEl
        ?? (this.hostRef?.nativeElement?.querySelector('.mj-fk-dropdown') as HTMLElement | null);
      const active = dropdown?.querySelectorAll('.mj-fk-option')[this.FKActiveIndex] as HTMLElement | undefined;
      active?.scrollIntoView({ block: 'nearest' });
    });
  }

  /** Select an item from the FK dropdown (mouse) */
  OnFKSelectItem(suggestion: FKSuggestion, event: MouseEvent): void {
    event.preventDefault();
    void this.selectFKSuggestion(suggestion);
  }

  /**
   * Shared selection logic for mouse-click and keyboard-Enter. The strategy gets to veto the
   * pick first — that is how a field asks the user to confirm a consequential choice.
   */
  private async selectFKSuggestion(suggestion: FKSuggestion): Promise<void> {
    const capturedRecord = this.Record;
    if (this._destroyed || !this.EditMode || !capturedRecord) return;
    const selectSeq = ++this._fkSelectSeq;

    const plan = this.buildColumnPlan();
    const context = plan ? this.buildLookupContext(plan, this._fkQuery) : null;
    if (plan && context) {
      // The strategy's own row when it supplied one, so a veto can read every value it returned.
      const row: FKLookupRow = suggestion.Row ?? {
        Values: {
          [plan.PkFieldName]: suggestion.PrimaryKeyValue,
          [plan.NameFieldName]: suggestion.DisplayName,
        },
      };
      // A strategy that throws here must not swallow the user's click. Fail OPEN: the veto is an
      // opportunity to confirm, not a security boundary, so a broken one lets the pick through
      // rather than making the field unusable.
      let vetoed = false;
      try {
        vetoed = !(await this.resolveStrategy().BeforeSelect(context, row));
      } catch (err) {
        LogError(`FK lookup strategy BeforeSelect failed for ${this.FieldName}: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (this._destroyed || !this.EditMode || this.Record !== capturedRecord || selectSeq !== this._fkSelectSeq) {
        return;
      }
      if (vetoed) {
        this.cdr.markForCheck();
        return;
      }
    }

    if (this._destroyed || !this.EditMode || this.Record !== capturedRecord || selectSeq !== this._fkSelectSeq) {
      return;
    }

    this._fkInputText = suggestion.DisplayName;
    this.Value = suggestion.PrimaryKeyValue;
    this.FKIsMatched = true;
    this.setResolvedFKName(suggestion.PrimaryKeyValue, suggestion.DisplayName);
    this.closeFKDropdown();

    // Update virtual name field for visual consistency after save
    const nameFieldMap = this.FieldInfo?.RelatedEntityNameFieldMap;
    if (nameFieldMap) {
      this.Record.Set(nameFieldMap, suggestion.DisplayName);
    }
    this.rememberPick(suggestion.PrimaryKeyValue);
    this.cdr.markForCheck();
  }

  /** Record a pick so it leads the browse list next time this user opens this dropdown. */
  private rememberPick(primaryKeyValue: unknown): void {
    LinkedFieldOptionsStore.Instance.PushRecentPick(
      this.Record?.EntityInfo?.Name ?? '',
      this.FieldName,
      String(primaryKeyValue ?? '')
    );
  }

  // ---- Inline "create new related record" ----

  /**
   * Whether to show the inline-create affordance: the field opts in (`AllowFKCreate`),
   * the related entity resolves, and the current user can create records of it (entity
   * allows creation + role permits — `GetUserPermisions().CanCreate` folds in `AllowCreateAPI`).
   */
  get CanCreateFK(): boolean {
    if (!this.AllowFKCreate) return false;
    const re = this.getRelatedEntityInfo();
    const user = this.ProviderToUse?.CurrentUser;
    if (!re || !user) return false;
    return re.GetUserPermisions(user)?.CanCreate === true;
  }

  /** Footer label: prefilled with the typed text when present, else generic "create new". */
  get FKCreateLabel(): string {
    const entityLabel = this.getRelatedEntityInfo()?.DisplayName || this.FieldInfo?.RelatedEntity || 'record';
    const query = this._fkQuery.trim();
    return query ? `Create "${query}"` : `Create new ${entityLabel}`;
  }

  /**
   * Ask the host (app layer) to create a new related record, prefilled with the typed
   * text as the name. We only EMIT the request — opening the form is the app's job (the
   * generic forms layer must not depend on the app-level form presenter). The host calls
   * `Complete(record)` when saved and we select it.
   */
  OnFKCreateNew(event: MouseEvent): void {
    event.preventDefault(); // don't blur the input before we capture the query
    const plan = this.buildColumnPlan();
    const relatedEntity = this.getRelatedEntityInfo()?.Name || this.FieldInfo?.RelatedEntity;
    if (!plan || !relatedEntity) return;

    const query = this._fkQuery.trim();
    this.FKShowScopeMenu = false;
    this.FKFocused = false;
    this.closeFKDropdown();
    this.cdr.markForCheck();

    const context = this.buildLookupContext(plan, query);
    // Prefill is a convenience; a strategy that throws should cost the user the prefill, not the
    // ability to create a record.
    let newRecordValues: Record<string, unknown> = {};
    if (context) {
      try {
        newRecordValues = this.resolveStrategy().CreateDefaults(context);
      } catch (err) {
        LogError(`FK lookup strategy CreateDefaults failed for ${this.FieldName}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const capturedRecord = this.Record;
    if (this._destroyed || !this.EditMode || !capturedRecord) return;
    const selectSeq = ++this._fkSelectSeq;

    this.Navigate.emit({
      Kind: 'create-related',
      EntityName: relatedEntity,
      NewRecordValues: Object.keys(newRecordValues).length ? newRecordValues : undefined,
      Presentation: this.FKCreatePresentation,
      Provider: this.Provider ?? undefined,
      Complete: (created: BaseEntity | null) => {
        if (created) this.selectCreatedFKRecord(created, plan, capturedRecord, selectSeq);
      },
    });
  }

  /** Select a freshly-created related record as this field's value. */
  private selectCreatedFKRecord(
    created: BaseEntity,
    plan: FKColumnPlan,
    capturedRecord: BaseEntity,
    selectSeq: number
  ): void {
    if (this._destroyed || !this.EditMode || this.Record !== capturedRecord || selectSeq !== this._fkSelectSeq) {
      return;
    }
    const pk = created.Get(plan.PkFieldName);
    if (pk == null) return;
    const name = this.formatCell(created.Get(plan.NameFieldName), plan.NameFieldName);
    this._fkInputText = name;
    this.Value = pk;
    this.FKIsMatched = true;
    this.setResolvedFKName(pk, name);
    const nameFieldMap = this.FieldInfo?.RelatedEntityNameFieldMap;
    if (nameFieldMap) this.Record.Set(nameFieldMap, name);
    this.rememberPick(pk);
    this.closeFKDropdown();
    this.cdr.markForCheck();
  }

  /** Clear FK value via the X button */
  OnFKClearClick(event: MouseEvent): void {
    // preventDefault keeps focus on the input (the button never steals it), so the
    // freshly-opened dropdown stays open for the user to pick a replacement.
    event.preventDefault();
    this._fkSelectSeq++;
    this.Value = null;
    this._fkInputText = null;
    this.FKIsMatched = false;
    this.invalidateFKNameCache();

    const nameFieldMap = this.FieldInfo?.RelatedEntityNameFieldMap;
    if (nameFieldMap) {
      this.Record.Set(nameFieldMap, '');
    }

    // Re-open the full list — clearing almost always precedes picking something else. A blur
    // still inside its grace period must not close the list this just opened.
    this.cancelPendingFKBlur();
    this.showInitialFKSuggestions();
    this.cdr.markForCheck();
  }

  /** Close the FK dropdown and reset its transient view state. */
  private closeFKDropdown(): void {
    this.ShowFKDropdown = false;
    this.FKLoading = false;
    this.FKNoMatches = false;
    this.FKSearchError = null;
    this.FKActiveIndex = -1;
    this.FKSelectedSuggestion = null;
    this._portaledDropdownEl = null;
    this.cancelPendingFKSearch();
    this.stopScrollListener();
  }

  /**
   * Perform a RunView search on the related entity's name field (DB path — used only
   * when no loaded engine caches the related entity unfiltered).
   * Falls back to searching by primary key when no NameField exists (single-field PKs only).
   */
  private async searchRelatedEntity(query: string): Promise<void> {
    const plan = this.buildColumnPlan();
    const relatedEntity = this.getRelatedEntityInfo();
    if (!plan || !relatedEntity) return;

    this._fkQuery = query;
    const seq = ++this._fkSearchSeq;
    this.FKLoading = true;
    this.FKNoMatches = false;
    this.FKSearchError = null;
    this.ShowFKDropdown = true;
    if (this._lastFKInputEl) {
      this.updateDropdownPosition(this._lastFKInputEl);
      this.startScrollListener();
      this.portalDropdownToBody();
    }
    this.cdr.markForCheck();

    const context = this.buildLookupContext(plan, query);
    if (!context) { this.FKLoading = false; return; }

    const outcome = await this.runLookup(context, query, seq);

    // Stale: a newer keystroke fired, or the panel was dismissed while this was in flight. A
    // dismissed panel stays dismissed — this result must not reopen it.
    if (!outcome || seq !== this._fkSearchSeq) return;
    this.FKLoading = false;
    if ('Failure' in outcome) {
      this.showFKSearchFailure(outcome.Failure);
      return;
    }
    const { Groups: groups, Recent: recent } = outcome;

    // A recent pick the strategy also returned renders once, in the strategy's group.
    const pkOf = (r: FKLookupRow): string => String(r.Values[plan.PkFieldName] ?? '').toLowerCase();
    const offered = new Set(groups.flatMap(g => g.Rows.map(pkOf)));
    const recentOnly = recent.filter(r => !offered.has(pkOf(r)));
    const allGroups: FKLookupGroup[] = recentOnly.length
      ? [{ Key: MjFormFieldComponent.FK_RECENT_GROUP, Label: 'Recent', Rows: recentOnly }, ...groups]
      : groups;
    this.FKGroups = allGroups.filter(g => g.Rows.length > 0).map(g => ({ Key: g.Key, Label: g.Label }));

    const accessor = (r: FKLookupRow) => ({ get: (field: string) => r.Values[field] });
    const suggestions = allGroups.flatMap(g =>
      this.buildSuggestions(g.Rows.map(accessor), plan, query, g.Key, g.Rows)
    );
    this.applySuggestions(suggestions, plan);
    this.cdr.markForCheck();
  }

  /**
   * Run the resolved strategy under the field's timeout. Everything inside is third-party code:
   * the seam exists so an app can supply its own lookup. A registered strategy that throws falls
   * back to MJ's own rows; a timeout, or a failure of MJ's own lookup, becomes the error row.
   * Null when a newer lookup superseded this one before it failed.
   */
  private async runLookup(context: FKLookupContext, query: string, seq: number): Promise<FKLookupOutcome | null> {
    const strategy = this.resolveStrategy();
    try {
      this.FKScopeLabels = strategy.ScopeLabels(context);
      // Recent picks only make sense on the browse list; once the user types, what they typed is
      // the better signal than what they picked last week.
      const [groups, recent] = await WithFKSearchTimeout(
        Promise.all([
          strategy.Lookup(context),
          query.trim() ? Promise.resolve<FKLookupRow[]>([]) : this.loadRecentPicks(context),
        ]),
        this.FKSearchTimeoutMs
      );
      return { Groups: groups, Recent: recent };
    } catch (err) {
      if (seq !== this._fkSearchSeq) return null;
      LogError(
        `FK lookup failed for ${this.Record?.EntityInfo?.Name ?? '?'}.${this.FieldName}: ` +
          `${err instanceof Error ? err.message : String(err)}`
      );
      if (err instanceof FKSearchTimeoutError || !this.hasCustomStrategy()) {
        return { Failure: this.describeFKSearchFailure(err) };
      }
      this.FKScopeLabels = null;
      return this.fallbackLookup(context);
    }
  }

  /** The error row's text: a timeout says so, anything else is a plain failure. */
  private describeFKSearchFailure(err: unknown): string {
    return err instanceof FKSearchTimeoutError ? 'The search took too long.' : 'The search failed.';
  }

  /** Replace the dropdown's rows with the error row. The pinned current selection stays. */
  private showFKSearchFailure(message: string): void {
    this.FKSuggestions = [];
    this.FKGroups = [];
    this.FKNoMatches = false;
    this.FKActiveIndex = -1;
    this.FKSearchError = message;
    this.ShowFKDropdown = true;
    this.cdr.markForCheck();
  }

  /**
   * Re-run the query that failed. `mousedown` with `preventDefault`, like the clear button, so
   * the input keeps focus and the blur grace period never closes the panel under the click.
   */
  OnFKRetryClick(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.cancelPendingFKBlur();
    void this.searchRelatedEntity(this._fkQuery);
  }

  /**
   * MJ's own rows, used when a registered strategy threw. Contained in turn: if the default
   * cannot answer either, the dropdown shows "no matches" rather than propagating.
   */
  private async fallbackLookup(context: FKLookupContext): Promise<FKLookupOutcome> {
    try {
      const groups = await WithFKSearchTimeout(new DefaultFKLookupStrategy().Lookup(context), this.FKSearchTimeoutMs);
      return { Groups: groups, Recent: [] };
    } catch (err) {
      LogError(`Default FK lookup also failed for ${this.FieldName}: ${err instanceof Error ? err.message : String(err)}`);
      return { Failure: this.describeFKSearchFailure(err) };
    }
  }


  /**
   * Hydrate the user's last picks for this field into rows. Run through the related entity's
   * own view, under the strategy's {@link FKLookupStrategy.RecentFilter}, so a record that has
   * since been deleted, that the user may no longer read, or that the field no longer offers
   * simply stops appearing rather than leading the list.
   */
  private async loadRecentPicks(context: FKLookupContext): Promise<FKLookupRow[]> {
    const hostEntity = this.Record?.EntityInfo?.Name ?? '';
    // The linked value is pinned above the grid already; it is not "recent" as well.
    const current = this.Value;
    const ids = LinkedFieldOptionsStore.Instance
      .RecentPicks(hostEntity, this.FieldName)
      .filter(id => current == null || current === '' || !UUIDsEqual(String(current), id))
      .slice(0, MjFormFieldComponent.FK_RECENT_SHOWN);
    if (ids.length === 0 || context.RelatedEntity.PrimaryKeys.length !== 1) return [];

    const result = await RunView.FromMetadataProvider(context.Provider).RunView<Record<string, unknown>>({
      EntityName: context.RelatedEntity.Name,
      ExtraFilter: CombineFilters(
        `[${context.PkField}] IN (${QuoteSqlIdList(ids)})`,
        this.resolveStrategy().RecentFilter(context)
      ),
      ResultType: 'simple',
      Fields: context.Fields,
    });
    if (!result.Success) return [];

    // Re-impose the stored order: the view returns whatever order it likes, but "recent" is
    // only useful if the most recent is first.
    const byId = new Map(result.Results.map(r => [String(r[context.PkField]).toLowerCase(), r]));
    return ids
      .map(id => byId.get(id.toLowerCase()))
      .filter((r): r is Record<string, unknown> => !!r)
      .map(Values => ({ Values }));
  }

  // ============================================
  // VALUE LIST AUTOCOMPLETE (for 'autocomplete' type)
  // ============================================

  /** Whether the value list dropdown is visible */
  ShowValueListDropdown = false;

  /** Current filter text for the value list */
  private _valueListFilter = '';

  /** Filtered possible values based on what the user typed */
  get FilteredPossibleValues(): string[] {
    if (!this._valueListFilter) return this.PossibleValues;
    const filter = this._valueListFilter.toLowerCase();
    return this.PossibleValues.filter(v => v.toLowerCase().includes(filter));
  }

  /** Handle typing in the value list autocomplete */
  OnValueListInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    this._valueListFilter = input.value;
    this.Value = this.emptyInputToValue(input.value);
    this.updateDropdownPosition(input);
    if (!this._scrollCleanup) this.startScrollListener();
    this.ShowValueListDropdown = true;
    this.cdr.markForCheck();
  }

  /** Show dropdown on focus */
  OnValueListFocus(event: FocusEvent): void {
    const input = event.target as HTMLElement;
    this.updateDropdownPosition(input);
    this.startScrollListener();
    this.ShowValueListDropdown = true;
    this.cdr.markForCheck();
  }

  /** Hide dropdown on blur */
  OnValueListBlur(): void {
    setTimeout(() => {
      this.ShowValueListDropdown = false;
      this.stopScrollListener();
      this.cdr.markForCheck();
    }, 200);
  }

  /** Select an item from the value list dropdown */
  OnValueListSelect(value: string, event: MouseEvent): void {
    event.preventDefault();
    this.Value = value;
    this._valueListFilter = '';
    this.ShowValueListDropdown = false;
    this.stopScrollListener();
    this.cdr.markForCheck();
  }

  // ============================================
  // CUSTOM SELECT DROPDOWN (replaces native <select>)
  // ============================================

  /** Whether the custom select dropdown is visible */
  ShowSelectDropdown = false;

  /** Toggle the custom select dropdown */
  OnSelectTriggerClick(event: Event): void {
    event.preventDefault();
    if (this.ShowSelectDropdown) {
      this.ShowSelectDropdown = false;
      this.stopScrollListener();
    } else {
      const el = event.currentTarget as HTMLElement;
      this.updateDropdownPosition(el);
      this.startScrollListener();
      this.ShowSelectDropdown = true;
    }
    this.cdr.markForCheck();
  }

  /** Close the select dropdown on blur */
  OnSelectTriggerBlur(): void {
    setTimeout(() => {
      this.ShowSelectDropdown = false;
      this.stopScrollListener();
      this.cdr.markForCheck();
    }, 200);
  }

  /** Select an option from the custom select dropdown */
  OnSelectOptionClick(value: string, event: MouseEvent): void {
    event.preventDefault();
    this.Value = value;
    this.ShowSelectDropdown = false;
    this.stopScrollListener();
    this.cdr.markForCheck();
  }

  // ============================================
  // GENERAL PROPERTIES
  // ============================================

  // ============================================
  // INLINE IN-APP LINK CHIPS (records / apps / mentions)
  // ============================================

  /**
   * Inline Record / App chip support for multi-line text fields (same token syntax as Chat).
   * - `'auto'` (default): read mode renders tokens as chips; edit mode keeps the plain textarea
   *   (with `@` trigger and a focus-only corner `@` button) and switches to the chip editor when
   *   the value already holds tokens or the user inserts one.
   * - `'always'`: always edit multi-line fields with the chip editor.
   * - `'off'`: plain text everywhere (tokens shown raw).
   */
  @Input() InlineLinks: 'auto' | 'always' | 'off' = 'auto';

  @ViewChild('inlineLinkEditor') InlineLinkEditorRef?: MjInlineLinkEditorComponent;

  /** Snapshot (per edit session) of whether the chip editor replaces the textarea; null = not yet decided. */
  private _useInlineLinkEditor: boolean | null = null;
  private _inlineLinkCacheValue: string | null = null;
  private _inlineLinkCacheResult = false;
  /** Tracks focus on the plain textarea so the corner `@` link trigger shows only while focused. */
  public TextareaFocused = false;

  /** True when the current value contains at least one in-app link token (memoized per value). */
  get HasInlineLinkTokens(): boolean {
    const raw = this.Value;
    if (typeof raw !== 'string' || !raw) return false;
    if (raw !== this._inlineLinkCacheValue) {
      this._inlineLinkCacheValue = raw;
      this._inlineLinkCacheResult = HasInAppLinkTokens(raw);
    }
    return this._inlineLinkCacheResult;
  }

  /** Read mode: render the plain value through `<mj-inline-link-text>` chips (never for code fields). */
  get ShowInlineLinkText(): boolean {
    return this.InlineLinks !== 'off' && this.Type !== 'code' && this.HasInlineLinkTokens;
  }

  /**
   * Edit mode (Type `textarea`): use the atomic chip editor instead of the plain textarea.
   * Snapshotted when edit mode starts so the control never swaps mid-keystroke.
   */
  get UseInlineLinkEditor(): boolean {
    if (this.InlineLinks === 'off') return false;
    if (this.InlineLinks === 'always') return true;
    if (this._useInlineLinkEditor === null) {
      this._useInlineLinkEditor = this.HasInlineLinkTokens;
    }
    return this._useInlineLinkEditor;
  }

  /** Value change from `<mj-inline-link-editor>` (exact stored text). */
  OnInlineLinkValueChange(text: string): void {
    this.imageUploadError = null;
    this.Value = this.emptyInputToValue(text);
  }

  /** A record chip was activated: bubble a router-free `record` navigation request to the host. */
  OnRecordChipClicked(event: RecordChipClickedEventArgs): void {
    this.Navigate.emit({
      Kind: 'record',
      EntityName: event.EntityName,
      PrimaryKey: event.PrimaryKey,
      ...(event.OpenInNewTab ? { OpenInNewTab: true } : {}),
    });
  }

  /** An app chip was activated: bubble a router-free `app` navigation request to the host. */
  OnAppChipClicked(event: AppChipClickedEventArgs): void {
    this.Navigate.emit({
      Kind: 'app',
      AppNameOrID: event.AppNameOrID,
      NavItemName: event.NavItemName,
      QueryParams: event.QueryParams,
    });
  }

  /** `@` typed at a word start in the plain textarea switches to the chip editor and opens the picker. */
  OnTextareaKeydown(event: KeyboardEvent): void {
    if (this.InlineLinks === 'off' || event.key !== '@' || !IsPlainCharKey(event) || event.isComposing || event.keyCode === 229) return;
    const ta = event.target as HTMLTextAreaElement;
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? start;
    if (start !== end || (start > 0 && !/\s/.test(ta.value.charAt(start - 1)))) return;
    event.preventDefault();
    this.switchToInlineLinkEditor(this.textareaOffsetToSource(start), true);
  }

  /**
   * Maps a `<textarea>` offset to the stored value. `textarea.value` normalizes `\r\n` to `\n`
   * (one code unit), while the record value — and the chip editor that takes over — keep `\r\n`.
   */
  private textareaOffsetToSource(textareaOffset: number): number {
    const raw = typeof this.Value === 'string' ? this.Value : '';
    let normalized = 0;
    let i = 0;
    while (i < raw.length && normalized < textareaOffset) {
      i += raw.charCodeAt(i) === 13 && raw.charCodeAt(i + 1) === 10 ? 2 : 1; // \r\n counts as one
      normalized++;
    }
    return i;
  }

  public OnTextareaFocus(): void {
    if (!this.TextareaFocused) {
      this.TextareaFocused = true;
      this.cdr.markForCheck();
    }
  }

  public OnTextareaBlur(): void {
    if (this.TextareaFocused) {
      this.TextareaFocused = false;
      this.cdr.markForCheck();
    }
  }

  /** Focus-only corner `@` trigger inside the plain textarea. */
  OnTextareaLinkButton(textarea: HTMLTextAreaElement): void {
    // An unfocused textarea reports selectionStart = 0 — append instead of prepending.
    const focused = textarea.ownerDocument.activeElement === textarea;
    this.switchToInlineLinkEditor(this.textareaOffsetToSource(focused ? textarea.selectionStart : textarea.value.length), false);
  }

  private switchToInlineLinkEditor(atSourceOffset: number, fromAt: boolean): void {
    this._useInlineLinkEditor = true;
    this.TextareaFocused = false;
    this.cdr.detectChanges();
    const editor = this.InlineLinkEditorRef;
    if (editor) {
      editor.Focus(atSourceOffset);
      editor.OpenPicker('records', null, atSourceOffset, fromAt);
    }
  }

  /** Whether the field's varchar(max) - long text that gets the wide read-only style */
  get IsLongText(): boolean {
    return this.FieldInfo?.Length === -1;
  }

  /**
   * Whether this field is large enough to be a candidate for rich-text (markdown/html)
   * auto-detection. Generic & multi-platform: keys off the TS type and character length
   * rather than a specific SQL type, so nvarchar(max)/ntext (MaxLength === 0 means
   * unlimited) and longer fixed fields (nvarchar(400)/varchar(500)/...) all qualify,
   * while short strings, UUIDs, numbers, dates, etc. do not.
   */
  get IsRichTextEligible(): boolean {
    const fi = this.FieldInfo;
    if (!fi || fi.TSType !== EntityFieldTSType.String) return false;
    const maxLen = fi.MaxLength;
    return maxLen === 0 || maxLen >= 255;
  }

  /**
   * Resolved rendering mode for this field. Honors an explicit `ExtendedType` first
   * ('Markdown' | 'HTML' | 'Code'); when `ExtendedType` is null, falls back to lightweight
   * client-side content detection — but only for {@link IsRichTextEligible} long-text fields.
   */
  get RichTextMode(): FieldRichTextMode {
    const fi = this.FieldInfo;
    if (!fi) return 'plain';

    switch (fi.ExtendedType) {
      case 'Markdown': return 'markdown';
      case 'HTML':     return 'html';
      case 'Code':     return 'code';
    }

    // Any other explicit ExtendedType (Email, URL, Geo*, Tel, ...) is not rich text here.
    if (fi.ExtendedType != null) return 'plain';

    // ExtendedType is null → auto-detect, but only on eligible long-text fields.
    if (!this.IsRichTextEligible) return 'plain';

    // Auto-detected *Markdown* holding in-app link tokens stays plain so it renders as chips (the
    // Markdown renderer would show raw tokens) — matching the plain chip editor it was written in.
    // Detected HTML stays HTML (sanitized renderer / HTML editor); detection ignores token labels.
    const detected = this.detectFormat();
    if (detected === 'markdown' && this.InlineLinks !== 'off' && this.HasInlineLinkTokens) return 'plain';
    return detected;
  }

  /** Backing snapshot for {@link EditRichTextMode}; null until first computed for the session. */
  private _editRichTextMode: FieldRichTextMode | null = null;

  /**
   * Stable rendering mode for EDIT mode. Unlike {@link RichTextMode} (which re-detects on the
   * live value), this is snapshotted when edit mode is entered so that typing markdown/html into
   * a plain textarea doesn't swap the control out from under the user mid-keystroke. Explicit
   * ExtendedType always wins regardless; only the auto-detect branch is frozen for the session.
   */
  get EditRichTextMode(): FieldRichTextMode {
    if (this._editRichTextMode === null) {
      this._editRichTextMode = this.RichTextMode;
    }
    return this._editRichTextMode;
  }

  /** Cached detection result, keyed by the exact string value it was computed from. */
  private _detectCacheValue: string | null = null;
  private _detectCacheResult: RichTextFormat = 'plain';

  /**
   * Memoized content detection so the getter stays cheap under OnPush change detection. In-app
   * link tokens are excluded from detection: a linked record's *label* (stored inside the token)
   * must never flip a plain field into HTML / Markdown rendering — chips stay text-bound.
   */
  private detectFormat(): RichTextFormat {
    const raw = this.Value;
    const text = raw == null ? '' : String(raw);
    const key = this.InlineLinks === 'off' ? `off:${text}` : text;
    if (key !== this._detectCacheValue) {
      this._detectCacheValue = key;
      this._detectCacheResult = detectRichTextFormat(this.InlineLinks !== 'off' && HasInAppLinkTokens(text) ? withoutInAppLinkTokens(text) : text);
    }
    return this._detectCacheResult;
  }

  /**
   * Editor language for the code editor. In edit mode it tracks the frozen
   * {@link EditRichTextMode}; in read mode it tracks the live {@link RichTextMode}.
   */
  get CodeEditorLanguage(): string {
    const mode = this.EditMode ? this.EditRichTextMode : this.RichTextMode;
    switch (mode) {
      case 'markdown': return 'markdown';
      case 'html':     return 'html';
      case 'code':     return this.codeTypeToLanguage(this.FieldInfo?.CodeType);
      default:         return '';
    }
  }

  /** Map the field's CodeType metadata value to a CodeMirror language id. */
  private codeTypeToLanguage(codeType: string | null | undefined): string {
    switch (codeType) {
      case 'CSS':        return 'css';
      case 'HTML':       return 'html';
      case 'JavaScript': return 'javascript';
      case 'SQL':        return 'sql';
      case 'TypeScript': return 'typescript';
      default:           return ''; // 'Other' / null → plain code editing
    }
  }

  /**
   * Runtime display kind from EntityField.ExtendedType. Honored ahead of the
   * generated `LinkType` input so PhotoURL forms still tagged LinkType=URL
   * render as images once metadata says Image.
   */
  get ExtendedDisplay(): 'image' | 'color' | 'json' | null {
    switch (this.FieldInfo?.ExtendedType) {
      case 'Image': return 'image';
      case 'Color': return 'color';
      case 'JSON':  return 'json';
      default:      return null;
    }
  }

  get ImagePreviewSrc(): string | null {
    const raw = this.FormatValue();
    return CoerceImageSrc(raw);
  }

  get IsInlineImageValue(): boolean {
    const raw = this.FormatValue().trim();
    if (!raw) return false;
    return IsInlineImageDataUri(raw) || CoerceRawImageBase64ToDataUri(raw) != null;
  }

  get ImageValueSizeLabel(): string {
    const raw = this.FormatValue();
    if (!raw) return '';
    return FormatByteSize(raw.length);
  }

  get ImageMaxSizeLabel(): string {
    return FormatByteSize(MaxInlineImageBytes(this.FieldInfo?.MaxLength ?? 0));
  }

  /** URL box: empty for inline images so we never dump a data URI into a text input. */
  get ImageUrlInputValue(): string {
    if (this.IsInlineImageValue) return '';
    return this.FormatValue();
  }

  get ImageUrlDisplay(): string {
    const raw = this.FormatValue().trim();
    return raw.replace(/^https?:\/\//i, '').replace(/\/$/, '');
  }

  get ColorPickerValue(): string {
    return ParseCssHexColor(this.FormatValue()) ?? '#000000';
  }

  get ColorSwatchValue(): string {
    return ParseCssHexColor(this.FormatValue()) ?? 'transparent';
  }

  get JsonDisplayValue(): string {
    // Pretty-print only in read mode. Edit mode shows the live value; OnJsonBlur pretty-prints.
    if (this.EditMode) return this.FormatValue();
    return PrettyPrintJson(this.FormatValue());
  }

  /** Handle value changes coming from the embedded code editor (emits a plain string). */
  OnCodeEditorChange(value: string): void {
    this.Value = value;
  }

  /** Backing snapshot for {@link HtmlEditorMode}; null until first computed for the session. */
  private _htmlEditorMode: HtmlEditorMode | null = null;

  /** Stable engine config for `<mj-html-editor>`: uses the `'email'` load profile so stored
   *  Outlook/template markup (`<!--[if mso]>`, `<o:p>`, `<style>`, `target="_blank"`) survives. */
  readonly HtmlEditorConfig: HtmlEditorConfig = { SanitizeProfile: 'email' };

  /** The Visual / Source options for `<mj-view-toggle>`. */
  readonly HtmlEditorModeOptions: ViewToggleOption[] = [
    { key: 'visual', icon: 'fa-solid fa-eye', label: 'Visual', title: 'Edit visually' },
    { key: 'source', icon: 'fa-solid fa-code', label: 'Source', title: 'Edit the HTML source' },
  ];

  /**
   * Visual or Source for an HTML field, snapshotted when edit mode is entered like
   * {@link EditRichTextMode}. Opens in Visual by default only for fields explicitly declared
   * `ExtendedType = 'HTML'` whose value is a body fragment without embedded `<style>` blocks
   * or template delimiters (`{{`, `{%`, `{#`). Whole documents, `<style>`-bearing or
   * template-bearing fragments, and auto-detected long-text fields open in Source by default
   * so opening or editing never silently rewrites markup. Users can still toggle either way.
   */
  get HtmlEditorMode(): HtmlEditorMode {
    if (this._htmlEditorMode === null) {
      const isExplicitHtml = this.FieldInfo?.ExtendedType === 'HTML';
      this._htmlEditorMode =
        !isExplicitHtml || SOURCE_DEFAULT_HTML_PATTERN.test(this.FormatValue())
          ? 'source'
          : 'visual';
    }
    return this._htmlEditorMode;
  }

  SetHtmlEditorMode(mode: string): void {
    if (mode !== 'visual' && mode !== 'source') return;
    if (this._htmlEditorMode === mode) return;
    this.imageUploadError = null;
    this._htmlEditorMode = mode;
    this.cdr.markForCheck();
  }

  /** Handle content changes from the WYSIWYG editor. Programmatic writes are not edits. */
  OnHtmlEditorChange(event: HtmlEditorContentChangeEvent): void {
    if (!event.IsUserChange) return;
    this.imageUploadError = null;
    this.Value = event.Html;
  }

  /**
   * Handle an image pasted into `<mj-html-editor>`: validate MIME type, cap against the field's
   * remaining character budget via `MaxStoredImageChars`, compress to fit when needed, and
   * insert into the editor engine — reusing the same guardrails as the Image field branch.
   */
  async OnHtmlEditorPasteImage(
    event: HtmlEditorPasteImageEvent,
    editor: HtmlEditorComponent,
  ): Promise<void> {
    const file = event.File;
    this.imageUploadError = null;
    if (!file) return;

    const allowed = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp', 'image/svg+xml']);
    if (file.type && !allowed.has(file.type)) {
      this.imageUploadError = 'That file is not a supported image type (PNG, JPEG, GIF, WebP, or SVG).';
      this.markTouched();
      this.cdr.markForCheck();
      return;
    }

    const absoluteReadCap = 8 * 1024 * 1024;
    if (file.size > absoluteReadCap) {
      this.imageUploadError = `File is too large to read (max ${FormatByteSize(absoluteReadCap)}).`;
      this.markTouched();
      this.cdr.markForCheck();
      return;
    }

    try {
      const fieldCap = MaxStoredImageChars(this.FieldInfo?.MaxLength ?? 0);
      const remainingBudget = fieldCap - this.FormatValue().length;
      if (remainingBudget <= 0) {
        this.imageUploadError = `Image is too large for this field (max ${this.ImageMaxSizeLabel}). Try a smaller file or paste an image URL.`;
        this.markTouched();
        this.cdr.markForCheck();
        return;
      }
      const dataUri = await this.readFileAsDataUri(file);
      if (!IsInlineImageDataUri(dataUri)) {
        this.imageUploadError = 'That file is not a supported image type (PNG, JPEG, GIF, WebP, or SVG).';
        this.markTouched();
        this.cdr.markForCheck();
        return;
      }
      if (dataUri.length <= remainingBudget) {
        editor.Engine?.InsertImage(dataUri, file.name);
        this.cdr.markForCheck();
        return;
      }
      const compressed = await this.compressImageDataUriToFit(dataUri, remainingBudget);
      if (compressed) {
        editor.Engine?.InsertImage(compressed, file.name);
        this.cdr.markForCheck();
        return;
      }
      this.imageUploadError = `Image is too large for this field (max ${this.ImageMaxSizeLabel}). Try a smaller file or paste an image URL.`;
      this.markTouched();
    } catch {
      this.imageUploadError = 'Could not read that image.';
      this.markTouched();
    }
    this.cdr.markForCheck();
  }

  /** Format a value for display */
  /**
   * Whether this field holds a DATE with no time, as opposed to a timestamp.
   *
   * The distinction decides which timezone the value may be rendered in, and getting it wrong
   * moves the day. A `date` column has no time and no zone: it is a calendar day, and the only
   * correct way to show it is in the zone it was written in. A `datetime`/`datetimeoffset` names
   * an instant, and the correct way to show THAT is the reader's local zone.
   */
  private get isDateOnlyField(): boolean {
    return IsDateOnlySQLType(this.FieldInfo?.Type);
  }

  FormatValue(): string {
    const val = this.Value;
    if (val === null || val === undefined || val === '') {
      return this.HasTimeTravelDiff ? '(Empty in this version)' : '';
    }
    if (val instanceof Date) {
      /**
       * A DATE-ONLY VALUE IS NOT AN INSTANT, AND toLocaleString() TREATS IT AS ONE.
       *
       * A `date` column arrives as UTC midnight. Passing that through a LOCAL-time formatter
       * subtracts the reader's offset and lands on the previous day for everyone west of
       * Greenwich: a stored 2026-11-20 rendered as `11/19/2026, 7:00:00 PM` in America/New_York,
       * and 2026-01-01 rendered as `12/31/2025` — the wrong YEAR.
       *
       * The edit path does not have this bug: for a date-only field `DateInputValue` uses
       * `toISOString()`, which is UTC.
       * So the two modes DISAGREED — a rep opened a record and saw 19 November, clicked Edit and
       * saw the 20th, on the same field, with no invalid data anywhere. Read mode was simply wrong.
       *
       * Pinning the timezone rather than switching to `toISOString()` keeps the reader's locale
       * format (a US reader still sees 11/20/2026, a UK reader 20/11/2026) and changes only the
       * zone the day is computed in. A TIMESTAMP is left exactly as it was: it names an instant,
       * and local time is the right way to show one.
       */
      if (this.isDateOnlyField) {
        return FormatDateOnly(val);
      }
      return val.toLocaleString();
    }
    return String(val);
  }

  ngOnChanges(changes: SimpleChanges): void {
    // Everything the section derives from this field (required-and-empty, dirty, hidden, which
    // errors it owns) follows from these inputs, and the section may already have been checked
    // this pass — see FormSectionFieldHost.NotifyFieldChanged. Guarded, because `[FormContext]`
    // is bound to a getter that returns a fresh object every pass, so this hook runs every pass.
    const firstBinding = !this._inputsBound;
    this._inputsBound = true;
    if (this.sectionHost) {
      const context = changes['FormContext'];
      const sectionRelevant = firstBinding
        || !!changes['Record'] || !!changes['FieldName'] || !!changes['EditMode']
        || !!changes['HideWhenEmptyInReadOnlyMode'] || !!changes['DisplayNameOverride']
        || (!!context && SectionRelevantFormContextChanged(context.previousValue as FormContext | undefined, context.currentValue as FormContext | undefined));
      if (sectionRelevant) this.sectionHost.NotifyFieldChanged(this);
    }
    // Field security depends on both the record's entity and which field this is, so the
    // memoized answer has to be dropped whenever either changes.
    if (changes['Record'] || changes['FieldName']) {
      this._isReadableByUser = undefined;
      this._isWritableByUser = undefined;
      this._isWritableForSavedState = undefined;
      if (changes['FieldName'] && !changes['Record']) {
        this._fkSelectSeq++;
        this.invalidateFKNameCache();
        this._useInlineLinkEditor = null; // re-snapshot the chip-editor decision for the new field
        this.TextareaFocused = false;
      }
    }
    if (changes['FormContext'] || changes['EditMode'] || changes['Record']) {
      // Reset FK state when record changes
      if (changes['Record']) {
        this._fkInputText = null;
        this.FKIsMatched = false;
        this._fkQuery = '';
        this.FKSuggestions = [];
        this.FKSelectedSuggestion = null;
        this.ShowFKDropdown = false;
        this.FKActiveIndex = -1;
        this.FKLoading = false;
        this.FKNoMatches = false;
        this.FKSearchError = null;
        this.FKColumnHeaders = [];
        this.FKColumnFields = [];
        this.FKSortField = null;
        this.FKSortDir = 'asc';
        this._fkSuggestionsNatural = [];
        this.FKSearchableFields = [];
        this.FKShowScopeMenu = false;
        this.FKFocused = false;
        this._fkColWidths = {};
        this._fkPrefKey = null; // force prefs reload for the new field
        this._portaledDropdownEl = null;
        // A lookup still out for the previous record must not land on this one.
        this.cancelPendingFKSearch();
        this.stopScrollListener();
        this._fkColumnPlan = null;
        this._fkStrategy = null; // a different field may resolve a different strategy
        this._fkStrategyIsRegistered = false;
        this.FKGroups = [];
        this.FKScopeLabels = null;
        this.FKScope = 'primary';
        this._fkSelectSeq++;
        this.invalidateFKNameCache();
        this._lastPolymorphicEntityRef = this.IsPolymorphicFK ? this.polymorphicEntityRefValue : undefined;
        // Reset validation state for new record
        this._touched = false;
        this._fieldErrors = [];
        // Invalidate cached rich-text detection (recomputed lazily for the new value)
        this._detectCacheValue = null;
        this._detectCacheResult = 'plain';
        this._editRichTextMode = null;
        this._htmlEditorMode = null;
        this._useInlineLinkEditor = null;
        this.TextareaFocused = false;
        this.closeOriginalValuePopover();
      }
      // Reset validation state when exiting edit mode
      if (changes['EditMode'] && !this.EditMode) {
        this._fkSelectSeq++;
        this._touched = false;
        this._fieldErrors = [];
        this.closeOriginalValuePopover();
        this.AutoMergedPreviousValue = undefined;
        this.ActiveConflict = null;
      }
      // Re-snapshot the edit-mode rendering decision whenever edit mode toggles
      if (changes['EditMode']) {
        this._editRichTextMode = null;
        this._htmlEditorMode = null;
        this._useInlineLinkEditor = null;
        this.TextareaFocused = false;
      }
      this.cdr.markForCheck();
    }
  }

  ngOnDestroy(): void {
    this._destroyed = true;
    this._fkSelectSeq++;
    this._fkResolveSeq++;
    this._fkNameLoading = false;
    for (const sub of this._coordinatorSubs) {
      sub.unsubscribe();
    }
    this._coordinatorSubs = [];
    if (this._remoteHighlightTimer) {
      clearTimeout(this._remoteHighlightTimer);
      this._remoteHighlightTimer = null;
    }
    this.clearHoverPreviewTimers();
    this.closeOriginalValuePopover();
    this.sectionHost?.UnregisterField(this);
    // Retire the sequence too, not just the debounce: a lookup still in flight would otherwise
    // land on a destroyed component, reopen the panel and re-arm document listeners with no
    // owner left to remove them.
    this.cancelPendingFKSearch();
    this.cancelPendingFKBlur();
    this.teardownFKResizeListeners();
    this.stopScrollListener();
    // If we relocated the dropdown to <body> and Angular tears us down while it's
    // still open, remove the orphaned node ourselves (Angular removes by reference,
    // but guard against a race where the view is destroyed before the @if updates).
    if (this._portaledDropdownEl && this._portaledDropdownEl.parentElement === document.body) {
      this.renderer.removeChild(document.body, this._portaledDropdownEl);
    }
    this._portaledDropdownEl = null;
  }

  // ---- Navigation Handlers ----

  /**
   * Handle click on a record FK link (or polymorphic FK link) in read-only mode.
   */
  OnRecordLinkClick(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();

    const target = ResolveRecordLinkTarget({
      Record: this.Record,
      FieldName: this.FieldName,
      Provider: this.ProviderToUse
    });
    if (!target) return;

    this.Navigate.emit({
      Kind: 'record',
      EntityName: target.EntityName,
      PrimaryKey: target.PrimaryKey,
      OpenInNewTab: event.ctrlKey || event.metaKey
    });
  }

  /**
   * Propagate inline Quick Edit updates from the linked record preview popover back onto this field's
   * resolved display name and companion virtual name field on `this.Record`.
   */
  public OnLinkedRecordQuickEdited(event: RecordPreviewUpdatedEvent): void {
    const target = ResolveRecordLinkTarget({
      Record: this.Record,
      FieldName: this.FieldName,
      Provider: this.ProviderToUse
    });
    const updatedName = ApplyQuickEditToHostRecord(this.Record, target, event.UpdatedFields);
    if (updatedName) {
      this.setResolvedFKName(this.Value, updatedName);
    }
    this.cdr.markForCheck();
  }

  /**
   * Open the `<mj-record-preview-popover>` hover card via the shared `MjRecordPreviewPopoverService`.
   */
  public OnFKLinkMouseEnter(event: MouseEvent): void {
    if (!this.RecordLinksEnabled || !this.FieldInfo || !this.Record) return;
    const anchorEl = event.currentTarget as HTMLElement | null;
    if (!anchorEl) return;

    const target = ResolveRecordLinkTarget({
      Record: this.Record,
      FieldName: this.FieldName,
      DisplayName: this.FKDisplayName || this.FormatValue(),
      Provider: this.ProviderToUse
    });
    if (!target) return;

    const r = anchorEl.getBoundingClientRect();
    this.FKHoverAnchorRect = {
      top: r.top,
      bottom: r.bottom,
      left: r.left,
      right: r.right,
      width: r.width,
      height: r.height
    };
    this.FKHoverTargetKey = target.PrimaryKey;
    this.ShowFKHoverPreview = true;

    this.previewPopoverService?.RequestOpen({
      SourceID: `form-field-${this.FieldName}`,
      EntityName: target.EntityName,
      PrimaryKey: target.PrimaryKey,
      RecordID: target.RecordID,
      DisplayName: target.DisplayName || this.FKDisplayName || this.FormatValue(),
      AnchorElement: anchorEl,
      AnchorRect: this.FKHoverAnchorRect,
      Provider: this.ProviderToUse,
      OnNavigate: (navEvent: FormNavigationEvent) => this.OnPreviewCardNavigate(navEvent),
      OnRecordUpdated: (updatedEvent: RecordPreviewUpdatedEvent) => this.OnLinkedRecordQuickEdited(updatedEvent)
    });
  }

  /**
   * Schedule closing the FK hover preview popover when the pointer leaves the link.
   */
  public OnFKLinkMouseLeave(): void {
    this.ShowFKHoverPreview = false;
    this.previewPopoverService?.RequestClose(`form-field-${this.FieldName}`);
  }

  /** Keep the hover preview card open while the pointer is inside the card. */
  public OnPreviewCardMouseEnter(): void {
    this.clearHoverPreviewTimers();
  }

  /** Close the hover preview card when the pointer leaves the card. */
  public OnPreviewCardMouseLeave(): void {
    this.OnFKLinkMouseLeave();
  }

  /** Forward navigation from the hover preview card and close it. */
  public OnPreviewCardNavigate(navEvent: FormNavigationEvent): void {
    this.clearHoverPreviewTimers();
    this.ShowFKHoverPreview = false;
    this.previewPopoverService?.CloseImmediately(`form-field-${this.FieldName}`);
    this.Navigate.emit(navEvent);
    this.cdr.markForCheck();
  }

  private clearHoverPreviewTimers(): void {
    if (this._hoverPreviewOpenTimer) {
      clearTimeout(this._hoverPreviewOpenTimer);
      this._hoverPreviewOpenTimer = null;
    }
    if (this._hoverPreviewCloseTimer) {
      clearTimeout(this._hoverPreviewCloseTimer);
      this._hoverPreviewCloseTimer = null;
    }
    this.previewPopoverService?.CloseImmediately(`form-field-${this.FieldName}`);
  }

  /**
   * Handle click on an email link in read-only mode.
   */
  OnEmailLinkClick(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();

    const email = this.FormatValue();
    if (!email) return;
    this.Navigate.emit({
      Kind: 'email',
      EmailAddress: email
    });
  }

  /**
   * Handle click on a URL link in read-only mode.
   */
  OnUrlLinkClick(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();

    const url = this.FormatValue();
    if (!url) return;
    this.Navigate.emit({
      Kind: 'external-link',
      Url: url,
      OpenInNewTab: true
    });
  }

  /**
   * Handle value change from a native input.
   */
  OnInputChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.imageUploadError = null;
    this.Value = this.emptyInputToValue(input.value);
  }

  /**
   * Maps the text of a cleared input to the value the field stores. An empty string is a
   * valid value only for a text column; for a `uniqueidentifier`, date, number or boolean
   * column the server cannot convert `''`, so the save fails. Those fields get `null`.
   * A UUID column reports `TSType` String, so it is checked by its SQL type as well.
   * Non-empty text is returned unchanged.
   */
  private emptyInputToValue(text: string): string | null {
    if (text !== '') return text;
    const fieldInfo = this.FieldInfo;
    if (fieldInfo && (fieldInfo.IsUniqueIdentifier || fieldInfo.TSType !== EntityFieldTSType.String)) return null;
    return text;
  }

  OnImageUrlInput(event: Event): void {
    this.OnInputChange(event);
  }

  OnImageClear(): void {
    this.imageUploadError = null;
    this.Value = null;
    this.cdr.markForCheck();
  }

  async OnImageFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    this.imageUploadError = null;
    if (!file) return;

    const allowed = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp', 'image/svg+xml']);
    if (file.type && !allowed.has(file.type)) {
      this.imageUploadError = 'That file is not a supported image type (PNG, JPEG, GIF, WebP, or SVG).';
      this.markTouched();
      this.cdr.markForCheck();
      return;
    }

    const absoluteReadCap = 8 * 1024 * 1024;
    if (file.size > absoluteReadCap) {
      this.imageUploadError = `File is too large to read (max ${FormatByteSize(absoluteReadCap)}).`;
      this.markTouched();
      this.cdr.markForCheck();
      return;
    }

    try {
      const maxChars = MaxStoredImageChars(this.FieldInfo?.MaxLength ?? 0);
      const dataUri = await this.readFileAsDataUri(file);
      if (!IsInlineImageDataUri(dataUri)) {
        this.imageUploadError = 'That file is not a supported image type (PNG, JPEG, GIF, WebP, or SVG).';
        this.markTouched();
        this.cdr.markForCheck();
        return;
      }
      if (dataUri.length <= maxChars) {
        this.Value = dataUri;
        this.cdr.markForCheck();
        return;
      }
      const compressed = await this.compressImageDataUriToFit(dataUri, maxChars);
      if (compressed) {
        this.Value = compressed;
        this.cdr.markForCheck();
        return;
      }
      this.imageUploadError = `Image is too large for this field (max ${this.ImageMaxSizeLabel}). Try a smaller file or paste an image URL.`;
      this.markTouched();
    } catch {
      this.imageUploadError = 'Could not read that image.';
      this.markTouched();
    }
    this.cdr.markForCheck();
  }

  OnColorPickerInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.imageUploadError = null;
    this.Value = input.value;
  }

  OnJsonBlur(): void {
    const raw = this.FormatValue();
    const pretty = PrettyPrintJson(raw);
    if (pretty !== raw) {
      this.Value = pretty;
    }
  }

  private readFileAsDataUri(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(reader.error ?? new Error('read failed'));
      reader.readAsDataURL(file);
    });
  }

  private loadHtmlImage(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('image decode failed'));
      img.src = src;
    });
  }

  /**
   * Re-encode a raster data URI as JPEG, shrinking dimensions/quality until it fits
   * `maxChars`. GIF/SVG are left alone (would lose animation / vectors).
   */
  private async compressImageDataUriToFit(dataUri: string, maxChars: number): Promise<string | null> {
    if (typeof document === 'undefined') return null;
    if (/^data:image\/(gif|svg\+xml)/i.test(dataUri)) return null;
    const img = await this.loadHtmlImage(dataUri);
    const naturalW = img.naturalWidth || img.width;
    const naturalH = img.naturalHeight || img.height;
    if (!naturalW || !naturalH) return null;

    let maxDim = Math.min(Math.max(naturalW, naturalH), 1024);
    let quality = 0.85;
    for (let i = 0; i < 8; i++) {
      const scale = maxDim / Math.max(naturalW, naturalH);
      const w = Math.max(1, Math.round(naturalW * scale));
      const h = Math.max(1, Math.round(naturalH * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, w, h);
      const next = canvas.toDataURL('image/jpeg', quality);
      if (next.length <= maxChars) return next;
      maxDim = Math.max(32, Math.round(maxDim * 0.65));
      quality = Math.max(0.4, quality - 0.1);
    }
    return null;
  }

  /**
   * Handle value change from a number input.
   */
  OnNumberChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    const num = input.valueAsNumber;
    this.Value = isNaN(num) ? null : num;
  }

  /**
   * Handle value change from a date input.
   *
   * The picker hands back a bare `YYYY-MM-DD`, and what that day MEANS depends on the column.
   *
   * A `date` column is a calendar day stored as UTC midnight, so `new Date('YYYY-MM-DD')` (which
   * the spec parses as UTC) is exactly right for it.
   *
   * A `datetime` / `datetimeoffset` is an instant, and read mode shows it in the reader's local
   * zone. Parsing the picked day as UTC midnight there stores an instant that is still the
   * PREVIOUS local day for everyone west of Greenwich: a rep picks 26 November, saves, and reads
   * `Nov 25, 7:00 PM`. So a timestamp takes the picked day in LOCAL time, and keeps the time of
   * day it already had, because a control that cannot show the time has no business erasing it.
   */
  OnDateChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (!input.value) {
      this.Value = null;
      return;
    }
    this.Value = this.isDateOnlyField ? new Date(input.value) : this.localTimestampForPickedDay(input.value);
  }

  /**
   * The instant a timestamp field should hold after the user picks `day` (`YYYY-MM-DD`): that day
   * in the browser's zone, at the field's current local time of day, or local midnight when the
   * field is empty or unreadable.
   */
  private localTimestampForPickedDay(day: string): Date {
    const [year, month, dayOfMonth] = day.split('-').map(Number);
    const current = this.Value;
    const prior = current instanceof Date && !isNaN(current.getTime()) ? current : null;
    const picked = prior ? new Date(prior.getTime()) : new Date(2000, 0, 1, 0, 0, 0, 0);
    // setFullYear, not the Date constructor: the constructor maps years 0-99 onto 1900-1999.
    picked.setFullYear(year, month - 1, dayOfMonth);
    return picked;
  }

  /**
   * Handle value change from a checkbox.
   */
  OnCheckboxChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.Value = input.checked;
  }

  /**
   * Get date value formatted for HTML date input.
   *
   * The day shown must be the day read mode shows, or Edit appears to change the value by itself:
   * a `date` column's day is its UTC day, and a timestamp's day is the reader's local day (see
   * `FormatValue` and `OnDateChange`).
   */
  get DateInputValue(): string {
    const val = this.Value;
    if (!val) return '';
    const date = val instanceof Date ? val : new Date(String(val));
    if (isNaN(date.getTime())) return '';
    if (this.isDateOnlyField) return date.toISOString().split('T')[0];
    const pad = (n: number, width = 2): string => String(n).padStart(width, '0');
    return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  /**
   * The field holds SOMETHING, and the date editor cannot show it.
   *
   * WHY A SEPARATE SIGNAL IS THE ONLY OPTION. `DateInputValue` returns '' for a value it cannot
   * render, and an `<input type="date">` renders '' as an empty box — the same empty box it shows
   * for a field that was never set. There is no string that makes the element display
   * `not-a-date`, so the control physically cannot surface the problem itself. The most the getter
   * can do is refuse to emit garbage; saying WHY has to happen beside it.
   *
   * The consequence of not saying it is not cosmetic. The field reads as "no date", and the next
   * save writes that emptiness over whatever was actually stored — so an unreadable value becomes a
   * destroyed one, silently, by a user who was never told anything was wrong.
   *
   * READ MODE ALREADY DOES THIS and needs nothing: `FormatValue()` shows `Invalid Date` for a bad
   * Date and the raw text for a bad string. It is only the EDITOR that hides the problem, which is
   * why this is scoped to EditMode rather than to the field.
   *
   * An ABSENT value is not unreadable. Empty means empty, and must never be decorated as a fault.
   */
  get StoredDateIsUnreadable(): boolean {
    if (!this.EditMode) return false;
    if (this.Type !== 'datepicker' && this.FieldInfo?.TSType !== EntityFieldTSType.Date) return false;
    const val = this.Value;
    if (val === null || val === undefined || val === '') return false;
    return this.DateInputValue === '';
  }
}
