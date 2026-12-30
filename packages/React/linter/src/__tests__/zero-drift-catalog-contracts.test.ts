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

function extractInterfaceMemberNames(
  source: string,
  interfaceName: string,
  options?: { includeLowercase?: boolean; exclude?: ReadonlySet<string>; followExtends?: boolean },
  visited: Set<string> = new Set(),
): string[] {
  if (visited.has(interfaceName)) return [];
  visited.add(interfaceName);
  const headerPattern = new RegExp(`(?:export\\s+)?interface\\s+${interfaceName}\\b([^{]*)\\{`);
  const headerMatch = headerPattern.exec(source);
  if (!headerMatch) {
    throw new Error(`Interface ${interfaceName} not found`);
  }
  const start = headerMatch.index + headerMatch[0].length;
  let depth = 1;
  let end = start;
  while (end < source.length && depth > 0) {
    if (source[end] === '{') depth++;
    else if (source[end] === '}') depth--;
    end++;
  }
  const body = source.slice(start, end - 1);
  const memberPattern = options?.includeLowercase
    ? /^\s*(?:readonly\s+)?(?:'([^']+)'|"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))\??:/gm
    : /^\s*(?:readonly\s+)?([A-Z][A-Za-z0-9]*)\??:/gm;
  const names = new Set<string>();
  for (const match of body.matchAll(memberPattern)) {
    const name = options?.includeLowercase ? (match[1] ?? match[2] ?? match[3]) : match[1];
    if (name && !options?.exclude?.has(name)) {
      names.add(name);
    }
  }
  if (options?.followExtends) {
    const headerClause = headerMatch[1] ?? '';
    const extendsMatch = /\bextends\s+(.+)$/.exec(headerClause.trim());
    if (extendsMatch && extendsMatch[1]) {
      for (const rawBase of extendsMatch[1].split(',')) {
        const baseName = rawBase.trim().replace(/<.*$/, '').trim();
        if (baseName && new RegExp(`(?:export\\s+)?interface\\s+${baseName}\\b`).test(source)) {
          for (const inherited of extractInterfaceMemberNames(source, baseName, options, visited)) {
            names.add(inherited);
          }
        }
      }
    }
  }
  return Array.from(names);
}

function extractConstStringArray(source: string, constName: string): string[] {
  const pattern = new RegExp(`export\\s+const\\s+${constName}\\s*=\\s*\\[([\\s\\S]*?)\\]\\s*as\\s+const`);
  const match = pattern.exec(source);
  if (!match || !match[1]) {
    throw new Error(`Const string array ${constName} not found`);
  }
  return Array.from(match[1].matchAll(/'([^']+)'/g)).map((m) => m[1]!);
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
    expect(generated.declarations).toContain('readonly queries: MJComponentQueryingUtilities;');
    expect(generated.declarations).toContain('readonly views: MJComponentViewingUtilities;');
    expect(generated.declarations).toContain('SearchViews:');
    expect(generated.declarations).toContain('replaceViewWhereClause?: boolean;');
    expect(generated.declarations).toContain('ResolveListName?: (listId: string) => string | undefined;');
    expect(generated.declarations).toContain('SparklineValues?: readonly number[] | null;');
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
              <RecordCard Record={rows[0]} RecordKey="1" />
              <KanbanBoard Data={rows} OnBeforeCardActivate={(e) => { e.Cancel = true; }} />
              <CalendarDisplay Data={rows} OnBeforeCalendarEventClick={(e) => { e.Cancel = true; }} />
              <GraphDisplay Data={rows} OnBeforeGraphNodeSelect={(e) => { e.Cancel = true; }} />
              <HierarchyTree Data={rows} OnBeforeNodeReparent={(e) => { e.Cancel = true; }} />
              <DataGrid Data={rows} OnBeforeRowActivate={(e) => { e.Cancel = true; }} />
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

  it('rejects invalid RecordCard/TreeView props and enforces zero prop & event drift against display-react (F-8)', () => {
    const invalidSpec: ComponentSpec = {
      name: 'InvalidRecordCardUsage',
      title: 'Invalid RecordCard',
      description: 'Proves drifted RecordCard and TreeView Config props fail Gate G8',
      type: 'dashboard',
      language: 'tsx',
      erasableSyntaxOnly: true,
      location: 'embedded',
      functionalRequirements: 'Check',
      technicalDesign: 'Check',
      exampleUsage: '<InvalidRecordCardUsage />',
      code: `
        function InvalidRecordCardUsage({ displays }: InvalidRecordCardUsageProps) {
          const { RecordCard, TreeView } = displays;
          const row: MJDisplayRecord = { ID: '1', Name: 'Alpha' };
          return (
            <div>
              <RecordCard Record={row} />
              <RecordCard Record={row} RecordKey="1" Title="NonExistent" />
              <TreeView Data={[row]} Config={{ parentField: 'ParentID' }} />
            </div>
          );
        }
      `,
      dataRequirements: { mode: 'views', entities: [], queries: [] },
    };
    const invalidResult = TypeCheckTsxComponentSpec(invalidSpec);
    expect(invalidResult.passed).toBe(false);
    expect(invalidResult.diagnostics.length).toBeGreaterThanOrEqual(3);

    // Valid usage of newly aligned props across display-react widgets
    const alignedPropsSpec: ComponentSpec = {
      name: 'AlignedDisplayPropsUsage',
      title: 'Aligned Display Props',
      description: 'Verifies every aligned display-react prop type-checks under Gate G8',
      type: 'dashboard',
      language: 'tsx',
      erasableSyntaxOnly: true,
      location: 'embedded',
      functionalRequirements: 'Check',
      technicalDesign: 'Check',
      exampleUsage: '<AlignedDisplayPropsUsage />',
      code: `
        function AlignedDisplayPropsUsage({ displays }: AlignedDisplayPropsUsageProps) {
          const {
            DataGrid,
            CardGallery,
            GanttChart,
            CalendarDisplay,
            ClusterScatter,
            GraphDisplay,
            HierarchyTree,
            TreeView,
            KanbanBoard,
            PivotTable,
            TimelineFeed,
            WordCloud,
          } = displays;
          const rows: readonly MJDisplayRecord[] = [{ ID: '1', Name: 'Alpha' }];
          return (
            <div>
              <DataGrid Data={rows} Sort={[{ field: 'Name', direction: 'asc' }]} RenderEmpty={() => <span>Empty</span>} RenderTooltip={(ctx) => <span>{ctx.Title}</span>} />
              <CardGallery Data={rows} RenderCardBody={(rec) => <span>{String(rec['Name'])}</span>} RenderCardActions={() => <span />} RenderBatchActions={(keys) => <span>{keys.length}</span>} />
              <GanttChart Data={rows} Links={[{ ID: 'l1', PredecessorID: '1', SuccessorID: '2', Type: 'FS' }]} RenderTaskBar={(node) => <span>{node.Name}</span>} />
              <CalendarDisplay Data={rows} InitialDate={new Date()} />
              <ClusterScatter Data={rows} XField="X" YField="Y" ClusterIdField="Cluster" RenderCard={(_r, id) => <span>{id}</span>} />
              <GraphDisplay Data={rows} Nodes={[{ ID: '1', Label: 'A' }]} Edges={[{ ID: 'e1', SourceID: '1', TargetID: '1' }]} />
              <HierarchyTree Data={rows} Nodes={[{ ID: '1', Name: 'Root' }]} RenderNodeCard={(n) => <span>{n.Name}</span>} />
              <TreeView Data={rows} Nodes={[{ ID: '1', Name: 'Root' }]} ParentField="ParentID" NameField="Name" ShowSearch={true} AllowReparent={false} RenderNode={(n) => <span>{n.Name}</span>} />
              <KanbanBoard Data={rows} RenderCard={(_r, id) => <span>{id}</span>} RenderColumnHeader={(col) => <span>{col.Label}</span>} />
              <PivotTable Data={rows} />
              <TimelineFeed Data={rows} RenderItem={(item) => <span>{item.Title}</span>} />
              <WordCloud Data={rows} />
            </div>
          );
        }
      `,
      dataRequirements: { mode: 'views', entities: [], queries: [] },
    };
    const alignedResult = TypeCheckTsxComponentSpec(alignedPropsSpec);
    expect(alignedResult.diagnostics).toEqual([]);
    expect(alignedResult.passed).toBe(true);

    // Automated bijective prop-name & event-name parity check against actual display-react interfaces
    const snapshot = LoadCatalogDeclarationsSnapshot();
    const handleSource = readFileSync(resolve(REPO_ROOT, 'packages/UI/display-react/src/core/handle.ts'), 'utf8');
    const expectedCommonProps = extractInterfaceMemberNames(handleSource, 'CommonDisplayWidgetProps', {
      followExtends: true,
    }).sort();
    const actualCommonProps = extractInterfaceMemberNames(snapshot.AmbientDeclarations, 'MJDisplayWidgetProps', {
      followExtends: true,
    }).sort();
    expect(actualCommonProps, 'CommonDisplayWidgetProps <-> MJDisplayWidgetProps').toEqual(expectedCommonProps);

    const hierarchyEventProps = extractInterfaceMemberNames(snapshot.AmbientDeclarations, 'MJDisplayHierarchyEventsProps');
    const displayReactComponentsDir = resolve(REPO_ROOT, 'packages/UI/display-react/src/components');
    const componentChecks: ReadonlyArray<{ file: string; sourceInterface: string; catalogInterface: string; extraInherited?: readonly string[] }> = [
      { file: 'CalendarDisplay.tsx', sourceInterface: 'CalendarDisplayProps', catalogInterface: 'MJDisplayCalendarDisplayProps' },
      { file: 'CardGallery.tsx', sourceInterface: 'CardGalleryProps', catalogInterface: 'MJDisplayCardGalleryProps' },
      { file: 'ChartDisplay.tsx', sourceInterface: 'ChartDisplayProps', catalogInterface: 'MJDisplayChartDisplayProps' },
      { file: 'ClusterScatter.tsx', sourceInterface: 'ClusterScatterProps', catalogInterface: 'MJDisplayClusterScatterProps' },
      { file: 'DataGrid.tsx', sourceInterface: 'DataGridProps', catalogInterface: 'MJDisplayDataGridProps' },
      { file: 'GanttChart.tsx', sourceInterface: 'GanttChartProps', catalogInterface: 'MJDisplayGanttChartProps' },
      { file: 'GraphDisplay.tsx', sourceInterface: 'GraphDisplayProps', catalogInterface: 'MJDisplayGraphDisplayProps' },
      { file: 'HierarchyTree.tsx', sourceInterface: 'HierarchyTreeProps', catalogInterface: 'MJDisplayHierarchyTreeProps', extraInherited: hierarchyEventProps },
      { file: 'KanbanBoard.tsx', sourceInterface: 'KanbanBoardProps', catalogInterface: 'MJDisplayKanbanBoardProps' },
      { file: 'MapDisplay.tsx', sourceInterface: 'MapDisplayProps', catalogInterface: 'MJDisplayMapDisplayProps' },
      { file: 'PivotTable.tsx', sourceInterface: 'PivotTableProps', catalogInterface: 'MJDisplayPivotTableProps' },
      { file: 'RecordCard.tsx', sourceInterface: 'RecordCardProps', catalogInterface: 'MJDisplayRecordCardProps' },
      { file: 'TimelineFeed.tsx', sourceInterface: 'TimelineFeedProps', catalogInterface: 'MJDisplayTimelineFeedProps' },
      { file: 'TreeView.tsx', sourceInterface: 'TreeViewProps', catalogInterface: 'MJDisplayTreeViewProps', extraInherited: hierarchyEventProps },
      { file: 'WordCloud.tsx', sourceInterface: 'WordCloudProps', catalogInterface: 'MJDisplayWordCloudProps' },
    ];

    for (const check of componentChecks) {
      const source = readFileSync(resolve(displayReactComponentsDir, check.file), 'utf8');
      const expectedProps = Array.from(
        new Set(extractInterfaceMemberNames(source, check.sourceInterface, { followExtends: true })),
      ).sort();
      const catalogProps = Array.from(
        new Set([
          ...extractInterfaceMemberNames(snapshot.AmbientDeclarations, check.catalogInterface),
          ...(check.extraInherited ?? []),
        ]),
      ).sort();
      expect(catalogProps, `${check.file}: ${check.sourceInterface} <-> ${check.catalogInterface}`).toEqual(expectedProps);
    }

    // Explicit guard: TreeView must never accept Config
    const treeViewProps = extractInterfaceMemberNames(snapshot.AmbientDeclarations, 'MJDisplayTreeViewProps');
    expect(treeViewProps).not.toContain('Config');

    // Guard: dead unwired slot props must never reappear on PivotTable, CalendarDisplay, WordCloud, GraphDisplay
    expect(extractInterfaceMemberNames(snapshot.AmbientDeclarations, 'MJDisplayPivotTableProps')).not.toContain('RenderCell');
    expect(extractInterfaceMemberNames(snapshot.AmbientDeclarations, 'MJDisplayCalendarDisplayProps')).not.toContain('RenderEvent');
    expect(extractInterfaceMemberNames(snapshot.AmbientDeclarations, 'MJDisplayWordCloudProps')).not.toContain('RenderTag');
    expect(extractInterfaceMemberNames(snapshot.AmbientDeclarations, 'MJDisplayGraphDisplayProps')).not.toContain('RenderNode');

    // Automated parity: L2R/L3R composite viewer props in mj-display-registry.ts <-> catalog-declarations.ts
    const displayRegistrySource = readFileSync(
      resolve(REPO_ROOT, 'packages/React/runtime/src/displays/mj-display-registry.ts'),
      'utf8',
    );
    const compositeChecks: ReadonlyArray<{ sourceInterface: string; catalogInterface: string }> = [
      { sourceInterface: 'MJDataViewerProps', catalogInterface: 'MJDisplayDataViewerProps' },
      { sourceInterface: 'MJUserViewViewerProps', catalogInterface: 'MJDisplayUserViewViewerProps' },
      { sourceInterface: 'MJQueryViewerProps', catalogInterface: 'MJDisplayQueryViewerProps' },
    ];
    for (const check of compositeChecks) {
      const expected = extractInterfaceMemberNames(displayRegistrySource, check.sourceInterface).sort();
      const actual = extractInterfaceMemberNames(snapshot.AmbientDeclarations, check.catalogInterface).sort();
      expect(actual, `mj-display-registry.ts: ${check.sourceInterface} <-> ${check.catalogInterface}`).toEqual(expected);
    }
    expect(snapshot.AmbientDeclarations).not.toMatch(/interface\s+MJDisplayDataViewerProps\s+extends\s+MJDisplayWidgetProps/);
    expect(extractInterfaceMemberNames(snapshot.AmbientDeclarations, 'MJDisplayQueryViewerProps')).not.toContain('ShowParameterInputs');

    // Automated parity: display-react component exports <-> PURE_DISPLAY_COMPONENT_NAMES & MJDisplayRegistry
    const displayReactIndexSource = readFileSync(
      resolve(REPO_ROOT, 'packages/UI/display-react/src/index.ts'),
      'utf8',
    );
    const NON_REGISTRY_DISPLAY_REACT_EXPORTS = new Set(['DrilldownTabsPane', 'BulkEditStudio']);
    const exportedDisplayComponents = Array.from(
      displayReactIndexSource.matchAll(/export\s+\*\s+from\s+'\.\/components\/([A-Za-z0-9]+)\.js'/g),
    )
      .map((m) => m[1]!)
      .filter((name) => !NON_REGISTRY_DISPLAY_REACT_EXPORTS.has(name))
      .sort();
    const pureDisplayNames = extractConstStringArray(displayRegistrySource, 'PURE_DISPLAY_COMPONENT_NAMES').sort();
    expect(pureDisplayNames, 'display-react/src/index.ts <-> PURE_DISPLAY_COMPONENT_NAMES').toEqual(exportedDisplayComponents);

    const compositeDisplayNames = extractConstStringArray(displayRegistrySource, 'MJ_COMPOSITE_DISPLAY_NAMES');
    const allDisplayNames = [...pureDisplayNames, ...compositeDisplayNames].sort();
    const registryDisplayMembers = extractInterfaceMemberNames(snapshot.AmbientDeclarations, 'MJDisplayRegistry').sort();
    expect(registryDisplayMembers, 'ALL_DISPLAY_COMPONENT_NAMES <-> MJDisplayRegistry').toEqual(allDisplayNames);

    // Automated parity: React primitives props in packages/UI/primitives-core/src/react/*.tsx <-> catalog-declarations.ts
    const primitivesReactDir = resolve(REPO_ROOT, 'packages/UI/primitives-core/src/react');
    const primitiveChecks: ReadonlyArray<{
      file: string;
      iface: string;
      catalogOnlyFromInput?: ReadonlySet<string>;
    }> = [
      { file: 'parts.tsx', iface: 'PrimitivePartProps' },
      { file: 'surface.tsx', iface: 'SurfaceProps' },
      { file: 'row.tsx', iface: 'RowProps', catalogOnlyFromInput: new Set(['RovingTabStop']) },
      { file: 'row.tsx', iface: 'RovingGroupProps' },
      { file: 'badge.tsx', iface: 'BadgeProps' },
      { file: 'metric.tsx', iface: 'MetricProps', catalogOnlyFromInput: new Set(['Value']) },
      { file: 'card.tsx', iface: 'CardProps' },
      {
        file: 'stat-tile.tsx',
        iface: 'StatTileProps',
        catalogOnlyFromInput: new Set(['Value', 'BadgeTone', 'BadgeVariant', 'IconTone']),
      },
      { file: 'icon.tsx', iface: 'IconProps' },
    ];
    for (const check of primitiveChecks) {
      const source = readFileSync(resolve(primitivesReactDir, check.file), 'utf8');
      const expected = extractInterfaceMemberNames(source, check.iface, { includeLowercase: true }).sort();
      const actual = extractInterfaceMemberNames(snapshot.AmbientDeclarations, check.iface, {
        includeLowercase: true,
        exclude: check.catalogOnlyFromInput,
      }).sort();
      expect(actual, `primitives-core/src/react/${check.file}: ${check.iface}`).toEqual(expected);
    }

    const uiPrimitiveNames = extractConstStringArray(displayRegistrySource, 'UI_PRIMITIVE_COMPONENT_NAMES').sort();
    const registryPrimitiveMembers = extractInterfaceMemberNames(snapshot.AmbientDeclarations, 'UIPrimitiveRegistry').sort();
    expect(registryPrimitiveMembers, 'UI_PRIMITIVE_COMPONENT_NAMES <-> UIPrimitiveRegistry').toEqual(uiPrimitiveNames);

    // Guard: display-core Grid config schema includes selectionMode & allowMultiSelect in ai-declarations.d.ts
    expect(snapshot.AmbientDeclarations).toContain('selectionMode');
    expect(snapshot.AmbientDeclarations).toContain('allowMultiSelect');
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
