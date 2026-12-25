import {
  MJCancellableEventArgs,
  MJEventArgs,
  type DisplayRecord,
} from '@memberjunction/display-core';

/** Base card event carrying record data and stable key. */
export class CardGalleryEventArgs extends MJEventArgs<unknown> {
  public readonly CardKey: string;
  public readonly Record: DisplayRecord;

  constructor(source: unknown, cardKey: string, record: DisplayRecord) {
    super(source);
    this.CardKey = cardKey;
    this.Record = record;
  }
}

/** Cancelable base card event extending canonical L0 {@link MJCancellableEventArgs}. */
export class CardGalleryCancelableEventArgs extends MJCancellableEventArgs<unknown> {
  public readonly CardKey: string;
  public readonly Record: DisplayRecord;

  constructor(source: unknown, cardKey: string, record: DisplayRecord) {
    super(source);
    this.CardKey = cardKey;
    this.Record = record;
  }
}

/** Fired synchronously before a card selection changes. Set `args.Cancel = true` to prevent selection. */
export class BeforeCardSelectEventArgs extends CardGalleryCancelableEventArgs {
  public readonly IsAdditive: boolean;
  public readonly NextSelected: boolean;

  constructor(
    source: unknown,
    cardKey: string,
    record: DisplayRecord,
    isAdditive: boolean,
    nextSelected: boolean,
  ) {
    super(source, cardKey, record);
    this.IsAdditive = isAdditive;
    this.NextSelected = nextSelected;
  }
}

/** Fired after a card selection commits. */
export class AfterCardSelectEventArgs extends CardGalleryEventArgs {
  public readonly SelectedKeys: readonly string[];

  constructor(source: unknown, cardKey: string, record: DisplayRecord, selectedKeys: readonly string[]) {
    super(source, cardKey, record);
    this.SelectedKeys = [...selectedKeys];
  }
}

/** Fired synchronously before a card opens. Set `args.Cancel = true` to intercept opening. */
export class BeforeCardOpenEventArgs extends CardGalleryCancelableEventArgs {}

/** Fired after a card opens. */
export class AfterCardOpenEventArgs extends CardGalleryEventArgs {}

/** Fired synchronously before a named card quick action executes. */
export class BeforeCardActionEventArgs extends CardGalleryCancelableEventArgs {
  public readonly ActionName: string;

  constructor(source: unknown, cardKey: string, record: DisplayRecord, actionName: string) {
    super(source, cardKey, record);
    this.ActionName = actionName;
  }
}

/** Fired after a named card quick action executes. */
export class AfterCardActionEventArgs extends CardGalleryEventArgs {
  public readonly ActionName: string;

  constructor(source: unknown, cardKey: string, record: DisplayRecord, actionName: string) {
    super(source, cardKey, record);
    this.ActionName = actionName;
  }
}
