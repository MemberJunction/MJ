import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import {
  GenerateComponentSpecDeclarations,
  LoadCatalogDeclarationsSnapshot,
  TypeCheckTsxComponentSpec,
} from '../tsx';

const REPO_ROOT = resolve(import.meta.dirname, '../../../../..');

function loadGenericSpecFixture(slug: string): ComponentSpec {
  const specPath = resolve(REPO_ROOT, 'metadata/components/spec/generic', `${slug}.spec.json`);
  const codePath = resolve(REPO_ROOT, 'metadata/components/code/generic', `${slug}.tsx`);
  const rawSpec = JSON.parse(readFileSync(specPath, 'utf8')) as ComponentSpec;
  return {
    ...rawSpec,
    code: readFileSync(codePath, 'utf8'),
    description: `${rawSpec.name} description`,
    functionalRequirements: `${rawSpec.name} functional requirements`,
    technicalDesign: `${rawSpec.name} technical design`,
  };
}

describe('Gate G8 — Zero-drift catalog contracts & thin TSX wrappers', () => {
  it('sources every MJ*Contract, MJ*DisplayKeys, and MJ_DISPLAY_TOKENS directly from ai-declarations.d.ts', () => {
    const snapshot = LoadCatalogDeclarationsSnapshot();
    expect(snapshot.PrimitiveContractNames.length).toBeGreaterThanOrEqual(7);
    expect(snapshot.DisplayKeyInterfaceNames).toHaveLength(13);

    const spec: ComponentSpec = {
      name: 'DisplayCatalogProbe',
      title: 'Display Catalog Probe',
      description: 'Validates zero-drift ambient declarations',
      type: 'dashboard',
      language: 'tsx',
      erasableSyntaxOnly: true,
      location: 'embedded',
      functionalRequirements: 'Probe',
      technicalDesign: 'Probe',
      exampleUsage: '<DisplayCatalogProbe />',
      code: 'function DisplayCatalogProbe({ displays, primitives, utilities }: DisplayCatalogProbeProps) { return <div>{String(Boolean(displays && primitives && utilities))}</div>; }',
      dataRequirements: { mode: 'views', entities: [], queries: [] },
    };

    const generated = GenerateComponentSpecDeclarations(spec);

    for (const contractName of snapshot.PrimitiveContractNames) {
      expect(generated.declarations).toContain(`interface ${contractName}`);
    }
    for (const keyInterface of snapshot.DisplayKeyInterfaceNames) {
      expect(generated.declarations).toContain(`interface ${keyInterface}`);
    }
    expect(generated.declarations).toContain('MJ_DISPLAY_TOKENS');
    expect(generated.declarations).toContain('displays: MJDisplayRegistry;');
    expect(generated.declarations).toContain('readonly queries?: MJComponentQueryingUtilities;');
    expect(generated.declarations).toContain('SearchViews:');
    expect(generated.declarations).not.toMatch(/:\s*any\b/);
  });

  it('type-checks TSX components using all 13 pure display widgets, DataViewer, UserViewViewer, QueryViewer, and utilities.queries', () => {
    const spec: ComponentSpec = {
      name: 'FullDisplayShowcase',
      title: 'Full Display Showcase',
      description: 'Exercises props.displays and utilities.queries under Gate G8',
      type: 'dashboard',
      language: 'tsx',
      erasableSyntaxOnly: true,
      location: 'embedded',
      functionalRequirements: 'Showcase',
      technicalDesign: 'Showcase',
      exampleUsage: '<FullDisplayShowcase />',
      code: `
        function FullDisplayShowcase({ displays, primitives, utilities }: FullDisplayShowcaseProps) {
          const { Surface, Badge } = primitives;
          const {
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
            RecordCard,
            DataViewer,
            UserViewViewer,
            QueryViewer,
          } = displays;

          const runQueries = async () => {
            const list = (await utilities.queries?.ListQueries()) ?? [];
            const found = (await utilities.queries?.SearchQueries('revenue')) ?? [];
            const views = (await utilities.views?.SearchViews('deals')) ?? [];
            const exec = await utilities.queries?.ExecuteQuery({ queryName: 'Pipeline Summary' });
            return { list, found, views, schema: exec?.Schema, config: exec?.DisplayConfiguration };
          };

          const rows: readonly MJDisplayRecord[] = [{ ID: '1', Name: 'Alpha' }];

          return (
            <Surface Level="base" Padding="md" onClick={() => { void runQueries(); }}>
              <Badge Tone="info">All 13</Badge>
              <DataGrid Data={rows} />
              <CardGallery Data={rows} />
              <KanbanBoard Data={rows} OnBeforeCardMove={(e) => { e.Cancel = true; }} />
              <ChartDisplay Data={rows} />
              <PivotTable Data={rows} />
              <TimelineFeed Data={rows} />
              <GanttChart Data={rows} />
              <CalendarDisplay Data={rows} />
              <MapDisplay Data={rows} />
              <ClusterScatter Data={rows} />
              <WordCloud Data={rows} />
              <GraphDisplay Data={rows} />
              <HierarchyTree Data={rows} />
              <TreeView Data={rows} />
              <RecordCard Record={rows[0]} />
              <DataViewer Data={rows} ViewType="Gantt" OnBeforeViewTypeChange={(e) => { e.Cancel = true; }} />
              <UserViewViewer EntityName="Deals" ViewType="Kanban" />
              <QueryViewer QueryName="Pipeline Summary" ViewType="Chart" />
            </Surface>
          );
        }
      `,
      dataRequirements: { mode: 'hybrid', entities: [], queries: [] },
    };

    const result = TypeCheckTsxComponentSpec(spec);
    expect(result.diagnostics).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it('validates the refactored thin TSX wrappers (user-view-viewer, kanban-board, pivot-matrix) under Gate G8', () => {
    for (const slug of ['user-view-viewer', 'kanban-board', 'pivot-matrix'] as const) {
      const spec = loadGenericSpecFixture(slug);
      expect(spec.code).toContain('displays.');
      const result = TypeCheckTsxComponentSpec(spec);
      expect(result.diagnostics, `${slug} diagnostics`).toEqual([]);
      expect(result.passed, `${slug} Gate G8`).toBe(true);
    }
  });
});
