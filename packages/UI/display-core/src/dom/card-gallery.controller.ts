/**
 * Pure L1 Vanilla DOM Card Gallery Controller (`MJCardGalleryController`).
 * Wraps L0 `CardTemplateEngine` supporting Magazine / Masonry / Compact layouts,
 * section grouping, custom card body/action slots, and WCAG 2.1 AA roving keyboard nav.
 */

import { CardTemplateEngine, type CardTemplate } from '../engines/card-template.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { CardsViewConfigSpec } from '../types/display-config.js';
import { FieldFormatterEngine } from '../utils/field-formatter.engine.js';
import {
  CreateHtmlElement,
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
  BeforeCardActionEventArgs,
  BeforeCardSelectEventArgs,
  type BaseDisplayEventMap,
} from './dom-events.js';

/** Optional card gallery DOM mount slots. */
export interface CardGallerySlotHooks extends DisplaySlotHooks {
  RenderCardBody?: (container: HTMLElement, record: DisplayRecord, template: CardTemplate | null) => void;
  RenderCardActions?: (container: HTMLElement, record: DisplayRecord, cardKey: string) => void;
}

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
  Slots?: Partial<CardGallerySlotHooks>;
}

const DEFAULT_CARDS_CONFIG: CardsViewConfigSpec = {
  layout: 'magazine',
  showQuickActions: true,
  enableMultiSelect: true,
};

/** Pure L1 vanilla DOM Card Gallery controller. */
export class MJCardGalleryController extends BaseDisplayController<
  CardsViewConfigSpec,
  CardGalleryControllerState,
  CardGalleryEventMap
> {
  public readonly Modality = 'Cards';
  private readonly cardSlots: Partial<CardGallerySlotHooks>;

  constructor(options: MJCardGalleryControllerOptions = {}) {
    super(DEFAULT_CARDS_CONFIG, options);
    this.cardSlots = { ...(options.Slots ?? {}) };
    this.MountIfProvided(options.Container);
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
    const groups = this.config.groupByField
      ? CardTemplateEngine.GroupCardsByField([...records], this.config.groupByField)
      : [{ Key: '__all__', Label: '', Records: [...records] }];

    const wrapper = CreateHtmlElement(doc, 'div', {
      role: 'listbox',
      'aria-label': this.ariaLabel,
      'aria-multiselectable': String(Boolean(this.config.enableMultiSelect)),
      'data-layout': this.config.layout ?? 'magazine',
      'data-mj-card-gallery': 'true',
    });

    const cardElements: HTMLElement[] = [];
    for (const group of groups) {
      const section = CreateHtmlElement(doc, 'section', { 'data-card-group': group.Key });
      if (group.Label) {
        section.appendChild(CreateHtmlElement(doc, 'h3', undefined, group.Label));
      }
      group.Records.forEach((rec, idx) => {
        const cardKey = ResolveRecordKey(rec, this.keyField, idx);
        const card = this.renderCard(doc, rec, cardKey, template, cardElements);
        cardElements.push(card);
        section.appendChild(card);
      });
      wrapper.appendChild(section);
    }

    SetRovingTabIndex(cardElements, Math.max(0, cardElements.findIndex((el) => el.getAttribute('aria-selected') === 'true')));
    content.appendChild(wrapper);
  }

  private renderCard(
    doc: Document,
    rec: DisplayRecord,
    cardKey: string,
    template: CardTemplate | null,
    cardElements: HTMLElement[],
  ): HTMLElement {
    const isSelected = this.IsKeySelected(cardKey);
    const titleField = template?.TitleFields[0];
    const title = this.GetAllowedFieldText(rec, titleField, cardKey);

    const card = CreateHtmlElement(doc, 'article', {
      role: 'option',
      'aria-selected': String(isSelected),
      'aria-label': title,
      'data-card-key': cardKey,
      'data-selected': String(isSelected),
    });
    this.RegisterItemElement(cardKey, card);

    if (this.cardSlots.RenderCardBody) {
      this.cardSlots.RenderCardBody(card, this.StripDeniedFields(rec), template);
    } else {
      card.appendChild(CreateHtmlElement(doc, 'span', { 'data-mj-card-initials': 'true', 'aria-hidden': 'true' }, CardTemplateEngine.GetInitials(title)));
      card.appendChild(CreateHtmlElement(doc, 'h4', { 'data-mj-card-title': 'true' }, title));
      const subtitleField = template?.SubtitleField;
      const subtitleVal = this.GetAllowedFieldValue(rec, subtitleField);
      if (subtitleField && subtitleVal != null) {
        card.appendChild(CreateHtmlElement(doc, 'p', { 'data-mj-card-subtitle': 'true' }, String(subtitleVal)));
      }
      const descField = template?.DescriptionField;
      const descVal = this.GetAllowedFieldValue(rec, descField);
      if (descField && descVal != null) {
        card.appendChild(CreateHtmlElement(doc, 'p', { 'data-mj-card-description': 'true' }, String(descVal)));
      }
      if (template && template.DisplayFields.length > 0) {
        const meta = CreateHtmlElement(doc, 'dl', { 'data-mj-card-fields': 'true' });
        for (const df of template.DisplayFields) {
          if (this.IsFieldDenied(df.Name)) continue;
          meta.appendChild(CreateHtmlElement(doc, 'dt', undefined, df.Label));
          const val = FieldFormatterEngine.FormatDisplayValue(
            this.GetAllowedFieldValue(rec, df.Name),
            { Name: df.Name, DataType: df.Type === 'number' ? 'number' : 'string' },
          );
          meta.appendChild(CreateHtmlElement(doc, 'dd', undefined, val));
        }
        card.appendChild(meta);
      }
    }

    if (this.cardSlots.RenderCardActions) {
      const actions = CreateHtmlElement(doc, 'div', { 'data-mj-slot': 'card-actions' });
      this.Listen(actions, 'click', (e) => e.stopPropagation());
      this.cardSlots.RenderCardActions(actions, this.StripDeniedFields(rec), cardKey);
      card.appendChild(actions);
    }

    this.Listen(card, 'click', () => this.selectCard(cardKey, rec));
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

  private handleCardKeydown(
    ev: KeyboardEvent,
    cardKey: string,
    rec: DisplayRecord,
    cardElements: HTMLElement[],
    card: HTMLElement,
  ): void {
    if (!this.keyboardNavigation || ShouldIgnoreItemKeydown(ev)) return;
    const idx = cardElements.indexOf(card);
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') {
      ev.preventDefault();
      MoveRovingFocus(cardElements, idx, 1);
    } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      MoveRovingFocus(cardElements, idx, -1);
    } else if (ev.key === 'Home') {
      ev.preventDefault();
      SetRovingTabIndex(cardElements, 0);
      cardElements[0]?.focus();
    } else if (ev.key === 'End') {
      ev.preventDefault();
      SetRovingTabIndex(cardElements, cardElements.length - 1);
      cardElements[cardElements.length - 1]?.focus();
    } else if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      this.selectCard(cardKey, rec);
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      this.ClearSelection();
    }
  }
}
