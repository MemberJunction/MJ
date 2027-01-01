import { describe, it, expect, vi, afterEach } from 'vitest';
import { MJProjectPillController } from '../dom/project-pill.controller.js';
import { MJProjectCardController } from '../dom/project-card.controller.js';
import { ProjectItemModel, ProjectSummaryModel } from '../project-ux-core.js';

const sampleProject: ProjectSummaryModel = {
  ID: '10000000-0000-4000-8000-000000000001',
  ParentID: null,
  Name: 'Q1 Board Prep',
  Description: 'Board package & financial narrative',
  Instructions: 'Highlight ARR growth and gross margin expansion.',
  Color: 'blue',
  Icon: 'fa-solid fa-rocket',
  IsArchived: false,
  OwnerUserID: 'U1',
  Visibility: 'Shared',
  EffectivePermission: 'Owner',
  MemberCount: 4,
  Members: [
    { ID: 'm1', PrincipalType: 'User', PrincipalID: 'U1', DisplayName: 'Amith', Initials: 'AN', PermissionLevel: 'Owner', Status: 'Approved', IsOwner: true },
    { ID: 'm2', PrincipalType: 'User', PrincipalID: 'U2', DisplayName: 'Elena', Initials: 'ER', PermissionLevel: 'Edit', Status: 'Approved' },
  ],
  ChildCount: 2,
  TotalItemCount: 2,
  SectionCounts: [
    { Section: 'docs', Label: 'Docs & Artifacts', Icon: 'fa-regular fa-file-lines', Count: 1 },
    { Section: 'views-queries', Label: 'Views & Queries', Icon: 'fa-solid fa-chart-line', Count: 1 },
  ],
};

const sampleItems: ProjectItemModel[] = [
  {
    LinkID: 'L1',
    ProjectID: sampleProject.ID,
    EntityID: 'E1',
    EntityName: 'MJ: Artifacts',
    EntityDisplayName: 'Artifacts',
    EntityIcon: 'fa-regular fa-file-lines',
    ApplicationID: 'A1',
    ApplicationName: 'Library',
    ApplicationIcon: 'fa-solid fa-book-open',
    RecordID: 'R1',
    DisplayTitle: 'Q1 Narrative Doc',
    LinkSource: 'record-link',
    LinkTypeID: null,
    LinkTypeName: 'Deliverable',
    LinkTypeIcon: null,
    LinkTypeColor: null,
    IsPinned: true,
    SortOrder: 10,
    Notes: null,
    CoreSection: 'docs',
  },
  {
    LinkID: 'L2',
    ProjectID: sampleProject.ID,
    EntityID: 'E2',
    EntityName: 'MJ: Queries',
    EntityDisplayName: 'Queries',
    EntityIcon: 'fa-solid fa-database',
    ApplicationID: 'A2',
    ApplicationName: 'Data Explorer',
    ApplicationIcon: 'fa-solid fa-chart-line',
    RecordID: 'R2',
    DisplayTitle: 'Q1 Margin SQL Query',
    LinkSource: 'record-link',
    LinkTypeID: null,
    LinkTypeName: 'Source',
    LinkTypeIcon: null,
    LinkTypeColor: null,
    IsPinned: false,
    SortOrder: 20,
    Notes: null,
    CoreSection: 'views-queries',
  },
];

describe('L1 DOM Project Controllers', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('MJProjectPillController renders pill, opens/closes hover card, and fires callbacks', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onOpen = vi.fn();
    const onUnlink = vi.fn();

    const ctrl = new MJProjectPillController(host, {
      Project: sampleProject,
      ShowUnlinkButton: true,
      OnOpenHub: onOpen,
      OnUnlink: onUnlink,
    });

    const pillBtn = host.querySelector<HTMLButtonElement>('.mj-proj-pill');
    expect(pillBtn?.textContent).toContain('Q1 Board Prep');

    ctrl.ShowHoverCard();
    const hoverCard = document.body.querySelector('.mj-proj-hover-card');
    expect(hoverCard).not.toBeNull();
    expect(hoverCard?.textContent).toContain('AI Instructions');
    expect(hoverCard?.textContent).toContain('Docs & Artifacts');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(document.body.querySelector('.mj-proj-hover-card')).toBeNull();

    host.querySelector<HTMLButtonElement>('.mj-proj-pill__unlink')?.click();
    expect(onUnlink).toHaveBeenCalledWith(sampleProject);

    pillBtn?.click();
    expect(onOpen).toHaveBeenCalledWith(sampleProject);

    ctrl.Destroy();
  });

  it('MJProjectCardController renders rich and mini-hub densities with interactive tabs', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onOpenProject = vi.fn();
    const onOpenItem = vi.fn();

    const ctrl = new MJProjectCardController(host, {
      Project: sampleProject,
      Density: 'rich',
      ShowPinToggle: true,
      OnOpenProject: onOpenProject,
    });

    expect(host.querySelector('.mj-proj-card__title')?.textContent).toBe('Q1 Board Prep');
    expect(host.querySelectorAll('.mj-proj-avatar').length).toBe(3); // 2 avatars + "+1"

    ctrl.Update({
      Density: 'mini-hub',
      Items: sampleItems,
      OnOpenItem: onOpenItem,
    });

    expect(host.querySelectorAll('.mj-proj-minihub__row').length).toBe(2);
    const tabs = host.querySelectorAll<HTMLButtonElement>('.mj-proj-minihub__tab');
    expect(tabs.length).toBe(3); // All, Docs & Artifacts, Views & Queries

    tabs[2]?.click(); // Views & Queries tab
    const filteredRows = host.querySelectorAll<HTMLButtonElement>('.mj-proj-minihub__row');
    expect(filteredRows.length).toBe(1);
    expect(filteredRows[0]?.textContent).toContain('Q1 Margin SQL Query');

    filteredRows[0]?.click();
    expect(onOpenItem).toHaveBeenCalledWith(sampleItems[1]);

    ctrl.Destroy();
  });

  it('sanitizes malicious Project.Icon payloads with zero XSS injection across pill, hover card, rich card, and mini-hub', () => {
    const hostileProject: ProjectSummaryModel = {
      ...sampleProject,
      Icon: 'fa-rocket"><img src=x onerror=alert(1)>',
    };

    const pillHost = document.createElement('div');
    document.body.appendChild(pillHost);
    const pillCtrl = new MJProjectPillController(pillHost, { Project: hostileProject });
    pillCtrl.ShowHoverCard();
    expect(document.body.querySelectorAll('img').length).toBe(0);
    expect(document.body.querySelector('.mj-proj-hover-card i')?.className).toBe('fa-solid fa-layer-group');
    pillCtrl.Destroy();

    const cardHost = document.createElement('div');
    document.body.appendChild(cardHost);
    const cardCtrl = new MJProjectCardController(cardHost, { Project: hostileProject, Density: 'rich' });
    expect(cardHost.querySelectorAll('img').length).toBe(0);
    expect(cardHost.querySelector('.mj-proj-icon-box i')?.className).toBe('fa-solid fa-layer-group');

    cardCtrl.Update({ Density: 'mini-hub', Items: sampleItems });
    expect(cardHost.querySelectorAll('img').length).toBe(0);
    expect(cardHost.querySelector('.mj-proj-icon-box i')?.className).toBe('fa-solid fa-layer-group');
    cardCtrl.Destroy();
  });
});
