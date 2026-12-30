import '@angular/compiler';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseEntity } from '@memberjunction/core';
import type { HierarchyGroupDescriptor } from '@memberjunction/display-core';
import type { FormNavigationEvent } from '@memberjunction/ng-base-forms';

/**
 * PR2-S07: Verifies Explorer entity form ERD & hierarchy panel hosts:
 * - EntityFormComponent preserves `<mj-erd-composite>` depth/focus/openRecord contract
 * - All 15 registered `HIERARCHY_FORM_PANELS` bind `[Groups]="HierarchyGroups"` without
 *   inferring Department/Division membership from label text
 * - Zoom & orientation persist through `UserInfoEngine.Instance` (never localStorage)
 * - Record navigation forwards cleanly to `FormComponent.OnFormNavigate`
 */

const mockGetSetting = vi.fn<(key: string) => string | undefined>();
const mockSetSettingDebounced = vi.fn<(key: string, value: string) => void>();

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
  return {
    ...actual,
    UserInfoEngine: {
      Instance: {
        GetSetting: (key: string) => mockGetSetting(key),
        SetSettingDebounced: (key: string, value: string) => mockSetSettingDebounced(key, value),
      },
    },
  };
});

import {
  AIAgentCategoryHierarchyPanel,
  HIERARCHY_FORM_PANELS,
  ProjectHierarchyPanel,
  TestSuiteHierarchyPanel,
} from '../lib/custom/HierarchyPanels/hierarchy-form-panels';

const ENTITY_FORM_HTML = path.resolve(__dirname, '../lib/custom/Entities/entity-form.component.html');
const HIERARCHY_PANELS_TS = path.resolve(__dirname, '../lib/custom/HierarchyPanels/hierarchy-form-panels.ts');

describe('Explorer Entity Form ERD & Hierarchy Form Panels (PR2-S07)', () => {
  beforeEach(() => {
    mockGetSetting.mockReset();
    mockSetSettingDebounced.mockReset();
  });

  it('preserves EntityFormComponent <mj-erd-composite> host bindings and openRecord navigation', () => {
    const html = fs.readFileSync(ENTITY_FORM_HTML, 'utf8');
    expect(html).toContain('<mj-erd-composite');
    expect(html).toContain('[focusEntities]="entity ? [entity] : []"');
    expect(html).toContain('[showFilterPanel]="false"');
    expect(html).toContain('[showHeader]="false"');
    expect(html).toContain('[depth]="erdDepth"');
    expect(html).toContain('(stateChange)="onERDStateChange($event)"');
    expect(html).toContain('(openRecord)="onERDOpenRecord($event)"');
  });

  it('registers all 15 hierarchy form panels with explicit [Groups] binding on <mj-hierarchy-tree>', () => {
    expect(HIERARCHY_FORM_PANELS).toHaveLength(15);
    const source = fs.readFileSync(HIERARCHY_PANELS_TS, 'utf8');
    const bindings = source.match(/<mj-hierarchy-tree[^>]*\[Groups\]="HierarchyGroups"/g) ?? [];
    expect(bindings).toHaveLength(15);
  });

  it('binds explicit Department and Division descriptors without inferring from labels, persists preferences via UserInfoEngine, and forwards Navigate', () => {
    const panel = new ProjectHierarchyPanel();
    panel.Record = {
      ID: 'icf-proj-1',
      IsSaved: true,
      PrimaryKey: { ToString: () => 'icf-proj-1' },
      EntityInfo: { Name: 'MJ: Projects' },
    } as unknown as ProjectHierarchyPanel['Record'];

    // Default has zero inferred groups
    expect(panel.HierarchyGroups).toEqual([]);

    // Explicit host-supplied Department & Division descriptors bind cleanly
    const descriptors: HierarchyGroupDescriptor[] = [
      {
        ID: 'div-competitions',
        Label: 'Competitions Division',
        Kind: 'division',
        MemberNodeIds: ['icf-proj-1'],
      },
      {
        ID: 'dept-judging',
        Label: 'Judging Department',
        Kind: 'department',
        ParentGroupID: 'div-competitions',
        MemberNodeIds: ['icf-proj-2', 'icf-proj-3'],
      },
    ];
    panel.SetExplicitGroups(descriptors);
    expect(panel.HierarchyGroups).toEqual(descriptors);

    // Persisted zoom & orientation round-trip via UserInfoEngine.Instance
    mockGetSetting.mockImplementation((key: string) => {
      if (key.includes('orientation')) return 'left-to-right';
      if (key.includes('zoom')) return '0.85';
      return undefined;
    });
    expect(panel.persistedOrientation).toBe('left-to-right');
    expect(panel.persistedZoomLevel).toBeCloseTo(0.85, 5);
    expect(panel.treeConfig.EntityName).toBe('MJ: Projects');
    expect(panel.treeConfig.Orientation).toBe('left-to-right');

    panel.onZoomChange(1.15);
    panel.onOrientationChange('radial');
    expect(mockSetSettingDebounced).toHaveBeenCalledWith('mj.hierarchyTree.zoom.mj__projects', '1.15');
    expect(mockSetSettingDebounced).toHaveBeenCalledWith('mj.hierarchyTree.orientation.mj__projects', 'radial');

    // Entity form navigation forwards cleanly to FormComponent.OnFormNavigate
    const onFormNavigate = vi.fn();
    panel.FormComponent = { OnFormNavigate: onFormNavigate } as unknown as ProjectHierarchyPanel['FormComponent'];
    const navEvt = {
      Kind: 'record',
      EntityName: 'MJ: Projects',
      OpenInNewTab: false,
    } as unknown as FormNavigationEvent;
    panel.onNavigate(navEvt);
    expect(onFormNavigate).toHaveBeenCalledWith(navEvt);

    // Spot-check other panel configs (ParentField overrides like ParentSuiteID stay intact)
    const suitePanel = new TestSuiteHierarchyPanel();
    suitePanel.Record = {
      ID: 'suite-1',
      IsSaved: true,
      PrimaryKey: { ToString: () => 'suite-1' },
      EntityInfo: { Name: 'MJ: Test Suites' },
    } as unknown as BaseEntity as TestSuiteHierarchyPanel['Record'];
    expect(suitePanel.treeConfig.EntityName).toBe('MJ: Test Suites');
    expect(suitePanel.treeConfig.ParentField).toBe('ParentSuiteID');

    const agentCatPanel = new AIAgentCategoryHierarchyPanel();
    agentCatPanel.Record = {
      ID: 'cat-1',
      IsSaved: true,
      PrimaryKey: { ToString: () => 'cat-1' },
      EntityInfo: { Name: 'MJ: AI Agent Categories' },
    } as unknown as BaseEntity as AIAgentCategoryHierarchyPanel['Record'];
    expect(agentCatPanel.treeConfig.EntityName).toBe('MJ: AI Agent Categories');
    expect(agentCatPanel.treeConfig.ParentField).toBe('ParentID');
  });
});
