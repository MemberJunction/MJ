import {
  DEFAULT_INBOX_INSPECTOR_WIDTH_PX, DEFAULT_INBOX_LIST_WIDTH_PX, DEFAULT_INBOX_NAV_WIDTH_PX,
  DEFAULT_INBOX_PREVIEW_PANE_WIDTH_PX,
  MAX_INBOX_INSPECTOR_WIDTH_PX, MAX_INBOX_LIST_WIDTH_PX, MAX_INBOX_NAV_WIDTH_PX,
  MAX_INBOX_PREVIEW_PANE_WIDTH_PX,
  MIN_INBOX_INSPECTOR_WIDTH_PX, MIN_INBOX_LIST_WIDTH_PX, MIN_INBOX_NAV_WIDTH_PX,
  MIN_INBOX_PREVIEW_PANE_WIDTH_PX,
  type InboxWorkspaceLayoutPrefs,
} from '../types/inbox-models.js';
import { CreateEl, InboxDomListenerBag } from './dom-helpers.js';

const panes = {
  nav: { field: 'NavWidth', min: MIN_INBOX_NAV_WIDTH_PX, max: MAX_INBOX_NAV_WIDTH_PX, initial: DEFAULT_INBOX_NAV_WIDTH_PX, label: 'navigation rail' },
  list: { field: 'ListWidth', min: MIN_INBOX_LIST_WIDTH_PX, max: MAX_INBOX_LIST_WIDTH_PX, initial: DEFAULT_INBOX_LIST_WIDTH_PX, label: 'thread list' },
  inspector: { field: 'InspectorWidth', min: MIN_INBOX_INSPECTOR_WIDTH_PX, max: MAX_INBOX_INSPECTOR_WIDTH_PX, initial: DEFAULT_INBOX_INSPECTOR_WIDTH_PX, label: 'connected records' },
  preview: { field: 'PreviewPaneWidth', min: MIN_INBOX_PREVIEW_PANE_WIDTH_PX, max: MAX_INBOX_PREVIEW_PANE_WIDTH_PX, initial: DEFAULT_INBOX_PREVIEW_PANE_WIDTH_PX, label: 'document preview' },
} as const;

/** Owns transient window listeners and restores document state even when unmounted during a drag. */
export class InboxPaneSplitters {
  private readonly listeners = new InboxDomListenerBag();
  private endDrag?: () => void;

  constructor(
    private readonly read: () => InboxWorkspaceLayoutPrefs,
    private readonly resize: (patch: Partial<InboxWorkspaceLayoutPrefs>) => void,
    private readonly commit: () => void,
  ) {}

  public IsDragging(): boolean {
    return Boolean(this.endDrag);
  }

  public Destroy(): void {
    this.endDrag?.();
    this.listeners.Clear();
  }

  public Create(doc: Document, which: keyof typeof panes): HTMLElement {
    const pane = panes[which];
    const direction = which === 'inspector' || which === 'preview' ? -1 : 1;
    const splitter = CreateEl(doc, 'div', 'mj-inbox-splitter');
    splitter.setAttribute('role', 'separator');
    splitter.setAttribute('aria-orientation', 'vertical');
    splitter.setAttribute('aria-label', 'Resize ' + pane.label);
    splitter.setAttribute('aria-valuemin', String(pane.min));
    splitter.setAttribute('aria-valuemax', String(pane.max));
    splitter.tabIndex = 0;
    splitter.dataset['testid'] = `inbox-splitter-${which}`;
    splitter.title = 'Drag to resize · Double-click to reset width';

    const setWidth = (width: number) => this.resize({ [pane.field]: width });
    this.listeners.Add(splitter, 'dblclick', () => {
      setWidth(pane.initial);
      this.commit();
    });
    this.listeners.Add(splitter, 'keydown', event => {
      const key = (event as KeyboardEvent).key;
      if (key !== 'ArrowLeft' && key !== 'ArrowRight') return;
      event.preventDefault();
      // A single keyboard step is about one character of extra breathing room on either side.
      const currentWidth = this.read()[pane.field] ?? pane.initial;
      setWidth(currentWidth + direction * (key === 'ArrowRight' ? 16 : -16));
      this.commit();
    });
    this.listeners.Add(splitter, 'pointerdown', event => {
      const pointer = event as PointerEvent;
      if (pointer.button !== 0) return;
      pointer.preventDefault();
      const start = this.read()[pane.field] ?? pane.initial;
      this.startDrag(splitter, pointer, delta => setWidth(start + direction * delta));
    });
    return splitter;
  }

  private startDrag(splitter: HTMLElement, pointer: PointerEvent, move: (delta: number) => void): void {
    const doc = splitter.ownerDocument;
    const win = doc.defaultView;
    if (!win) return;
    this.endDrag?.();
    const drag = new InboxDomListenerBag();
    const root = splitter.closest<HTMLElement>('.mj-inbox-root');
    const prevSelect = doc.body.style.userSelect;
    doc.body.style.userSelect = 'none';
    doc.body.dataset['mjInboxResizing'] = 'true';
    if (root) root.dataset['resizing'] = 'true';
    splitter.dataset['dragging'] = 'true';
    if (pointer.isTrusted) splitter.setPointerCapture?.(pointer.pointerId);
    this.endDrag = () => {
      drag.Clear();
      if (splitter.hasPointerCapture?.(pointer.pointerId)) splitter.releasePointerCapture(pointer.pointerId);
      delete splitter.dataset['dragging'];
      if (root) delete root.dataset['resizing'];
      delete doc.body.dataset['mjInboxResizing'];
      doc.body.style.userSelect = prevSelect;
      this.endDrag = undefined;
    };
    const finish = (event: Event) => {
      if ('pointerId' in event && event.pointerId !== pointer.pointerId) return;
      this.endDrag?.();
      this.commit();
    };
    drag.Add(win, 'pointermove', event => {
      const current = event as PointerEvent;
      if (current.pointerId === pointer.pointerId) move(current.clientX - pointer.clientX);
    });
    for (const event of ['pointerup', 'pointercancel', 'blur']) drag.Add(win, event, finish);
    drag.Add(splitter, 'lostpointercapture', finish);
  }
}
