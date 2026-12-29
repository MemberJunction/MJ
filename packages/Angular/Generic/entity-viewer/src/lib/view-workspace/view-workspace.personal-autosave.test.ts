import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { ChangeDetectorRef } from '@angular/core';
import type { CompositeFilterDescriptor, EntityInfo, IMetadataProvider } from '@memberjunction/core';
import { UserInfoEngine, type MJUserViewEntityExtended, type ViewGridState } from '@memberjunction/core-entities';
import { ViewWorkspaceComponent } from './view-workspace.component';

const ENTITY_ID = 'entity-1';
const USER_ID = 'user-1';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeEntity(): EntityInfo {
  return {
    ID: ENTITY_ID,
    Name: 'Accounts',
    DisplayNameOrName: 'Accounts',
    Fields: [
      { ID: 'f1', Name: 'AccountName', DisplayNameOrName: 'Account Name', DefaultInView: true, DefaultColumnWidth: 200, Type: 'nvarchar' },
      { ID: 'f2', Name: 'Status', DisplayNameOrName: 'Status', DefaultInView: true, DefaultColumnWidth: 120, Type: 'nvarchar' },
    ],
  } as unknown as EntityInfo;
}

function makePersonalView(saveImpl: () => Promise<boolean>): MJUserViewEntityExtended {
  const view = {
    ID: 'view-1',
    Name: 'My Personal View',
    Description: '',
    EntityID: ENTITY_ID,
    UserID: USER_ID,
    IsShared: false,
    IsDefault: false,
    UserCanEdit: true,
    CategoryID: null,
    ViewTypeID: null,
    GridState: JSON.stringify({
      columnSettings: [{ Name: 'AccountName', hidden: false, width: 200, orderIndex: 0 }],
    }),
    GridStateObject: {
      columnSettings: [{ Name: 'AccountName', hidden: false, width: 200, orderIndex: 0 }],
    } as ViewGridState,
    SortStateObject: [],
    SmartFilterEnabled: false,
    SmartFilterPrompt: '',
    SmartFilterWhereClause: '',
    SmartFilterExplanation: '',
    CustomWhereClause: false,
    WhereClause: '',
    FilterState: '',
    FilterStateObject: null as CompositeFilterDescriptor | null,
    DisplayStateObject: null,
    CardStateObject: null,
    AlternateBaseView: null,
    PropertiesObject: null,
    Dirty: false,
    LatestResult: null,
    Save: vi.fn(async () => {
      const ok = await saveImpl();
      if (ok && view.GridStateObject) {
        view.GridState = JSON.stringify(view.GridStateObject);
      }
      return ok;
    }),
  };
  return view as unknown as MJUserViewEntityExtended;
}

async function flushMicrotasks(count = 20): Promise<void> {
  for (let i = 0; i < count; i++) {
    await Promise.resolve();
  }
}

describe('ViewWorkspaceComponent — personal auto-save concurrent edit preservation', () => {
  let component: ViewWorkspaceComponent;

  beforeEach(() => {
    vi.useFakeTimers();
    const cdr = { detectChanges: vi.fn(), markForCheck: vi.fn() } as unknown as ChangeDetectorRef;
    component = new ViewWorkspaceComponent(cdr);

    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
      SetSetting: vi.fn().mockResolvedValue(true),
      GetSetting: vi.fn().mockReturnValue(undefined),
    } as unknown as UserInfoEngine);

    component.Provider = {
      GetEntityObject: vi.fn(),
      CurrentUser: { ID: USER_ID },
    } as unknown as IMetadataProvider;

    component.AutoSaveView = true;
    component.AutoSavePersonalViews = true;
    (component as unknown as { _entity: EntityInfo })._entity = makeEntity();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('preserves a second immediate edit made while Save #1 is in flight and drains it automatically', async () => {
    const save1 = createDeferred<boolean>();
    const save2 = createDeferred<boolean>();
    const savedFilterSnapshots: Array<string> = [];
    let callCount = 0;

    const view = makePersonalView(() => {
      callCount++;
      savedFilterSnapshots.push(view.FilterState ?? '');
      return callCount === 1 ? save1.promise : save2.promise;
    });
    component.CurrentViewEntity = view;

    const filter1: CompositeFilterDescriptor = {
      logic: 'and',
      filters: [{ field: 'Status', operator: 'eq', value: 'Active' }],
    };
    const filter2: CompositeFilterDescriptor = {
      logic: 'and',
      filters: [{ field: 'Status', operator: 'eq', value: 'Pending' }],
    };

    // Edit #1 triggers Save #1 immediately
    component.OnFilterApplied(filter1);
    await flushMicrotasks();
    expect(callCount).toBe(1);
    expect(component.PersonalAutoSaveStatus).toBe('saving');
    expect(savedFilterSnapshots[0]).toContain('Active');

    // Edit #2 arrives while Save #1 is still in flight
    component.OnFilterApplied(filter2);
    await flushMicrotasks();
    expect(callCount).toBe(1);

    // Save #1 finishes: must NOT cancel queued Save #2, clear ViewModified, discard Edit #2, or report 'saved'
    save1.resolve(true);
    await flushMicrotasks();

    expect(callCount).toBe(2);
    expect(savedFilterSnapshots[1]).toContain('Pending');
    expect(component.PersonalAutoSaveStatus).toBe('saving');
    expect(component.ViewModified).toBe(true);
    expect(JSON.stringify(component.ActiveDraftFilter)).toContain('Pending');

    // Save #2 finishes with no newer edits: now workspace settles as 'saved' with Edit #2 persisted
    save2.resolve(true);
    await flushMicrotasks();

    expect(component.PersonalAutoSaveStatus).toBe('saved');
    expect(component.ViewModified).toBe(false);
    expect(view.FilterState).toContain('Pending');
  });

  it('preserves a debounced gridState edit made while Save #1 is in flight without cancelling the debounce timer', async () => {
    const save1 = createDeferred<boolean>();
    const save2 = createDeferred<boolean>();
    const savedWidths: number[] = [];
    let callCount = 0;

    const view = makePersonalView(() => {
      callCount++;
      const cols = view.GridStateObject?.columnSettings ?? [];
      savedWidths.push(cols[0]?.width ?? 0);
      return callCount === 1 ? save1.promise : save2.promise;
    });
    component.CurrentViewEntity = view;

    const gridState1: ViewGridState = {
      columnSettings: [{ Name: 'AccountName', hidden: false, width: 260, orderIndex: 0 }],
    };
    const gridState2: ViewGridState = {
      columnSettings: [{ Name: 'AccountName', hidden: false, width: 420, orderIndex: 0 }],
    };

    // Edit #1: immediate filter edit starts Save #1
    component.CurrentGridState = gridState1;
    component.OnFilterApplied({
      logic: 'and',
      filters: [{ field: 'Status', operator: 'eq', value: 'Active' }],
    });
    await flushMicrotasks();
    expect(callCount).toBe(1);
    expect(savedWidths[0]).toBe(260);

    // Edit #2: debounced column resize while Save #1 is in flight
    component.OnAfterViewTypeConfigChange({
      ViewTypeID: 'vt-grid',
      Config: { gridState: gridState2 },
      Cancel: false,
    });

    // Save #1 resolves before debounce timer fires
    save1.resolve(true);
    await flushMicrotasks();

    // Must NOT overwrite CurrentGridState back to 260, must NOT clear ViewModified, must NOT cancel timer or report 'saved'
    expect(component.CurrentGridState?.columnSettings?.[0]?.width).toBe(420);
    expect(component.ViewModified).toBe(true);
    expect(component.PersonalAutoSaveStatus).not.toBe('saved');

    // Advance debounce timer (1200ms) -> Save #2 persists width 420
    vi.advanceTimersByTime(1500);
    await flushMicrotasks();
    expect(callCount).toBe(2);
    expect(savedWidths[1]).toBe(420);

    save2.resolve(true);
    await flushMicrotasks();
    expect(component.PersonalAutoSaveStatus).toBe('saved');
    expect(component.ViewModified).toBe(false);
    expect(component.CurrentGridState?.columnSettings?.[0]?.width).toBe(420);
  });

  it('keeps newer draft edits intact if auto-save is disabled after Edit #2 while Save #1 is in flight', async () => {
    const save1 = createDeferred<boolean>();
    let callCount = 0;

    const view = makePersonalView(() => {
      callCount++;
      return save1.promise;
    });
    component.CurrentViewEntity = view;

    component.OnFilterApplied({
      logic: 'and',
      filters: [{ field: 'Status', operator: 'eq', value: 'Active' }],
    });
    await flushMicrotasks();
    expect(callCount).toBe(1);

    component.OnFilterApplied({
      logic: 'and',
      filters: [{ field: 'Status', operator: 'eq', value: 'Closed' }],
    });

    // User turns off Auto-Save while Save #1 is still in flight
    component.OnAutoSavePersonalViewsChanged(false);

    save1.resolve(true);
    await flushMicrotasks();

    // Save #1 must not discard Edit #2 or report 'saved'
    expect(callCount).toBe(1);
    expect(component.ViewModified).toBe(true);
    expect(component.PersonalAutoSaveStatus).not.toBe('saved');
    expect(JSON.stringify(component.ActiveDraftFilter)).toContain('Closed');
  });

  it('clears the saved badge when a debounced edit arrives after a prior save completed', async () => {
    const view = makePersonalView(async () => true);
    component.CurrentViewEntity = view;

    component.OnFilterApplied({
      logic: 'and',
      filters: [{ field: 'Status', operator: 'eq', value: 'Active' }],
    });
    await flushMicrotasks();
    expect(component.PersonalAutoSaveStatus).toBe('saved');

    // A debounced column resize arrives while the 'saved' badge is still displayed
    component.OnAfterViewTypeConfigChange({
      ViewTypeID: 'vt-grid',
      Config: {
        gridState: {
          columnSettings: [{ Name: 'AccountName', hidden: false, width: 350, orderIndex: 0 }],
        },
      },
      Cancel: false,
    });

    // Must not keep reporting 'saved' while the newer debounced edit is still unsaved
    expect(component.ViewModified).toBe(true);
    expect(component.PersonalAutoSaveStatus).not.toBe('saved');
  });

  it('does not leave PersonalAutoSaveStatus stuck at saved when auto-save is disabled mid-flight and a subsequent edit arrives', async () => {
    const save1 = createDeferred<boolean>();
    const view = makePersonalView(() => save1.promise);
    component.CurrentViewEntity = view;

    component.OnFilterApplied({
      logic: 'and',
      filters: [{ field: 'Status', operator: 'eq', value: 'Active' }],
    });
    await flushMicrotasks();

    // User turns off Auto-Save while Save #1 is still in flight
    component.OnAutoSavePersonalViewsChanged(false);

    // Save #1 finishes after Auto-Save was disabled
    save1.resolve(true);
    await flushMicrotasks();

    // User makes Edit #2 manually (with Auto-Save OFF)
    component.OnFilterApplied({
      logic: 'and',
      filters: [{ field: 'Status', operator: 'eq', value: 'Pending' }],
    });

    expect(component.ViewModified).toBe(true);
    expect(component.PersonalAutoSaveStatus).toBe('idle');
  });

  it('saves again when the Just Ask preview is cleared while an auto-save is in flight', async () => {
    const save = createDeferred<boolean>();
    const view = makePersonalView(() => save.promise);
    component.CurrentViewEntity = view;
    component.SelectedViewId = view.ID;
    component.OnFilterPillChanged({ logic: 'and', filters: [{ field: 'Status', operator: 'eq', value: 'Active' }] });
    await flushMicrotasks();

    component.OnAiFilterPreviewCleared();
    save.resolve(true);
    await flushMicrotasks(60);

    expect(view.Save).toHaveBeenCalledTimes(2);
    expect(component.HasAnyDraftChanges).toBe(false);
    expect(component.HasPendingViewChanges).toBe(false);
  });
});
