/**
 * Thin Angular-layer facade delegating whiteboard-state to `@memberjunction/whiteboard-core` (L0).
 * Preserves `@memberjunction/ng-whiteboard` public TypeScript surface with zero duplicated engine logic.
 */

import { Observable } from 'rxjs';
import {
  WhiteboardEventStream,
  type WhiteboardSubscribable,
  WhiteboardWidgetStateChangedEventArgs as Core_WhiteboardWidgetStateChangedEventArgs,
  WhiteboardState as Core_WhiteboardState,
  WHITEBOARD_FONT_SIZES as Core_WHITEBOARD_FONT_SIZES,
  WHITEBOARD_HEX_COLOR as Core_WHITEBOARD_HEX_COLOR,
  IsWhiteboardHexColor as Core_IsWhiteboardHexColor,
  WHITEBOARD_PEN_COLORS as Core_WHITEBOARD_PEN_COLORS,
  IsWhiteboardFontWeight as Core_IsWhiteboardFontWeight,
  IsWhiteboardFontFamily as Core_IsWhiteboardFontFamily,
  WHITEBOARD_TAG_MAX_CHARS as Core_WHITEBOARD_TAG_MAX_CHARS,
  NormalizeWhiteboardTag as Core_NormalizeWhiteboardTag,
  WhiteboardTagClass as Core_WhiteboardTagClass,
  WHITEBOARD_DEFAULTS as Core_WHITEBOARD_DEFAULTS,
  IsResizableKind as Core_IsResizableKind,
  BuildResizeCommitPatch as Core_BuildResizeCommitPatch,
  type WhiteboardAuthor as Core_WhiteboardAuthor,
  type WhiteboardItemKind as Core_WhiteboardItemKind,
  type WhiteboardShapeKind as Core_WhiteboardShapeKind,
  type WhiteboardStickyTint as Core_WhiteboardStickyTint,
  type WhiteboardFontFamily as Core_WhiteboardFontFamily,
  type WhiteboardFontWeight as Core_WhiteboardFontWeight,
  type WhiteboardPoint as Core_WhiteboardPoint,
  type WhiteboardItemBase as Core_WhiteboardItemBase,
  type WhiteboardStickyItem as Core_WhiteboardStickyItem,
  type WhiteboardShapeItem as Core_WhiteboardShapeItem,
  type WhiteboardTextItem as Core_WhiteboardTextItem,
  type WhiteboardImageItem as Core_WhiteboardImageItem,
  type WhiteboardInkItem as Core_WhiteboardInkItem,
  type WhiteboardConnectorItem as Core_WhiteboardConnectorItem,
  type WhiteboardHighlightItem as Core_WhiteboardHighlightItem,
  type WhiteboardMarkdownItem as Core_WhiteboardMarkdownItem,
  type WhiteboardHtmlItem as Core_WhiteboardHtmlItem,
  type WhiteboardItem as Core_WhiteboardItem,
  type WhiteboardItemInput as Core_WhiteboardItemInput,
  type WhiteboardItemPatch as Core_WhiteboardItemPatch,
  type WhiteboardChangeOp as Core_WhiteboardChangeOp,
  type WhiteboardCancelableEventArgs as Core_WhiteboardCancelableEventArgs,
  type WhiteboardItemAddingEventArgs as Core_WhiteboardItemAddingEventArgs,
  type WhiteboardItemAddedEventArgs as Core_WhiteboardItemAddedEventArgs,
  type WhiteboardUpdateOperation as Core_WhiteboardUpdateOperation,
  type WhiteboardItemUpdatingEventArgs as Core_WhiteboardItemUpdatingEventArgs,
  type WhiteboardItemUpdatedEventArgs as Core_WhiteboardItemUpdatedEventArgs,
  type WhiteboardItemRemovingEventArgs as Core_WhiteboardItemRemovingEventArgs,
  type WhiteboardItemRemovedEventArgs as Core_WhiteboardItemRemovedEventArgs,
  type WhiteboardContentChangingEventArgs as Core_WhiteboardContentChangingEventArgs,
  type WhiteboardContentChangedEventArgs as Core_WhiteboardContentChangedEventArgs,
  type WhiteboardSelectionChangedEventArgs as Core_WhiteboardSelectionChangedEventArgs,
  type WhiteboardBoardClearedEventArgs as Core_WhiteboardBoardClearedEventArgs,
  type WhiteboardBoardLoadedEventArgs as Core_WhiteboardBoardLoadedEventArgs,
  type WhiteboardPageInfo as Core_WhiteboardPageInfo,
  type WhiteboardPageAddingEventArgs as Core_WhiteboardPageAddingEventArgs,
  type WhiteboardPageAddedEventArgs as Core_WhiteboardPageAddedEventArgs,
  type WhiteboardPageSwitchingEventArgs as Core_WhiteboardPageSwitchingEventArgs,
  type WhiteboardPageSwitchedEventArgs as Core_WhiteboardPageSwitchedEventArgs,
  type WhiteboardPageRenamingEventArgs as Core_WhiteboardPageRenamingEventArgs,
  type WhiteboardPageRenamedEventArgs as Core_WhiteboardPageRenamedEventArgs,
  type WhiteboardPageRemovingEventArgs as Core_WhiteboardPageRemovingEventArgs,
  type WhiteboardPageRemovedEventArgs as Core_WhiteboardPageRemovedEventArgs,
  type WhiteboardScenePage as Core_WhiteboardScenePage,
  type WhiteboardChange as Core_WhiteboardChange,
  type WhiteboardCompactItem as Core_WhiteboardCompactItem,
  type WhiteboardSceneDelta as Core_WhiteboardSceneDelta,
  type WhiteboardSceneSummary as Core_WhiteboardSceneSummary,
  type WhiteboardBounds as Core_WhiteboardBounds,
} from '@memberjunction/whiteboard-core';

function wrapStreamAsObservable<T>(stream: WhiteboardEventStream<T>): Observable<T> & WhiteboardSubscribable<T> {
  const observable = new Observable<T>((subscriber) => stream.Subscribe((value) => subscriber.next(value)));
  return Object.assign(observable, {
    Subscribe: (listener: (value: T) => void) => stream.Subscribe(listener),
  });
}

/**
 * Angular-compatible `WhiteboardState` extending `@memberjunction/whiteboard-core` (L0) with
 * full RxJS `Observable` event streams (`.pipe()`, `firstValueFrom()`, `Subscription.add()`),
 * preserving 100% backward compatibility for all `@memberjunction/ng-whiteboard` consumers.
 */
export class WhiteboardState extends Core_WhiteboardState {
  public override readonly Changed$: Observable<Core_WhiteboardChange> & WhiteboardSubscribable<Core_WhiteboardChange> =
    wrapStreamAsObservable(this.changed);
  public override readonly ItemAdding$: Observable<Core_WhiteboardItemAddingEventArgs> & WhiteboardSubscribable<Core_WhiteboardItemAddingEventArgs> =
    wrapStreamAsObservable(this.itemAdding);
  public override readonly ItemAdded$: Observable<Core_WhiteboardItemAddedEventArgs> & WhiteboardSubscribable<Core_WhiteboardItemAddedEventArgs> =
    wrapStreamAsObservable(this.itemAdded);
  public override readonly ItemUpdating$: Observable<Core_WhiteboardItemUpdatingEventArgs> & WhiteboardSubscribable<Core_WhiteboardItemUpdatingEventArgs> =
    wrapStreamAsObservable(this.itemUpdating);
  public override readonly ItemUpdated$: Observable<Core_WhiteboardItemUpdatedEventArgs> & WhiteboardSubscribable<Core_WhiteboardItemUpdatedEventArgs> =
    wrapStreamAsObservable(this.itemUpdated);
  public override readonly ItemRemoving$: Observable<Core_WhiteboardItemRemovingEventArgs> & WhiteboardSubscribable<Core_WhiteboardItemRemovingEventArgs> =
    wrapStreamAsObservable(this.itemRemoving);
  public override readonly ItemRemoved$: Observable<Core_WhiteboardItemRemovedEventArgs> & WhiteboardSubscribable<Core_WhiteboardItemRemovedEventArgs> =
    wrapStreamAsObservable(this.itemRemoved);
  public override readonly ContentChanging$: Observable<Core_WhiteboardContentChangingEventArgs> & WhiteboardSubscribable<Core_WhiteboardContentChangingEventArgs> =
    wrapStreamAsObservable(this.contentChanging);
  public override readonly ContentChanged$: Observable<Core_WhiteboardContentChangedEventArgs> & WhiteboardSubscribable<Core_WhiteboardContentChangedEventArgs> =
    wrapStreamAsObservable(this.contentChanged);
  public override readonly SelectionChanged$: Observable<Core_WhiteboardSelectionChangedEventArgs> & WhiteboardSubscribable<Core_WhiteboardSelectionChangedEventArgs> =
    wrapStreamAsObservable(this.selectionChanged);
  public override readonly BoardCleared$: Observable<Core_WhiteboardBoardClearedEventArgs> & WhiteboardSubscribable<Core_WhiteboardBoardClearedEventArgs> =
    wrapStreamAsObservable(this.boardCleared);
  public override readonly BoardLoaded$: Observable<Core_WhiteboardBoardLoadedEventArgs> & WhiteboardSubscribable<Core_WhiteboardBoardLoadedEventArgs> =
    wrapStreamAsObservable(this.boardLoaded);
  public override readonly PageAdding$: Observable<Core_WhiteboardPageAddingEventArgs> & WhiteboardSubscribable<Core_WhiteboardPageAddingEventArgs> =
    wrapStreamAsObservable(this.pageAdding);
  public override readonly PageAdded$: Observable<Core_WhiteboardPageAddedEventArgs> & WhiteboardSubscribable<Core_WhiteboardPageAddedEventArgs> =
    wrapStreamAsObservable(this.pageAdded);
  public override readonly PageSwitching$: Observable<Core_WhiteboardPageSwitchingEventArgs> & WhiteboardSubscribable<Core_WhiteboardPageSwitchingEventArgs> =
    wrapStreamAsObservable(this.pageSwitching);
  public override readonly PageSwitched$: Observable<Core_WhiteboardPageSwitchedEventArgs> & WhiteboardSubscribable<Core_WhiteboardPageSwitchedEventArgs> =
    wrapStreamAsObservable(this.pageSwitched);
  public override readonly PageRenaming$: Observable<Core_WhiteboardPageRenamingEventArgs> & WhiteboardSubscribable<Core_WhiteboardPageRenamingEventArgs> =
    wrapStreamAsObservable(this.pageRenaming);
  public override readonly PageRenamed$: Observable<Core_WhiteboardPageRenamedEventArgs> & WhiteboardSubscribable<Core_WhiteboardPageRenamedEventArgs> =
    wrapStreamAsObservable(this.pageRenamed);
  public override readonly PageRemoving$: Observable<Core_WhiteboardPageRemovingEventArgs> & WhiteboardSubscribable<Core_WhiteboardPageRemovingEventArgs> =
    wrapStreamAsObservable(this.pageRemoving);
  public override readonly PageRemoved$: Observable<Core_WhiteboardPageRemovedEventArgs> & WhiteboardSubscribable<Core_WhiteboardPageRemovedEventArgs> =
    wrapStreamAsObservable(this.pageRemoved);
  public override readonly WidgetStateChanged$: Observable<Core_WhiteboardWidgetStateChangedEventArgs> & WhiteboardSubscribable<Core_WhiteboardWidgetStateChangedEventArgs> =
    wrapStreamAsObservable(this.widgetStateChanged);

  public static override FromJSON(json: string): WhiteboardState {
    // Validate JSON syntax identically to Core_WhiteboardState.FromJSON before loading
    JSON.parse(json);
    const state = new WhiteboardState();
    if (!state.LoadFromJSON(json)) {
      throw new Error('WhiteboardState.FromJSON: malformed payload');
    }
    return state;
  }
}

export const WhiteboardWidgetStateChangedEventArgs = Core_WhiteboardWidgetStateChangedEventArgs;
export type WhiteboardWidgetStateChangedEventArgs = Core_WhiteboardWidgetStateChangedEventArgs;
export const WHITEBOARD_FONT_SIZES = Core_WHITEBOARD_FONT_SIZES;
export const WHITEBOARD_HEX_COLOR = Core_WHITEBOARD_HEX_COLOR;
export const IsWhiteboardHexColor = Core_IsWhiteboardHexColor;
export const WHITEBOARD_PEN_COLORS = Core_WHITEBOARD_PEN_COLORS;
export const IsWhiteboardFontWeight = Core_IsWhiteboardFontWeight;
export const IsWhiteboardFontFamily = Core_IsWhiteboardFontFamily;
export const WHITEBOARD_TAG_MAX_CHARS = Core_WHITEBOARD_TAG_MAX_CHARS;
export const NormalizeWhiteboardTag = Core_NormalizeWhiteboardTag;
export const WhiteboardTagClass = Core_WhiteboardTagClass;
export const WHITEBOARD_DEFAULTS = Core_WHITEBOARD_DEFAULTS;
export const IsResizableKind = Core_IsResizableKind;
export const BuildResizeCommitPatch = Core_BuildResizeCommitPatch;
export type WhiteboardAuthor = Core_WhiteboardAuthor;
export type WhiteboardItemKind = Core_WhiteboardItemKind;
export type WhiteboardShapeKind = Core_WhiteboardShapeKind;
export type WhiteboardStickyTint = Core_WhiteboardStickyTint;
export type WhiteboardFontFamily = Core_WhiteboardFontFamily;
export type WhiteboardFontWeight = Core_WhiteboardFontWeight;
export type WhiteboardPoint = Core_WhiteboardPoint;
export type WhiteboardItemBase = Core_WhiteboardItemBase;
export type WhiteboardStickyItem = Core_WhiteboardStickyItem;
export type WhiteboardShapeItem = Core_WhiteboardShapeItem;
export type WhiteboardTextItem = Core_WhiteboardTextItem;
export type WhiteboardImageItem = Core_WhiteboardImageItem;
export type WhiteboardInkItem = Core_WhiteboardInkItem;
export type WhiteboardConnectorItem = Core_WhiteboardConnectorItem;
export type WhiteboardHighlightItem = Core_WhiteboardHighlightItem;
export type WhiteboardMarkdownItem = Core_WhiteboardMarkdownItem;
export type WhiteboardHtmlItem = Core_WhiteboardHtmlItem;
export type WhiteboardItem = Core_WhiteboardItem;
export type WhiteboardItemInput = Core_WhiteboardItemInput;
export type WhiteboardItemPatch = Core_WhiteboardItemPatch;
export type WhiteboardChangeOp = Core_WhiteboardChangeOp;
export type WhiteboardCancelableEventArgs = Core_WhiteboardCancelableEventArgs;
export type WhiteboardItemAddingEventArgs = Core_WhiteboardItemAddingEventArgs;
export type WhiteboardItemAddedEventArgs = Core_WhiteboardItemAddedEventArgs;
export type WhiteboardUpdateOperation = Core_WhiteboardUpdateOperation;
export type WhiteboardItemUpdatingEventArgs = Core_WhiteboardItemUpdatingEventArgs;
export type WhiteboardItemUpdatedEventArgs = Core_WhiteboardItemUpdatedEventArgs;
export type WhiteboardItemRemovingEventArgs = Core_WhiteboardItemRemovingEventArgs;
export type WhiteboardItemRemovedEventArgs = Core_WhiteboardItemRemovedEventArgs;
export type WhiteboardContentChangingEventArgs = Core_WhiteboardContentChangingEventArgs;
export type WhiteboardContentChangedEventArgs = Core_WhiteboardContentChangedEventArgs;
export type WhiteboardSelectionChangedEventArgs = Core_WhiteboardSelectionChangedEventArgs;
export type WhiteboardBoardClearedEventArgs = Core_WhiteboardBoardClearedEventArgs;
export type WhiteboardBoardLoadedEventArgs = Core_WhiteboardBoardLoadedEventArgs;
export type WhiteboardPageInfo = Core_WhiteboardPageInfo;
export type WhiteboardPageAddingEventArgs = Core_WhiteboardPageAddingEventArgs;
export type WhiteboardPageAddedEventArgs = Core_WhiteboardPageAddedEventArgs;
export type WhiteboardPageSwitchingEventArgs = Core_WhiteboardPageSwitchingEventArgs;
export type WhiteboardPageSwitchedEventArgs = Core_WhiteboardPageSwitchedEventArgs;
export type WhiteboardPageRenamingEventArgs = Core_WhiteboardPageRenamingEventArgs;
export type WhiteboardPageRenamedEventArgs = Core_WhiteboardPageRenamedEventArgs;
export type WhiteboardPageRemovingEventArgs = Core_WhiteboardPageRemovingEventArgs;
export type WhiteboardPageRemovedEventArgs = Core_WhiteboardPageRemovedEventArgs;
export type WhiteboardScenePage = Core_WhiteboardScenePage;
export type WhiteboardChange = Core_WhiteboardChange;
export type WhiteboardCompactItem = Core_WhiteboardCompactItem;
export type WhiteboardSceneDelta = Core_WhiteboardSceneDelta;
export type WhiteboardSceneSummary = Core_WhiteboardSceneSummary;
export type WhiteboardBounds = Core_WhiteboardBounds;
