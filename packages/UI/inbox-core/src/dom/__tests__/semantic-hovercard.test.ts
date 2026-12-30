// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BuildResolvedInboxRecordPreview } from '../../engines/record-preview-adapter.engine.js';
import type { InboxEntityLinkModel, InboxHovercardModel } from '../../types/inbox-models.js';
import { InboxRecordPreviewHost } from '../record-preview-host.js';

const anchor = { left: 65, right: 105, top: 14, bottom: 26, width: 40, height: 12 };
const file: InboxEntityLinkModel = {
  ID: 'occurrence', ThreadID: 'thread', EntityID: 'files', EntityName: 'MJ: Files', RecordID: 'file',
  DisplayName: 'Review.pdf', MatchedText: 'cold-chain review', Confidence: 0.94, State: 'Active',
  SourceOrigin: 'SemanticSpan', TargetKind: 'ExternalStorageFile', VisualCategory: 'DocumentOrPolicy',
  IsAIMatched: true, TargetTypeLabel: 'Dropbox File', Rationale: 'Identifies the review.',
};
const response: InboxHovercardModel = {
  Allowed: true, EntityID: file.EntityID, EntityName: file.EntityName, RecordID: file.RecordID,
  DisplayName: file.DisplayName, Fields: { Mention: 'never render', Type: 'PDF' }, LinkID: file.ID,
  StoragePath: '/Exports/2026', Rationale: 'Server rationale',
};

describe('semantic hovercard', () => {
  const parent = document.createElement('div');
  const openPane = vi.fn(() => true);
  const openRecord = vi.fn();
  const restoreFocus = vi.fn();
  const submit = vi.fn(async () => ({ Cancelled: false, Success: true }));
  let host: InboxRecordPreviewHost;
  let link: InboxEntityLinkModel;
  let live: InboxHovercardModel;
  const footer = () => Array.from(parent.querySelectorAll('.mj-record-preview-footer button'), button => button.textContent);
  const action = (id: string) => parent.querySelector<HTMLButtonElement>(`[data-testid="inbox-hc-${id}"]`)!;

  beforeEach(() => {
    vi.clearAllMocks();
    document.body.appendChild(parent);
    link = { ...file };
    live = { ...response };
    host = new InboxRecordPreviewHost({
      GetActiveThreadID: () => link.ThreadID,
      GetActiveLinks: () => [link],
      GetHoverDelayMs: () => 0,
      GetCloseDelayMs: () => 0,
      GetSavePreview: () => async () => ({ Success: true }),
      ResolvePreview: async () => live,
      SubmitLinkFeedback: submit,
      OnOpenSemanticDocumentPreview: openPane,
      OnRecordOpenRequested: openRecord,
    });
    host.Mount(parent);
  });

  afterEach(() => {
    host.Destroy();
    parent.remove();
  });

  async function show(activate = false) {
    host.OpenVirtualAnchor(link, anchor, true, restoreFocus, activate);
    await Promise.resolve();
  }

  it('prefers the verified storage provider over the generic thread label for the same occurrence', () => {
    link.TargetTypeLabel = 'External document';
    live.TargetTypeLabel = 'Dropbox';
    live.Fields = { Size: '1024' };
    const { Summary } = BuildResolvedInboxRecordPreview(link, live);
    expect(Summary.BadgeLabel).toBe('Dropbox');
    expect(Summary.EntityIcon).toBe('fa-brands fa-dropbox');
    expect(Summary.Fields[0]).toMatchObject({ Label: 'Size (bytes)', Value: '1024' });
    live.LinkID = 'another-link';
    expect(BuildResolvedInboxRecordPreview(link, live).Summary.BadgeLabel).toBe('External document');
  });

  it('uses only the hovered occurrence relation, strips Mention and prefers the pane over navigation', async () => {
    await show();
    expect(parent.textContent).toContain('Identifies the review.');
    expect(parent.textContent).toContain('AI Matched · 94%');
    expect(parent.textContent).toContain('/Exports/2026');
    expect(parent.textContent).not.toContain('never render');
    expect(footer()).toEqual(['Confirm', 'Open', 'Dismiss']);
    expect(parent.querySelector('.mj-record-preview-btn--primary')).toBe(action('confirm'));
    action('open').click();
    await Promise.resolve();
    expect(openPane).toHaveBeenCalledWith(link, live);
    expect(openRecord).not.toHaveBeenCalled();
    expect(host.GetActiveLinkID()).toBeNull();
  });

  it('falls back only when the pane declines and sends feedback with the hovered link ID', async () => {
    live.LinkID = 'different-occurrence';
    openPane.mockReturnValueOnce(false);
    await show();
    expect(parent.textContent).not.toContain('/Exports/2026');
    action('open').click();
    await Promise.resolve();
    expect(openRecord).toHaveBeenCalledOnce();
    await show();
    action('confirm').click();
    expect(submit).toHaveBeenCalledWith(link.ID, 'Confirm');
  });

  it('honors State, prevents editing a document and restores frame focus on Escape', async () => {
    link.State = 'Confirmed';
    live.Preview = { ...BuildResolvedInboxRecordPreview(link, live).Summary, CanEditRecord: true };
    await show(true);
    expect(footer()).toEqual(['Open', 'Dismiss']);
    expect(parent.textContent).toContain('Confirmed');
    expect(document.activeElement).toBe(action('open'));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(restoreFocus).toHaveBeenCalledOnce();
    expect(host.GetActiveLinkID()).toBeNull();
  });

  it('places editable verified entity actions after Open', async () => {
    link = {
      ...link, EntityName: 'Contacts', SourceOrigin: 'DeterministicT0', VisualCategory: 'EntityRecord',
      TargetKind: 'EntityRecord', IsAIMatched: false, TargetTypeLabel: 'Contact',
    };
    live.EntityName = link.EntityName;
    live.Preview = { ...BuildResolvedInboxRecordPreview(link, live).Summary, CanEditRecord: true };
    await show();
    expect(footer()).toEqual(['Open', 'Quick Edit', 'Dismiss']);
    expect(parent.querySelector('.mj-record-preview-btn--primary')).toBe(action('open'));
    action('quick-edit').click();
    expect(parent.querySelector('.mj-record-preview-popover--editing')).not.toBeNull();
  });

  it('does not expose rationale, path or actions when preview access is denied', async () => {
    live.Allowed = false;
    await show();
    expect(footer()).toEqual([]);
    expect(parent.textContent).not.toContain('/Exports/2026');
    expect(parent.textContent).not.toContain('Identifies the review.');
    parent.querySelector<HTMLButtonElement>('.mj-record-preview-title-link')!.click();
    expect(openPane).not.toHaveBeenCalled();
    expect(openRecord).not.toHaveBeenCalled();
  });
});
