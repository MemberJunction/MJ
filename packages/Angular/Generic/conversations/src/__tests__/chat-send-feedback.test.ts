import '@angular/compiler';
import { describe, expect, it, vi } from 'vitest';
import type { MJConversationDetailEntity } from '@memberjunction/core-entities';
import type { PendingAttachment } from '@memberjunction/ng-composer';
import { ConversationChatAreaComponent } from '../lib/components/conversation/conversation-chat-area.component';
import type { ChatSendProgress } from '../lib/components/message/send-progress';

const file: PendingAttachment = {
  id: 'asset', file: null, dataUrl: '', mimeType: 'text/plain', fileName: 'notes.txt', sizeBytes: 42,
};
const turn: ChatSendProgress = {
  AttemptID: 'attempt-1', ConversationID: 'chat-1', UserID: 'user-1', Text: 'Hello', Attachments: [], Stage: 'sending',
};
const saved = {
  ID: 'row-1', ConversationID: turn.ConversationID, UserID: turn.UserID,
  Role: 'User', Message: turn.Text, Status: 'Complete',
} as MJConversationDetailEntity;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}

function harness() {
  const input = {
    ConversationId: turn.ConversationID, GetSerializedDraft: vi.fn(() => ''),
    SendMessageWithText: vi.fn(), EditFailedSend: vi.fn(() => false),
  };
  const consume = vi.fn();
  const clear = vi.fn();
  const files = vi.fn(async () => undefined);
  const remove = vi.fn();
  const component: ConversationChatAreaComponent = Object.create(ConversationChatAreaComponent.prototype);
  Object.assign(component, {
    _conversationId: turn.ConversationID, CurrentUser: { ID: turn.UserID },
    outgoing: new Map(), messages: [], InProgressMessageIds: [], AttachmentsByDetailId: new Map(),
    PendingMessageConsumed: { emit: consume }, messageInputComponents: [input],
    AgentRunsByDetailId: new Map(), windowStore: { ApplyLocalDetail: vi.fn(), RemoveDetail: remove },
    draftStore: { Flush: vi.fn(), ClearDraft: clear }, initialDraftSnapshots: new Map(),
    cdr: { detectChanges: vi.fn(), markForCheck: vi.fn() },
    followTranscript: vi.fn(), ensureCurrentUserInAvatarMap: vi.fn(), resetComponentState: vi.fn(),
    rebuildHandoffsMap: vi.fn(), loadAttachmentsForMessage: files, nameForkFromFirstSend: vi.fn(),
    dropSettledFromInFlight: vi.fn(),
  });
  return { component, input, consume, clear, files, remove };
}

describe('Chat send feedback', () => {
  it('restores each draft after New conversation unmounts the cached inputs without rewriting a live editor', () => {
    const { component } = harness();
    const drafts = new Map<string | null, string>();
    Object.assign(component, { draftStore: {
      Flush: vi.fn(),
      GetDraft: (id: string | null) => drafts.get(id) ?? null,
      SetDraft: (id: string | null, text: string) => drafts.set(id, text)
    } });
    const id = turn.ConversationID;
    expect(component.GetInitialDraftFor(id)).toBeNull();
    component.OnDraftStateChanged(id, 'Original conversation draft');
    expect(component.GetInitialDraftFor(id)).toBeNull();

    component.ConversationId = null;
    expect(component.GetInitialDraftFor(null)).toBeNull();
    component.OnDraftStateChanged(null, 'Separate new draft');
    component.ConversationId = id;
    expect(component.GetInitialDraftFor(id)).toBe('Original conversation draft');
    component.ConversationId = null;
    expect(component.GetInitialDraftFor(null)).toBe('Separate new draft');
  });

  it('keeps a populated host transcript visible while startup is pending', () => {
    const { component } = harness();
    Object.assign(component, { isInitialized: false, IsLoadingConversation: false });
    expect(component.isLoadingConversation).toBe(true);
    component.messages = [saved];
    expect(component.isLoadingConversation).toBe(false);
    component.IsLoadingConversation = true;
    expect(component.isLoadingConversation).toBe(true);
  });

  it('shows the first send during conversation creation and replaces it on handoff', async () => {
    const { component } = harness();
    component.ConversationId = null;
    const ready = deferred<{ ID: string }>();
    Object.assign(component, {
      engine: { CreateConversation: () => ready.promise }, ConversationCreated: { emit: vi.fn() }
    });
    const result = component.OnEmptyStateMessageSent({ text: turn.Text, attachments: [file] });
    expect(component.SendFeedback).toMatchObject([{ Text: turn.Text, Stage: 'sending', Attachments: [file] }]);
    const submittedAt = component.SendFeedback[0].SubmittedAt;
    expect(submittedAt).toEqual(expect.any(Number));
    ready.resolve({ ID: turn.ConversationID });
    await result;
    component.ConversationId = turn.ConversationID;
    expect(component.SendFeedback).toHaveLength(1);
    const later = vi.spyOn(Date, 'now').mockReturnValue(submittedAt + 60_000); // Cross a minute boundary during setup.
    try {
      component.OnSendProgress(turn);
      expect(component.SendFeedback).toEqual([{ ...turn, SubmittedAt: submittedAt }]);
      component.OnSendProgress({ ...turn, Stage: 'uploading' });
      expect(component.SendFeedback[0].SubmittedAt).toBe(submittedAt);
    } finally {
      later.mockRestore();
    }
    expect(component.messages).toHaveLength(0);
  });

  it('does not leak text or offer retry in a different conversation, fork or user context', () => {
    const { component, input } = harness();
    component.OnSendProgress({ ...turn, Stage: 'failed' });
    const [failure] = component.SendFeedback;
    component.ConversationId = 'chat-2';
    expect(component.SendFeedback).toHaveLength(0);
    component.RetrySend(failure);
    component.ConversationId = 'CHAT-1';
    Object.assign(component, { openView: { Kind: 'Fork', BranchID: 'branch-1' } });
    expect(component.SendFeedback).toHaveLength(0);
    component.RetrySend(failure);
    Object.assign(component, { openView: null, CurrentUser: { ID: 'user-2' } });
    expect(component.SendFeedback).toHaveLength(0);
    component.RetrySend(failure);
    expect(input.SendMessageWithText).not.toHaveBeenCalled();
  });

  it('skips file lookup on confirmation, preserves a newer draft and deduplicates a late echo', async () => {
    const { component, files, input, clear } = harness();
    input.GetSerializedDraft.mockReturnValue('A newer draft');
    component.OnSendProgress(turn);
    component.OnSendProgress({ ...turn, Stage: 'saved', DetailID: saved.ID });
    await component.OnMessageSent(saved);
    await component.OnMessageComplete({ conversationId: turn.ConversationID, conversationDetailId: saved.ID });
    await component.OnMessageSent(saved);
    expect(component.SendFeedback).toHaveLength(0);
    expect(component.messages).toEqual([saved]);
    expect(clear).not.toHaveBeenCalled();
    expect(files).not.toHaveBeenCalled();
  });

  it('keeps completion reads for generated media', async () => {
    const { component, files } = harness();
    Object.assign(component, { rebuildHandoffsMap: vi.fn() });
    await component.OnMessageComplete({ conversationId: turn.ConversationID, conversationDetailId: saved.ID, agentId: 'agent' });
    expect(files).toHaveBeenCalledExactlyOnceWith(saved.ID, turn.ConversationID);
  });

  it('replaces the setup row only when the matching reply arrives', async () => {
    const { component } = harness();
    Object.assign(component, { streamingService: { GetRecentCompletion: vi.fn() } });
    const preparing: ChatSendProgress = { ...turn, Stage: 'preparing', DetailID: saved.ID, ExpectedAgentID: 'agent' };
    component.messages = [saved];
    component.OnSendProgress(preparing);
    expect(component.ShowSendingText(preparing)).toBe(false);
    function reply(id: string, parent: string) {
      return {
        ...saved,
        ID: id, ParentID: parent, Role: 'AI', AgentID: 'agent', Status: 'In-Progress',
      } as MJConversationDetailEntity;
    }
    await component.OnMessageSent(reply('other', 'different-row'));
    expect(component.SendFeedback).toMatchObject([preparing]);
    await component.OnMessageSent(reply('response', saved.ID));
    expect(component.SendFeedback).toEqual([]);
    expect(component.messages.map(row => row.ID)).toEqual([saved.ID, 'other', 'response']);
  });

  it('follows an outgoing row once and leaves later manual scrolling alone', () => {
    const { component } = harness();
    const viewport = { scrollHeight: 900, scrollTop: 0 };
    Object.assign(component, { scrollContainer: { nativeElement: viewport } });
    component.OnSendProgress(turn);
    component.ngAfterViewChecked();
    expect(viewport.scrollTop).toBe(900);
    viewport.scrollTop = 200;
    component.OnSendProgress({ ...turn, Stage: 'uploading', DetailID: saved.ID });
    component.ngAfterViewChecked();
    expect(viewport.scrollTop).toBe(200);
  });

  it('hides a provisional duplicate during upload, then refreshes the newly saved files', async () => {
    const { component, files } = harness();
    const upload: ChatSendProgress = { ...turn, Stage: 'uploading', DetailID: saved.ID, Attachments: [file] };
    component.messages = [saved];
    component.OnSendProgress(upload);
    expect(component.ShowSendingText(upload)).toBe(false);
    component.OnSendProgress({ ...upload, Stage: 'saved' });
    await component.OnMessageSent(saved);
    expect(component.messages).toHaveLength(1);
    expect(files).toHaveBeenCalledExactlyOnceWith(saved.ID, turn.ConversationID);
  });

  it('removes a rolled-back upload and preserves the file through a blocked edit and one retry', () => {
    const { component, input, remove } = harness();
    component.messages = [saved];
    component.OnSendProgress({ ...turn, Stage: 'uploading', DetailID: saved.ID });
    component.OnSendProgress({ ...turn, Stage: 'failed', Attachments: [file] });
    const [failure] = component.SendFeedback;
    expect(failure).toMatchObject({ Stage: 'failed', Attachments: [file] });
    expect(component.messages).toHaveLength(0);
    expect(remove).toHaveBeenCalledWith(saved.ID);
    component.EditSend(failure);
    expect(component.SendFeedback).toEqual([failure]);
    component.RetrySend(failure);
    component.RetrySend(failure);
    expect(input.SendMessageWithText).toHaveBeenCalledExactlyOnceWith(turn.Text, [file], { IsRetry: true, TargetBranchID: undefined });
  });

  it.each(['failed', 'saved'] as const)('consumes an attachment-only first send once on %s', stage => {
    const { component, consume } = harness();
    component.PendingAttachments = [file];
    component.OnInitialMessageAutoSendStarted({ conversationId: turn.ConversationID });
    const first = { ...turn, Text: '', Attachments: [file] };
    component.OnSendProgress(first);
    component.OnSendProgress({ ...first, Stage: stage });
    component.OnSendProgress({ ...first, Stage: 'settled' });
    expect(consume).toHaveBeenCalledTimes(1);
    expect(component.PendingAttachments).toBeNull();
  });

  it('starts conversation configuration without waiting on the optional mention catalog', async () => {
    const { component } = harness();
    const catalog = deferred<void>();
    const config = vi.fn(async () => undefined);
    Object.assign(component, {
      engine: { Config: config }, mentionAutocompleteService: { initialize: () => catalog.promise },
      initializeAttachmentSupport: vi.fn()
    });
    const work = component['prepareChat']();
    expect(config).toHaveBeenCalledOnce();
    catalog.reject(new Error('unavailable'));
    await work;
    expect(component.ChatStartupFailed).toBe(false);
  });
});
