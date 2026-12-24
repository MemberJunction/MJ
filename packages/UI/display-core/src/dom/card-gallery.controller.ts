/**
 * Pure L1 Vanilla DOM Card Gallery Controller (`MJCardGalleryController`)
 * and reusable pure DOM `RenderRecordCardDom` helper.
 *
 * Lifted from production `EntityCardsComponent` + `EntityCardComponent`:
 * - Responsive auto-fill CSS grid (`repeat(auto-fill, minmax(290px, 1fr))`),
 *   Masonry multi-column, and Compact stacked layouts with section grouping.
 * - Strict overflow protection on every text node (`min-width: 0`, ellipsis on
 *   single-line metadata, `overflow-wrap: anywhere` on descriptions).
 * - Safe DOM search-term highlighting (`<mark class="mj-card-highlight">`),
 *   prominent KPI badge pill, cover image / initials avatar, typed boolean/number/date/text
 *   metadata badges, selection checkbox, hover quick-actions, and `CardSlotHooks`.
 * - Exports `RenderRecordCardDom(doc, options)` so React `<RecordCard />` and
 *   Angular `<mj-entity-card>` share the exact same DOM structure & CSS.
 */

import { ResolveGridRovingIndex } from '@memberjunction/ui-primitives-core/core';
import { CardTemplateEngine, type CardTemplate } from '../engines/card-template.engine.js';
import type { DisplayFieldValue, DisplayRecord, IDatasetSchema } from '../types/dataset-schema.js';
import type { CardsLayoutMode, CardsViewConfigSpec, PivotNumberFormat } from '../types/display-config.js';
import { FieldFormatterEngine } from '../utils/field-formatter.engine.js';
import {
  CreateHtmlElement,
  FocusElementWithClearance,
  FormatPlainValue,
  MoveRovingFocus,
  ResolveRecordKey,
  SetRovingTabIndex,
  ShouldIgnoreItemKeydown,
} from './dom-a11y.js';
import {
  BaseDisplayController,
  type BaseDisplayControllerOptions,
  type BaseDisplayControllerState,
  type DisplaySlotHooks,
} from './dom-controller-base.js';
import {
  AfterCardActionEventArgs,
  AfterCardSelectEventArgs,
  AfterItemActivateEventArgs,
  BeforeCardActionEventArgs,
  BeforeCardSelectEventArgs,
  BeforeItemActivateEventArgs,
  type BaseDisplayEventMap,
} from './dom-events.js';

/** Shared DOM slot hooks for record cards (usable by gallery & standalone `<RecordCard />` / `<mj-entity-card>`). */
export interface CardSlotHooks extends DisplaySlotHooks {
  RenderCardBody?: (container: HTMLElement, record: DisplayRecord, template: CardTemplate | null) => void;
  RenderCardActions?: (container: HTMLElement, record: DisplayRecord, cardKey: string) => void;
  RenderCardFooter?: (container: HTMLElement, record: DisplayRecord, cardKey: string) => void;
}

/** Optional card gallery DOM mount slots (backward-compatible alias of {@link CardSlotHooks}). */
export interface CardGallerySlotHooks extends CardSlotHooks {}

/** Persisted card gallery state. */
export interface CardGalleryControllerState extends BaseDisplayControllerState<CardsViewConfigSpec> {}

/** Card gallery event map. */
export interface CardGalleryEventMap extends BaseDisplayEventMap<CardGalleryControllerState> {
  BeforeCardSelect: BeforeCardSelectEventArgs;
  AfterCardSelect: AfterCardSelectEventArgs;
  BeforeCardAction: BeforeCardActionEventArgs;
  AfterCardAction: AfterCardActionEventArgs;
}

/** Constructor options for {@link MJCardGalleryController}. */
export interface MJCardGalleryControllerOptions extends BaseDisplayControllerOptions<CardsViewConfigSpec> {
  SearchTerm?: string;
  Slots?: Partial<CardSlotHooks>;
}

/** Options for the standalone pure-DOM {@link RenderRecordCardDom} helper. */
export interface RenderRecordCardDomOptions {
  Record: DisplayRecord;
  CardKey: string;
  Template?: CardTemplate | null;
  Schema?: IDatasetSchema | null;
  Layout?: CardsLayoutMode;
  Variant?: 'card' | 'compact' | 'detail';
  Selected?: boolean;
  SearchTerm?: string;
  ShowQuickActions?: boolean;
  ShowSelectionCheckbox?: boolean;
  /** Optional ARIA role applied to the card root (set to `'listitem'` inside `MJCardGalleryController`; omitted on standalone `<RecordCard />`). */
  Role?: 'listitem' | null;
  MetricField?: string | null;
  MetricFormat?: PivotNumberFormat;
  CoverField?: string | null;
  DeniedFields?: ReadonlySet<string>;
  Slots?: Partial<CardSlotHooks>;
  RegisterListener?: (target: EventTarget, type: string, listener: EventListenerOrEventListenerObject) => void;
  OnToggleSelect?: (cardKey: string, record: DisplayRecord) => void;
  OnAction?: (cardKey: string, actionId: string, record: DisplayRecord) => void;
  OnOpen?: (cardKey: string, record: DisplayRecord) => void;
}

const SAFE_IMAGE_URL_PATTERN = /^(https?:\/\/|\/|data:image\/)/i;
const DEFAULT_MAX_DESCRIPTION_CHARS = 240; // Readable 3-line card description ceiling

const DEFAULT_CARDS_CONFIG: CardsViewConfigSpec = {
  layout: 'magazine',
  showQuickActions: true,
  enableMultiSelect: true,
};

function isDenied(fieldName: string | null | undefined, deniedFields?: ReadonlySet<string>): boolean {
  if (!fieldName || !deniedFields || deniedFields.size === 0) return false;
  return deniedFields.has(fieldName.trim().toLowerCase());
}

function readAllowedValue(
  record: DisplayRecord,
  fieldName: string | null | undefined,
  deniedFields?: ReadonlySet<string>,
): DisplayFieldValue {
  if (!fieldName || isDenied(fieldName, deniedFields)) return undefined;
  return record[fieldName];
}

function stripDenied(record: DisplayRecord, deniedFields?: ReadonlySet<string>): DisplayRecord {
  if (!deniedFields || deniedFields.size === 0) return { ...record };
  const out: DisplayRecord = {};
  for (const [k, v] of Object.entries(record)) {
    if (!deniedFields.has(k.toLowerCase())) out[k] = v;
  }
  return out;
}

/** Safely appends `text` to `el`, wrapping case-insensitive `searchTerm` matches in `<mark class="mj-card-highlight">`. */
function appendHighlightedText(doc: Document, el: HTMLElement, text: string, searchTerm?: string): void {
  const query = searchTerm?.trim() ?? '';
  if (!query || text.length === 0) {
    el.textContent = text;
    return;
  }
  const lowerText = text.toLowerCase();
  const lowerQuery = query.toLowerCase();
  let cursor = 0;
  let matchIdx = lowerText.indexOf(lowerQuery, cursor);
  if (matchIdx < 0) {
    el.textContent = text;
    return;
  }
  while (matchIdx >= 0) {
    if (matchIdx > cursor) {
      el.appendChild(doc.createTextNode(text.slice(cursor, matchIdx)));
    }
    el.appendChild(
      CreateHtmlElement(doc, 'mark', { class: 'mj-card-highlight' }, text.slice(matchIdx, matchIdx + query.length)),
    );
    cursor = matchIdx + query.length;
    matchIdx = lowerText.indexOf(lowerQuery, cursor);
  }
  if (cursor < text.length) {
    el.appendChild(doc.createTextNode(text.slice(cursor)));
  }
}

function formatMetricValue(
  val: DisplayFieldValue,
  fieldName: string,
  format?: PivotNumberFormat,
): string {
  if (val === null || val === undefined || val === '') return '';
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num)) return FormatPlainValue(val);
  if (format === 'percent') {
    const pct = Math.abs(num) <= 1 ? num * 100 : num;
    return `${pct.toFixed(1)}%`;
  }
  if (format === 'currency') {
    return FieldFormatterEngine.FormatWithSpec(num, { Kind: 'currency', CurrencyCode: 'USD', Decimals: 0 });
  }
  if (format === 'integer') {
    return Math.round(num).toLocaleString('en-US');
  }
  if (format === 'number') {
    return num.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
  return FieldFormatterEngine.FormatCompactNumber(num, fieldName);
}

/**
 * Pure DOM helper rendering a production-grade MemberJunction record card.
 * Shared across `MJCardGalleryController`, React `<RecordCard />`, and Angular `<mj-entity-card>`
 * so all three layers share identical DOM semantics, strict overflow protection, and `--mj-*` CSS.
 */
export function RenderRecordCardDom(doc: Document, options: RenderRecordCardDomOptions): HTMLElement {
  const {
    Record: rec,
    CardKey: cardKey,
    Schema: schema,
    Layout: layout = 'magazine',
    Variant: variant,
    Selected: isSelected = false,
    SearchTerm: searchTerm,
    ShowQuickActions: showQuickActions = true,
    Role: cardRole = null,
    ShowSelectionCheckbox: showSelectionCheckbox = false,
    MetricField: metricField,
    MetricFormat: metricFormat,
    CoverField: coverField,
    DeniedFields: deniedFields,
    Slots: slots,
    RegisterListener: registerListener,
    OnToggleSelect: onToggleSelect,
    OnAction: onAction,
    OnOpen: onOpen,
  } = options;

  const listen = (target: EventTarget, type: string, handler: EventListenerOrEventListenerObject): void => {
    if (registerListener) {
      registerListener(target, type, handler);
    } else {
      target.addEventListener(type, handler);
    }
  };

  const template = options.Template ?? CardTemplateEngine.GenerateTemplate(schema);
  const cleanRec = stripDenied(rec, deniedFields);

  // Resolve title safely honoring DeniedFields (with common-field fallback when schema/template omitted)
  const fallbackTitleFields = template ? template.TitleFields : ["Name", "Title", "DisplayName", "Label"].filter((f) => rec[f] !== undefined);
  const titleFields = fallbackTitleFields.filter((f) => !isDenied(f, deniedFields));
  const rawTitle = titleFields
    .map((f) => {
      const v = readAllowedValue(rec, f, deniedFields);
      return v === null || v === undefined ? '' : FormatPlainValue(v).trim();
    })
    .filter((s) => s.length > 0)
    .join(' ');
  const title = rawTitle || cardKey;

  const effectiveVariant = variant ?? (layout === 'compact' ? 'compact' : 'card');
  const card = CreateHtmlElement(doc, 'div', {
    class: `mj-card mj-card--${effectiveVariant}${isSelected ? ' is-selected' : ''}`,
    ...(cardRole ? { role: cardRole } : {}),
    'aria-label': isSelected ? `${title}, selected` : title,
    'data-testid': 'cg-card',
    'data-card-key': cardKey,
    'data-selected': String(isSelected),
  });

  if (slots?.RenderCardBody) {
    const customWrap = CreateHtmlElement(doc, 'div', { class: 'mj-card-custom-body' });
    slots.RenderCardBody(customWrap, cleanRec, template);
    card.appendChild(customWrap);
  } else {
    // Optional cover image banner (only when coverField explicitly configured & URL is safe)
    const coverVal = readAllowedValue(rec, coverField, deniedFields);
    const coverUrl = typeof coverVal === 'string' && SAFE_IMAGE_URL_PATTERN.test(coverVal.trim()) ? coverVal.trim() : null;
    if (coverUrl && effectiveVariant !== 'compact') {
      const coverWrap = CreateHtmlElement(doc, 'div', { class: 'mj-card-cover' });
      coverWrap.appendChild(CreateHtmlElement(doc, 'img', { src: coverUrl, alt: title, loading: 'lazy' }));
      card.appendChild(coverWrap);
    }

    // Card header: selection checkbox + avatar/thumbnail + title/subtitle + KPI pill + quick actions
    const header = CreateHtmlElement(doc, 'div', { class: 'mj-card-header' });

    if (showSelectionCheckbox) {
      const cb = CreateHtmlElement(doc, 'input', {
        type: 'checkbox',
        class: 'mj-card-checkbox',
        'aria-label': `Select ${title}`,
        'data-mj-card-checkbox': cardKey,
      });
      cb.checked = isSelected;
      listen(cb, 'click', (e) => e.stopPropagation());
      listen(cb, 'change', (e) => {
        e.stopPropagation();
        onToggleSelect?.(cardKey, cleanRec);
      });
      header.appendChild(cb);
    }

    // Thumbnail image or colored initials avatar
    const thumbField = (template?.ThumbnailFields ?? []).find((f) => {
      const v = readAllowedValue(rec, f, deniedFields);
      return typeof v === 'string' && SAFE_IMAGE_URL_PATTERN.test(v.trim());
    });
    const thumbUrl = thumbField ? String(readAllowedValue(rec, thumbField, deniedFields)).trim() : null;
    if (thumbUrl && thumbUrl !== coverUrl) {
      const thumb = CreateHtmlElement(doc, 'div', { class: 'mj-card-thumbnail', 'aria-hidden': 'true' });
      thumb.appendChild(CreateHtmlElement(doc, 'img', { src: thumbUrl, alt: '', loading: 'lazy' }));
      header.appendChild(thumb);
    } else {
      const avatar = CreateHtmlElement(
        doc,
        'span',
        {
          class: 'mj-card-avatar',
          'data-mj-card-initials': 'true',
          'aria-hidden': 'true',
        },
        CardTemplateEngine.GetInitials(title),
      );
      avatar.style.background = CardTemplateEngine.ComputeRecordColor(cardKey);
      header.appendChild(avatar);
    }

    const headerContent = CreateHtmlElement(doc, 'div', { class: 'mj-card-header-content' });
    const titleEl = CreateHtmlElement(doc, 'div', { class: 'mj-card-title', 'data-mj-card-title': 'true', title });
    appendHighlightedText(doc, titleEl, title, searchTerm);
    headerContent.appendChild(titleEl);

    const subtitleField = template?.SubtitleField;
    const subtitleVal = readAllowedValue(rec, subtitleField, deniedFields);
    if (subtitleField && subtitleVal !== null && subtitleVal !== undefined && String(subtitleVal).trim() !== '') {
      const subtitleText = FormatPlainValue(subtitleVal);
      const subtitleEl = CreateHtmlElement(doc, 'p', {
        class: 'mj-card-subtitle',
        'data-mj-card-subtitle': 'true',
        title: subtitleText,
      });
      appendHighlightedText(doc, subtitleEl, subtitleText, searchTerm);
      headerContent.appendChild(subtitleEl);
    }
    header.appendChild(headerContent);

    // Prominent KPI badge pill when metricField is populated
    if (metricField && !isDenied(metricField, deniedFields)) {
      const metricRaw = readAllowedValue(rec, metricField, deniedFields);
      const formattedMetric = formatMetricValue(metricRaw, metricField, metricFormat);
      if (formattedMetric) {
        const schemaField = schema?.Fields.find((f) => f.Name.toLowerCase() === metricField.toLowerCase());
        const metricLabel = schemaField?.DisplayName ?? metricField;
        const kpi = CreateHtmlElement(doc, 'div', {
          class: 'mj-card-kpi-badge',
          'data-mj-card-kpi': 'true',
          title: `${metricLabel}: ${formattedMetric}`,
        });
        kpi.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-card-kpi-value' }, formattedMetric));
        kpi.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-card-kpi-label' }, metricLabel));
        header.appendChild(kpi);
      }
    }

    // Hover quick-action buttons
    if (showQuickActions) {
      const quickActions = CreateHtmlElement(doc, 'div', {
        class: 'mj-card-quick-actions',
        'data-mj-card-quick-actions': 'true',
      });
      listen(quickActions, 'click', (e) => e.stopPropagation());

      const openBtn = CreateHtmlElement(
        doc,
        'button',
        {
          type: 'button',
          class: 'mj-card-action-btn',
          'aria-label': `Open ${title}`,
          title: 'Open record',
          'data-mj-card-open-btn': cardKey,
        },
        '↗',
      );
      listen(openBtn, 'click', (e) => {
        e.stopPropagation();
        onOpen?.(cardKey, cleanRec);
        onAction?.(cardKey, 'open', cleanRec);
      });
      quickActions.appendChild(openBtn);
      header.appendChild(quickActions);
    }

    card.appendChild(header);

    // Body: description + typed display fields
    const descField = template?.DescriptionField;
    const descVal = readAllowedValue(rec, descField, deniedFields);
    const hasDesc = Boolean(descField && descVal !== null && descVal !== undefined && String(descVal).trim() !== '');
    const visibleDisplayFields = (template?.DisplayFields ?? []).filter(
      (df) => !isDenied(df.Name, deniedFields) && (!metricField || df.Name.toLowerCase() !== metricField.toLowerCase()),
    );

    if (hasDesc || visibleDisplayFields.length > 0) {
      const body = CreateHtmlElement(doc, 'div', { class: 'mj-card-body' });

      if (hasDesc) {
        const rawDesc = FormatPlainValue(descVal);
        const clamped =
          rawDesc.length > DEFAULT_MAX_DESCRIPTION_CHARS
            ? `${rawDesc.slice(0, DEFAULT_MAX_DESCRIPTION_CHARS)}…`
            : rawDesc;
        const descEl = CreateHtmlElement(doc, 'p', {
          class: 'mj-card-description',
          'data-mj-card-description': 'true',
          title: rawDesc,
        });
        appendHighlightedText(doc, descEl, clamped, searchTerm);
        body.appendChild(descEl);
      }

      if (visibleDisplayFields.length > 0) {
        const meta = CreateHtmlElement(doc, 'dl', { class: 'mj-card-fields', 'data-mj-card-fields': 'true' });
        for (const df of visibleDisplayFields) {
          const rawVal = readAllowedValue(rec, df.Name, deniedFields);
          const item = CreateHtmlElement(doc, 'div', {
            class: `mj-card-field mj-card-field--${df.Type}`,
          });

          if (df.Type === 'boolean') {
            const truthy = Boolean(rawVal);
            const icon = CreateHtmlElement(
              doc,
              'span',
              {
                class: `mj-card-bool-badge ${truthy ? 'mj-card-bool-true' : 'mj-card-bool-false'}`,
                'aria-hidden': 'true',
              },
              truthy ? '✓' : '×',
            );
            item.appendChild(icon);
            item.appendChild(CreateHtmlElement(doc, 'dt', { class: 'mj-card-field-label', title: df.Label }, df.Label));
            item.appendChild(
              CreateHtmlElement(doc, 'dd', { class: 'mj-card-field-sr-val' }, truthy ? 'Yes' : 'No'),
            );
          } else {
            const formatted = FieldFormatterEngine.FormatDisplayValue(rawVal, {
              Name: df.Name,
              DataType: df.Type === 'number' ? 'number' : df.Type === 'date' ? 'date' : 'string',
            });
            item.appendChild(CreateHtmlElement(doc, 'dt', { class: 'mj-card-field-label', title: df.Label }, df.Label));
            const dd = CreateHtmlElement(doc, 'dd', {
              class:
                df.Type === 'text'
                  ? 'mj-card-field-text-value'
                  : df.Type === 'number'
                    ? 'mj-card-field-value mj-card-field-num'
                    : 'mj-card-field-value',
              title: formatted,
            });
            if (df.Type === 'text') {
              appendHighlightedText(doc, dd, formatted, searchTerm);
            } else {
              dd.textContent = formatted;
            }
            item.appendChild(dd);
          }

          meta.appendChild(item);
        }
        body.appendChild(meta);
      }

      card.appendChild(body);
    }

    // Footer: badge pill + optional custom footer slot
    const badgeField = template?.BadgeField;
    const badgeVal = readAllowedValue(rec, badgeField, deniedFields);
    const hasBadge = Boolean(badgeField && badgeVal !== null && badgeVal !== undefined && String(badgeVal).trim() !== '');
    if (hasBadge || slots?.RenderCardFooter) {
      const footer = CreateHtmlElement(doc, 'div', { class: 'mj-card-footer' });
      if (hasBadge) {
        const badgeText = FormatPlainValue(badgeVal);
        footer.appendChild(
          CreateHtmlElement(doc, 'span', { class: 'mj-card-pill', title: badgeText }, badgeText),
        );
      }
      if (slots?.RenderCardFooter) {
        const footerSlot = CreateHtmlElement(doc, 'div', { class: 'mj-card-footer-slot', 'data-mj-slot': 'card-footer' });
        listen(footerSlot, 'click', (e) => e.stopPropagation());
        slots.RenderCardFooter(footerSlot, cleanRec, cardKey);
        footer.appendChild(footerSlot);
      }
      card.appendChild(footer);
    }
  }

  if (slots?.RenderCardActions) {
    const actions = CreateHtmlElement(doc, 'div', { class: 'mj-card-custom-actions', 'data-mj-slot': 'card-actions' });
    listen(actions, 'click', (e) => e.stopPropagation());
    slots.RenderCardActions(actions, cleanRec, cardKey);
    card.appendChild(actions);
  }

  return card;
}

/** Pure L1 vanilla DOM Card Gallery controller. */
export class MJCardGalleryController extends BaseDisplayController<
  CardsViewConfigSpec,
  CardGalleryControllerState,
  CardGalleryEventMap
> {
  public readonly Modality = 'Cards';
  private readonly cardSlots: Partial<CardSlotHooks>;
  private searchTerm: string;

  constructor(options: MJCardGalleryControllerOptions = {}) {
    super(DEFAULT_CARDS_CONFIG, options);
    this.cardSlots = { ...(options.Slots ?? {}) };
    this.searchTerm = options.SearchTerm ?? '';
    this.MountIfProvided(options.Container);
  }

  public get SearchTerm(): string {
    return this.searchTerm;
  }

  public set SearchTerm(value: string) {
    this.SetSearchTerm(value);
  }

  /** Updates the highlighted search term across rendered cards. */
  public SetSearchTerm(term: string): void {
    if (this.destroyed) return;
    this.searchTerm = term;
    if (this.IsMounted) this.Refresh();
  }

  /** Triggers a named quick action on a card; cancelable via `BeforeCardAction`. */
  public TriggerCardAction(cardKey: string, actionId: string): boolean {
    if (this.destroyed) return false;
    const before = new BeforeCardActionEventArgs(this, cardKey, actionId);
    if (!this.EmitBefore('BeforeCardAction', before)) return false;
    this.EmitAfter('AfterCardAction', new AfterCardActionEventArgs(this, cardKey, actionId));
    this.Announce(`Executed action ${actionId} on card ${cardKey}.`);
    return true;
  }

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    const baseTemplate = CardTemplateEngine.GenerateTemplate(this.schema);
    const template = CardTemplateEngine.ApplyRoleConfig(this.schema, baseTemplate, this.config);
    const layout: CardsLayoutMode = this.config.layout ?? 'magazine';
    const groups = this.config.groupByField && !this.IsFieldDenied(this.config.groupByField)
      ? CardTemplateEngine.GroupCardsByField([...records], this.config.groupByField)
      : [{ Key: '__all__', Label: '', Records: [...records] }];

    const wrapper = CreateHtmlElement(doc, 'div', {
      class: `mj-card-gallery mj-card-gallery--${layout}`,
      role: 'list',
      'aria-label': this.ariaLabel,
      'data-layout': layout,
      'data-mj-card-gallery': 'true',
    });

    const cardElements: HTMLElement[] = [];
    for (const group of groups) {
      const section = CreateHtmlElement(doc, 'section', {
        class: 'mj-card-group',
        'data-card-group': group.Key,
      });
      if (group.Label) {
        const heading = CreateHtmlElement(doc, 'div', { class: 'mj-card-group-header' });
        heading.appendChild(CreateHtmlElement(doc, 'h3', { class: 'mj-card-group-title' }, group.Label));
        heading.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-card-group-count' }, String(group.Records.length)));
        section.appendChild(heading);
      }
      const grid = CreateHtmlElement(doc, 'div', {
        class: `mj-card-grid mj-card-grid--${layout}`,
      });
      group.Records.forEach((rec, idx) => {
        const cardKey = ResolveRecordKey(rec, this.keyField, idx);
        const card = this.renderCard(doc, rec, cardKey, template, layout, cardElements);
        cardElements.push(card);
        grid.appendChild(card);
      });
      section.appendChild(grid);
      wrapper.appendChild(section);
    }

    SetRovingTabIndex(cardElements, Math.max(0, cardElements.findIndex((el) => el.getAttribute('data-selected') === 'true')));
    content.appendChild(wrapper);
  }

  private renderCard(
    doc: Document,
    rec: DisplayRecord,
    cardKey: string,
    template: CardTemplate | null,
    layout: CardsLayoutMode,
    cardElements: HTMLElement[],
  ): HTMLElement {
    const isSelected = this.IsKeySelected(cardKey);
    const card = RenderRecordCardDom(doc, {
      Record: rec,
      CardKey: cardKey,
      Template: template,
      Schema: this.schema,
      Layout: layout,
      Selected: isSelected,
      SearchTerm: this.searchTerm,
      Role: 'listitem',
      ShowQuickActions: this.config.showQuickActions !== false,
      ShowSelectionCheckbox: Boolean(this.config.enableMultiSelect),
      MetricField: this.config.metricField,
      MetricFormat: this.config.metricFormat,
      CoverField: this.config.coverField,
      DeniedFields: this.GetDeniedFieldSet(),
      Slots: this.cardSlots,
      RegisterListener: (target, type, handler) => this.Listen(target, type, handler),
      OnToggleSelect: (key) => this.toggleCardSelection(key, rec),
      OnAction: (key, actionId) => this.TriggerCardAction(key, actionId),
      OnOpen: (key) => this.activateCard(key, rec),
    });

    this.RegisterItemElement(cardKey, card);
    this.Listen(card, 'click', () => this.selectCard(cardKey, rec));
    this.Listen(card, 'dblclick', () => this.activateCard(cardKey, rec));
    this.Listen(card, 'keydown', (ev) => this.handleCardKeydown(ev as KeyboardEvent, cardKey, rec, cardElements, card));
    return card;
  }

  private selectCard(cardKey: string, rec: DisplayRecord): void {
    const before = new BeforeCardSelectEventArgs(this, cardKey, rec);
    if (!this.EmitBefore('BeforeCardSelect', before)) return;
    if (this.SelectItems([cardKey])) {
      this.EmitAfter('AfterCardSelect', new AfterCardSelectEventArgs(this, cardKey, this.SelectedKeys));
    }
  }

  private toggleCardSelection(cardKey: string, rec: DisplayRecord): void {
    const before = new BeforeCardSelectEventArgs(this, cardKey, rec);
    if (!this.EmitBefore('BeforeCardSelect', before)) return;
    const next = this.IsKeySelected(cardKey)
      ? this.SelectedKeys.filter((k) => k !== cardKey)
      : this.config.enableMultiSelect
        ? [...this.SelectedKeys, cardKey]
        : [cardKey];
    if (this.SelectItems(next)) {
      this.EmitAfter('AfterCardSelect', new AfterCardSelectEventArgs(this, cardKey, this.SelectedKeys));
    }
  }

  private activateCard(cardKey: string, rec: DisplayRecord): void {
    const before = new BeforeItemActivateEventArgs(this, cardKey, rec);
    if (!this.EmitBefore('BeforeItemActivate', before)) return;
    this.EmitAfter('AfterItemActivate', new AfterItemActivateEventArgs(this, cardKey, rec));
  }

  private resolveVisualColumnCount(cardElements: readonly HTMLElement[]): number {
    if (cardElements.length >= 2) {
      const firstRect = cardElements[0]!.getBoundingClientRect();
      if (firstRect.width > 0) {
        let cols = 1;
        for (let i = 1; i < cardElements.length; i++) {
          const r = cardElements[i]!.getBoundingClientRect();
          if (Math.abs(r.top - firstRect.top) < 8) {
            cols += 1;
          } else {
            break;
          }
        }
        if (cols >= 1) return cols;
      }
    }
    const configuredCols = (this.config as { columns?: number }).columns;
    return typeof configuredCols === 'number' && configuredCols > 0 ? configuredCols : 3;
  }

  private handleCardKeydown(
    ev: KeyboardEvent,
    cardKey: string,
    rec: DisplayRecord,
    cardElements: HTMLElement[],
    card: HTMLElement,
  ): void {
    if (!this.keyboardNavigation || ShouldIgnoreItemKeydown(ev)) return;
    const idx = cardElements.indexOf(card);
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft' || ev.key === 'ArrowDown' || ev.key === 'ArrowUp' || ev.key === 'Home' || ev.key === 'End') {
      ev.preventDefault();
      const cols = this.resolveVisualColumnCount(cardElements);
      const nextIdx = ResolveGridRovingIndex({
        Key: ev.key,
        CurrentIndex: idx,
        ItemCount: cardElements.length,
        Columns: cols,
      });
      if (nextIdx !== null && cardElements[nextIdx]) {
        SetRovingTabIndex(cardElements, nextIdx);
        FocusElementWithClearance(cardElements[nextIdx]);
      }
    } else if (ev.key === ' ') {
      ev.preventDefault();
      this.toggleCardSelection(cardKey, rec);
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      this.selectCard(cardKey, rec);
      this.activateCard(cardKey, rec);
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      this.ClearSelection();
    }
  }
}
