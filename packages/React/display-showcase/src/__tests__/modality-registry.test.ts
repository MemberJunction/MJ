import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILT_IN_VIEW_TYPE_NAMES } from '@memberjunction/display-core';
import {
  GetMissingShowcaseModalities,
  SHOWCASE_MODALITIES,
} from '../lib/modality-registry.js';

describe('modality-registry', () => {
  it('registers all 13 built-in display modalities with zero gaps', () => {
    expect(GetMissingShowcaseModalities()).toEqual([]);
    expect(SHOWCASE_MODALITIES).toHaveLength(BUILT_IN_VIEW_TYPE_NAMES.length);
    expect(SHOWCASE_MODALITIES).toHaveLength(13);
  });

  it('exposes GanttChart and HierarchyTree + TreeView companion without forbidden libraries', () => {
    const gantt = SHOWCASE_MODALITIES.find((m) => m.Name === 'Gantt');
    const hierarchy = SHOWCASE_MODALITIES.find((m) => m.Name === 'Hierarchy');
    const grid = SHOWCASE_MODALITIES.find((m) => m.Name === 'Grid');

    expect(gantt?.ComponentName).toBe('GanttChart');
    expect(hierarchy?.ComponentName).toBe('HierarchyTree');
    expect(hierarchy?.CompanionComponentName).toBe('TreeView');
    expect(grid?.ComponentName).toBe('DataGrid');
  });

  it('declares L5R layer and zero dhtmlx-gantt or ag-grid-enterprise dependencies', () => {
    const pkgPath = resolve(import.meta.dirname, '../../package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      mjUILayer?: string;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const allDeps = {
      ...(pkg.dependencies ?? {}),
      ...(pkg.devDependencies ?? {}),
    };

    expect(pkg.mjUILayer).toBe('L5R');
    expect(allDeps['dhtmlx-gantt']).toBeUndefined();
    expect(allDeps['ag-grid-enterprise']).toBeUndefined();
    expect(allDeps['@ag-grid-enterprise/master-detail']).toBeUndefined();
  });
});
