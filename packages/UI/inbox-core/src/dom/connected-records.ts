import type { RecordPreviewData } from '@memberjunction/record-preview-core';
import { NormalizeInboxRecordKey } from '../engines/inbox-ids.js';
import { InboxRecordKey } from '../engines/connected-records.engine.js';
import { RecordOpenRequestedEventArgs } from '../events/inbox-events.js';
import type { InboxEntityLinkModel } from '../types/inbox-models.js';
import { CreateBtn, CreateEl, FormatFriendlyEntityName, type InboxDomListenerBag } from './dom-helpers.js';
import type { InboxRecordPreviewHost } from './record-preview-host.js';

interface RecordCard {
  Title: HTMLButtonElement;
  Status: HTMLElement;
  Fields: HTMLElement;
  CanOpen: boolean;
  Open: HTMLButtonElement;
  Copy: HTMLButtonElement;
}

/** Uses the detail's single preview host, so a hover, click and Quick Edit share the same access checks. */
export class InboxConnectedRecords {
  private readonly cards = new Map<string, RecordCard>();
  private readonly feedbackTimers = new Map<HTMLButtonElement, ReturnType<typeof setTimeout>>();

  public Clear(): void {
    this.cards.clear();
    for (const timer of this.feedbackTimers.values()) clearTimeout(timer);
    this.feedbackTimers.clear();
  }

  public BuildCard(
    doc: Document, link: InboxEntityLinkModel, host: InboxRecordPreviewHost,
    listeners: InboxDomListenerBag, navigate?: (event: RecordOpenRequestedEventArgs) => void,
  ): HTMLElement {
    const card = CreateEl(doc, 'article', 'mj-inbox-record');
    card.dataset['testid'] = `inbox-record-${link.ID}`;
    const head = CreateEl(doc, 'header', 'mj-inbox-record-type');
    const entity = FormatFriendlyEntityName(link.EntityName);
    const status = CreateEl(doc, 'span', 'mj-inbox-record-status', link.State);
    head.append(CreateEl(doc, 'i', 'fa-solid fa-layer-group'), CreateEl(doc, 'span', undefined, entity), status);

    const title = CreateBtn(doc, 'mj-inbox-record-name', link.DisplayName.trim() || entity, `inbox-entity-pill-${link.ID}`);
    const fields = CreateEl(doc, 'dl', 'mj-inbox-record-fields');
    if (link.MatchedText && link.MatchedText !== link.DisplayName) {
      fields.append(CreateEl(doc, 'dt', undefined, 'Mention'), CreateEl(doc, 'dd', undefined, link.MatchedText));
    }
    const actions = CreateEl(doc, 'footer', 'mj-inbox-record-actions');
    const open = CreateBtn(doc, 'mj-inbox-link-btn', 'Open', `inbox-record-open-${link.ID}`);
    open.disabled = !navigate;
    listeners.Add(open, 'click', () => navigate?.(new RecordOpenRequestedEventArgs(link.EntityName, link.RecordID, link.EntityID)));
    const copy = CreateBtn(doc, 'mj-inbox-link-btn', 'Copy ID', `inbox-record-copy-${link.ID}`);
    copy.setAttribute('aria-live', 'polite');
    listeners.Add(copy, 'click', () => void this.copyId(copy, link.RecordID));
    const preview = CreateBtn(doc, 'mj-inbox-link-btn', 'Preview', `inbox-record-preview-${link.ID}`);
    host.BindTrigger(title, link, 'pill', listeners);
    host.BindTrigger(preview, link, 'preview', listeners, card);
    actions.append(open, copy, preview);
    card.append(head, title, fields, actions);
    this.cards.set(InboxRecordKey(link), { Title: title, Status: status, Fields: fields, CanOpen: Boolean(navigate), Open: open, Copy: copy });
    if (link.Preview && link.EntityName === link.Preview.EntityName &&
        NormalizeInboxRecordKey(link.RecordID) === NormalizeInboxRecordKey(link.Preview.RecordID)) {
      this.ShowSummary(link, link.Preview, true);
    }
    return card;
  }

  /** Only project fields returned by the verified preview. Avoid an eager remote request per anchor. */
  public ShowSummary(link: InboxEntityLinkModel, summary: RecordPreviewData, allowed: boolean): void {
    const card = this.cards.get(InboxRecordKey(link));
    if (!card) return;
    const doc = card.Fields.ownerDocument;
    card.Status.textContent = summary.StatusValue || link.State;
    card.Title.textContent = summary.Title;
    card.Fields.replaceChildren();
    card.Open.disabled = !allowed || !card.CanOpen;
    card.Copy.disabled = !allowed;
    if (!allowed) return;
    // Two rows keep cards scannable. Preview exposes the complete field set.
    for (const field of summary.Fields.filter(item => !item.IsStatusField && item.Value).slice(0, 2)) {
      card.Fields.append(CreateEl(doc, 'dt', undefined, field.Label), CreateEl(doc, 'dd', undefined, field.Value));
    }
  }

  private async copyId(button: HTMLButtonElement, recordId: string): Promise<void> {
    try {
      const clipboard = button.ownerDocument.defaultView?.navigator.clipboard;
      if (!clipboard) throw new Error('Clipboard unavailable');
      await clipboard.writeText(recordId);
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Copy failed';
    }
    if (![...this.cards.values()].some(card => card.Copy === button)) return;
    clearTimeout(this.feedbackTimers.get(button));
    this.feedbackTimers.set(button, setTimeout(() => {
      button.textContent = 'Copy ID';
      this.feedbackTimers.delete(button);
    }, 1800));
  }
}
