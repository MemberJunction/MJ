import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Component, Input, Output, EventEmitter } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MJDialogService } from '@memberjunction/ng-ui-components';
import type { UserInfo } from '@memberjunction/core';
import { ConversationEngine } from '@memberjunction/core-entities';
import type { MJConversationEntity, MJProjectEntity, SharedByInfo } from '@memberjunction/core-entities';
import { ComponentFixture } from '@angular/core/testing';
import { renderComponentFixture, query, queryAll } from '@memberjunction/ng-test-utils';
import { ConversationListComponent } from './conversation-list.component';
import { DialogService } from '../../services/dialog.service';
import { ActiveTasksService } from '../../services/active-tasks.service';

/**
 * DOM spec for <mj-conversation-list>'s right-click menu — one menu for
 * conversation rows (single or whole selection), folder rows and empty space,
 * replacing the per-row ⋯ menu's content and the old bottom selection bar.
 */
@Component({ standalone: false, selector: 'mj-notification-badge', template: '' })
class StubNotificationBadgeComponent {
  @Input() conversationId: string | null = null;
}

@Component({ standalone: false, selector: 'mj-resource-share-dialog', template: '' })
class StubShareDialogComponent {
  @Input() Visible = false;
  @Input() Contexts: unknown[] = [];
  @Input() Adapter: unknown = null;
  @Input() Notice: string | null = null;
  @Input() ResourceLabel = '';
  @Output() Result = new EventEmitter<unknown>();
}


const currentUser = { ID: 'u1' } as unknown as UserInfo;

const conv = (id: string, name: string, extra: Partial<MJConversationEntity> = {}) =>
  ({
    ID: id,
    Name: name,
    UserID: 'u1',
    User: 'Me',
    Description: '',
    ProjectID: null,
    IsPinned: false,
    __mj_UpdatedAt: new Date('2026-01-01'),
    ...extra
  } as unknown as MJConversationEntity);

const project = (id: string, name: string) =>
  ({ ID: id, Name: name, ParentID: null, Icon: null, Color: null } as unknown as MJProjectEntity);

const seeded = [
  conv('A1', 'Work One', { ProjectID: 'proj1' }),
  conv('U1', 'Loose One'),
  conv('U2', 'Loose Two'),
  conv('U3', 'Loose Three')
];
const seededProjects = [project('proj1', 'Work')];
/** `AdditionalData` of a conversation whose owner turned on folder inheritance (it is off by default). */
const INHERITS = JSON.stringify({ inheritFolderAccess: true });

const engineStub = (overrides: Record<string, unknown> = {}) => ({
  Conversations: seeded,
  Projects: seededProjects,
  GetSharedByInfo: (_id: string): SharedByInfo | null => null,
  CanShareConversation: ConversationEngine.prototype.CanShareConversation,
  CanEditConversation: ConversationEngine.prototype.CanEditConversation,
  CanDeleteConversation: ConversationEngine.prototype.CanDeleteConversation,
  CanMoveConversation: ConversationEngine.prototype.CanMoveConversation,
  GetProjectVisibilityTier: (): 'Private' | 'Shared' | 'Public' => 'Private',
  CanManageProject: () => true,
  GetConversation(id: string) {
    return (this as unknown as { Conversations: MJConversationEntity[] }).Conversations.find(c => c.ID === id);
  },
  MoveMultipleConversationsToProject: vi.fn().mockResolvedValue({ Successful: [], Failed: [] }),
  PinMultipleConversations: vi.fn().mockResolvedValue({ Successful: [], Failed: [] }),
  DeleteMultipleConversations: vi.fn().mockResolvedValue({ Successful: [], Failed: [] }),
  ...overrides
});

/** A real contextmenu event, so Angular runs its own change detection on the binding. */
const contextMenuEvent = () =>
  new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 240 });

/** Right-clicks a rendered element and settles the view. */
const rightClickOn = (f: { detectChanges: () => void }, element: Element) => {
  const event = contextMenuEvent();
  element.dispatchEvent(event);
  f.detectChanges();
  return event;
};

const render = (
  setup?: (c: ConversationListComponent) => void,
  engineOverrides: Record<string, unknown> = {}
) => {
  const engine = engineStub(engineOverrides);
  const f = renderComponentFixture(ConversationListComponent, {
    imports: [CommonModule, FormsModule],
    declarations: [ConversationListComponent, StubNotificationBadgeComponent, StubShareDialogComponent],
    providers: [
      {
        provide: DialogService,
        useValue: { alert: vi.fn().mockResolvedValue(undefined), confirm: vi.fn().mockResolvedValue(true) }
      },
      { provide: ActiveTasksService, useValue: { conversationIdsWithTasks$: { subscribe: () => {} } } },
      { provide: MJDialogService, useValue: {} },
    ],
    inputs: { environmentId: 'env1', currentUser },
    setup: (c) => {
      (c as unknown as { engine: unknown }).engine = engine;
      (c as unknown as { rebuildGroups: () => void }).rebuildGroups();
      setup?.(c);
    },
  });
  f.detectChanges();
  return { f, engine: engine as unknown as Record<string, ReturnType<typeof vi.fn>> };
};

const byId = (id: string) => seeded.find(c => c.ID === id)!;
type ListFixture = ComponentFixture<ConversationListComponent>;

const rowFor = (f: ListFixture, name: string) =>
  queryAll(f, '.conversation-item').find(r => r.textContent?.includes(name))!;
const menuLabels = (f: ListFixture) =>
  queryAll(f, '.list-context-menu .menu-item').map(b => b.textContent?.trim() ?? '');
const findItem = (f: ListFixture, text: string) =>
  queryAll(f, '.list-context-menu .menu-item').find(b => b.textContent?.includes(text)) as HTMLButtonElement;

const selectRows = (c: ConversationListComponent, ids: string[]) => {
  c.toggleSelectionMode();
  ids.forEach(id => c.selectedConversationIds.add(id));
};

describe('ConversationListComponent (DOM) — right-click menu on conversations', () => {
  beforeEach(() => {
    vi.spyOn(ConversationListComponent.prototype, 'ngOnInit').mockImplementation(() => {});
  });

  it('opens a menu at the pointer and suppresses the browser menu', () => {
    const { f } = render();
    const event = rightClickOn(f, rowFor(f, 'Loose One'));
    expect(query(f, '.list-context-menu')).not.toBeNull();
    expect(event.defaultPrevented).toBe(true);
  });

  it('the old bottom selection bar is gone', () => {
    const { f } = render((c) => selectRows(c, ['U1', 'U2']));
    expect(query(f, '.selection-action-bar')).toBeNull();
  });

  it('acts on the whole selection when the clicked row is part of it', () => {
    const { f } = render((c) => selectRows(c, ['U1', 'U2', 'U3']));
    rightClickOn(f, rowFor(f, 'Loose Two'));
    expect(query(f, '.list-context-menu .context-menu-header')?.textContent).toContain('3 selected');
    expect(menuLabels(f).some(l => l.includes('Delete 3'))).toBe(true);
  });

  it('offers no Rename for a multi-conversation menu', () => {
    const { f } = render((c) => selectRows(c, ['U1', 'U2']));
    rightClickOn(f, rowFor(f, 'Loose One'));
    expect(menuLabels(f).some(l => l.includes('Rename'))).toBe(false);
  });

  it('acts on the clicked row alone when it is not part of the selection', () => {
    const { f } = render((c) => selectRows(c, ['U1', 'U2']));
    rightClickOn(f, rowFor(f, 'Work One'));
    expect(query(f, '.list-context-menu .context-menu-header')).toBeNull();
    expect(menuLabels(f).some(l => l.includes('Rename'))).toBe(true);
    expect(menuLabels(f).some(l => l === 'Delete')).toBe(true);
    // the selection is left alone
    expect(Array.from(f.componentInstance.selectedConversationIds).sort()).toEqual(['U1', 'U2']);
  });

  it('pins every selected conversation from the menu', async () => {
    const { f, engine } = render((c) => selectRows(c, ['U1', 'U2']));
    rightClickOn(f, rowFor(f, 'Loose One'));
    findItem(f, 'Pin').click();
    await Promise.resolve();
    expect(engine['PinMultipleConversations']).toHaveBeenCalledWith(['U1', 'U2'], true, currentUser);
  });

  it('offers both Pin and Unpin for a multi-conversation menu', () => {
    const { f } = render((c) => selectRows(c, ['U1', 'U2']));
    rightClickOn(f, rowFor(f, 'Loose One'));
    const labels = menuLabels(f);
    expect(labels.some(l => l === 'Pin')).toBe(true);
    expect(labels.some(l => l === 'Unpin')).toBe(true);
  });

  it('moves the whole selection through the Move to project submenu', async () => {
    const { f, engine } = render((c) => selectRows(c, ['U1', 'U2']));
    rightClickOn(f, rowFor(f, 'Loose One'));
    findItem(f, 'Move to project').click();
    f.detectChanges();
    findItem(f, 'Work').click();
    await Promise.resolve();
    expect(engine['MoveMultipleConversationsToProject']).toHaveBeenCalledWith(['U1', 'U2'], 'proj1', currentUser);
  });

  it('moves only the clicked row when it is not part of the selection', async () => {
    const { f, engine } = render((c) => selectRows(c, ['U1', 'U2']));
    rightClickOn(f, rowFor(f, 'Work One'));
    findItem(f, 'Move to project').click();
    f.detectChanges();
    findItem(f, 'No project').click();
    await Promise.resolve();
    expect(engine['MoveMultipleConversationsToProject']).toHaveBeenCalledWith(['A1'], null, currentUser);
  });

  it('closes on Escape', () => {
    const { f } = render();
    rightClickOn(f, rowFor(f, 'Loose One'));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    f.detectChanges();
    expect(query(f, '.list-context-menu')).toBeNull();
  });

  it('the row ⋯ button opens the same menu', () => {
    const { f } = render();
    const menuBtn = query(f, '.conversation-item .menu-btn') as HTMLButtonElement;
    menuBtn.click();
    f.detectChanges();
    expect(query(f, '.list-context-menu')).not.toBeNull();
  });
});

describe('ConversationListComponent (DOM) — right-click menu on folders and empty space', () => {
  beforeEach(() => {
    vi.spyOn(ConversationListComponent.prototype, 'ngOnInit').mockImplementation(() => {});
  });

  it('offers the project actions on a project row', () => {
    const { f } = render();
    rightClickOn(f, query(f, '.folder-row') as Element);
    const labels = menuLabels(f);
    expect(labels.some(l => l.includes('New chat in project'))).toBe(true);
    expect(labels.some(l => l.includes('Edit project'))).toBe(true);
    expect(labels.some(l => l.includes('Share & permissions'))).toBe(true);
    expect(labels.some(l => l.includes('New subproject'))).toBe(true);
    expect(labels.some(l => l.includes('Archive project'))).toBe(true);
    expect(labels.some(l => l.includes('Delete project'))).toBe(true);
  });

  it('hides Edit, Archive, and Delete on a project the user may not manage, keeping New chat and New subproject', () => {
    const { f } = render(undefined, { CanManageProject: () => false });
    rightClickOn(f, query(f, '.folder-row') as Element);
    const labels = menuLabels(f);
    expect(labels.some(l => l.includes('New chat in project'))).toBe(true);
    expect(labels.some(l => l.includes('New subproject'))).toBe(true);
    expect(labels.some(l => l.includes('Edit project'))).toBe(false);
    expect(labels.some(l => l.includes('Archive project'))).toBe(false);
    expect(labels.some(l => l.includes('Delete project'))).toBe(false);
  });

  it('renders custom FolderEditLabel when configured', () => {
    const { f } = render((c) => {
      c.FolderEditLabel = 'Edit';
    });
    rightClickOn(f, query(f, '.folder-row') as Element);
    const labels = menuLabels(f);
    expect(labels.some(l => l === 'Edit')).toBe(true);
    expect(labels.some(l => l.includes('Edit project'))).toBe(false);
  });

  it('cancels the built-in folder modal when a BeforeFolderEdit listener sets Cancel = true', () => {
    const openDialog = vi.fn();
    const afterEdited = vi.fn();
    const { f } = render((c) => {
      c.FolderEditLabel = 'Edit';
      (c as unknown as { mjDialogService: unknown }).mjDialogService = { open: openDialog };
      c.BeforeFolderEdit.subscribe((args) => {
        args.Cancel = true;
      });
      c.AfterFolderEdit.subscribe(afterEdited);
    });
    rightClickOn(f, query(f, '.folder-row') as Element);
    findItem(f, 'Edit').click();
    f.detectChanges();
    expect(openDialog).not.toHaveBeenCalled();
    expect(afterEdited).not.toHaveBeenCalled();
  });

  it('opens the built-in folder modal and emits AfterFolderEdit when BeforeFolderEdit is not canceled', () => {
    let savedSubscriber: ((p: MJProjectEntity) => void) | null = null;
    const openDialog = vi.fn(() => ({
      Content: {
        instance: {
          projectSaved: {
            subscribe: (cb: (p: MJProjectEntity) => void) => {
              savedSubscriber = cb;
            },
          },
        },
      },
    }));
    const afterEdited = vi.fn();
    const { f } = render((c) => {
      (c as unknown as { mjDialogService: unknown }).mjDialogService = { open: openDialog };
      c.AfterFolderEdit.subscribe(afterEdited);
    });
    rightClickOn(f, query(f, '.folder-row') as Element);
    findItem(f, 'Edit project').click();
    f.detectChanges();
    expect(openDialog).toHaveBeenCalledTimes(1);
    const savedProject = project('proj1', 'Work Updated');
    savedSubscriber!(savedProject);
    expect(afterEdited).toHaveBeenCalledTimes(1);
    expect(afterEdited.mock.calls[0][0].Project).toBe(savedProject);
  });

  it('renders Projects section header, semantic color badge, and hover overflow button on project rows', () => {
    const { f } = render();
    const headerTitle = query(f, '.folders-section .section-title')?.textContent ?? '';
    expect(headerTitle).toContain('Projects');
    expect(headerTitle).not.toContain('Folders');
    expect(query(f, '.folder-row .project-icon-badge')).not.toBeNull();
    const overflowBtn = query(f, '.folder-row .project-overflow-btn') as HTMLButtonElement | null;
    expect(overflowBtn).not.toBeNull();
    overflowBtn!.click();
    f.detectChanges();
    expect(menuLabels(f).some(l => l.includes('New chat in project'))).toBe(true);
  });

  it('renders graceful empty project state with New chat in project CTA (lazy creation via NewConversationInProjectRequested)', () => {
    const createSpy = vi.fn();
    const { f } = render((c) => {
      const engine = (c as unknown as { engine: { Projects: MJProjectEntity[]; Conversations: MJConversationEntity[] } }).engine;
      engine.Projects = [project('proj-empty', 'Empty Proj')];
      engine.Conversations = [];
      (c as unknown as { rebuildGroups: () => void }).rebuildGroups();
    }, { CreateConversation: createSpy });
    const inProjectSpy = vi.fn();
    f.componentInstance.NewConversationInProjectRequested.subscribe(inProjectSpy);

    const emptyState = query(f, '.project-empty-state');
    expect(emptyState).not.toBeNull();
    expect(emptyState?.textContent).toContain('No conversations yet');

    const cta = query(f, '.project-empty-cta') as HTMLButtonElement;
    cta.click();
    f.detectChanges();

    expect(createSpy).not.toHaveBeenCalled();
    expect(inProjectSpy).toHaveBeenCalledTimes(1);
    expect(inProjectSpy.mock.calls[0][0].ID).toBe('proj-empty');
  });

  it('offers New Conversation, New Project and Select All on empty space', () => {
    const { f } = render();
    rightClickOn(f, query(f, '.list-content') as Element);
    const labels = menuLabels(f);
    expect(labels.some(l => l.includes('New Conversation'))).toBe(true);
    expect(labels.some(l => l.includes('New Project'))).toBe(true);
    expect(labels.some(l => l.includes('Select All'))).toBe(true);
  });

  it('Select All from the empty-space menu selects every conversation', () => {
    const { f } = render();
    rightClickOn(f, query(f, '.list-content') as Element);
    findItem(f, 'Select All').click();
    f.detectChanges();
    expect(f.componentInstance.isSelectionMode).toBe(true);
    expect(Array.from(f.componentInstance.selectedConversationIds).sort()).toEqual(['A1', 'U1', 'U2', 'U3']);
  });

  it('New Conversation from the empty-space menu asks for a new conversation', () => {
    const { f } = render();
    const spy = vi.fn();
    f.componentInstance.newConversationRequested.subscribe(spy);
    rightClickOn(f, query(f, '.list-content') as Element);
    findItem(f, 'New Conversation').click();
    expect(spy).toHaveBeenCalled();
  });
});

describe('ConversationListComponent (DOM) — sharing from the menu', () => {
  beforeEach(() => {
    vi.spyOn(ConversationListComponent.prototype, 'ngOnInit').mockImplementation(() => {});
  });

  it('offers Share on a single conversation', () => {
    const { f } = render();
    rightClickOn(f, rowFor(f, 'Loose One'));
    expect(menuLabels(f).some(l => l === 'Share')).toBe(true);
  });

  it('names the count when several conversations are selected', () => {
    const { f } = render((c) => selectRows(c, ['U1', 'U2', 'U3']));
    rightClickOn(f, rowFor(f, 'Loose One'));
    expect(menuLabels(f).some(l => l.includes('Share 3 conversations'))).toBe(true);
  });

  it('opens the bulk dialog with every selected conversation', () => {
    const { f } = render((c) => selectRows(c, ['U1', 'U2', 'U3']));
    rightClickOn(f, rowFor(f, 'Loose One'));
    findItem(f, 'Share').click();
    f.detectChanges();
    expect(f.componentInstance.ShareContexts.map(c => c.ResourceID).sort()).toEqual(['U1', 'U2', 'U3']);
    expect(f.componentInstance.IsShareDialogOpen).toBe(true);
  });

  it('opens the dialog with just the clicked row when it is not part of the selection', () => {
    const { f } = render((c) => selectRows(c, ['U1', 'U2']));
    rightClickOn(f, rowFor(f, 'Work One'));
    findItem(f, 'Share').click();
    f.detectChanges();
    expect(f.componentInstance.ShareContexts.map(c => c.ResourceID)).toEqual(['A1']);
  });

  it('closes the menu when Share is chosen', () => {
    const { f } = render();
    rightClickOn(f, rowFor(f, 'Loose One'));
    findItem(f, 'Share').click();
    f.detectChanges();
    expect(query(f, '.list-context-menu')).toBeNull();
  });

  it('closes the dialog when the share finishes', () => {
    const { f } = render();
    rightClickOn(f, rowFor(f, 'Loose One'));
    findItem(f, 'Share').click();
    f.detectChanges();
    f.componentInstance.OnShareDialogResult({ Action: 'save' });
    expect(f.componentInstance.IsShareDialogOpen).toBe(false);
  });

  it('leaves out conversations you do not own and says how many', () => {
    const { f } = render((c) => {
      const engine = (c as unknown as { engine: { Conversations: MJConversationEntity[] } }).engine;
      engine.Conversations = [conv('U1', 'Loose One'), conv('U2', 'Loose Two', { UserID: 'someone-else' })];
      (c as unknown as { rebuildGroups: () => void }).rebuildGroups();
      selectRows(c, ['U1', 'U2']);
    });
    rightClickOn(f, rowFor(f, 'Loose One'));
    findItem(f, 'Share').click();
    f.detectChanges();
    expect(f.componentInstance.ShareContexts.map(c => c.ResourceID)).toEqual(['U1']);
    expect(f.componentInstance.ShareNotice).toContain('1 of 2');
  });

  it('closes the dialog on cancel', () => {
    const { f } = render();
    rightClickOn(f, rowFor(f, 'Loose One'));
    findItem(f, 'Share').click();
    f.detectChanges();
    f.componentInstance.OnShareDialogResult({ Action: 'cancel' });
    expect(f.componentInstance.IsShareDialogOpen).toBe(false);
  });
});

describe('ConversationListComponent (DOM) — who can share from the menu', () => {
  beforeEach(() => {
    vi.spyOn(ConversationListComponent.prototype, 'ngOnInit').mockImplementation(() => {});
  });

  const grantLevels: Record<string, SharedByInfo['Level']> = {};
  const sharedWithMe = (id: string): SharedByInfo | null =>
    grantLevels[id] ? { UserID: 'someone-else', Name: 'Someone', Email: null, Level: grantLevels[id] } : null;

  /** U1 is mine; U2 belongs to someone else and reaches me through a grant at `level`. */
  const renderWithGrant = (level: SharedByInfo['Level'], setup?: (c: ConversationListComponent) => void) => {
    Object.keys(grantLevels).forEach(k => delete grantLevels[k]);
    grantLevels['U2'] = level;
    return render((c) => {
      const engine = (c as unknown as { engine: { Conversations: MJConversationEntity[] } }).engine;
      engine.Conversations = [conv('U1', 'Loose One'), conv('U2', 'Loose Two', { UserID: 'someone-else', User: 'Someone' })];
      (c as unknown as { rebuildGroups: () => void }).rebuildGroups();
      setup?.(c);
    }, { GetSharedByInfo: sharedWithMe });
  };

  it('refuses sharing a conversation you do not own even with an Owner-level grant', () => {
    const { f } = renderWithGrant('Owner', (c) => selectRows(c, ['U1', 'U2']));
    rightClickOn(f, rowFor(f, 'Loose One'));
    findItem(f, 'Share').click();
    f.detectChanges();
    expect(f.componentInstance.ShareContexts.map(s => s.ResourceID)).toEqual(['U1']);
    expect(f.componentInstance.ShareNotice).toContain('1 of 2');
  });

  it('leaves out a conversation you hold only Edit access to', () => {
    const { f } = renderWithGrant('Edit', (c) => selectRows(c, ['U1', 'U2']));
    rightClickOn(f, rowFor(f, 'Loose One'));
    findItem(f, 'Share').click();
    f.detectChanges();
    expect(f.componentInstance.ShareContexts.map(s => s.ResourceID)).toEqual(['U1']);
    expect(f.componentInstance.ShareNotice).toContain('1 of 2');
  });

  it('disables Share when none of the targets can be shared', () => {
    const { f } = renderWithGrant('View');
    rightClickOn(f, rowFor(f, 'Loose Two'));
    expect(findItem(f, 'Share').disabled).toBe(true);
  });

  it('says why, instead of doing nothing, when asked to share what it cannot', () => {
    const { f } = renderWithGrant('View');
    rightClickOn(f, rowFor(f, 'Loose Two'));
    // The button was drawn enabled, then access changed before the click landed.
    const share = findItem(f, 'Share');
    share.disabled = false;
    share.click();
    f.detectChanges();
    const alert = f.debugElement.injector.get(DialogService).alert as unknown as ReturnType<typeof vi.fn>;
    expect(alert).toHaveBeenCalledTimes(1);
    expect(f.componentInstance.IsShareDialogOpen).toBe(false);
  });
});

describe('ConversationListComponent (DOM) — deleting from the menu keeps the rest of the selection', () => {
  beforeEach(() => {
    vi.spyOn(ConversationListComponent.prototype, 'ngOnInit').mockImplementation(() => {});
  });

  const flush = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  };

  const deleteResult = (successful: string[], failed: string[] = []) => ({
    DeleteMultipleConversations: vi.fn().mockResolvedValue({
      Successful: successful,
      Failed: failed.map(id => ({ ID: id, Name: byId(id).Name, Error: 'Permission denied' }))
    })
  });

  it('deleting a row outside the selection leaves the selection alone', async () => {
    const { f } = render((c) => selectRows(c, ['U1', 'U2']), deleteResult(['A1']));
    rightClickOn(f, rowFor(f, 'Work One'));
    findItem(f, 'Delete').click();
    await flush();
    expect(Array.from(f.componentInstance.selectedConversationIds).sort()).toEqual(['U1', 'U2']);
    expect(f.componentInstance.isSelectionMode).toBe(true);
  });

  it('keeps the rows a partly failed delete could not remove selected', async () => {
    const { f } = render((c) => selectRows(c, ['U1', 'U2', 'U3']), deleteResult(['U1'], ['U2', 'U3']));
    rightClickOn(f, rowFor(f, 'Loose One'));
    findItem(f, 'Delete 3').click();
    await flush();
    expect(Array.from(f.componentInstance.selectedConversationIds).sort()).toEqual(['U2', 'U3']);
  });

  it('ends selection mode once the whole selection is deleted', async () => {
    const { f } = render((c) => selectRows(c, ['U1', 'U2']), deleteResult(['U1', 'U2']));
    rightClickOn(f, rowFor(f, 'Loose One'));
    findItem(f, 'Delete 2').click();
    await flush();
    expect(f.componentInstance.isSelectionMode).toBe(false);
  });
});

describe('ConversationListComponent (DOM) — the menu stays inside the window', () => {
  const viewport = { width: 1000, height: 600 };
  let menuSize = { width: 200, height: 300 };
  const menuButtonRect = { left: 100, top: 520, width: 28, height: 28 };

  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect);

  beforeEach(() => {
    vi.spyOn(ConversationListComponent.prototype, 'ngOnInit').mockImplementation(() => {});
    menuSize = { width: 200, height: 300 };
    Object.defineProperty(window, 'innerWidth', { value: viewport.width, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: viewport.height, configurable: true });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('list-context-menu')) return rect(0, 0, menuSize.width, menuSize.height);
      if (this.classList.contains('menu-btn')) {
        return rect(menuButtonRect.left, menuButtonRect.top, menuButtonRect.width, menuButtonRect.height);
      }
      return rect(0, 0, 0, 0);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const rightClickAt = (f: ListFixture, element: Element, x: number, y: number) => {
    element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
    f.detectChanges();
  };
  const menuPosition = (f: ListFixture) => {
    const menu = query(f, '.list-context-menu') as HTMLElement;
    return { left: menu.style.left, top: menu.style.top };
  };

  it('opens at the pointer when it fits', () => {
    const { f } = render();
    rightClickAt(f, rowFor(f, 'Loose One'), 120, 100);
    expect(menuPosition(f)).toEqual({ left: '120px', top: '100px' });
  });

  it('opens upward from the pointer when there is no room below', () => {
    const { f } = render();
    rightClickAt(f, rowFor(f, 'Loose One'), 120, 500);
    expect(menuPosition(f).top).toBe('200px'); // 500 - 300
  });

  it('moves left when there is no room to the right', () => {
    const { f } = render();
    rightClickAt(f, rowFor(f, 'Loose One'), 950, 100);
    expect(menuPosition(f).left).toBe('792px'); // 1000 - 8 margin - 200
  });

  it('opens above the ⋯ button when there is no room below it', () => {
    const { f } = render();
    (query(f, '.conversation-item .menu-btn') as HTMLButtonElement).click();
    f.detectChanges();
    expect(menuPosition(f).top).toBe('218px'); // button top 520 - 2 gap - 300
  });

  it('keeps the taller project picker inside the window', () => {
    const { f } = render();
    rightClickAt(f, rowFor(f, 'Loose One'), 120, 200);
    expect(menuPosition(f).top).toBe('200px');
    menuSize = { width: 200, height: 450 };
    findItem(f, 'Move to project').click();
    f.detectChanges();
    expect(menuPosition(f).top).toBe('142px'); // pinned to the bottom: 600 - 8 - 450
  });
});

describe('ConversationListComponent (DOM) — who can move and pin', () => {
  beforeEach(() => {
    vi.spyOn(ConversationListComponent.prototype, 'ngOnInit').mockImplementation(() => {});
  });

  /** U1 is mine; U2 belongs to someone else and reaches me through a grant at `level`. */
  const renderWithGrant = (
    level: SharedByInfo['Level'],
    setup?: (c: ConversationListComponent) => void,
    engineOverrides: Record<string, unknown> = {}
  ) =>
    render((c) => {
      const engine = (c as unknown as { engine: { Conversations: MJConversationEntity[] } }).engine;
      engine.Conversations = [conv('U1', 'Loose One'), conv('U2', 'Loose Two', { UserID: 'someone-else', User: 'Someone' })];
      (c as unknown as { rebuildGroups: () => void }).rebuildGroups();
      setup?.(c);
    }, {
      GetSharedByInfo: (id: string): SharedByInfo | null =>
        id === 'U2' ? { UserID: 'someone-else', Name: 'Someone', Email: null, Level: level } : null,
      ...engineOverrides
    });

  it('disables Pin and Move for a conversation shared with you at View level', () => {
    const { f } = renderWithGrant('View');
    rightClickOn(f, rowFor(f, 'Loose Two'));
    expect(findItem(f, 'Pin').disabled).toBe(true);
    expect(findItem(f, 'Move to project').disabled).toBe(true);
  });

  it('offers Pin but not Move for a conversation shared with you at Edit level: only its owner moves it', () => {
    const { f } = renderWithGrant('Edit');
    rightClickOn(f, rowFor(f, 'Loose Two'));
    expect(findItem(f, 'Pin').disabled).toBe(false);
    expect(findItem(f, 'Move to project').disabled).toBe(true);
  });

  it('moves only the conversations you own from a mixed selection', async () => {
    const { f, engine } = renderWithGrant('Edit', (c) => selectRows(c, ['U1', 'U2']));
    rightClickOn(f, rowFor(f, 'Loose One'));
    findItem(f, 'Move to project').click();
    f.detectChanges();
    findItem(f, 'Work').click();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(engine['MoveMultipleConversationsToProject']).toHaveBeenCalledWith(['U1'], 'proj1', currentUser);
  });

  it('asks before moving an inheriting conversation into a shared project, and moves nothing when you cancel', async () => {
    const { f, engine } = render(undefined, {
      GetProjectVisibilityTier: () => 'Shared',
      Conversations: seeded.map((c) => (c.ID === 'U1' ? conv('U1', 'Loose One', { AdditionalData: INHERITS }) : c)),
    });
    const confirm = f.debugElement.injector.get(DialogService).confirm as unknown as ReturnType<typeof vi.fn>;
    confirm.mockResolvedValueOnce(false);
    rightClickOn(f, rowFor(f, 'Loose One'));
    findItem(f, 'Move to project').click();
    f.detectChanges();
    findItem(f, 'Work').click();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(String(confirm.mock.calls[0][0].message)).toContain('People with access to "Work" will see this conversation');
    expect(engine['MoveMultipleConversationsToProject']).not.toHaveBeenCalled();
  });

  it('moves a conversation that does not inherit into a shared project without asking', async () => {
    const { f, engine } = render(undefined, { GetProjectVisibilityTier: () => 'Shared' });
    const confirm = f.debugElement.injector.get(DialogService).confirm as unknown as ReturnType<typeof vi.fn>;
    rightClickOn(f, rowFor(f, 'Loose One'));
    findItem(f, 'Move to project').click();
    f.detectChanges();
    findItem(f, 'Work').click();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(confirm).not.toHaveBeenCalled();
    expect(engine['MoveMultipleConversationsToProject']).toHaveBeenCalledWith(['U1'], 'proj1', currentUser);
  });

  it('moves into a private project without asking', async () => {
    const { f, engine } = render();
    const confirm = f.debugElement.injector.get(DialogService).confirm as unknown as ReturnType<typeof vi.fn>;
    rightClickOn(f, rowFor(f, 'Loose One'));
    findItem(f, 'Move to project').click();
    f.detectChanges();
    findItem(f, 'Work').click();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(confirm).not.toHaveBeenCalled();
    expect(engine['MoveMultipleConversationsToProject']).toHaveBeenCalledWith(['U1'], 'proj1', currentUser);
  });

  it('offers Pin and Move for a selection when any row in it can be changed', () => {
    const { f } = renderWithGrant('View', (c) => selectRows(c, ['U1', 'U2']));
    rightClickOn(f, rowFor(f, 'Loose Two'));
    expect(findItem(f, 'Pin').disabled).toBe(false);
    expect(findItem(f, 'Unpin').disabled).toBe(false);
    expect(findItem(f, 'Move to project').disabled).toBe(false);
  });

  for (const level of ['View', 'Edit'] as const) {
    it(`disables Delete, and says why, for a conversation shared with you at ${level} level`, () => {
      const { f } = renderWithGrant(level);
      rightClickOn(f, rowFor(f, 'Loose Two'));
      const remove = findItem(f, 'Delete');
      expect(remove.disabled).toBe(true);
      expect(remove.getAttribute('title')).toBe(f.componentInstance.DeleteRefusedReason);
    });
  }

  it('offers Delete for a conversation shared with you at Owner level, and for your own', () => {
    const { f } = renderWithGrant('Owner');
    rightClickOn(f, rowFor(f, 'Loose Two'));
    expect(findItem(f, 'Delete').disabled).toBe(false);
    expect(findItem(f, 'Delete').getAttribute('title')).toBeNull();
    f.componentInstance.CloseContextMenu();
    rightClickOn(f, rowFor(f, 'Loose One'));
    expect(findItem(f, 'Delete').disabled).toBe(false);
  });

  it('offers Delete for a selection when any row in it can be deleted', () => {
    const { f } = renderWithGrant('View', (c) => selectRows(c, ['U1', 'U2']));
    rightClickOn(f, rowFor(f, 'Loose Two'));
    expect(findItem(f, 'Delete 2').disabled).toBe(false);
  });

  it('says why, instead of asking to confirm, when asked to delete what it cannot', async () => {
    const { f, engine } = renderWithGrant('View');
    rightClickOn(f, rowFor(f, 'Loose Two'));
    // The button was drawn enabled, then access changed before the click landed.
    const remove = findItem(f, 'Delete');
    remove.disabled = false;
    remove.click();
    for (let i = 0; i < 6; i++) await Promise.resolve();
    const dialog = f.debugElement.injector.get(DialogService);
    expect(dialog.confirm).not.toHaveBeenCalled();
    expect(String((dialog.alert as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1])).toContain('Owner access');
    expect(engine['DeleteMultipleConversations']).not.toHaveBeenCalled();
  });

  it('does not let you drag a conversation you hold only View access to', () => {
    const { f } = renderWithGrant('View');
    expect(rowFor(f, 'Loose Two').getAttribute('draggable')).toBe('false');
    expect(rowFor(f, 'Loose One').getAttribute('draggable')).toBe('true');
  });

  it('says which conversations were left out, and why', async () => {
    const { f } = renderWithGrant('View', (c) => selectRows(c, ['U1', 'U2']), {
      PinMultipleConversations: vi.fn().mockResolvedValue({
        Successful: ['U1'],
        Failed: [{ ID: 'U2', Name: 'Loose Two', Error: 'You have View access only' }]
      })
    });
    rightClickOn(f, rowFor(f, 'Loose One'));
    findItem(f, 'Pin').click();
    for (let i = 0; i < 6; i++) await Promise.resolve();
    const alert = f.debugElement.injector.get(DialogService).alert as unknown as ReturnType<typeof vi.fn>;
    const message = String(alert.mock.calls[0][1]);
    expect(message).toContain('Loose Two');
    expect(message).toContain('View access only');
  });
});

describe('ConversationListComponent (DOM) — folder sharing and conversation folder access inheritance', () => {
  beforeEach(() => {
    vi.spyOn(ConversationListComponent.prototype, 'ngOnInit').mockImplementation(() => {});
  });

  it('opens the share dialog for a project when Share & permissions is clicked on a project row', () => {
    const { f } = render();
    rightClickOn(f, query(f, '.folder-row') as Element);
    const shareBtn = findItem(f, 'Share & permissions');
    expect(shareBtn).toBeTruthy();
    shareBtn.click();
    f.detectChanges();
    expect(f.componentInstance.IsShareDialogOpen).toBe(true);
    expect(f.componentInstance.ShareResourceLabel).toBe('project');
    expect(f.componentInstance.ShareContexts.map(c => c.ResourceID)).toEqual(['proj1']);
  });

  it('disables Share & permissions on a project owned by someone else without Owner permission', () => {
    const { f } = render((c) => {
      const engine = (c as unknown as { engine: { Projects: MJProjectEntity[] } }).engine;
      engine.Projects = [
        { ID: 'proj1', Name: 'Work', ParentID: null, Icon: null, Color: null, OwnerUserID: 'someone-else' } as unknown as MJProjectEntity
      ];
      (c as unknown as { rebuildGroups: () => void }).rebuildGroups();
    }, {
      GetEffectiveProjectPermission: () => ({ Level: 'View', SharedByUserID: 'someone-else', SharedByUser: 'Someone' })
    });
    rightClickOn(f, query(f, '.folder-row') as Element);
    expect(findItem(f, 'Share & permissions').disabled).toBe(true);
  });

  it('offers Inherit project access for a conversation in a project, off by default and with no badge', async () => {
    const setInheritSpy = vi.fn().mockResolvedValue(true);
    const { f } = render(undefined, {
      SetConversationFolderInheritance: setInheritSpy
    });
    f.detectChanges();
    expect(query(f, '.inherits-indicator')).toBeNull();

    rightClickOn(f, rowFor(f, 'Work One'));
    const inheritBtn = findItem(f, 'Inherit project access');
    expect(inheritBtn).toBeTruthy();
    inheritBtn.click();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(setInheritSpy).toHaveBeenCalledWith('A1', true, currentUser);
  });

  it('asks before turning on Inherit project access in a Shared or Public project, and leaves it off when you cancel', async () => {
    const setInheritSpy = vi.fn().mockResolvedValue(true);
    const { f } = render(undefined, {
      GetProjectVisibilityTier: () => 'Shared',
      SetConversationFolderInheritance: setInheritSpy
    });
    const confirm = f.debugElement.injector.get(DialogService).confirm as unknown as ReturnType<typeof vi.fn>;
    confirm.mockResolvedValueOnce(false);

    rightClickOn(f, rowFor(f, 'Work One'));
    findItem(f, 'Inherit project access').click();
    for (let i = 0; i < 4; i++) await Promise.resolve();

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(String(confirm.mock.calls[0][0].message)).toContain('People with access to "Work" will see this conversation');
    expect(setInheritSpy).not.toHaveBeenCalled();
  });

  it('badges an inheriting conversation, and its Restrict project access calls SetConversationFolderInheritance(false) without asking', async () => {
    const setInheritSpy = vi.fn().mockResolvedValue(true);
    const { f } = render((c) => {
      const engine = (c as unknown as { engine: { Conversations: MJConversationEntity[] } }).engine;
      engine.Conversations = [
        conv('A1', 'Work One', { ProjectID: 'proj1', AdditionalData: INHERITS }),
        conv('U1', 'Loose One')
      ];
      (c as unknown as { rebuildGroups: () => void }).rebuildGroups();
    }, {
      GetProjectVisibilityTier: () => 'Shared',
      SetConversationFolderInheritance: setInheritSpy
    });
    const confirm = f.debugElement.injector.get(DialogService).confirm as unknown as ReturnType<typeof vi.fn>;
    f.detectChanges();
    expect(query(f, '.inherits-indicator')).not.toBeNull();

    rightClickOn(f, rowFor(f, 'Work One'));
    const restrictBtn = findItem(f, 'Restrict project access');
    expect(restrictBtn).toBeTruthy();
    restrictBtn.click();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(confirm).not.toHaveBeenCalled();
    expect(setInheritSpy).toHaveBeenCalledWith('A1', false, currentUser);
  });
});

describe('ConversationListComponent (DOM) — Projects rail lazy new chat, keyboard access, and archiving', () => {
  beforeEach(() => {
    vi.spyOn(ConversationListComponent.prototype, 'ngOnInit').mockImplementation(() => {});
  });

  it('New chat in project emits NewConversationInProjectRequested without writing an empty DB conversation', () => {
    const createSpy = vi.fn();
    const { f } = render(undefined, { CreateConversation: createSpy });
    const inProjectSpy = vi.fn();
    f.componentInstance.NewConversationInProjectRequested.subscribe(inProjectSpy);

    rightClickOn(f, query(f, '.folder-row') as Element);
    findItem(f, 'New chat in project').click();
    f.detectChanges();

    expect(createSpy).not.toHaveBeenCalled();
    expect(inProjectSpy).toHaveBeenCalledTimes(1);
    expect(inProjectSpy.mock.calls[0][0].ID).toBe('proj1');
  });

  it('keeps project rows and overflow actions keyboard-accessible (tabindex + Enter toggle + non-display-none button)', () => {
    const { f } = render();
    const row = query(f, '.folder-row') as HTMLElement;
    const overflowBtn = query(f, '.project-overflow-btn') as HTMLButtonElement;
    expect(row.getAttribute('tabindex')).toBe('0');
    expect(overflowBtn).not.toBeNull();
    // Button stays in tab order (not display:none)
    expect(getComputedStyle(overflowBtn).display).not.toBe('none');

    const initiallyExpanded = f.componentInstance.IsFolderExpanded('proj1');
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    f.detectChanges();
    expect(f.componentInstance.IsFolderExpanded('proj1')).toBe(!initiallyExpanded);
  });

  it('ArchiveProject honors BeforeFolderEdit cancellation, explains archive consequences, saves IsArchived, and emits AfterFolderEdit', async () => {
    const savedEntity = {
      ID: 'proj1',
      Name: 'Work',
      IsArchived: false,
      Load: vi.fn().mockResolvedValue(true),
      Save: vi.fn().mockResolvedValue(true),
    };
    const loadConversations = vi.fn().mockResolvedValue(undefined);
    const { f } = render(undefined, {
      ProviderToUse: {
        GetEntityObject: vi.fn().mockResolvedValue(savedEntity),
      },
      LoadConversations: loadConversations,
    });
    const confirm = f.debugElement.injector.get(DialogService).confirm as unknown as ReturnType<typeof vi.fn>;

    // 1. BeforeFolderEdit with Cancel = true aborts archiving before confirmation
    const cancelSub = f.componentInstance.BeforeFolderEdit.subscribe((e) => {
      e.Cancel = true;
    });
    await f.componentInstance.ArchiveProject(f.componentInstance.FolderTree[0].project);
    expect(confirm).not.toHaveBeenCalled();
    expect(savedEntity.Save).not.toHaveBeenCalled();
    cancelSub.unsubscribe();

    // 2. When allowed and confirmed, archives and emits AfterFolderEdit
    const afterSpy = vi.fn();
    f.componentInstance.AfterFolderEdit.subscribe(afterSpy);
    confirm.mockResolvedValueOnce(true);

    await f.componentInstance.ArchiveProject(f.componentInstance.FolderTree[0].project);

    expect(confirm).toHaveBeenCalledTimes(1);
    const msg = String(confirm.mock.calls[0][0].message);
    expect(msg).toContain('hidden from the Chat sidebar and project picker');
    expect(msg).toContain('MJ: Projects');
    expect(savedEntity.IsArchived).toBe(true);
    expect(savedEntity.Save).toHaveBeenCalledTimes(1);
    expect(loadConversations).toHaveBeenCalledWith('env1', currentUser, true);
    expect(afterSpy).toHaveBeenCalledTimes(1);
  });
});

