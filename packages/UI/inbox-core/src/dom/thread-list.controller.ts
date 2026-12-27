/**
 * L1 Vanilla DOM Controller #1: `MJInboxThreadListController`.
 * Renders the middle stream pane: header, Unread/Density toggles, active filter bar, and thread rows.
 */

import { CoalesceInboxConnectedRecords, CollectInboxRecordLinks } from '../engines/connected-records.engine.js';
import {
  DecideSurface,
  DEFAULT_BUSY_CHAT_COLLAPSE_THRESHOLD,
  INBOX_VIEW_LABELS,
} from '../engines/stream-state.engine.js';
import {
  AfterThreadSelectEventArgs,
  BeforeThreadSelectEventArgs,
} from '../events/inbox-events.js';
import type {
  InboxDensity,
  InboxThreadModel,
  InboxViewKey,
} from '../types/inbox-models.js';
import {
  AttachLazyAvatarPhoto,
  ClearEl,
  CreateBtn,
  CreateEl,
  CreateVendorChannelIcon,
  ExtractInitials,
  ResolveAvatarToneIndex,
  FormatFriendlyThreadSourceLabel,
  FormatShortTime,
  InboxDomListenerBag,
  InboxIdsEqual,
  ResolveVendorIconKind,
} from './dom-helpers.js';

/** Configuration passed into {@link MJInboxThreadListController}. */
export interface InboxThreadListControllerOptions {
  Threads: InboxThreadModel[];
  TotalCount?: number;
  ActiveView: InboxViewKey;
  SelectedThreadID: string | null;
  UnreadOnly: boolean;
  Density: InboxDensity;
  ActiveChannelLabel?: string | null;
  BusyChatCollapseThreshold?: number;
  OnBeforeThreadSelect?: (args: BeforeThreadSelectEventArgs) => void;
  OnAfterThreadSelect?: (args: AfterThreadSelectEventArgs) => void;
  OnToggleUnreadOnly?: (nextUnreadOnly: boolean) => void;
  OnToggleDensity?: (nextDensity: InboxDensity) => void;
  OnClearChannelFilter?: () => void;
  OnLoadMoreThreads?: () => void;
  OnCollapseList?: () => void;
  OnResolveParticipantAvatar?: (accountID: string, userIdentifier: string) => Promise<string | null>;
}

/** Standalone L1 Vanilla DOM Thread List controller. */
export class MJInboxThreadListController {
  private container: HTMLElement | null = null;
  private options: InboxThreadListControllerOptions;
  private readonly listeners = new InboxDomListenerBag();
  private lastStreamScopeKey: string | null = null;

  constructor(options: InboxThreadListControllerOptions) {
    this.options = { ...options, Threads: [...options.Threads] };
  }

  public Mount(container: HTMLElement): void {
    this.container = container;
    this.Render();
  }

  public Update(next: Partial<InboxThreadListControllerOptions>): void {
    this.options = {
      ...this.options,
      ...next,
      Threads: next.Threads ? [...next.Threads] : this.options.Threads,
    };
    this.Render();
  }

  public Render(): void {
    if (!this.container) return;
    const prevListEl = this.container.querySelector<HTMLElement>('.mj-inbox-stream-list');
    const prevScrollTop = prevListEl ? prevListEl.scrollTop : 0;
    const scopeKey = `${this.options.ActiveView}|${this.options.ActiveChannelLabel ?? ''}`;
    const scopeChanged = this.lastStreamScopeKey !== null && this.lastStreamScopeKey !== scopeKey;
    this.lastStreamScopeKey = scopeKey;

    this.listeners.Clear();
    ClearEl(this.container);

    const doc = this.container.ownerDocument;
    const pane = CreateEl(doc, 'section', 'mj-inbox-stream-pane');
    pane.setAttribute('aria-label', 'Message stream');
    pane.dataset['testid'] = 'inbox-thread-list';

    pane.appendChild(this.buildHeader(doc));
    if (this.options.ActiveChannelLabel) {
      pane.appendChild(this.buildActiveFilterBar(doc, this.options.ActiveChannelLabel));
    }
    const listEl = this.buildList(doc);
    pane.appendChild(listEl);

    this.container.appendChild(pane);
    listEl.scrollTop = scopeChanged ? 0 : prevScrollTop;
  }

  public Destroy(): void {
    this.listeners.Clear();
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
  }

  private buildHeader(doc: Document): HTMLElement {
    const header = CreateEl(doc, 'div', 'mj-inbox-stream-header');

    const titleGroup = CreateEl(doc, 'div', 'mj-inbox-stream-title-group');
    const title = CreateEl(doc, 'h2', 'mj-inbox-stream-title', INBOX_VIEW_LABELS[this.options.ActiveView]);
    const count = CreateEl(doc, 'span', 'mj-inbox-stream-count', String(this.options.Threads.length));
    titleGroup.append(title, count);

    const controls = CreateEl(doc, 'div', 'mj-inbox-stream-controls');

    const unreadBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', 'Unread', 'inbox-unread-toggle');
    unreadBtn.setAttribute('aria-pressed', String(this.options.UnreadOnly));
    this.listeners.Add(unreadBtn, 'click', () => {
      this.options.OnToggleUnreadOnly?.(!this.options.UnreadOnly);
    });

    const isCompact = this.options.Density === 'compact';
    const densityBtn = CreateBtn(
      doc,
      'mj-inbox-btn-subtle',
      isCompact ? 'Cozy' : 'Compact',
      'inbox-density-toggle',
    );
    densityBtn.setAttribute('aria-pressed', String(isCompact));
    densityBtn.title = isCompact ? 'Switch to comfortable density' : 'Switch to compact density';
    this.listeners.Add(densityBtn, 'click', () => {
      this.options.OnToggleDensity?.(isCompact ? 'comfortable' : 'compact');
    });

    controls.append(unreadBtn, densityBtn);
    if (this.options.OnCollapseList) {
      const collapseBtn = CreateBtn(doc, 'mj-inbox-pane-collapse-btn', '', 'inbox-collapse-list-btn');
      collapseBtn.title = 'Collapse thread list';
      collapseBtn.setAttribute('aria-label', 'Collapse thread list');
      const icon = CreateEl(doc, 'i', 'fa-solid fa-angles-left');
      icon.setAttribute('aria-hidden', 'true');
      collapseBtn.appendChild(icon);
      this.listeners.Add(collapseBtn, 'click', () => {
        this.options.OnCollapseList?.();
      });
      controls.appendChild(collapseBtn);
    }
    header.append(titleGroup, controls);
    return header;
  }

  private buildActiveFilterBar(doc: Document, channelLabel: string): HTMLElement {
    const bar = CreateEl(doc, 'div', 'mj-inbox-filter-bar');
    bar.dataset['testid'] = 'inbox-channel-filter-bar';
    const text = CreateEl(doc, 'span', undefined, `Channel: ${channelLabel}`);
    const clearBtn = CreateBtn(doc, 'mj-inbox-link-btn', 'Show all', 'inbox-clear-channel-filter');
    this.listeners.Add(clearBtn, 'click', () => {
      this.options.OnClearChannelFilter?.();
    });
    bar.append(text, clearBtn);
    return bar;
  }

  private buildList(doc: Document): HTMLElement {
    const list = CreateEl(doc, 'div', 'mj-inbox-stream-list');
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Conversations');
    list.dataset['density'] = this.options.Density;

    if (this.options.Threads.length === 0) {
      const empty = CreateEl(doc, 'div', 'mj-inbox-onboarding');
      const title = CreateEl(doc, 'strong', undefined, 'All caught up');
      const sub = CreateEl(doc, 'span', 'mj-inbox-modal-sub', 'No threads match the active view and filters.');
      empty.append(title, sub);
      list.appendChild(empty);
      return list;
    }

    const threshold = this.options.BusyChatCollapseThreshold ?? DEFAULT_BUSY_CHAT_COLLAPSE_THRESHOLD;
    for (const thread of this.options.Threads) {
      list.appendChild(this.buildThreadRow(doc, thread, threshold));
    }
    if (
      typeof this.options.TotalCount === 'number' &&
      this.options.TotalCount > this.options.Threads.length &&
      this.options.OnLoadMoreThreads
    ) {
      const wrap = CreateEl(doc, 'div', 'mj-inbox-load-more-wrap');
      const moreBtn = CreateBtn(
        doc,
        'mj-inbox-btn-subtle',
        `Load more (${this.options.Threads.length} of ${this.options.TotalCount})`,
        'inbox-load-more-threads-btn',
      );
      this.listeners.Add(moreBtn, 'click', () => {
        this.options.OnLoadMoreThreads?.();
      });
      wrap.appendChild(moreBtn);
      list.appendChild(wrap);
    }
    return list;
  }

  private buildThreadRow(doc: Document, thread: InboxThreadModel, threshold: number): HTMLButtonElement {
    const row = doc.createElement('button');
    row.type = 'button';
    row.className = 'mj-inbox-thread-row';
    row.setAttribute('role', 'option');
    const isSelected = InboxIdsEqual(this.options.SelectedThreadID, thread.ID);
    row.setAttribute('aria-selected', String(isSelected));
    row.dataset['unread'] = String(!thread.IsRead);
    row.dataset['threadId'] = thread.ID;
    row.dataset['testid'] = `inbox-thread-row-${thread.ID}`;

    const top = CreateEl(doc, 'div', 'mj-inbox-thread-top');
    const senderWrap = CreateEl(doc, 'span', 'mj-inbox-thread-sender-wrap');
    const avatar = CreateEl(doc, 'span', 'mj-inbox-avatar', ExtractInitials(thread.SenderName));
    avatar.dataset['tone'] = String(ResolveAvatarToneIndex(thread.SenderAddress || thread.SenderName));
    avatar.setAttribute('aria-hidden', 'true');
    const senderLookupId =
      (thread.SenderAddress && thread.SenderAddress.includes('@') ? thread.SenderAddress : null) ??
      thread.Participants.find((pt) => pt.Name === thread.SenderName && (pt.Address || pt.ExternalUserID))?.Address ??
      thread.Participants.find((pt) => pt.Name === thread.SenderName && pt.ExternalUserID)?.ExternalUserID ??
      null;
    AttachLazyAvatarPhoto(avatar, thread.AccountID, senderLookupId, this.options.OnResolveParticipantAvatar, thread.SenderName);
    senderWrap.appendChild(avatar);
    if (!thread.IsRead) {
      senderWrap.appendChild(CreateEl(doc, 'span', 'mj-inbox-unread-dot'));
    }
    senderWrap.appendChild(CreateEl(doc, 'span', 'mj-inbox-thread-sender', thread.SenderName));
    const time = CreateEl(doc, 'span', 'mj-inbox-thread-time', FormatShortTime(thread.LastActivityAt));
    top.append(senderWrap, time);

    const subject = CreateEl(doc, 'div', 'mj-inbox-thread-subject', thread.Subject);
    const snippet = CreateEl(doc, 'div', 'mj-inbox-thread-snippet', thread.Snippet);
    const meta = this.buildThreadMetaChips(doc, thread, threshold);

    row.append(top, subject, snippet, meta);

    this.listeners.Add(row, 'click', () => {
      const before = new BeforeThreadSelectEventArgs(thread.ID, this.options.SelectedThreadID);
      this.options.OnBeforeThreadSelect?.(before);
      if (before.Cancel) {
        return;
      }
      const prev = this.options.SelectedThreadID;
      this.options.SelectedThreadID = thread.ID;
      this.Render();
      this.options.OnAfterThreadSelect?.(new AfterThreadSelectEventArgs(thread.ID, prev));
    });

    return row;
  }

  private buildThreadMetaChips(
    doc: Document,
    thread: InboxThreadModel,
    threshold: number,
  ): HTMLElement {
    const meta = CreateEl(doc, 'div', 'mj-inbox-thread-meta');

    const chChip = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-vendor');
    const sourceLabel = FormatFriendlyThreadSourceLabel(thread);
    const vendorIcon = CreateVendorChannelIcon(doc, ResolveVendorIconKind(thread), 13);
    chChip.append(vendorIcon, doc.createTextNode(sourceLabel));
    meta.appendChild(chChip);

    if (thread.IsExternalAudience) {
      meta.appendChild(CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-ext', 'External'));
    }

    if (thread.TriagePriority === 'Urgent' || thread.TriagePriority === 'High') {
      const prioClass =
        thread.TriagePriority === 'Urgent'
          ? 'mj-inbox-chip mj-inbox-chip-priority-urgent'
          : 'mj-inbox-chip mj-inbox-chip-priority-high';
      meta.appendChild(CreateEl(doc, 'span', prioClass, thread.TriagePriority));
    }

    const activeLinks = CoalesceInboxConnectedRecords(CollectInboxRecordLinks(thread));
    if (activeLinks.length > 0) {
      meta.appendChild(
        CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-link', `${activeLinks.length} linked`),
      );
    }

    const surface = DecideSurface(thread, threshold);
    if (surface.ShouldCollapse) {
      meta.appendChild(
        CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-collapsed', `+${surface.HiddenCount} collapsed`),
      );
    }

    const threadTags = (thread.Tags ?? []).map((t) => t.trim()).filter(Boolean);
    if (threadTags.length > 0) {
      const maxVisibleTags = 2;
      for (const tag of threadTags.slice(0, maxVisibleTags)) {
        const tagChip = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-tag', tag);
        tagChip.dataset['testid'] = 'inbox-list-tag-pill';
        meta.appendChild(tagChip);
      }
      if (threadTags.length > maxVisibleTags) {
        meta.appendChild(
          CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-tag', `+${threadTags.length - maxVisibleTags}`),
        );
      }
    }

    return meta;
  }
}
