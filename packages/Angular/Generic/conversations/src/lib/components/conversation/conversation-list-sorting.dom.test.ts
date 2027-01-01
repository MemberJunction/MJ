import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Component, Input, Output, EventEmitter } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MJDialogService } from '@memberjunction/ng-ui-components';
import type { UserInfo } from '@memberjunction/core';
import { ConversationEngine } from '@memberjunction/core-entities';
import type { MJConversationEntity, MJProjectEntity } from '@memberjunction/core-entities';
import { renderComponentFixture, query, queryAll } from '@memberjunction/ng-test-utils';
import { ConversationListComponent } from './conversation-list.component';
import { DialogService } from '../../services/dialog.service';
import { ActiveTasksService } from '../../services/active-tasks.service';

/**
 * DOM spec for <mj-conversation-list>'s search clear button and sort buttons.
 *
 * ngOnInit is prototype-mocked (it reaches the live ConversationEngine
 * singleton); the engine field is replaced with a stub so rebuildGroups runs
 * against seeded conversations instead of the provider.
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

const conv = (
  id: string,
  name: string,
  updatedAt: string,
  extra: Partial<MJConversationEntity> = {}
) =>
  ({
    ID: id,
    Name: name,
    Description: '',
    ProjectID: null,
    IsPinned: false,
    __mj_UpdatedAt: new Date(updatedAt),
    ...extra
  } as unknown as MJConversationEntity);

const stubEngine = (conversations: MJConversationEntity[], projects: MJProjectEntity[] = []) => ({
  Conversations: conversations,
  Projects: projects,
  GetSharedByInfo: () => null,
  CanEditConversation: ConversationEngine.prototype.CanEditConversation,
  CanMoveConversation: ConversationEngine.prototype.CanMoveConversation,
  GetProjectVisibilityTier: (): 'Private' | 'Shared' | 'Public' => 'Private',
  GetConversation: (id: string) => conversations.find(c => c.ID === id)
});

const render = (
  inputs: Record<string, unknown> = {},
  setup?: (c: ConversationListComponent) => void
) =>
  renderComponentFixture(ConversationListComponent, {
    imports: [CommonModule, FormsModule],
    declarations: [ConversationListComponent, StubNotificationBadgeComponent, StubShareDialogComponent],
    providers: [
      { provide: DialogService, useValue: {} },
      { provide: ActiveTasksService, useValue: { conversationIdsWithTasks$: { subscribe: () => {} } } },
      { provide: MJDialogService, useValue: {} },
    ],
    inputs: { environmentId: 'env1', currentUser, ...inputs },
    setup: (c) => {
      setup?.(c);
    },
  });

describe('ConversationListComponent (DOM) — search clear', () => {
  beforeEach(() => {
    vi.spyOn(ConversationListComponent.prototype, 'ngOnInit').mockImplementation(() => {});
  });

  it('shows no clear button while the search box is empty', () => {
    const f = render({}, (c) => {
      (c as unknown as { engine: unknown }).engine = stubEngine([]);
    });
    expect(query(f, '.search-clear')).toBeNull();
  });

  it('shows a clear button once the search box has text', () => {
    const f = render({}, (c) => {
      (c as unknown as { engine: unknown }).engine = stubEngine([]);
      c.searchQuery = 'budget';
    });
    f.detectChanges();
    expect(query(f, '.search-clear')).not.toBeNull();
  });

  it('clicking clear empties the search query and hides itself', () => {
    const f = render({}, (c) => {
      (c as unknown as { engine: unknown }).engine = stubEngine([]);
      c.searchQuery = 'budget';
    });
    f.detectChanges();
    (query(f, '.search-clear') as HTMLButtonElement).click();
    f.detectChanges();
    expect(f.componentInstance.searchQuery).toBe('');
    expect(query(f, '.search-clear')).toBeNull();
  });

  it('Escape in the search box clears the query', () => {
    const f = render({}, (c) => {
      (c as unknown as { engine: unknown }).engine = stubEngine([]);
      c.searchQuery = 'budget';
    });
    f.detectChanges();
    const input = query(f, '.search-input') as HTMLInputElement;
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    f.detectChanges();
    expect(f.componentInstance.searchQuery).toBe('');
  });
});

describe('ConversationListComponent (DOM) — top overflow menu sort & quick filter', () => {
  beforeEach(() => {
    vi.spyOn(ConversationListComponent.prototype, 'ngOnInit').mockImplementation(() => {});
  });

  const project = (id: string, name: string, description: string | null = null, parentId: string | null = null) =>
    ({ ID: id, Name: name, Description: description, ParentID: parentId, Icon: null, Color: null } as unknown as MJProjectEntity);

  // Alphabetical order (Alpha, Beta, Cedar) is the reverse of newest-first, so a
  // test that passes under one sort cannot pass under the other.
  const seeded = [
    conv('c1', 'Cedar', '2026-03-01'),
    conv('c2', 'Alpha', '2026-01-01'),
    conv('c3', 'Beta', '2026-02-01')
  ];

  const names = (list: MJConversationEntity[]) => list.map(c => c.Name);

  const renderSeeded = (
    setup?: (c: ConversationListComponent) => void,
    inputs: Record<string, unknown> = {}
  ) =>
    render(inputs, (c) => {
      (c as unknown as { engine: unknown }).engine = stubEngine(seeded);
      setup?.(c);
      (c as unknown as { rebuildGroups: () => void }).rebuildGroups();
    });

  const openHeaderMenu = (f: ReturnType<typeof render>) => {
    (query(f, '.btn-menu') as HTMLButtonElement).click();
    f.detectChanges();
  };

  it('does not render standalone Date/Name sort pills in the header', () => {
    const f = renderSeeded();
    expect(query(f, '.sort-row')).toBeNull();
    expect(queryAll(f, '.sort-btn')).toHaveLength(0);
  });

  it('renders Sort by Date and Sort by Name inside the top overflow menu with active checkmark', () => {
    const f = renderSeeded();
    openHeaderMenu(f);

    const sortDate = query(f, '[data-testid="header-menu-sort-date"]') as HTMLButtonElement;
    const sortName = query(f, '[data-testid="header-menu-sort-name"]') as HTMLButtonElement;
    expect(sortDate).not.toBeNull();
    expect(sortName).not.toBeNull();
    expect(sortDate.textContent).toContain('Sort by Date');
    expect(sortDate.textContent).toContain('Newest');
    expect(sortDate.getAttribute('aria-checked')).toBe('true');
    expect(sortDate.querySelector('.dropdown-check')).not.toBeNull();
    expect(sortName.textContent).toContain('Sort by Name');
    expect(sortName.getAttribute('aria-checked')).toBe('false');
    expect(sortName.querySelector('.dropdown-check')).toBeNull();
  });

  it('defaults to newest first', () => {
    const f = renderSeeded();
    expect(names(f.componentInstance.ungroupedConversations)).toEqual(['Cedar', 'Beta', 'Alpha']);
  });

  it('sorts A→Z when Sort by Name is clicked in the overflow menu and moves the checkmark', () => {
    const f = renderSeeded();
    openHeaderMenu(f);
    (query(f, '[data-testid="header-menu-sort-name"]') as HTMLButtonElement).click();
    f.detectChanges();

    expect(f.componentInstance.IsHeaderMenuOpen).toBe(false);
    expect(names(f.componentInstance.ungroupedConversations)).toEqual(['Alpha', 'Beta', 'Cedar']);

    openHeaderMenu(f);
    const sortDate = query(f, '[data-testid="header-menu-sort-date"]') as HTMLButtonElement;
    const sortName = query(f, '[data-testid="header-menu-sort-name"]') as HTMLButtonElement;
    expect(sortName.classList.contains('active')).toBe(true);
    expect(sortName.getAttribute('aria-checked')).toBe('true');
    expect(sortName.textContent).toContain('A–Z');
    expect(sortName.querySelector('.dropdown-check')).not.toBeNull();
    expect(sortName.querySelector('.fa-arrow-up-a-z')).not.toBeNull();
    expect(sortDate.querySelector('.dropdown-check')).toBeNull();
  });

  it('flips to Z→A when the active Sort by Name option is clicked again', () => {
    const f = renderSeeded();
    f.componentInstance.SetSort('name');
    f.componentInstance.SetSort('name');
    expect(names(f.componentInstance.ungroupedConversations)).toEqual(['Cedar', 'Beta', 'Alpha']);

    openHeaderMenu(f);
    const sortName = query(f, '[data-testid="header-menu-sort-name"]') as HTMLButtonElement;
    expect(sortName.textContent).toContain('Z–A');
    expect(sortName.querySelector('.dropdown-check')).not.toBeNull();
  });

  it('flips to oldest first when the active Sort by Date option is clicked again', () => {
    const f = renderSeeded();
    f.componentInstance.SetSort('date');
    expect(names(f.componentInstance.ungroupedConversations)).toEqual(['Alpha', 'Beta', 'Cedar']);

    openHeaderMenu(f);
    const sortDate = query(f, '[data-testid="header-menu-sort-date"]') as HTMLButtonElement;
    expect(sortDate.textContent).toContain('Oldest');
  });

  it('switching back to Date restores newest first rather than the last Date direction', () => {
    const f = renderSeeded();
    f.componentInstance.SetSort('date');   // date, now oldest first
    f.componentInstance.SetSort('name');   // name, A→Z
    f.componentInstance.SetSort('date');   // back to date
    expect(names(f.componentInstance.ungroupedConversations)).toEqual(['Cedar', 'Beta', 'Alpha']);
  });

  it('closes the top overflow menu on Escape and supports Arrow/Home/End keyboard navigation with role=group', async () => {
    const f = renderSeeded();
    const el = f.nativeElement as HTMLElement;
    document.body.appendChild(el);
    try {
      openHeaderMenu(f);
      await Promise.resolve();
      const menu = query(f, '.header-dropdown-menu') as HTMLElement;
      expect(menu).not.toBeNull();
      expect(menu.querySelector('[role="group"][aria-label="Sort by"]')).not.toBeNull();

      const sortDate = query(f, '[data-testid="header-menu-sort-date"]') as HTMLButtonElement;
      const sortName = query(f, '[data-testid="header-menu-sort-name"]') as HTMLButtonElement;
      expect(document.activeElement).toBe(sortDate);

      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      expect(document.activeElement).toBe(sortName);

      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      expect(document.activeElement).toBe(sortDate);

      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
      expect(document.activeElement).not.toBe(sortDate);

      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
      expect(document.activeElement).toBe(sortDate);

      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      f.detectChanges();
      await Promise.resolve();
      expect(query(f, '.header-dropdown-menu')).toBeNull();
      expect(document.activeElement).toBe(query(f, '.btn-menu'));
    } finally {
      el.remove();
    }
  });

  it('focuses and selects the main search input when Quick filter is clicked with showSearch=true', async () => {
    const f = renderSeeded();
    const el = f.nativeElement as HTMLElement;
    document.body.appendChild(el);
    try {
      openHeaderMenu(f);
      (query(f, '[data-testid="header-menu-quick-filter"]') as HTMLButtonElement).click();
      f.detectChanges();
      await Promise.resolve();

      expect(f.componentInstance.IsHeaderMenuOpen).toBe(false);
      expect(document.activeElement).toBe(query(f, '.search-input'));
    } finally {
      el.remove();
    }
  });

  it('sorts the pinned section and each folder, not just the ungrouped list', () => {
    const f = render({}, (c) => {
      (c as unknown as { engine: unknown }).engine = stubEngine(
        [
          conv('p1', 'Zulu', '2026-01-01', { IsPinned: true }),
          conv('p2', 'Alpha', '2026-03-01', { IsPinned: true }),
          conv('f1', 'Yankee', '2026-01-01', { ProjectID: 'proj1' }),
          conv('f2', 'Bravo', '2026-03-01', { ProjectID: 'proj1' })
        ],
        [project('proj1', 'Work')]
      );
      c.SetSort('name');
    });
    expect(names(f.componentInstance.pinnedConversations)).toEqual(['Alpha', 'Zulu']);
    expect(names(f.componentInstance.folderTree[0].conversations)).toEqual(['Bravo', 'Yankee']);
  });

  it('sorts conversations with no name last', () => {
    const f = render({}, (c) => {
      (c as unknown as { engine: unknown }).engine = stubEngine([
        conv('c1', '', '2026-01-01'),
        conv('c2', 'Alpha', '2026-02-01')
      ]);
      c.SetSort('name');
    });
    expect(names(f.componentInstance.ungroupedConversations)).toEqual(['Alpha', '']);
  });

  it('quick-filter matches projects (and their full subtrees) by name/description as well as conversations', () => {
    const f = render({}, (c) => {
      (c as unknown as { engine: unknown }).engine = stubEngine(
        [
          conv('c1', 'Slide deck', '2026-03-01', { ProjectID: 'p-board' }),
          conv('c1b', 'Board narrative', '2026-03-02', { ProjectID: 'p-board' }),
          conv('c1c', 'Appendix notes', '2026-03-01', { ProjectID: 'p-board-sub' }),
          conv('c2', 'Access review', '2026-02-01', { ProjectID: 'p-sec' }),
          conv('c3', 'Random chat', '2026-01-01')
        ],
        [
          project('p-board', 'Q1 Board Prep', 'ARR bridge'),
          project('p-board-sub', 'Financials', 'Subproject', 'p-board'),
          project('p-sec', 'Security Audit', 'SOC2 controls'),
          project('p-empty', 'Empty Launch', 'Upcoming')
        ]
      );
      (c as unknown as { rebuildGroups: () => void }).rebuildGroups();
    });
    f.detectChanges();

    const typeInSearch = (value: string) => {
      const input = query(f, '.search-input') as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      f.detectChanges();
    };

    // Filter by parent project name — matching project, all its chats, and nested subproject remain visible
    typeInSearch('Board');
    const visibleFolders = queryAll(f, '.folder-row').map(el => el.textContent?.trim() ?? '');
    expect(visibleFolders).toHaveLength(2);
    expect(visibleFolders[0]).toContain('Q1 Board Prep');
    expect(visibleFolders[1]).toContain('Financials');
    const visibleConvNames = queryAll(f, '.conversation-item').map(el => el.textContent?.trim() ?? '');
    expect(visibleConvNames).toHaveLength(3);
    expect(query(f, '.folders-section .section-count-pill')?.textContent?.trim()).toBe('1');

    // Empty project is also findable by its name
    typeInSearch('Empty Launch');
    expect(queryAll(f, '.folder-row').map(el => el.textContent?.trim() ?? '')).toEqual([expect.stringContaining('Empty Launch')]);

    // Non-matching query displays the empty filter state
    typeInSearch('zzzz-no-match');
    expect(query(f, '[data-testid="filter-empty-state"]')).not.toBeNull();
  });

  it('opens collapsible quick-filter bar from the top menu when showSearch=false, filters live, and restores focus on close', async () => {
    const f = renderSeeded(undefined, { showSearch: false });
    const el = f.nativeElement as HTMLElement;
    document.body.appendChild(el);
    try {
      expect(query(f, '[data-testid="quick-filter-bar"]')).toBeNull();

      openHeaderMenu(f);
      (query(f, '[data-testid="header-menu-quick-filter"]') as HTMLButtonElement).click();
      f.detectChanges();
      await Promise.resolve();

      expect(query(f, '[data-testid="quick-filter-bar"]')).not.toBeNull();
      const input = query(f, '[data-testid="quick-filter-input"]') as HTMLInputElement;
      expect(input).not.toBeNull();
      expect(document.activeElement).toBe(input);

      // Typing filters conversations live
      input.value = 'Alpha';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      f.detectChanges();
      expect(queryAll(f, '.conversation-item')).toHaveLength(1);
      expect(query(f, '.conversation-item')?.textContent).toContain('Alpha');

      // First click on clear button clears text while keeping bar open
      (query(f, '[data-testid="quick-filter-clear"]') as HTMLButtonElement).click();
      f.detectChanges();
      expect(f.componentInstance.SearchQuery).toBe('');
      expect(query(f, '[data-testid="quick-filter-bar"]')).not.toBeNull();

      // Second click on clear button closes the collapsible bar and restores focus to the menu button
      (query(f, '[data-testid="quick-filter-clear"]') as HTMLButtonElement).click();
      f.detectChanges();
      await Promise.resolve();
      expect(query(f, '[data-testid="quick-filter-bar"]')).toBeNull();
      expect(document.activeElement).toBe(query(f, '.btn-menu'));

      // Re-open, type, and press Escape twice: first clears, second closes and restores focus
      openHeaderMenu(f);
      (query(f, '[data-testid="header-menu-quick-filter"]') as HTMLButtonElement).click();
      f.detectChanges();
      await Promise.resolve();
      const inputAgain = query(f, '[data-testid="quick-filter-input"]') as HTMLInputElement;
      inputAgain.value = 'Beta';
      inputAgain.dispatchEvent(new Event('input', { bubbles: true }));
      f.detectChanges();

      inputAgain.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      f.detectChanges();
      expect(f.componentInstance.SearchQuery).toBe('');
      expect(query(f, '[data-testid="quick-filter-bar"]')).not.toBeNull();

      inputAgain.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      f.detectChanges();
      await Promise.resolve();
      expect(query(f, '[data-testid="quick-filter-bar"]')).toBeNull();
      expect(document.activeElement).toBe(query(f, '.btn-menu'));
    } finally {
      el.remove();
    }
  });
});
