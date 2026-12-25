import { MJCancellableEventArgs, MJEventArgs } from '@memberjunction/display-core';

/**
 * A single item to display in the word cloud.
 */
export interface WordCloudItem {
  /** Display text */
  Text: string;
  /** Weight / importance (0.0 - 1.0) - determines font size */
  Weight: number;
  /** Optional category for color grouping in 'categorical' color mode */
  Category?: string;
  /** Optional arbitrary metadata passed through click/hover events */
  Metadata?: Record<string, unknown>;
}

/**
 * Event payload emitted when the user interacts with a word cloud item.
 */
export interface WordCloudItemEvent {
  /** The item that was interacted with */
  Item: WordCloudItem;
  /** The original DOM event */
  Event: MouseEvent | KeyboardEvent;
}

/** Cancelable event fired BEFORE a word is selected/clicked. Set `Cancel = true` to veto. */
export class BeforeWordSelectEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource | null> {
  constructor(
    public readonly Item: WordCloudItem,
    public readonly PreviousItem: WordCloudItem | null = null,
    public readonly Event: MouseEvent | KeyboardEvent | null = null,
    source: TSource | null = null,
  ) {
    super(source);
  }
}

/** Event fired AFTER a non-canceled word selection completes. */
export class WordSelectedEventArgs<TSource = unknown> extends MJEventArgs<TSource | null> {
  constructor(
    public readonly Item: WordCloudItem,
    public readonly PreviousItem: WordCloudItem | null = null,
    public readonly Event: MouseEvent | KeyboardEvent | null = null,
    source: TSource | null = null,
  ) {
    super(source);
  }
}

/** Cancelable event fired BEFORE a word hover activates. Set `Cancel = true` to veto. */
export class BeforeWordHoverEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource | null> {
  constructor(
    public readonly Item: WordCloudItem,
    public readonly Event: MouseEvent | null = null,
    source: TSource | null = null,
  ) {
    super(source);
  }
}

/** Event fired AFTER a word hover activates. */
export class WordHoverEventArgs<TSource = unknown> extends MJEventArgs<TSource | null> {
  constructor(
    public readonly Item: WordCloudItem,
    public readonly Event: MouseEvent | null = null,
    source: TSource | null = null,
  ) {
    super(source);
  }
}

/** Cancelable event fired BEFORE recomputing word cloud layout. Set `Cancel = true` to veto. */
export class BeforeWordCloudLayoutEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource | null> {
  constructor(
    public readonly ItemCount: number,
    public readonly Layout: 'spiral' | 'rectangular',
    source: TSource | null = null,
  ) {
    super(source);
  }
}

/** Event fired AFTER word cloud layout recomputation completes. */
export class WordCloudLayoutRecomputedEventArgs<TSource = unknown> extends MJEventArgs<TSource | null> {
  constructor(
    public readonly PlacedCount: number,
    public readonly Layout: 'spiral' | 'rectangular',
    source: TSource | null = null,
  ) {
    super(source);
  }
}

/** Serializable snapshot of word cloud state for `GetState()` / `ApplyState()`. */
export interface WordCloudViewState {
  SelectedText: string | null;
  ActiveCategoryFilter: string | null;
  Layout: 'spiral' | 'rectangular';
  ColorMode: 'brand' | 'categorical' | 'weight-gradient';
}

/**
 * Internal representation of a word cloud item after layout computation.
 */
export interface WordCloudLayoutItem extends WordCloudItem {
  /** Computed font size in pixels */
  FontSize: number;
  /** Computed X position (center of the text) */
  X: number;
  /** Computed Y position (center of the text) */
  Y: number;
  /** Rotation in degrees (0 or 90) */
  Rotation: number;
  /** Computed CSS color string */
  Color: string;
  /** Computed opacity (used in weight-gradient mode) */
  Opacity: number;
  /** Index for animation staggering */
  Index: number;
}
