import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MJUserSettingEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { ComposerDraftStore } from '../lib/services/composer-draft-store';

const KEY = ComposerDraftStore.COMPOSER_DRAFTS_SETTING;

/** Uses the real debounce queue of UserInfoEngine. Only the row write and the row read are replaced. */
describe('ComposerDraftStore persistence through the UserInfoEngine debounce queue', () => {
  let saved: Record<string, string>;
  let saveOk: boolean;
  const persisted = (): Record<string, string> => JSON.parse(saved[KEY] ?? '{}') as Record<string, string>;

  beforeEach(() => {
    vi.useFakeTimers();
    saved = {};
    saveOk = true;
    vi.spyOn(UserInfoEngine.Instance, 'SetSetting').mockImplementation(async (key: string, value: string) => {
      if (saveOk) saved[key] = value;
      return saveOk;
    });
    vi.spyOn(UserInfoEngine.Instance, 'UserSettings', 'get').mockImplementation(() =>
      Object.entries(saved).map(([Setting, Value]) => ({ Setting, Value }) as Partial<MJUserSettingEntity> as MJUserSettingEntity));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(async () => {
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('does not bring back a message that was sent before the debounced write ran', async () => {
    const store = new ComposerDraftStore();
    store.GetDraft(null);
    store.SetDraft(null, 'hello');      // last key
    await vi.advanceTimersByTimeAsync(100);
    store.ClearDraft(null);             // OnEmptyStateMessageSent
    store.SetDraft(null, '');           // the editor clears after TextSubmitted
    await vi.advanceTimersByTimeAsync(600); // CreateConversation round trip
    store.Flush();                      // ConversationId setter, then every later blur
    store.Flush();
    await vi.advanceTimersByTimeAsync(600);
    expect(new ComposerDraftStore().GetDraft(null)).toBeNull();
  });

  it('keeps the draft that another open surface saved', async () => {
    const workspace = new ComposerDraftStore();
    const overlay = new ComposerDraftStore();
    workspace.GetDraft('c1');
    overlay.GetDraft('c2');
    overlay.SetDraft('c2', 'overlay draft');
    overlay.Flush();
    await vi.advanceTimersByTimeAsync(600);
    workspace.SetDraft('c1', 'workspace draft');
    workspace.Flush();
    await vi.advanceTimersByTimeAsync(600);
    expect(persisted()).toEqual({ c1: 'workspace draft', c2: 'overlay draft' });
  });

  it('writes again on the next Flush after a failed save', async () => {
    const store = new ComposerDraftStore();
    store.SetDraft('c1', 'text');
    saveOk = false;
    store.Flush();
    await vi.advanceTimersByTimeAsync(600); // the debounced copy fails too
    saveOk = true;
    store.Flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(persisted()).toEqual({ c1: 'text' });
  });

  it('keeps a message cleared in one surface out of a later write of another surface', async () => {
    saved[KEY] = JSON.stringify({ c1: 'sent soon' });
    const workspace = new ComposerDraftStore();
    const overlay = new ComposerDraftStore();
    workspace.GetDraft('c1');
    overlay.GetDraft('c1');
    workspace.ClearDraft('c1');
    overlay.SetDraft('c2', 'overlay draft');
    overlay.Flush();
    await vi.advanceTimersByTimeAsync(600);
    expect(persisted()).toEqual({ c2: 'overlay draft' });
  });
});
