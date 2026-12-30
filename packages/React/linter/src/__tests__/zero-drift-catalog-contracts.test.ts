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

function extractInterfaceMemberNames(source: string, interfaceName: string): string[] {
  const headerPattern = new RegExp(`(?:export\\s+)?interface\\s+${interfaceName}\\b[^{]*\\{`);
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
  const names: string[] = [];
  for (const match of body.matchAll(/^\s*([A-Z][A-Za-z0-9]*)\??:/gm)) {
    if (match[1]) {
      names.push(match[1]);
    }
  }
  return names;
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
              <CalendarDisplay Data={rows} InitialDate={new Date()} RenderEvent={(item) => <span>{String(item.Start)}</span>} />
              <ClusterScatter Data={rows} XField="X" YField="Y" ClusterIdField="Cluster" RenderCard={(_r, id) => <span>{id}</span>} />
              <GraphDisplay Data={rows} Nodes={[{ ID: '1', Label: 'A' }]} Edges={[{ ID: 'e1', SourceID: '1', TargetID: '1' }]} RenderNode={(n) => <span>{n.Label}</span>} />
              <HierarchyTree Data={rows} Nodes={[{ ID: '1', Name: 'Root' }]} RenderNodeCard={(n) => <span>{n.Name}</span>} />
              <TreeView Data={rows} Nodes={[{ ID: '1', Name: 'Root' }]} ParentField="ParentID" NameField="Name" ShowSearch={true} AllowReparent={false} RenderNode={(n) => <span>{n.Name}</span>} />
              <KanbanBoard Data={rows} RenderCard={(_r, id) => <span>{id}</span>} RenderColumnHeader={(col) => <span>{col.Label}</span>} />
              <PivotTable Data={rows} RenderCell={(ctx) => <span>{ctx.Formatted}</span>} />
              <TimelineFeed Data={rows} RenderItem={(item) => <span>{item.Title}</span>} />
              <WordCloud Data={rows} RenderTag={(item) => <span>{item.Tag}</span>} />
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
    const expectedCommonProps = extractInterfaceMemberNames(handleSource, 'CommonDisplayWidgetProps').sort();
    const actualCommonProps = extractInterfaceMemberNames(snapshot.AmbientDeclarations, 'MJDisplayWidgetProps').sort();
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
      const expectedProps = Array.from(new Set(extractInterfaceMemberNames(source, check.sourceInterface))).sort();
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
  });

  it('validates direct props.displays usage (UserViewViewer, KanbanBoard, PivotTable) under Gate G8', () => {
    const specs: ComponentSpec[] = [
      {
        name: 'DirectUserViewProbe',
        title: 'Direct User View Probe',
        description: 'Direct displays.UserViewViewer usage',
        type: 'report',
        language: 'tsx',
        erasableSyntaxOnly: true,
        location: 'embedded',
        functionalRequirements: 'Probe',
        technicalDesign: 'Probe',
        exampleUsage: '<DirectUserViewProbe />',
        dataRequirements: { mode: 'views', entities: [], queries: [] },
        code: `
          function DirectUserViewProbe({ displays, utilities }: DirectUserViewProbeProps) {
            const HostViewer = displays?.UserViewViewer;
            if (!HostViewer) return null;
            return <HostViewer EntityName="Deals" ViewName="Open Deals" Utilities={utilities} TestId="mj-user-view-viewer" />;
          }
        `,
      },
      {
        name: 'DirectKanbanProbe',
        title: 'Direct Kanban Probe',
        description: 'Direct displays.KanbanBoard usage',
        type: 'report',
        language: 'tsx',
        erasableSyntaxOnly: true,
        location: 'embedded',
        functionalRequirements: 'Probe',
        technicalDesign: 'Probe',
        exampleUsage: '<DirectKanbanProbe />',
        dataRequirements: { mode: 'views', entities: [], queries: [] },
        code: `
          function DirectKanbanProbe({ displays }: DirectKanbanProbeProps) {
            const HostKanban = displays?.KanbanBoard;
            if (!HostKanban) return null;
            const rows: Record<string, MJJsonValue>[] = [{ ID: '1', Name: 'Alpha', Stage: 'Open' }];
            return <HostKanban Data={rows} Config={{ groupByField: 'Stage', titleField: 'Name' }} TestId="mj-kanban-board" />;
          }
        `,
      },
      {
        name: 'DirectPivotProbe',
        title: 'Direct Pivot Probe',
        description: 'Direct displays.PivotTable usage',
        type: 'report',
        language: 'tsx',
        erasableSyntaxOnly: true,
        location: 'embedded',
        functionalRequirements: 'Probe',
        technicalDesign: 'Probe',
        exampleUsage: '<DirectPivotProbe />',
        dataRequirements: { mode: 'views', entities: [], queries: [] },
        code: `
          function DirectPivotProbe({ displays }: DirectPivotProbeProps) {
            const HostPivot = displays?.PivotTable;
            if (!HostPivot) return null;
            const rows: Record<string, MJJsonValue>[] = [{ ID: '1', Stage: 'Open', Amount: 100 }];
            return <HostPivot Data={rows} Config={{ rowFields: ['Stage'], columnFields: [] }} TestId="mj-pivot-table" />;
          }
        `,
      },
    ];

    for (const spec of specs) {
      const result = TypeCheckTsxComponentSpec(spec);
      expect(result.diagnostics, `${spec.name} diagnostics`).toEqual([]);
      expect(result.passed, `${spec.name} Gate G8`).toBe(true);
    }
  });
});
