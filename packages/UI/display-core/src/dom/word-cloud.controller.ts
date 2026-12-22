/**
 * Pure L1 Vanilla DOM Word / Tag Cloud Controller (`MJWordCloudController`).
 * Wraps L0 `TagCloudEngine` supporting field tokenization & `tagged_items` intersection,
 * roving keyboard navigation, cancelable `BeforeTagSelect` / `AfterTagSelect`,
 * and mandatory screen-reader `<table>` fallback.
 */

import {
  TagCloudEngine,
  type TagCloudProjection,
  type TaggedItemLink,
} from '../engines/tag-cloud.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { TagCloudViewConfigSpec } from '../types/display-config.js';
import { BuildAccessibleDataTable, CreateHtmlElement, MoveRovingFocus, SetRovingTabIndex } from './dom-a11y.js';
import {
  BaseDisplayController,
  type BaseDisplayControllerOptions,
  type BaseDisplayControllerState,
} from './dom-controller-base.js';
import {
  AfterTagSelectEventArgs,
  BeforeTagSelectEventArgs,
  type BaseDisplayEventMap,
} from './dom-events.js';

/** Persisted WordCloud state. */
export interface WordCloudControllerState extends BaseDisplayControllerState<TagCloudViewConfigSpec> {
  selectedTag: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** WordCloud event map. */
export interface WordCloudEventMap extends BaseDisplayEventMap<WordCloudControllerState> {
  BeforeTagSelect: BeforeTagSelectEventArgs;
  AfterTagSelect: AfterTagSelectEventArgs;
}

const DEFAULT_TAG_CLOUD_CONFIG: TagCloudViewConfigSpec = {
  sourceMode: 'field',
  fieldName: 'Tags',
  weightOp: 'count',
  maxTags: 60,
  minFrequency: 1,
  colorScheme: 'brand',
};

/** Pure L1 vanilla DOM Word/Tag Cloud controller. */
export class MJWordCloudController extends BaseDisplayController<
  TagCloudViewConfigSpec,
  WordCloudControllerState,
  WordCloudEventMap
> {
  public readonly Modality = 'TagCloud';
  private selectedTag: string | null = null;
  private taggedLinks: readonly TaggedItemLink[] = [];
  private taggedRecordsById: ReadonlyMap<string, DisplayRecord> = new Map();
  private lastProjection: TagCloudProjection | null = null;

  constructor(options: BaseDisplayControllerOptions<TagCloudViewConfigSpec> = {}) {
    super(DEFAULT_TAG_CLOUD_CONFIG, options);
    this.MountIfProvided(options.Container);
  }

  public get SelectedTag(): string | null {
    return this.selectedTag;
  }

  public get Projection(): TagCloudProjection | null {
    return this.lastProjection;
  }

  /** Supplies pre-joined tagged-item links for `tagged_items` source mode. */
  public SetTaggedItems(
    links: readonly TaggedItemLink[],
    recordsById: ReadonlyMap<string, DisplayRecord>,
  ): void {
    this.taggedLinks = [...links];
    this.taggedRecordsById = new Map(recordsById);
    this.config = { ...this.config, sourceMode: 'tagged_items' };
    if (this.IsMounted) this.Refresh();
  }

  /** Selects a tag; cancelable via `BeforeTagSelect`. */
  public SelectTag(tag: string, weight: number = 0, matchCount: number = 0): boolean {
    if (this.destroyed) return false;
    const before = new BeforeTagSelectEventArgs(this, tag, weight);
    if (!this.EmitBefore('BeforeTagSelect', before)) return false;

    this.selectedTag = tag;
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterTagSelect', new AfterTagSelectEventArgs(this, tag, weight, matchCount));
    this.Announce(`Selected tag ${tag} (${matchCount} matching records).`);
    return true;
  }

  public override GetState(): WordCloudControllerState {
    return {
      ...super.GetState(),
      selectedTag: this.selectedTag,
    };
  }

  public override ApplyState(state: Partial<WordCloudControllerState>): boolean {
    if (state.selectedTag !== undefined) this.selectedTag = state.selectedTag;
    return super.ApplyState(state);
  }

  protected override HasExternalData(): boolean {
    return this.config.sourceMode === 'tagged_items' && this.taggedLinks.length > 0;
  }

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    const projection = this.config.sourceMode === 'tagged_items'
      ? TagCloudEngine.BuildFromTaggedItems(this.taggedLinks, this.taggedRecordsById, {
          MaxTags: this.config.maxTags,
          MinFrequency: this.config.minFrequency,
          WeightOp: this.config.weightOp,
          WeightField: this.config.weightField,
        })
      : TagCloudEngine.Build(
          records,
          {
            FieldName: this.config.fieldName ?? 'Tags',
            WeightField: this.config.weightField,
            WeightOp: this.config.weightOp,
            MaxTags: this.config.maxTags,
            MinFrequency: this.config.minFrequency,
            SplitDelimiters: this.config.splitDelimiters,
            ColorScheme: this.config.colorScheme,
          },
          this.GetDeniedFieldSet(),
        );
    this.lastProjection = projection;

    const wrap = CreateHtmlElement(doc, 'div', { 'data-mj-word-cloud': 'true' });
    if (projection.RestrictedByFls) {
      wrap.appendChild(CreateHtmlElement(doc, 'div', { role: 'alert' }, 'Tag cloud field is restricted.'));
      content.appendChild(wrap);
      return;
    }

    const list = CreateHtmlElement(doc, 'div', { role: 'list', 'aria-label': this.ariaLabel });
    const buttons: HTMLButtonElement[] = [];

    projection.Items.forEach((item, idx) => {
      const isSelected = this.selectedTag !== null && this.selectedTag.toLowerCase() === item.Tag.toLowerCase();
      const fontSizeRem = (0.85 + item.NormalizedWeight * 1.4).toFixed(2);
      const btn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        role: 'listitem',
        'aria-pressed': String(isSelected),
        'aria-label': `${item.Tag}: ${item.RecordCount} record(s), weight ${item.Weight}`,
        'data-tag': item.Tag,
        'data-weight': String(item.Weight),
        style: `font-size:${fontSizeRem}rem;color:var(--mj-display-tag-color-primary);`,
      }, item.Tag);
      this.RegisterItemElement(item.Tag, btn);
      this.Listen(btn, 'click', () => this.SelectTag(item.Tag, item.Weight, item.RecordCount));
      this.Listen(btn, 'keydown', (ev) => {
        if (!this.keyboardNavigation) return;
        const ke = ev as KeyboardEvent;
        if (ke.key === 'ArrowRight' || ke.key === 'ArrowDown') { ke.preventDefault(); MoveRovingFocus(buttons, idx, 1); }
        else if (ke.key === 'ArrowLeft' || ke.key === 'ArrowUp') { ke.preventDefault(); MoveRovingFocus(buttons, idx, -1); }
      });
      buttons.push(btn);
      list.appendChild(btn);
    });

    SetRovingTabIndex(buttons, 0);
    wrap.appendChild(list);
    wrap.appendChild(
      BuildAccessibleDataTable(
        doc,
        `${this.ariaLabel} tag frequencies`,
        ['Tag', 'Weight', 'Records'],
        projection.Items.map((i) => [i.Tag, String(i.Weight), String(i.RecordCount)]),
      ),
    );
    content.appendChild(wrap);
  }
}
