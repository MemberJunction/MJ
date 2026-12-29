// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApplyInboxMentionFeedback, ComputeInboxThreadDetailFingerprint, CreateFailClosedGovernancePolicy,
  type InboxEntityLinkModel, type InboxThreadModel, type InboxWorkspaceData,
} from '../../index.js';
import { OverlayInlineEntityLinksOnDom } from '../chat-entity-overlay.js';
import { InboxRelatedContextBridge } from '../inbox-related-context.bridge.js';
import { MJInboxThreadDetailController } from '../thread-detail.controller.js';
import { MJInboxWorkspaceController } from '../workspace.controller.js';

const body = 'Ann reads policy after outage';
function mention(text: string, overrides: Partial<InboxEntityLinkModel>): InboxEntityLinkModel {
  return {
    ID: text, ThreadID: 'thread', MessageID: 'msg', EntityID: 'contacts', EntityName: 'Contacts',
    DisplayName: text, RecordID: text, MatchedText: text, State: 'Active', SourceOrigin: 'SemanticSpan',
    StartOffset: body.indexOf(text), EndOffset: body.indexOf(text) + text.length, ...overrides,
  };
}
const links = [
  mention('Ann', { SourceOrigin: 'DeterministicT0' }),
  mention('policy', { TargetKind: 'CanonConcept', IsAIMatched: true, VisualCategory: 'DocumentOrPolicy',
    EntityName: 'MJ: Graph Concepts', EntityID: 'concepts', RelationType: 'GoverningPolicy', Rationale: 'Applies here.' }),
  mention('outage', { RelationType: 'SimilarIssue', IsAIMatched: true }),
];

function data(): InboxWorkspaceData {
  const thread: InboxThreadModel = {
    ID: 'thread', AccountID: 'acct', ChannelTypeID: 'mail', ChannelDisplayName: 'Mail', ChannelDriverClass: 'OutlookGraph',
    ChannelCategory: 'FirstParty', ChannelShape: 'Mail', Subject: 'Report', Snippet: body, SenderName: 'Ann',
    SenderAddress: 'ann@example.org', Participants: [], LastActivityAt: '2026-01-01T10:00:00Z', Status: 'Open',
    IsRead: true, IsStarred: false, NeedsReply: false, IsExternalAudience: false, HasSentMessage: false,
    MessageCount: 1, MessagesPerHour: 1, MentionsCurrentUser: false, Tags: [], PromotionState: 'None',
    EntityLinks: links, Messages: [{
      ID: 'msg', ThreadID: 'thread', Direction: 'Inbound', MessageKind: 'Original', Subject: 'Report',
      SenderName: 'Ann', SenderAddress: 'ann@example.org', Recipients: [], BodyPlainText: body,
      SentOrReceivedAt: '2026-01-01T10:00:00Z', IsExternalAudience: false,
    }],
  };
  return {
    Threads: [thread], InitialThreadID: thread.ID, Rules: [], PromotionSinks: [], PromotionTargets: [],
    RecipientCandidates: [], TriagePromptOptions: [], DraftPromptOptions: [], SlotContributions: [],
    Governance: { EffectivePolicy: CreateFailClosedGovernancePolicy(), LockedByTier: {}, AppliedPolicyIDs: [] },
    Accounts: [{ ID: 'acct', ChannelTypeID: 'mail', ChannelTypeName: 'Mail', DriverClass: 'OutlookGraph',
      Category: 'FirstParty', DisplayLabel: 'Mail', AddressOrHandle: 'me@example.org', AccountScope: 'Personal',
      HealthStatus: 'Healthy', IsActive: true }],
    ChannelTypes: [{ ID: 'mail', Name: 'Mail', DisplayName: 'Mail', DriverClass: 'OutlookGraph', Category: 'FirstParty',
      Icon: 'fa-solid fa-envelope', IsActive: true, Capabilities: { Shape: 'Mail', SupportsRichHtml: true,
        SupportsThreads: true, SupportsAttachments: true, ReadStateMode: 'Bidirectional', CachePolicy: 'EncryptedBodyCache',
        ExternalAudienceAware: true } }],
  };
}

function mount() {
  return document.body.appendChild(document.createElement('div'));
}
function trigger(root: HTMLElement, id: string) {
  return root.querySelector<HTMLButtonElement>(`[data-testid="inbox-inline-link-${id}"]`);
}
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

describe('semantic mention surfaces', () => {
  it('shares all three categories with chat and preserves split formatting and restricted ancestors', () => {
    const root = mount();
    root.innerHTML = 'Ann reads <strong>pol</strong>icy after outage <a>Bob</a> <pre>Bob</pre> <code>Bob</code> <button>Bob</button> <span class="mj-inbox-chat-mention">Bob</span>';
    const bind = vi.fn();
    OverlayInlineEntityLinksOnDom(document, root, [...links, mention('Bob', { SourceOrigin: 'DeterministicT0' })], bind);
    expect(bind).toHaveBeenCalledTimes(3);
    expect(trigger(root, 'policy')?.textContent).toBe('policy');
    expect(trigger(root, 'policy')?.querySelector('.fa-book-bookmark')).toBeTruthy();
    expect(trigger(root, 'Ann')?.dataset.category).toBe('EntityRecord');
    expect(trigger(root, 'outage')?.dataset.category).toBe('SimilarOrCommitment');
    expect(trigger(root, 'Bob')).toBeNull();
  });

  it('maps multiline chat by canonical position and rejects a changed quote prefix', () => {
    const root = mount();
    const policy = mention('policy', { StartOffset: 7, EndOffset: 13 });
    root.innerHTML = '<p>policy<br><em>policy</em></p>';
    OverlayInlineEntityLinksOnDom(document, root, [policy], vi.fn(), 'policy\r\npolicy');
    expect(root.querySelector('em button')?.textContent).toBe('policy');
    root.innerHTML = '<p>policy<br><em>policy</em></p>';
    OverlayInlineEntityLinksOnDom(document, root, [policy], vi.fn(), 'sender\npolicy');
    expect(trigger(root, 'policy')).toBeNull();
  });

  it('patches plain text immediately, rolls back failures, and preserves identity on host acknowledgement', async () => {
    const root = mount();
    const thread = data().Threads[0]!;
    let complete!: (ok: boolean) => void;
    const save = vi.fn(() => new Promise<boolean>(resolve => { complete = resolve; }));
    const ctrl = new MJInboxThreadDetailController({ Thread: thread, OnSubmitLinkFeedback: save });
    ctrl.Mount(root);
    const button = trigger(root, 'policy')!;
    expect(button.dataset.verification).toBe('suggested');
    expect(button.dataset.category).toBe('DocumentOrPolicy');
    expect(trigger(root, 'Ann')?.dataset.verification).toBe('verified');
    expect(trigger(root, 'outage')?.querySelector('.fa-triangle-exclamation')).toBeTruthy();
    const first = ctrl.SubmitLinkFeedback('policy', 'Confirm');
    expect(button.dataset.verification).toBe('verified');
    expect(await ctrl.SubmitLinkFeedback('policy', 'Dismiss')).toBe(false);
    complete(false);
    expect(await first).toBe(false);
    expect(button.dataset.verification).toBe('suggested');
    const confirm = ctrl.SubmitLinkFeedback('policy', 'Confirm');
    complete(true);
    await confirm;
    ctrl.Update({ Thread: ApplyInboxMentionFeedback(thread, 'policy', 'Confirm') });
    expect(trigger(root, 'policy')).toBe(button);
    const dismiss = ctrl.SubmitLinkFeedback('policy', 'Dismiss');
    expect(trigger(root, 'policy')).toBeNull();
    expect(root.textContent).toContain(body);
    complete(false);
    await dismiss;
    expect(trigger(root, 'policy')).toBe(button);
    expect(button.dataset.verification).toBe('verified');
    ctrl.Destroy();
  });

  it('reconciles a dismissal after an intervening render', async () => {
    const root = mount();
    const thread = data().Threads[0]!;
    let finish!: (ok: boolean) => void;
    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      OnSubmitLinkFeedback: () => new Promise<boolean>(resolve => { finish = resolve; }),
    });
    ctrl.Mount(root);
    try {
      const pending = ctrl.SubmitLinkFeedback('policy', 'Dismiss');
      ctrl.Update({ Thread: { ...thread, Subject: 'Updated' } });
      expect(trigger(root, 'policy')).toBeNull();
      finish(true);
      expect(await pending).toBe(true);
      expect(trigger(root, 'policy')).toBeNull();
      ctrl.Update({ Thread: { ...thread, Subject: 'Updated again' } });
      expect(trigger(root, 'policy')).toBeNull();
    } finally { ctrl.Destroy(); }
  });

  it('confirms and dismisses all sibling mentions, preserving a T0 occurrence of the same target', async () => {
    const root = mount();
    const thread = data().Threads[0]!;
    const target = { EntityID: 'concepts', RecordID: 'policy', EntityName: 'MJ: Graph Concepts' };
    thread.EntityLinks = [{ ...links[0]!, ...target }, links[1]!];
    thread.Messages[0]!.EntityLinks = [{ ...links[2]!, ...target }];
    const ctrl = new MJInboxThreadDetailController({ Thread: thread, OnSubmitLinkFeedback: () => true });
    ctrl.Mount(root);
    try {
      expect(await ctrl.SubmitLinkFeedback('policy', 'Confirm')).toBe(true);
      expect(trigger(root, 'outage')?.dataset.verification).toBe('verified');
      expect(await ctrl.SubmitLinkFeedback('outage', 'Dismiss')).toBe(true);
      expect(trigger(root, 'outage')).toBeNull();
      expect(trigger(root, 'policy')).toBeNull();
      expect(trigger(root, 'Ann')).toBeTruthy();
    } finally { ctrl.Destroy(); }
  });

  it('keeps chat siblings in sync and restores a failed dismissal on a replaced render', async () => {
    const root = mount();
    const thread = data().Threads[0]!;
    thread.ChannelShape = 'Conversation';
    thread.EntityLinks = [links[1]!, { ...links[2]!, EntityID: 'concepts', RecordID: 'policy' }];
    let finish!: (ok: boolean) => void;
    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      OnSubmitLinkFeedback: () => new Promise<boolean>(resolve => { finish = resolve; }),
    });
    ctrl.Mount(root);
    try {
      expect(trigger(root, 'outage')).toBeTruthy();
      const pending = ctrl.SubmitLinkFeedback('policy', 'Dismiss');
      expect(trigger(root, 'outage')).toBeNull();
      ctrl.Update({ Thread: { ...thread, Subject: 'Updated chat' } });
      finish(false);
      expect(await pending).toBe(false);
      expect(trigger(root, 'policy')?.dataset.verification).toBe('suggested');
      expect(trigger(root, 'outage')?.dataset.verification).toBe('suggested');
    } finally { ctrl.Destroy(); }
  });

  it('sends feedback to both opaque email markers without replacing the frame', async () => {
    const root = mount();
    const thread = data().Threads[0]!;
    thread.Messages[0]!.BodyHTML = '<p>' + body + '</p>';
    thread.EntityLinks = [links[1]!, { ...links[2]!, EntityID: 'concepts', RecordID: 'policy' }];
    const ctrl = new MJInboxThreadDetailController({ Thread: thread, OnSubmitLinkFeedback: () => true });
    ctrl.Mount(root);
    try {
      const frame = root.querySelector('iframe')!;
      const frameDoc = new DOMParser().parseFromString(frame.srcdoc, 'text/html');
      const Capability = frameDoc.querySelector('script')!.dataset['capability'];
      window.dispatchEvent(new MessageEvent('message', {
        source: frame.contentWindow, origin: 'null', data: { Version: 1, Capability, Type: 'Ready' },
      }));
      const post = vi.spyOn(frame.contentWindow!, 'postMessage');
      expect(await ctrl.SubmitLinkFeedback('policy', 'Confirm')).toBe(true);
      expect(await ctrl.SubmitLinkFeedback('outage', 'Dismiss')).toBe(true);
      for (const Type of ['Confirm', 'Dismiss']) {
        for (const MentionID of ['m0', 'm1']) {
          expect(post).toHaveBeenCalledWith(expect.objectContaining({ MentionID, Type }), '*');
        }
      }
      expect(root.querySelector('iframe')).toBe(frame);
    } finally { ctrl.Destroy(); }
  });

  it('reprojects a cached AI match as a confirmed expandable docked card', async () => {
    const root = mount();
    const thread = data().Threads[0]!;
    thread.EntityLinks = [{ ...links[1]!, Confidence: 0.94 }];
    const resolve = vi.fn(async (link: InboxEntityLinkModel) => ({ ...link, Allowed: true, Fields: {} }));
    const ctrl = new MJInboxThreadDetailController({
      Thread: thread, OnSubmitLinkFeedback: () => true, OnResolveHovercard: resolve,
    });
    ctrl.Mount(root);
    try {
      expect(root.querySelector('[data-testid="inbox-record-policy"]')).toBeNull();
      trigger(root, 'policy')!.click();
      await vi.waitFor(() => expect(root.querySelector('[data-testid="inbox-hc-confirm"]')).toBeTruthy());
      expect(root.textContent).toContain('AI Matched · 94%');
      root.querySelector<HTMLButtonElement>('[data-testid="inbox-hc-confirm"]')!.click();
      await vi.waitFor(() => expect(root.querySelector('[data-testid="inbox-record-policy"]')).toBeTruthy());
      const card = root.querySelector<HTMLDetailsElement>('[data-testid="inbox-record-policy"]')!;
      expect(card.open).toBe(false);
      card.querySelector('summary')!.click();
      expect(card.open).toBe(true);
      expect(card.textContent).toContain('Confirmed ✓');
      expect(card.textContent).not.toContain('AI Matched');
      expect(card.querySelector('[data-testid="inbox-record-confirm-policy"]')).toBeNull();
      expect(resolve).toHaveBeenCalledOnce();
    } finally { ctrl.Destroy(); }
  });

  it('keeps the locked email’s four connected records and five suggestions in separate sections', () => {
    const root = mount();
    const thread = data().Threads[0]!;
    const confirmed = ['Henri Dubois', 'Alpine Affineurs Guild', 'ORD-2026-4412', 'INV-2026-8819'];
    const suggested = ['Alpine Export Cold-Chain Addendum v3.pdf', 'EU Raw-Milk Aging & Transit Standard (Canon §4.2)',
      'Geneva Cheese Expo 2026 Logistics Brief', "last quarter's Lyon refrigeration hold",
      'deliver the revised customs certificate by Friday 16:00 CET'];
    thread.EntityLinks = [
      ...confirmed.map(text => mention(text, { SourceOrigin: 'DeterministicT0' })),
      ...suggested.map(text => mention(text, { SourceOrigin: 'SemanticSpan' })),
    ];
    const ctrl = new MJInboxThreadDetailController({ Thread: thread });
    ctrl.Mount(root);
    try {
      const titles = (selector: string) =>
        Array.from(root.querySelectorAll(selector + ' .mj-inbox-rail-row strong'), row => row.textContent);
      expect(titles('.mj-inbox-records')).toEqual(confirmed);
      expect(titles('.mj-inbox-related-mentions')).toEqual(suggested);
    } finally { ctrl.Destroy(); }
  });

  it('deduplicates storage aliases and submits rail feedback through the occurrence', async () => {
    const root = mount();
    const source = data();
    const storage = { StorageAccountID: 'account', StorageObjectID: 'object', TargetKind: 'ExternalStorageFile' as const };
    source.Threads[0]!.EntityLinks = [links[0]!, { ...links[1]!, ...storage, StorageObjectID: null, StoragePath: 'object' }, links[2]!];
    const submit = vi.fn(() => true);
    const graph = vi.fn(async () => ({ Success: true }));
    const load = vi.fn(async () => ({ Success: true, Items: [{
      ...storage, Key: 'storage|account|object', EntityName: 'MJ: File Storage Accounts',
      RecordID: 'object', Title: 'Duplicate', Snippet: '', RelationType: 'ReferencedDocument' as const,
      Section: 'RelatedDocsAndStorage' as const, EpistemicTier: 'SharedRecord' as const, Confidence: .94,
      Rationale: '', IsConfirmed: false, IsPrivate: false, SourceLanes: [],
    }] }));
    const ctrl = new MJInboxWorkspaceController({ Data: source, Callbacks: {
      OnSubmitLinkFeedback: submit, OnConfirmRelatedContext: graph, OnDismissRelatedContext: graph,
      OnLoadRelatedContext: load, OnResolveHovercard: async link => ({ ...link, Allowed: true, Fields: {} }),
    } });
    ctrl.Mount(root);
    try {
      await vi.waitFor(() => expect(load).toHaveBeenCalled());
      expect(root.querySelectorAll('.mj-inbox-record-card-slot')).toHaveLength(1);
      expect(root.querySelectorAll('.mj-inbox-related-mentions button')).toHaveLength(2);
      expect(root.textContent).not.toContain('Duplicate');
      for (const [id, action] of [['policy', 'Confirm'], ['outage', 'Dismiss']] as const) {
        root.querySelector<HTMLButtonElement>(`[data-testid="inbox-related-mention-${id}"]`)!.click();
        const selector = `[data-testid="inbox-hc-${action.toLowerCase()}"]`;
        await vi.waitFor(() => expect(root.querySelector(selector)).toBeTruthy());
        root.querySelector<HTMLButtonElement>(selector)!.click();
        await vi.waitFor(() => expect(root.querySelector(`[data-testid="inbox-related-mention-${id}"]`)).toBeNull());
        expect(submit).toHaveBeenCalledWith(id, action);
      }
      expect(graph).not.toHaveBeenCalled();
      expect(root.querySelectorAll('.mj-inbox-record-card-slot')).toHaveLength(2);
      expect(trigger(root, 'policy')?.dataset.verification).toBe('verified');
      expect(trigger(root, 'outage')).toBeNull();
    } finally { ctrl.Destroy(); }
  });

  it('leaves unsupported documents to Explorer', () => {
    const ctrl = new MJInboxWorkspaceController({ Data: data() });
    ctrl.Mount(mount());
    try {
      expect(ctrl.OpenDocumentInPreviewPane({
        FileName: 'deck.pptx', ContentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        SizeBytes: 4, ContentBase64: btoa('deck'),
      })).toBe(false);
    } finally { ctrl.Destroy(); }
  });

  it('invalidates related context, opens the pane and clears it on revocation', async () => {
    const root = mount();
    const invalidate = vi.spyOn(InboxRelatedContextBridge.prototype, 'Invalidate');
    const open = vi.fn((): boolean => ctrl.OpenDocumentInPreviewPane({
      FileName: 'policy.txt', ContentType: 'text/plain', SizeBytes: 4, ContentBase64: btoa('Rule'),
    }));
    const ctrl: MJInboxWorkspaceController = new MJInboxWorkspaceController({
      Data: data(), Callbacks: {
        OnOpenSemanticDocumentPreview: open, OnSubmitLinkFeedback: () => true,
        OnResolveHovercard: async link => ({ ...link, Allowed: true, Fields: {} }),
      },
    });
    ctrl.Mount(root);
    const button = trigger(root, 'policy')!;
    button.click();
    await vi.waitFor(() => expect(root.querySelector('[data-testid="inbox-hc-confirm"]')).toBeTruthy());
    root.querySelector<HTMLButtonElement>('[data-testid="inbox-hc-confirm"]')!.click();
    await vi.waitFor(() => expect(invalidate).toHaveBeenCalled());
    expect(trigger(root, 'policy')).toBe(button);
    button.click();
    await vi.waitFor(() => expect(root.querySelector('[data-testid="inbox-hc-open"]')).toBeTruthy());
    root.querySelector<HTMLButtonElement>('[data-testid="inbox-hc-open"]')!.click();
    expect(open).toHaveBeenCalledOnce();
    const pane = root.querySelector<HTMLElement>('[data-testid="inbox-attachment-preview-pane"]')!;
    expect(pane.dataset.open).toBe('true');
    ctrl.InvalidatePreviewCache();
    expect(pane.dataset.open).toBe('false');
    ctrl.Destroy();
  });

  it('fingerprints presentation changes, ignoring object identity', () => {
    const thread = data().Threads[0]!;
    const fingerprint = ComputeInboxThreadDetailFingerprint(thread);
    expect(ComputeInboxThreadDetailFingerprint(data().Threads[0]!)).toBe(fingerprint);
    for (const patch of [{ Rationale: 'Changed' }, { VisualCategory: 'EntityRecord' as const }, { IsConfirmed: true }]) {
      expect(ComputeInboxThreadDetailFingerprint({ ...thread, EntityLinks: links.map(link => ({ ...link, ...patch })) })).not.toBe(fingerprint);
    }
  });
});
