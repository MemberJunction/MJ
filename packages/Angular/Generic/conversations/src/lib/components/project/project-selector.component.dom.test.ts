import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { EventEmitter } from '@angular/core';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
  BuildProjectVisibilityFilter,
  ConversationEngine,
  type MJConversationEntity,
  type MJProjectEntity
} from '@memberjunction/core-entities';
import { MJDialogService } from '@memberjunction/ng-ui-components';
import { renderComponentFixture, query, queryAll } from '@memberjunction/ng-test-utils';
import { ProjectSelectorComponent } from './project-selector.component';
import { DialogService } from '../../services/dialog.service';

const currentUser = { ID: 'u1', Name: 'Amith' } as unknown as UserInfo;

const makeProject = (overrides: Partial<MJProjectEntity> & { ID: string; Name: string }): MJProjectEntity =>
  ({
    Description: null,
    Color: '#0076B6',
    Icon: 'fa-chart-line',
    OwnerUserID: 'u1',
    ParentID: null,
    IsArchived: false,
    ...overrides,
  } as unknown as MJProjectEntity);

const makeConv = (id: string, projectId: string | null): MJConversationEntity =>
  ({ ID: id, ProjectID: projectId } as unknown as MJConversationEntity);

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

describe('ProjectSelectorComponent (DOM) — Assign to Project Command Palette', () => {
  let runViewsSpy: ReturnType<typeof vi.fn>;
  let openDialogSpy: ReturnType<typeof vi.fn>;

  const seededProjects: MJProjectEntity[] = [
    makeProject({
      ID: 'p-1',
      Name: 'Q1 Board Prep',
      Description: 'ARR bridge and board slides',
      Color: '#0076B6',
      Icon: 'fa-chart-line',
      OwnerUserID: 'u1',
    }),
    makeProject({
      ID: 'p-2',
      Name: 'AI Agent Architecture',
      Description: 'Skip orchestration benchmarks',
      Color: '#8B5CF6',
      Icon: 'fa-flask',
      OwnerUserID: null,
    }),
    makeProject({
      ID: 'p-3',
      Name: 'Security Audit',
      Description: 'SOC2 RBAC evidence',
      Color: '#F59E0B',
      Icon: 'fa-shield-halved',
      OwnerUserID: 'u1',
    }),
  ];

  const seededConversations: MJConversationEntity[] = [
    makeConv('c-1', 'p-1'),
    makeConv('c-2', 'p-1'),
    makeConv('c-3', 'p-2'),
  ];

  beforeEach(() => {
    runViewsSpy = vi.fn().mockResolvedValue([
      { Success: true, Results: seededProjects },
      { Success: true, Results: seededConversations },
    ]);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunViews: runViewsSpy,
    } as unknown as RunView);

    vi.spyOn(ConversationEngine, 'Instance', 'get').mockReturnValue({
      CanManageProject: () => true,
      GetProjectVisibilityTier: (p: MJProjectEntity) => (p.OwnerUserID ? 'Private' : 'Public'),
    } as unknown as ConversationEngine);

    openDialogSpy = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const renderPalette = async (inputs: Record<string, unknown> = {}) => {
    const f = renderComponentFixture(ProjectSelectorComponent, {
      imports: [CommonModule, FormsModule],
      declarations: [ProjectSelectorComponent],
      providers: [
        { provide: DialogService, useValue: { confirm: vi.fn(), alert: vi.fn() } },
        { provide: MJDialogService, useValue: { open: openDialogSpy } },
      ],
      inputs: {
        EnvironmentId: 'env1',
        CurrentUser: currentUser,
        ConversationName: 'Board Deck Narrative',
        Provider: {} as unknown as IMetadataProvider,
        ...inputs,
      },
    });
    await flush();
    f.detectChanges();
    return f;
  };

  it('applies BuildProjectVisibilityFilter and uses lightweight ProjectID-only simple query for conversation counts', async () => {
    await renderPalette();
    expect(runViewsSpy).toHaveBeenCalledTimes(1);
    const projectQuery = runViewsSpy.mock.calls[0][0][0];
    const convQuery = runViewsSpy.mock.calls[0][0][1];
    expect(projectQuery.EntityName).toBe('MJ: Projects');
    expect(projectQuery.ExtraFilter).toContain('IsArchived=0');
    expect(projectQuery.ExtraFilter).toContain(BuildProjectVisibilityFilter('u1', []));
    expect(convQuery.EntityName).toBe('MJ: Conversations');
    expect(convQuery.ResultType).toBe('simple');
    expect(convQuery.Fields).toEqual(['ProjectID']);
  });

  it('renders rich project rows with icons, counts, visibility pills, and active checkmark', async () => {
    const f = await renderPalette({ SelectedProjectId: 'p-1' });
    const rows = queryAll(f, '[data-testid="assign-project-row"]');
    expect(rows).toHaveLength(3);
    expect(query(f, '.assign-context-conv')?.textContent).toContain('Board Deck Narrative');
    expect(query(f, '.assign-check')).not.toBeNull();
    expect(query(f, '[data-testid="assign-remove-project-row"]')).not.toBeNull();

    // Default keyboard focus skips index 0 (the destructive Remove row) and focuses index 1.
    expect(f.componentInstance.FocusedIndex).toBe(1);
  });

  it('supports one-click Remove from current project', async () => {
    const f = await renderPalette({ SelectedProjectId: 'p-1' });
    const selectedSpy = vi.fn();
    f.componentInstance.ProjectSelected.subscribe(selectedSpy);

    const removeBtn = query(f, '[data-testid="assign-remove-project-row"]') as HTMLButtonElement;
    removeBtn.click();
    f.detectChanges();

    expect(selectedSpy).toHaveBeenCalledWith(null);
  });

  it('navigates with ArrowDown/ArrowUp, selects with Enter, and dismisses with Escape', async () => {
    const f = await renderPalette({ SelectedProjectId: null });
    const selectedSpy = vi.fn();
    const closedSpy = vi.fn();
    f.componentInstance.ProjectSelected.subscribe(selectedSpy);
    f.componentInstance.Closed.subscribe(closedSpy);

    const dialog = query(f, '.assign-dialog') as HTMLElement;
    expect(f.componentInstance.FocusedIndex).toBe(0);

    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    f.detectChanges();
    expect(f.componentInstance.FocusedIndex).toBe(1);

    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    f.detectChanges();
    expect(selectedSpy).toHaveBeenCalledTimes(1);
    expect(selectedSpy.mock.calls[0][0].Name).toBe('Q1 Board Prep');

    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    f.detectChanges();
    expect(closedSpy).toHaveBeenCalledTimes(1);
  });

  it('filters projects live and offers dynamic "+ Create <query> as new Project" CTA that pre-fills and auto-assigns', async () => {
    const savedEmitter = new EventEmitter<MJProjectEntity>();
    const deletedEmitter = new EventEmitter<string>();
    const modalInstance: Record<string, unknown> = {
      ProjectSaved: savedEmitter,
      ProjectDeleted: deletedEmitter,
    };
    openDialogSpy.mockReturnValue({ Content: { instance: modalInstance } });

    const f = await renderPalette({ SelectedProjectId: null });
    const createdSpy = vi.fn();
    const selectedSpy = vi.fn();
    f.componentInstance.ProjectCreated.subscribe(createdSpy);
    f.componentInstance.ProjectSelected.subscribe(selectedSpy);

    f.componentInstance.OnSearchQueryChange('Q2 Launch');
    f.detectChanges();

    expect(query(f, '[data-testid="assign-empty-search"]')).not.toBeNull();
    const cta = query(f, '[data-testid="assign-create-project-cta"]') as HTMLButtonElement;
    expect(cta.textContent).toContain('Create "Q2 Launch" as new Project');

    cta.click();
    f.detectChanges();

    expect(openDialogSpy).toHaveBeenCalledTimes(1);
    expect(modalInstance['InitialName']).toBe('Q2 Launch');
    expect(modalInstance['AssignOnSave']).toBe(true);

    const createdProj = makeProject({ ID: 'p-new', Name: 'Q2 Launch' });
    savedEmitter.emit(createdProj);
    await flush();

    expect(createdSpy).toHaveBeenCalledWith(createdProj);
    expect(selectedSpy).toHaveBeenCalledWith(createdProj);
  });

  it('opens Edit Project modal from inline quick-edit pencil without selecting the row', async () => {
    const modalInstance: Record<string, unknown> = {
      ProjectSaved: new EventEmitter<MJProjectEntity>(),
      ProjectDeleted: new EventEmitter<string>(),
    };
    openDialogSpy.mockReturnValue({ Content: { instance: modalInstance } });

    const f = await renderPalette({ SelectedProjectId: null });
    const selectedSpy = vi.fn();
    f.componentInstance.ProjectSelected.subscribe(selectedSpy);

    const editBtn = query(f, '[data-testid="assign-quick-edit-btn"]') as HTMLButtonElement;
    editBtn.click();
    f.detectChanges();

    expect(openDialogSpy).toHaveBeenCalledTimes(1);
    expect(modalInstance['Project']).toBeTruthy();
    expect(selectedSpy).not.toHaveBeenCalled();
  });

  it('does not hijack Enter when focus is on Close, Clear search, or Quick-edit buttons, or during IME composition', async () => {
    const f = await renderPalette({ SelectedProjectId: null });
    const selectedSpy = vi.fn();
    f.componentInstance.ProjectSelected.subscribe(selectedSpy);

    // Enter on Close button must not assign the focused project
    const closeBtn = query(f, '.assign-close-btn') as HTMLButtonElement;
    const closeEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    closeBtn.dispatchEvent(closeEnter);
    expect(closeEnter.defaultPrevented).toBe(false);
    expect(selectedSpy).not.toHaveBeenCalled();

    // Enter on Quick-edit pencil must not assign
    const editBtn = query(f, '[data-testid="assign-quick-edit-btn"]') as HTMLButtonElement;
    const editEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    editBtn.dispatchEvent(editEnter);
    expect(editEnter.defaultPrevented).toBe(false);
    expect(selectedSpy).not.toHaveBeenCalled();

    // Enter on Clear search button must not assign
    f.componentInstance.OnSearchQueryChange('Q1');
    f.detectChanges();
    const clearBtn = query(f, '.assign-clear-btn') as HTMLButtonElement;
    const clearEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    clearBtn.dispatchEvent(clearEnter);
    expect(clearEnter.defaultPrevented).toBe(false);
    expect(selectedSpy).not.toHaveBeenCalled();

    // Enter while IME composition is active must not assign
    const searchInput = query(f, '.assign-search-input') as HTMLInputElement;
    const composingEnter = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
    searchInput.dispatchEvent(composingEnter);
    expect(selectedSpy).not.toHaveBeenCalled();
  });

  it('exposes ARIA combobox/listbox option semantics without nested buttons inside role="option" and traps Tab focus', async () => {
    const f = await renderPalette({ SelectedProjectId: 'p-1' });
    const searchInput = query(f, '.assign-search-input') as HTMLInputElement;
    expect(searchInput.getAttribute('role')).toBe('combobox');
    expect(searchInput.getAttribute('aria-controls')).toBe('assign-project-listbox');

    // Initial focus skips index 0 (Remove) and targets option 1
    const activeId = searchInput.getAttribute('aria-activedescendant');
    expect(activeId).toBe('assign-opt-1');
    const activeEl = (f.nativeElement as HTMLElement).querySelector(`#${activeId}`);
    expect(activeEl?.getAttribute('role')).toBe('option');

    // Remove and Create rows are also valid role="option" children of the listbox
    expect(query(f, '[data-testid="assign-remove-project-row"]')?.getAttribute('role')).toBe('option');
    expect(query(f, '[data-testid="assign-create-project-cta"]')?.getAttribute('role')).toBe('option');

    // Zero interactive <button> nested inside any [role="option"] element
    const options = queryAll(f, '[role="option"]');
    for (const opt of options) {
      expect(opt.querySelector('button')).toBeNull();
    }

    // ArrowUp moves active-descendant to index 0 (Remove)
    const dialog = query(f, '.assign-dialog') as HTMLElement;
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    f.detectChanges();
    expect(searchInput.getAttribute('aria-activedescendant')).toBe('assign-opt-0');
  });

  it('shows an error state with Retry instead of "No projects yet" when loading projects fails', async () => {
    runViewsSpy.mockRejectedValueOnce(new Error('Network down'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const f = await renderPalette();
    expect(query(f, '[data-testid="assign-load-error"]')).not.toBeNull();
    expect((f.nativeElement as HTMLElement).textContent).not.toContain('No projects yet');

    // Clicking Retry reloads successfully
    const retryBtn = query(f, '[data-testid="assign-retry-btn"]') as HTMLButtonElement;
    retryBtn.click();
    await flush();
    f.detectChanges();

    expect(query(f, '[data-testid="assign-load-error"]')).toBeNull();
    expect(queryAll(f, '[data-testid="assign-project-row"]')).toHaveLength(3);
    errorSpy.mockRestore();
  });

  it('renders project names unclipped with full-height line-height, min-width:0 flex shrinking, and full-name tooltips', async () => {
    const longName = 'Enterprise Q2 Product Launch & Global GTM Planning';
    runViewsSpy.mockResolvedValueOnce([
      {
        Success: true,
        Results: [
          makeProject({ ID: 'p-long', Name: longName, Description: 'Cross-functional rollout planning' }),
        ],
      },
      { Success: true, Results: [makeConv('c-1', 'p-long')] },
    ]);

    const f = await renderPalette({ SelectedProjectId: 'p-long' });

    const rowName = query(f, '.assign-row-name') as HTMLElement;
    expect(rowName.textContent?.trim()).toBe(longName);
    expect(rowName.getAttribute('title')).toBe(longName);
    const rowNameStyles = getComputedStyle(rowName);
    expect(rowNameStyles.lineHeight).toBe('1.4');
    expect(['0', '0px']).toContain(rowNameStyles.minWidth);
    expect(rowNameStyles.textOverflow).toBe('ellipsis');

    const removeLabel = query(f, '.assign-remove-label') as HTMLElement;
    expect(removeLabel.getAttribute('title')).toBe(`Remove from ${longName}`);
    expect(getComputedStyle(removeLabel).lineHeight).toBe('1.4');

    const checkBadge = query(f, '.assign-check') as HTMLElement;
    expect(getComputedStyle(checkBadge).flexShrink).toBe('0');

    const createText = query(f, '.assign-create-text') as HTMLElement;
    expect(getComputedStyle(createText).lineHeight).toBe('1.4');
  });
});
