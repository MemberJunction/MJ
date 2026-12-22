/**
 * Gate G3 Parity Tests for `@memberjunction/display-react` (`L1R`):
 * - Verifies all 13 modality descriptors match `@memberjunction/display-core` identically
 *   (Name, DriverClass, SupportsDrillDown, ConfigKeys).
 * - Verifies all 13 `forwardRef` widgets expose all 11 imperative `DisplayWidgetHandle` methods.
 * - Verifies zero forbidden dependencies (`@angular/*`, `@memberjunction/core*`, `dhtmlx-gantt`,
 *   `ag-grid-enterprise`) and semantic CSS design tokens with `prefers-reduced-motion`.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRef } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DISPLAY_MODALITY_DESCRIPTORS } from '@memberjunction/display-core/catalog';
import {
  CalendarDisplay,
  CardGallery,
  ChartDisplay,
  ClusterScatter,
  DataGrid,
  DISPLAY_REACT_CATALOG,
  DISPLAY_WIDGET_HANDLE_METHODS,
  GanttChart,
  GraphDisplay,
  HierarchyTree,
  KanbanBoard,
  MapDisplay,
  PivotTable,
  RecordCard,
  TimelineFeed,
  TreeView,
  WordCloud,
  type DisplayWidgetHandle,
} from '../index.js';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'dist' || entry.name === 'node_modules') continue;
      results.push(...collectSourceFiles(full));
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      results.push(full);
    }
  }
  return results;
}

describe('Gate G3 Parity: @memberjunction/display-react ↔ @memberjunction/display-core', () => {
  afterEach(() => {
    cleanup();
  });

  it('matches all 13 L0 DISPLAY_MODALITY_DESCRIPTORS identically on Name, DriverClass, SupportsDrillDown, and ConfigKeys', () => {
    expect(DISPLAY_REACT_CATALOG).toHaveLength(DISPLAY_MODALITY_DESCRIPTORS.length);
    const coreByName = new Map(DISPLAY_MODALITY_DESCRIPTORS.map((d) => [d.Name, d]));

    for (const widget of DISPLAY_REACT_CATALOG) {
      const coreDesc = coreByName.get(widget.Name);
      expect(coreDesc, `Missing L0 descriptor for ${widget.Name}`).toBeDefined();
      expect(widget.DriverClass).toBe(coreDesc!.DriverClass);
      expect(widget.SupportsDrillDown).toBe(coreDesc!.SupportsDrillDown);
      expect([...widget.ConfigKeys].sort()).toEqual([...coreDesc!.ConfigKeys].sort());
      expect([...widget.HandleMethods].sort()).toEqual([...DISPLAY_WIDGET_HANDLE_METHODS].sort());
    }
  });

  it('enforces L1R zero-MJ, zero-Angular, zero-dhtmlx-gantt, zero-AG-Grid-Enterprise purity', () => {
    const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as {
      mjUILayer?: string;
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(manifest.mjUILayer).toBe('L1R');
    const allDeps = [
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.peerDependencies ?? {}),
      ...Object.keys(manifest.devDependencies ?? {}),
    ];
    for (const dep of allDeps) {
      expect(dep).not.toMatch(/^@angular\//);
      expect(dep).not.toMatch(/^@memberjunction\/core($|-)/);
      expect(dep).not.toMatch(/^@memberjunction\/core-entities/);
      expect(dep).not.toMatch(/dhtmlx-gantt/i);
      expect(dep).not.toMatch(/ag-grid-enterprise/i);
    }

    const srcFiles = collectSourceFiles(join(PACKAGE_ROOT, 'src'));
    expect(srcFiles.length).toBeGreaterThanOrEqual(18);
    for (const file of srcFiles) {
      const content = readFileSync(file, 'utf8');
      expect(content, `Forbidden import in ${file}`).not.toMatch(/from\s+['"]@angular\//);
      expect(content, `Forbidden import in ${file}`).not.toMatch(/from\s+['"]@memberjunction\/core($|-)/);
      expect(content, `Forbidden import in ${file}`).not.toMatch(/from\s+['"]dhtmlx-gantt/);
      expect(content, `Forbidden import in ${file}`).not.toMatch(/from\s+['"]ag-grid-enterprise/);
    }
  });

  it('ships token-only CSS with prefers-reduced-motion support and zero hardcoded hex colors', () => {
    const cssPath = join(PACKAGE_ROOT, 'styles/display-react.css');
    expect(existsSync(cssPath)).toBe(true);
    const css = readFileSync(cssPath, 'utf8');
    expect(css).toContain('prefers-reduced-motion: reduce');
    expect(css).toContain('.mj-sr-only');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('exposes all 15 React widgets and wires all 11 imperative handle methods on every modality widget', () => {
    expect(RecordCard).toBeDefined();
    expect(TreeView).toBeDefined();

    const sampleRows = [
      {
        ID: '1',
        Name: 'Alpha',
        Status: 'Open',
        Value: 100,
        Date: '2026-01-10',
        StartDate: '2026-01-10',
        EndDate: '2026-01-15',
        Latitude: 37.77,
        Longitude: -122.41,
        X: 1,
        Y: 2,
        ClusterId: 0,
        Tags: 'alpha,beta',
        SourceID: 'A',
        TargetID: 'B',
        ParentID: null,
      },
      {
        ID: '2',
        Name: 'Beta',
        Status: 'Done',
        Value: 200,
        Date: '2026-01-20',
        StartDate: '2026-01-16',
        EndDate: '2026-01-20',
        Latitude: 40.71,
        Longitude: -74.0,
        X: 3,
        Y: 4,
        ClusterId: 1,
        Tags: 'beta,gamma',
        SourceID: 'B',
        TargetID: 'C',
        ParentID: '1',
      },
    ];

    const widgets = [
      DataGrid,
      CardGallery,
      KanbanBoard,
      ChartDisplay,
      PivotTable,
      TimelineFeed,
      GanttChart,
      CalendarDisplay,
      MapDisplay,
      ClusterScatter,
      WordCloud,
      GraphDisplay,
      HierarchyTree,
      TreeView,
    ];

    for (const Widget of widgets) {
      const ref = createRef<DisplayWidgetHandle>();
      render(<Widget ref={ref} Data={sampleRows} />);
      expect(ref.current, 'forwardRef handle must be populated').not.toBeNull();
      for (const method of DISPLAY_WIDGET_HANDLE_METHODS) {
        expect(typeof ref.current![method], `Missing handle method ${method}`).toBe('function');
      }
      expect(typeof ref.current!.GetState()).toBe('object');
      cleanup();
    }
  });
});
