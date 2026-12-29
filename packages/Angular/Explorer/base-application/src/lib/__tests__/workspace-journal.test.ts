/**
 * A refresh within a few seconds of a workspace change used to come back one step behind: the
 * change was only in memory until the 500ms debounce fired AND the async entity save landed.
 * These tests pin the fix — a synchronous browser journal, a flush on page hide, and the
 * PrepareConfiguration hook the shell uses to make a deep link win over the saved workspace.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { WorkspaceConfiguration } from '../interfaces/workspace-configuration.interface';
import {
  BrowserSessionWorkspaceJournalStorage,
  ShouldUseWorkspaceJournal,
  WorkspaceJournal,
  WorkspaceJournalEntry,
  WorkspaceJournalStorage
} from '../workspace-journal';

vi.mock('@angular/core', () => ({
  Injectable: () => (target: Function) => target,
}));

vi.mock('@memberjunction/core', () => ({
  Metadata: class {},
  EntitySaveOptions: class { SkipOldValuesCheck = false; },
  LogError: vi.fn(),
  LogStatus: vi.fn(),
  IsSharedAnonymousUserID: (id: string | null | undefined) => (id ?? '').toLowerCase() === '273910df-28f1-45c1-a8f8-6e9ad8e5f008',
}));

/** A minimal stand-in for MJWorkspaceEntity: Save() stamps a new server __mj_UpdatedAt. */
class FakeWorkspace {
  ID = 'WS-1';
  UserID = 'user-1';
  Configuration = '';
  __mj_UpdatedAt: Date = new Date('2026-10-01T10:00:00.000Z');
  saves: string[] = [];
  Save = vi.fn(async (_options?: { SkipOldValuesCheck?: boolean }) => {
    this.saves.push(this.Configuration);
    this.__mj_UpdatedAt = new Date(this.__mj_UpdatedAt.getTime() + 60_000);
    return true;
  });
}

const engineState: { workspaces: FakeWorkspace[]; constrained: boolean } = { workspaces: [], constrained: false };

vi.mock('@memberjunction/core-entities', () => ({
  UserInfoEngine: {
    get Instance() {
      return {
        get IsPermissionConstrained() { return engineState.constrained; },
        get Workspaces() { return engineState.workspaces; },
      };
    }
  },
  MJWorkspaceEntity: class {},
}));

import { WorkspaceStateManager } from '../workspace-state-manager';

class MemoryStorage implements WorkspaceJournalStorage {
  data = new Map<string, string>();
  getItem(key: string): string | null { return this.data.get(key) ?? null; }
  setItem(key: string, value: string): void { this.data.set(key, value); }
  removeItem(key: string): void { this.data.delete(key); }
}

function config(tabIds: string[], active: string | null, params?: Record<string, string>): WorkspaceConfiguration {
  return {
    version: 1,
    activeTabId: active,
    theme: 'light',
    preferences: { tabPosition: 'top', showTabIcons: true, autoSaveInterval: 5000 },
    tabs: tabIds.map((id, i) => ({
      id, applicationId: 'app-1', title: id, resourceTypeId: '', resourceRecordId: '', isPinned: true, sequence: i,
      lastAccessedAt: '2026-10-01T10:00:00.000Z',
      configuration: params ? { resourceType: 'Custom', queryParams: params } : { resourceType: 'Custom' }
    }))
  };
}

function managerWith(storage: MemoryStorage): WorkspaceStateManager {
  const m = new WorkspaceStateManager();
  m.Journal = new WorkspaceJournal(() => storage);
  return m;
}

describe('ShouldUseWorkspaceJournal', () => {
  const entry = (base: string | null, ws: string | null = 'WS-1'): WorkspaceJournalEntry =>
    ({ Version: 1, UserID: 'user-1', WorkspaceID: ws, BaseUpdatedAt: base, Configuration: config(['a'], 'a') });

  it('wins when the server row has not been saved since the snapshot base', () => {
    expect(ShouldUseWorkspaceJournal(entry('2026-10-01T10:00:00.000Z'), 'WS-1', new Date('2026-10-01T10:00:00.000Z'))).toBe(true);
  });
  it('wins over an OLDER row (a stale locally cached copy)', () => {
    expect(ShouldUseWorkspaceJournal(entry('2026-10-01T10:05:00.000Z'), 'ws-1', '2026-10-01T10:00:00.000Z')).toBe(true);
  });
  it('loses to a row saved later by something this browser never saw (another device)', () => {
    expect(ShouldUseWorkspaceJournal(entry('2026-10-01T10:00:00.000Z'), 'WS-1', new Date('2026-10-01T10:00:01.000Z'))).toBe(false);
  });
  it('loses when it belongs to another workspace row, or has no base to compare', () => {
    expect(ShouldUseWorkspaceJournal(entry('2026-10-01T10:00:00.000Z', 'WS-2'), 'WS-1', new Date('2026-10-01T09:00:00.000Z'))).toBe(false);
    expect(ShouldUseWorkspaceJournal(entry(null), 'WS-1', new Date('2026-10-01T09:00:00.000Z'))).toBe(false);
    expect(ShouldUseWorkspaceJournal(null, 'WS-1', null)).toBe(false);
  });
  it('wins over a later row that is exactly its own in-flight save (landed after the page unloaded)', () => {
    const inFlight = JSON.stringify(config(['a', 'b'], 'b'));
    const e = { ...entry('2026-10-01T10:00:00.000Z'), InFlightConfiguration: inFlight };
    expect(ShouldUseWorkspaceJournal(e, 'WS-1', new Date('2026-10-01T10:01:00.000Z'), inFlight)).toBe(true);
    expect(ShouldUseWorkspaceJournal(e, 'WS-1', new Date('2026-10-01T10:01:00.000Z'), JSON.stringify(config(['z'], 'z'))), 'another device\'s row still wins').toBe(false);
  });
  it('is used for a session with no workspace row only when the entry has none either', () => {
    expect(ShouldUseWorkspaceJournal(entry(null, null), null, null)).toBe(true);
    expect(ShouldUseWorkspaceJournal(entry(null, 'WS-1'), null, null)).toBe(false);
  });
});

describe('WorkspaceJournal', () => {
  it('ignores unreadable, foreign-user and wrong-version entries, and survives a throwing storage', () => {
    const storage = new MemoryStorage();
    const journal = new WorkspaceJournal(() => storage);
    storage.setItem(WorkspaceJournal.KeyFor('user-1'), '{not json');
    expect(journal.Read('user-1')).toBeNull();
    storage.setItem(WorkspaceJournal.KeyFor('user-1'), JSON.stringify({ Version: 2, UserID: 'user-1', Configuration: config([], null) }));
    expect(journal.Read('user-1')).toBeNull();

    const throwing = new WorkspaceJournal(() => { throw new Error('SecurityError'); });
    expect(() => throwing.Write({ Version: 1, UserID: 'u', WorkspaceID: null, BaseUpdatedAt: null, Configuration: config([], null) })).not.toThrow();
    expect(throwing.Read('u')).toBeNull();
  });
});

describe('WorkspaceStateManager — refresh inside the save window', () => {
  beforeEach(() => {
    engineState.constrained = false;
    engineState.workspaces = [];
  });

  it('journals every change synchronously, before the debounced save runs', () => {
    const storage = new MemoryStorage();
    const ws = new FakeWorkspace();
    ws.Configuration = JSON.stringify(config(['a', 'b'], 'a'));
    engineState.workspaces = [ws];
    const m = managerWith(storage);
    return m.Initialize('user-1').then(() => {
      m.SetActiveTab('b');
      const entry = m.Journal.Read('user-1');
      expect(entry?.Configuration.activeTabId).toBe('b');
      expect(ws.Save, 'nothing has reached the database yet').not.toHaveBeenCalled();
      expect(m.HasPendingSave).toBe(true);
    });
  });

  it('a reload that finds the row one step behind restores the journal and re-saves it', async () => {
    const storage = new MemoryStorage();
    // Session 1: a change is made, the page is reloaded before any save lands.
    const ws1 = new FakeWorkspace();
    ws1.Configuration = JSON.stringify(config(['a', 'b'], 'a'));
    engineState.workspaces = [ws1];
    const first = managerWith(storage);
    await first.Initialize('user-1');
    first.SetActiveTab('b');

    // Session 2: the server row is still the pre-change one.
    const ws2 = new FakeWorkspace();
    ws2.Configuration = JSON.stringify(config(['a', 'b'], 'a'));
    engineState.workspaces = [ws2];
    const second = managerWith(storage);
    await second.Initialize('user-1');

    expect(second.GetConfiguration()?.activeTabId, 'the newest change survived the reload').toBe('b');
    expect(second.HasPendingSave, 'the restored snapshot is queued for the database').toBe(true);
    await second.FlushPendingSave();
    expect(JSON.parse(ws2.saves[0]).activeTabId).toBe('b');
  });

  it('a row saved later elsewhere beats the local journal', async () => {
    const storage = new MemoryStorage();
    const ws1 = new FakeWorkspace();
    ws1.Configuration = JSON.stringify(config(['a', 'b'], 'a'));
    engineState.workspaces = [ws1];
    const first = managerWith(storage);
    await first.Initialize('user-1');
    first.SetActiveTab('b');

    const ws2 = new FakeWorkspace();
    ws2.Configuration = JSON.stringify(config(['a', 'c'], 'c'));
    ws2.__mj_UpdatedAt = new Date('2026-10-02T00:00:00.000Z'); // saved by another device afterwards
    engineState.workspaces = [ws2];
    const second = managerWith(storage);
    await second.Initialize('user-1');
    expect(second.GetConfiguration()?.activeTabId).toBe('c');
    expect(second.HasPendingSave).toBe(false);
  });

  it('FlushPendingSave persists immediately, then the debounce has nothing left to do', async () => {
    vi.useFakeTimers();
    try {
      const storage = new MemoryStorage();
      const ws = new FakeWorkspace();
      ws.Configuration = JSON.stringify(config(['a', 'b'], 'a'));
      engineState.workspaces = [ws];
      const m = managerWith(storage);
      await m.Initialize('user-1');
      m.SetActiveTab('b');
      await m.FlushPendingSave();
      expect(ws.Save).toHaveBeenCalledTimes(1);
      expect(JSON.parse(ws.saves[0]).activeTabId).toBe('b');
      await vi.advanceTimersByTimeAsync(1000);
      expect(ws.Save, 'the debounced save must not run a second time').toHaveBeenCalledTimes(1);
      // The journal is re-based on the stamp the save produced, so the next load trusts it.
      expect(m.Journal.Read('user-1')?.BaseUpdatedAt).toBe(ws.__mj_UpdatedAt.toISOString());
    } finally {
      vi.useRealTimers();
    }
  });

  it('a change made while a save is in flight survives that save landing after the page unloaded', async () => {
    const storage = new MemoryStorage();
    const ws1 = new FakeWorkspace();
    ws1.Configuration = JSON.stringify(config(['a', 'b', 'c'], 'a'));
    engineState.workspaces = [ws1];
    let landSave: () => void = () => undefined;
    ws1.Save.mockImplementationOnce(() => new Promise<boolean>(resolve => { landSave = () => resolve(true); }));
    const first = managerWith(storage);
    await first.Initialize('user-1');

    first.SetActiveTab('b');
    const saving = first.FlushPendingSave(); // save of B is now in flight
    first.SetActiveTab('c');                  // change C journaled while it flies
    const unloadSnapshot = new Map(storage.data); // the page unloads here; B still lands on the server
    landSave();
    await saving;

    const ws2 = new FakeWorkspace();
    ws2.Configuration = ws1.Configuration; // the server row holds exactly what the save of B sent ...
    ws2.__mj_UpdatedAt = new Date('2026-10-01T10:01:00.000Z');        // ... stamped after the journal's base
    engineState.workspaces = [ws2];
    const reloaded = new MemoryStorage();
    reloaded.data = unloadSnapshot;
    const second = managerWith(reloaded);
    await second.Initialize('user-1');
    expect(second.GetConfiguration()?.activeTabId, 'C was not discarded in favour of the older B').toBe('c');
  });

  it('runs one save at a time: a flush during an in-flight save waits for it, then saves the newest change', async () => {
    const storage = new MemoryStorage();
    const ws = new FakeWorkspace();
    ws.Configuration = JSON.stringify(config(['a', 'b', 'c'], 'a'));
    engineState.workspaces = [ws];
    let landFirst: () => void = () => undefined;
    let concurrent = 0;
    let maxConcurrent = 0;
    const original = ws.Save.getMockImplementation();
    ws.Save.mockImplementation(async () => {
      concurrent++;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      if (ws.saves.length === 0) {
        await new Promise<void>(resolve => { landFirst = resolve; });
      }
      const ok = await original!();
      concurrent--;
      return ok;
    });
    const m = managerWith(storage);
    await m.Initialize('user-1');

    m.SetActiveTab('b');
    const firstSave = m.FlushPendingSave();
    m.SetActiveTab('c');
    const secondFlush = m.FlushPendingSave(); // e.g. pagehide while the debounced save flies
    await Promise.resolve();
    expect(ws.Save, 'the second save waits for the first').toHaveBeenCalledTimes(1);
    landFirst();
    await Promise.all([firstSave, secondFlush]);
    expect(maxConcurrent).toBe(1);
    expect(ws.saves.map(c => JSON.parse(c).activeTabId)).toEqual(['b', 'c']);
  });

  it('retains inFlightConfiguration when save throws after server commits, preserving newer local edits on reload', async () => {
    const storage = new MemoryStorage();
    const ws1 = new FakeWorkspace();
    ws1.Configuration = JSON.stringify(config(['a', 'b', 'c'], 'a'));
    engineState.workspaces = [ws1];
    let dropResponse: () => void = () => undefined;
    let committedOnServer = '';
    ws1.Save.mockImplementationOnce(() => new Promise<boolean>((_resolve, reject) => {
      committedOnServer = ws1.Configuration;
      dropResponse = () => reject(new Error('Network response dropped after commit'));
    }));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const first = managerWith(storage);
      await first.Initialize('user-1');

      first.SetActiveTab('b');
      const saving = first.FlushPendingSave();
      first.SetActiveTab('c');
      dropResponse();
      await saving;

      expect(first.Journal.Read('user-1')?.InFlightConfiguration).toBe(committedOnServer);

      const ws2 = new FakeWorkspace();
      ws2.Configuration = committedOnServer;
      ws2.__mj_UpdatedAt = new Date('2026-10-01T10:01:00.000Z');
      engineState.workspaces = [ws2];
      const second = managerWith(storage);
      await second.Initialize('user-1');

      expect(second.GetConfiguration()?.activeTabId).toBe('c');
    } finally {
      errSpy.mockRestore();
    }
  });

  it('retains inFlightConfiguration when save returns false and clears it once a subsequent save succeeds', async () => {
    const storage = new MemoryStorage();
    const ws1 = new FakeWorkspace();
    ws1.Configuration = JSON.stringify(config(['a', 'b', 'c'], 'a'));
    engineState.workspaces = [ws1];
    let resolveFalse: () => void = () => undefined;
    let committedOnServer = '';
    ws1.Save.mockImplementationOnce(() => new Promise<boolean>(resolve => {
      committedOnServer = ws1.Configuration;
      resolveFalse = () => resolve(false);
    }));

    const first = managerWith(storage);
    await first.Initialize('user-1');

    first.SetActiveTab('b');
    const saving = first.FlushPendingSave();
    first.SetActiveTab('c');
    resolveFalse();
    await saving;

    expect(first.Journal.Read('user-1')?.InFlightConfiguration).toBe(committedOnServer);

    const ws2 = new FakeWorkspace();
    ws2.Configuration = committedOnServer;
    ws2.__mj_UpdatedAt = new Date('2026-10-01T10:01:00.000Z');
    engineState.workspaces = [ws2];
    const second = managerWith(storage);
    await second.Initialize('user-1');
    expect(second.GetConfiguration()?.activeTabId).toBe('c');

    await second.FlushPendingSave();
    expect(second.Journal.Read('user-1')?.InFlightConfiguration).toBeNull();
    expect(second.Journal.Read('user-1')?.BaseUpdatedAt).toBe(ws2.__mj_UpdatedAt.toISOString());
  });

  it('preserves newer local edit on reload when save 1 commits with dropped response and retry save 2 is still in flight', async () => {
    const storage = new MemoryStorage();
    const ws1 = new FakeWorkspace();
    ws1.Configuration = JSON.stringify(config(['a', 'b', 'c'], 'a'));
    engineState.workspaces = [ws1];

    let committedSave1 = '';
    let dropSave1: () => void = () => undefined;
    let holdSave2: () => void = () => undefined;
    ws1.Save
      .mockImplementationOnce(() => new Promise<boolean>((_resolve, reject) => {
        committedSave1 = ws1.Configuration;
        dropSave1 = () => reject(new Error('Dropped response after commit'));
      }))
      .mockImplementationOnce(() => new Promise<boolean>(resolve => {
        holdSave2 = () => resolve(true);
      }));

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const first = managerWith(storage);
      await first.Initialize('user-1');

      first.SetActiveTab('b');
      const save1 = first.FlushPendingSave();
      first.SetActiveTab('c');
      dropSave1();
      await save1;

      // Retry save 2 starts for 'c' before save 2 reaches the server
      const save2 = first.FlushPendingSave();
      const unloadSnapshot = new Map(storage.data);
      holdSave2();
      await save2;

      // Page reloads seeing save 1 committed on the server (stamp advanced, config === 'b')
      const ws2 = new FakeWorkspace();
      ws2.Configuration = committedSave1;
      ws2.__mj_UpdatedAt = new Date('2026-10-01T10:01:00.000Z');
      engineState.workspaces = [ws2];
      const reloadedStorage = new MemoryStorage();
      reloadedStorage.data = unloadSnapshot;
      const second = managerWith(reloadedStorage);
      await second.Initialize('user-1');

      expect(second.GetConfiguration()?.activeTabId).toBe('c');
    } finally {
      errSpy.mockRestore();
    }
  });

  it('keeps the journal small while saves keep failing, and still recognises an earlier save that landed', async () => {
    const storage = new MemoryStorage();
    const ws1 = new FakeWorkspace();
    ws1.Configuration = JSON.stringify(config(['a', 'b', 'c'], 'a'));
    engineState.workspaces = [ws1];
    const written: string[] = [];
    ws1.Save.mockImplementation(async () => {
      written.push(ws1.Configuration);
      throw new Error('offline');
    });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const first = managerWith(storage);
      await first.Initialize('user-1');
      for (let i = 0; i < 50; i++) {
        first.UpdateTabTitle('a', `title-${i}`);
        await first.FlushPendingSave();
      }
      const journal = storage.data.get(WorkspaceJournal.KeyFor('user-1'))!;
      expect(journal.length).toBeLessThan(5 * written[0].length);

      const ws2 = new FakeWorkspace();
      ws2.Configuration = written[3];
      ws2.__mj_UpdatedAt = new Date('2026-10-01T10:01:00.000Z');
      engineState.workspaces = [ws2];
      const second = managerWith(storage);
      await second.Initialize('user-1');
      expect(second.GetConfiguration()?.tabs[0].title).toBe('title-49');
    } finally {
      errSpy.mockRestore();
    }
  });

  it('flushes on pagehide', async () => {
    const listeners = new Map<string, () => void>();
    vi.stubGlobal('window', { addEventListener: (name: string, fn: () => void) => listeners.set(name, fn) });
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: (name: string, fn: () => void) => listeners.set(`doc:${name}`, fn) });
    try {
      const storage = new MemoryStorage();
      const ws = new FakeWorkspace();
      ws.Configuration = JSON.stringify(config(['a', 'b'], 'a'));
      engineState.workspaces = [ws];
      const m = managerWith(storage);
      await m.Initialize('user-1');
      m.SetActiveTab('b');
      listeners.get('pagehide')?.();
      await Promise.resolve();
      expect(ws.Save).toHaveBeenCalledTimes(1);
      expect(listeners.has('doc:visibilitychange')).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/**
 * With the server's concurrency check, a row changed after this tab read it (another tab or device,
 * or our own save that landed after a dropped connection) refused this tab's save and, since the
 * entity kept its old values, every later one until a page reload, each writing an MJ: Error Logs
 * row. The layout row is the user's own, so it is saved without the check and the last layout saved
 * wins (the client then sends no OldValues and the server applies the change).
 */
describe('WorkspaceStateManager — layout saves skip the concurrency check', () => {
  beforeEach(() => {
    engineState.constrained = false;
    engineState.workspaces = [];
  });

  it('saves every layout change with SkipOldValuesCheck', async () => {
    const ws = new FakeWorkspace();
    ws.Configuration = JSON.stringify(config(['a', 'b', 'c'], 'a'));
    engineState.workspaces = [ws];
    const m = managerWith(new MemoryStorage());
    await m.Initialize('user-1');

    m.SetActiveTab('b');
    await m.FlushPendingSave();
    m.SetActiveTab('c');
    await m.FlushPendingSave();

    expect(ws.Save).toHaveBeenCalledTimes(2);
    for (const [options] of ws.Save.mock.calls) {
      expect(options?.SkipOldValuesCheck).toBe(true);
    }
  });
});

describe('WorkspaceStateManager.Initialize — PrepareConfiguration', () => {
  beforeEach(() => {
    engineState.constrained = false;
    engineState.workspaces = [];
  });

  it('publishes the PREPARED configuration as the very first value, and persists it', async () => {
    const ws = new FakeWorkspace();
    ws.Configuration = JSON.stringify(config(['a', 'b'], 'a', { ballot: 'old' }));
    engineState.workspaces = [ws];
    const m = managerWith(new MemoryStorage());
    const seen: (string | null)[] = [];
    m.Configuration.subscribe(c => { if (c) seen.push(c.activeTabId); });

    await m.Initialize('user-1', {
      PrepareConfiguration: c => ({ ...c, activeTabId: 'b' })
    });

    expect(seen, 'no subscriber ever saw the unprepared configuration').toEqual(['b']);
    expect(m.HasPendingSave).toBe(true);
  });

  it('a hook that returns the same object changes nothing and queues no save', async () => {
    const ws = new FakeWorkspace();
    ws.Configuration = JSON.stringify(config(['a'], 'a'));
    engineState.workspaces = [ws];
    const m = managerWith(new MemoryStorage());
    await m.Initialize('user-1', { PrepareConfiguration: c => c });
    expect(m.HasPendingSave).toBe(false);
  });

  it('a brand-new user (no workspace row yet) gets the hook too, and a journal seeded on the new row', async () => {
    const created = new FakeWorkspace();
    const m = managerWith(new MemoryStorage());
    m.Provider = {
      CurrentUser: { ID: 'user-1' },
      GetEntityObject: async () => created,
    } as unknown as WorkspaceStateManager['Provider'];
    await m.Initialize('user-1', {
      PrepareConfiguration: c => ({ ...c, activeTabId: 'deep-linked' })
    });
    expect(m.GetConfiguration()?.activeTabId).toBe('deep-linked');
    expect(m.Journal.Read('user-1')?.WorkspaceID).toBe('WS-1');
  });

  it('a throwing hook never blocks startup', async () => {
    const ws = new FakeWorkspace();
    ws.Configuration = JSON.stringify(config(['a'], 'a'));
    engineState.workspaces = [ws];
    const m = managerWith(new MemoryStorage());
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await m.Initialize('user-1', { PrepareConfiguration: () => { throw new Error('boom'); } });
    expect(m.GetConfiguration()?.activeTabId).toBe('a');
    err.mockRestore();
  });
});

describe('WorkspaceJournal — session scope', () => {
  const entry = (userId: string, tab: string): WorkspaceJournalEntry => ({
    Version: 1, UserID: userId, WorkspaceID: null, BaseUpdatedAt: null, Configuration: config([tab], tab)
  });

  it('keeps one scope\'s snapshot from another scope of the same user', () => {
    const storage = new MemoryStorage();
    let scope: string | null = 'session-a';
    const journal = new WorkspaceJournal(() => storage, () => scope);
    journal.Write(entry('shared-user', 'first-visitor'));

    scope = 'session-b';
    expect(journal.Read('shared-user')).toBeNull();
    journal.Write(entry('shared-user', 'second-visitor'));

    scope = 'session-a';
    expect(journal.Read('shared-user')?.Configuration.tabs.map(t => t.id)).toEqual(['first-visitor']);
  });

  it('uses the unscoped key when no scope is given', () => {
    const storage = new MemoryStorage();
    new WorkspaceJournal(() => storage).Write(entry('user-1', 'a'));
    expect([...storage.data.keys()]).toEqual([WorkspaceJournal.KeyFor('user-1')]);
  });
});

describe('BrowserSessionWorkspaceJournalStorage', () => {
  it('is the browser tab\'s sessionStorage, not localStorage', () => {
    const session = new MemoryStorage();
    vi.stubGlobal('sessionStorage', session);
    vi.stubGlobal('localStorage', new MemoryStorage());
    try {
      expect(BrowserSessionWorkspaceJournalStorage()).toBe(session);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('WorkspaceStateManager — anonymous magic-link sessions', () => {
  const anonymousUserId = '273910df-28f1-45c1-a8f8-6e9ad8e5f008';

  beforeEach(() => {
    engineState.constrained = false;
    engineState.workspaces = [];
  });

  function anonymousManager(local: MemoryStorage, tab: MemoryStorage): { m: WorkspaceStateManager; getEntityObject: ReturnType<typeof vi.fn> } {
    const m = managerWith(local);
    m.SharedUserJournal = new WorkspaceJournal(() => tab);
    const getEntityObject = vi.fn(async () => new FakeWorkspace());
    m.Provider = {
      CurrentUser: { ID: anonymousUserId },
      GetEntityObject: getEntityObject,
    } as unknown as WorkspaceStateManager['Provider'];
    return { m, getEntityObject };
  }

  it('never creates a workspace row, and boots with a default configuration', async () => {
    const { m, getEntityObject } = anonymousManager(new MemoryStorage(), new MemoryStorage());
    await m.Initialize(anonymousUserId);
    expect(getEntityObject).not.toHaveBeenCalled();
    expect(m.GetConfiguration()?.tabs).toEqual([]);
  });

  it('ignores a workspace row another visitor saved under the shared user, and never saves it', async () => {
    const shared = new FakeWorkspace();
    shared.UserID = anonymousUserId;
    shared.Configuration = JSON.stringify(config(['someone-elses-record'], 'someone-elses-record'));
    engineState.workspaces = [shared];
    const { m } = anonymousManager(new MemoryStorage(), new MemoryStorage());

    await m.Initialize(anonymousUserId);
    m.UpdateConfiguration(config(['mine'], 'mine'));
    await m.FlushPendingSave();

    expect(m.GetConfiguration()?.tabs.map(t => t.id)).toEqual(['mine']);
    expect(shared.Save).not.toHaveBeenCalled();
  });

  it('keeps its tabs in the tab-scoped journal only, so a refresh restores them and the shared browser journal stays empty', async () => {
    const local = new MemoryStorage();
    const tab = new MemoryStorage();
    const first = anonymousManager(local, tab).m;
    await first.Initialize(anonymousUserId);
    first.UpdateConfiguration(config(['mine'], 'mine'));

    expect(local.data.size, 'nothing written to the browser-wide journal').toBe(0);
    const reloaded = anonymousManager(local, tab).m;
    await reloaded.Initialize(anonymousUserId);
    expect(reloaded.GetConfiguration()?.tabs.map(t => t.id)).toEqual(['mine']);
  });

  it('a second visitor who signs in later in the same tab does not get the first visitor\'s tabs', async () => {
    const local = new MemoryStorage();
    const tab = new MemoryStorage();
    let session = 'first-invite';
    const first = anonymousManager(local, tab).m;
    first.SharedUserJournal = new WorkspaceJournal(() => tab, () => session);
    await first.Initialize(anonymousUserId);
    first.UpdateConfiguration(config(['first-visitors-record'], 'first-visitors-record'));

    session = 'second-invite';
    const second = anonymousManager(local, tab).m;
    second.SharedUserJournal = new WorkspaceJournal(() => tab, () => session);
    await second.Initialize(anonymousUserId);

    expect(second.GetConfiguration()?.tabs).toEqual([]);
  });

  it('a named user still loads and saves their own workspace row', async () => {
    const ws = new FakeWorkspace();
    ws.Configuration = JSON.stringify(config(['a'], 'a'));
    engineState.workspaces = [ws];
    const m = managerWith(new MemoryStorage());
    await m.Initialize('user-1');
    m.UpdateConfiguration(config(['a', 'b'], 'b'));
    await m.FlushPendingSave();
    expect(ws.Save).toHaveBeenCalledTimes(1);
  });
});
