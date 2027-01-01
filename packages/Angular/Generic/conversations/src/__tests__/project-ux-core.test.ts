import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  PROJECT_SEMANTIC_COLORS,
  PROJECT_CURATED_ICONS,
  PROJECT_PERMISSION_LEVELS,
  ResolveProjectColorKey,
  GetProjectColorClass,
  GetProjectColorHex,
  NormalizeProjectIcon,
  ProjectIdsEqual,
  FilterAndSortProjects,
  BuildProjectPickerItems,
  GetInitialPickerFocusIndex,
  MovePickerFocusIndex,
  ClampPickerFocusIndex,
  FormatProjectCountBreakdown,
  FormatVisibilitySummary,
  GetMemberInitials,
  IsValidShareEmail,
  FormatCreateProjectCta,
  type ProjectSummaryModel,
} from '../lib/utils/project-ux-core';

const sampleProjects: ProjectSummaryModel[] = [
  {
    ID: 'p-1',
    Name: 'Q1 Board Prep',
    Description: 'ARR bridge, net retention cohort analysis, and executive slides',
    Color: '#0076B6',
    Icon: 'fa-chart-line',
    Visibility: 'Shared',
    OwnerUserID: 'u-1',
    ConversationCount: 3,
    ChildProjectCount: 1,
    CanManage: true,
    SharedPrincipalCount: 2,
  },
  {
    ID: 'p-2',
    Name: 'AI Agent Architecture',
    Description: 'Skip orchestration and tool-calling benchmarks',
    Color: 'violet',
    Icon: 'fa-flask',
    Visibility: 'Public',
    OwnerUserID: null,
    ConversationCount: 2,
    CanManage: true,
  },
  {
    ID: 'p-3',
    Name: 'Security Audit',
    Description: 'SOC2 Type II RBAC checks and evidence binder',
    Color: '#FFC107',
    Icon: 'fa-shield-halved',
    Visibility: 'Private',
    OwnerUserID: 'u-1',
    ConversationCount: 1,
    CanManage: true,
  },
  {
    ID: 'p-4',
    Name: 'Archived Legacy',
    Description: 'Should be filtered out',
    Color: '#64748B',
    Icon: 'fa-folder',
    Visibility: 'Private',
    OwnerUserID: 'u-1',
    ConversationCount: 5,
    CanManage: true,
    IsArchived: true,
  },
];

describe('project-ux-core (L0 purity & catalogs)', () => {
  it('stays strictly L0 with zero Angular, MJ, or DOM imports', () => {
    const source = readFileSync(resolve(__dirname, '../lib/utils/project-ux-core.ts'), 'utf8');
    expect(source).not.toMatch(/from\s+['"]@angular\//);
    expect(source).not.toMatch(/from\s+['"]@memberjunction\//);
    expect(source).not.toMatch(/\b(document|window|HTMLElement)\b/);
  });

  it('exposes 8 curated semantic colors, 16 FA6 icons, and 3 permission levels', () => {
    expect(PROJECT_SEMANTIC_COLORS).toHaveLength(8);
    expect(PROJECT_CURATED_ICONS).toHaveLength(16);
    expect(PROJECT_PERMISSION_LEVELS.map((l) => l.Value)).toEqual(['View', 'Edit', 'Owner']);
  });
});

describe('ResolveProjectColorKey / GetProjectColorClass / GetProjectColorHex', () => {
  it('resolves semantic keys directly', () => {
    expect(ResolveProjectColorKey('emerald')).toBe('emerald');
    expect(ResolveProjectColorKey('VIOLET')).toBe('violet');
    expect(GetProjectColorClass('amber')).toBe('mj-proj-color-amber');
  });

  it('resolves legacy MJ hex palette colors to semantic keys', () => {
    expect(ResolveProjectColorKey('#0076B6')).toBe('blue');
    expect(ResolveProjectColorKey('#3F51B5')).toBe('indigo');
    expect(ResolveProjectColorKey('#9C27B0')).toBe('violet');
    expect(ResolveProjectColorKey('#4CAF50')).toBe('emerald');
    expect(ResolveProjectColorKey('#009688')).toBe('teal');
    expect(ResolveProjectColorKey('#FFC107')).toBe('amber');
    expect(ResolveProjectColorKey('#F44336')).toBe('rose');
    expect(ResolveProjectColorKey('#607D8B')).toBe('slate');
  });

  it('classifies arbitrary hex colors and falls back safely on invalid/empty values', () => {
    expect(ResolveProjectColorKey('#d02040')).toBe('rose');
    expect(ResolveProjectColorKey('#22aa55')).toBe('emerald');
    expect(ResolveProjectColorKey('#888888')).toBe('slate');
    expect(ResolveProjectColorKey('#36f')).toBe('blue');
    expect(ResolveProjectColorKey(null)).toBe('blue');
    expect(ResolveProjectColorKey('')).toBe('blue');
    expect(ResolveProjectColorKey('not-a-color')).toBe('blue');
  });

  it('round-trips canonical hexes cleanly', () => {
    for (const c of PROJECT_SEMANTIC_COLORS) {
      expect(ResolveProjectColorKey(GetProjectColorHex(c.Key))).toBe(c.Key);
    }
  });
});

describe('NormalizeProjectIcon & ProjectIdsEqual', () => {
  it('normalizes valid FA icon tokens and strips style prefixes', () => {
    expect(NormalizeProjectIcon('fa-rocket')).toBe('fa-rocket');
    expect(NormalizeProjectIcon('fa-solid fa-chart-line')).toBe('fa-chart-line');
    expect(NormalizeProjectIcon('fas fa-shield-halved')).toBe('fa-shield-halved');
    expect(NormalizeProjectIcon(null)).toBe('fa-folder');
    expect(NormalizeProjectIcon('   ', 'fa-rocket')).toBe('fa-rocket');
    expect(NormalizeProjectIcon('bad icon<script>', 'fa-rocket')).toBe('fa-rocket');
  });

  it('compares UUIDs case-insensitively', () => {
    expect(ProjectIdsEqual('ABC-123', 'abc-123')).toBe(true);
    expect(ProjectIdsEqual('abc', 'def')).toBe(false);
    expect(ProjectIdsEqual(null, 'abc')).toBe(false);
  });
});

describe('FilterAndSortProjects', () => {
  it('excludes archived projects and sorts alphabetically when query is blank', () => {
    const result = FilterAndSortProjects(sampleProjects, '');
    expect(result.map((p) => p.ID)).toEqual(['p-2', 'p-1', 'p-3']);
  });

  it('ranks exact and prefix name matches ahead of substring and description matches', () => {
    const extra: ProjectSummaryModel[] = [
      { ...sampleProjects[0], ID: 'desc-match', Name: 'Zeta Ops', Description: 'Contains board notes' },
      { ...sampleProjects[0], ID: 'sub-match', Name: 'My Board Plan', Description: '' },
      { ...sampleProjects[0], ID: 'prefix-match', Name: 'Boardroom', Description: '' },
      { ...sampleProjects[0], ID: 'exact-match', Name: 'Board', Description: '' },
    ];
    const result = FilterAndSortProjects(extra, 'board');
    expect(result.map((p) => p.ID)).toEqual(['exact-match', 'prefix-match', 'sub-match', 'desc-match']);
  });
});

describe('BuildProjectPickerItems & keyboard navigation math', () => {
  it('prepends a remove row when assigned and query is empty, and skips it for initial focus', () => {
    const items = BuildProjectPickerItems(sampleProjects, '', 'p-1', true);
    expect(items[0].Kind).toBe('remove');
    expect(items[items.length - 1].Kind).toBe('create');
    expect(GetInitialPickerFocusIndex(items)).toBe(1);

    const projectItems = items.filter((i) => i.Kind === 'project');
    expect(projectItems).toHaveLength(3);
    const current = projectItems.find((i) => i.Kind === 'project' && i.IsCurrent);
    expect(current && current.Kind === 'project' ? current.Project.ID : null).toBe('p-1');
  });

  it('omits the remove row while typing a search query and computes exact-match flag on create CTA', () => {
    const nonExact = BuildProjectPickerItems(sampleProjects, 'Q2 Launch', 'p-1', true);
    expect(nonExact.map((i) => i.Kind)).toEqual(['create']);
    expect(nonExact[0].Kind === 'create' && nonExact[0].IsExactMatch).toBe(false);
    expect(GetInitialPickerFocusIndex(nonExact)).toBe(0);

    const exact = BuildProjectPickerItems(sampleProjects, 'q1 board prep', 'p-1', true);
    const createItem = exact[exact.length - 1];
    expect(createItem.Kind).toBe('create');
    expect(createItem.Kind === 'create' && createItem.IsExactMatch).toBe(true);
  });

  it('wraps ArrowDown and ArrowUp navigation cleanly and clamps after filtering', () => {
    expect(MovePickerFocusIndex(0, 1, 4)).toBe(1);
    expect(MovePickerFocusIndex(3, 1, 4)).toBe(0);
    expect(MovePickerFocusIndex(0, -1, 4)).toBe(3);
    expect(MovePickerFocusIndex(-1, 1, 4)).toBe(0);
    expect(MovePickerFocusIndex(-1, -1, 4)).toBe(3);
    expect(MovePickerFocusIndex(0, 1, 0)).toBe(-1);

    expect(ClampPickerFocusIndex(5, 2)).toBe(1);
    expect(ClampPickerFocusIndex(-2, 2)).toBe(0);
    expect(ClampPickerFocusIndex(0, 0)).toBe(-1);
  });
});

describe('Formatters & validators', () => {
  it('formats conversation and subproject count breakdowns cleanly', () => {
    expect(FormatProjectCountBreakdown(0)).toBe('0 chats');
    expect(FormatProjectCountBreakdown(1)).toBe('1 chat');
    expect(FormatProjectCountBreakdown(4)).toBe('4 chats');
    expect(FormatProjectCountBreakdown(3, 1)).toBe('3 chats · 1 subproject');
    expect(FormatProjectCountBreakdown(2, 3)).toBe('2 chats · 3 subprojects');
  });

  it('formats Private, Shared, and Public visibility summaries', () => {
    expect(FormatVisibilitySummary('Private')).toMatchObject({
      PillLabel: 'Private',
      IconClass: 'fa-lock',
      IsSharedStyle: false,
    });
    const shared = FormatVisibilitySummary('Shared', 3);
    expect(shared.PillLabel).toBe('Shared');
    expect(shared.IconClass).toBe('fa-users');
    expect(shared.IsSharedStyle).toBe(true);
    expect(shared.Tooltip).toContain('3 people & roles');

    const pub = FormatVisibilitySummary('Public');
    expect(pub.PillLabel).toBe('Public');
    expect(pub.IconClass).toBe('fa-globe');
    expect(pub.IsSharedStyle).toBe(true);
  });

  it('derives clean member initials, validates share emails, and formats create CTA', () => {
    expect(GetMemberInitials('Amith Nagarajan')).toBe('AN');
    expect(GetMemberInitials('sarah.chen@example.com')).toBe('SC');
    expect(GetMemberInitials('Admin')).toBe('AD');
    expect(GetMemberInitials('')).toBe('?');

    expect(IsValidShareEmail('user@example.com')).toBe(true);
    expect(IsValidShareEmail('not-an-email')).toBe(false);
    expect(IsValidShareEmail('')).toBe(false);

    expect(FormatCreateProjectCta('Q2 Launch', false)).toBe('Create "Q2 Launch" as new Project');
    expect(FormatCreateProjectCta('Q1 Board Prep', true)).toBe('Create new Project');
    expect(FormatCreateProjectCta('   ', false)).toBe('Create new Project');
  });
});
