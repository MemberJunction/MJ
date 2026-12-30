import '@angular/compiler';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DatabasePreviewPaneComponent } from '../DatabaseDesigner/components/shared/database-preview-pane.component';
import type { EntityTableSpec } from '../DatabaseDesigner/database-designer.types';

/**
 * PR2-S07: Verifies Explorer ERD hosts (`EntityAdminDashboardComponent`,
 * `DatabasePreviewPaneComponent`) preserve unchanged host APIs, real DDL +
 * ERD preview projections, schema grouping, and entity form navigation wiring.
 */

const DASHBOARDS_SRC = path.resolve(__dirname, '..');

vi.mock('@memberjunction/core', () => ({
  Metadata: class {
    public Entities = [
      {
        Name: 'ICF_CompetitionEntries',
        SchemaName: 'icf_competitions',
        BaseTable: 'CompetitionEntry',
        Fields: [
          { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, IsNameField: false },
          { Name: 'EntryCode', Type: 'nvarchar', Length: 64, IsPrimaryKey: false, AllowsNull: false, IsNameField: true },
        ],
      },
      {
        Name: 'ICF_ArtisanMembers',
        SchemaName: 'icf_membership',
        BaseTable: 'ArtisanMember',
        Fields: [
          { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, IsNameField: false },
          { Name: 'MemberName', Type: 'nvarchar', Length: 120, IsPrimaryKey: false, AllowsNull: false, IsNameField: true },
        ],
      },
    ];
  },
}));

describe('Explorer ERD Host Contracts & Previews (PR2-S07)', () => {
  it('preserves EntityAdminDashboard <mj-erd-composite> host bindings and openRecord/entityOpened navigation outputs', () => {
    const html = fs.readFileSync(
      path.join(DASHBOARDS_SRC, 'EntityAdmin/entity-admin-dashboard.component.html'),
      'utf8',
    );
    expect(html).toContain('<mj-erd-composite');
    expect(html).toContain('[isRefreshingERD]="isRefreshingERD"');
    expect(html).toContain('(stateChange)="onStateChange($event)"');
    expect(html).toContain('(userStateChange)="onUserStateChange($event)"');
    expect(html).toContain('(entityOpened)="onEntityOpened($event)"');
    expect(html).toContain('(openRecord)="onOpenRecord($event)"');
  });

  it('preserves DatabasePreviewPane <mj-erd-diagram> bindings and builds real grouped ERD + SQL previews', () => {
    const html = fs.readFileSync(
      path.join(DASHBOARDS_SRC, 'DatabaseDesigner/components/shared/database-preview-pane.component.html'),
      'utf8',
    );
    expect(html).toContain('<mj-erd-diagram');
    expect(html).toContain('[nodes]="ErdNodes"');
    expect(html).toContain('[focusNodeId]="FocusNodeId"');
    expect(html).toContain('[focusDepth]="1"');
    expect(html).toContain('[readOnly]="true"');
    expect(html).toContain('[config]="ErdConfig"');

    const draft: EntityTableSpec = {
      SchemaName: 'icf_competitions',
      TableName: 'TastingFlightScore',
      EntityName: 'ICF_TastingFlightScores',
      Description: 'Anonymous flight tasting score sheet for World Cheese Cup judging.',
      Columns: [
        { Name: 'ID', SqlType: 'UNIQUEIDENTIFIER', IsPrimaryKey: true, IsNullable: false },
        { Name: 'CompetitionEntryID', SqlType: 'UNIQUEIDENTIFIER', IsPrimaryKey: false, IsNullable: false },
        { Name: 'JudgeMemberID', SqlType: 'UNIQUEIDENTIFIER', IsPrimaryKey: false, IsNullable: true },
        { Name: 'AromaScore', SqlType: 'DECIMAL(5,2)', IsPrimaryKey: false, IsNullable: false },
      ],
      ForeignKeys: [
        {
          ColumnName: 'CompetitionEntryID',
          ReferencedSchema: 'icf_competitions',
          ReferencedTable: 'CompetitionEntry',
          ReferencedColumn: 'ID',
        },
        {
          ColumnName: 'JudgeMemberID',
          ReferencedSchema: 'icf_membership',
          ReferencedTable: 'ArtisanMember',
          ReferencedColumn: 'ID',
        },
      ],
    };

    const nodes = DatabasePreviewPaneComponent.BuildErdNodes(draft);
    expect(nodes.length).toBe(3);
    const focusNode = nodes.find((n) => n.name === 'ICF_TastingFlightScores');
    expect(focusNode).toBeDefined();
    expect(focusNode?.schemaName).toBe('icf_competitions');
    expect(focusNode?.fields.some((f) => f.name === 'ID' && f.isPrimaryKey)).toBe(true);
    expect(focusNode?.fields.some((f) => f.name === 'CompetitionEntryID' && f.relatedNodeId != null)).toBe(true);
    expect(focusNode?.fields.some((f) => f.name === 'JudgeMemberID' && f.allowsNull)).toBe(true);

    const schemas = new Set(nodes.map((n) => n.schemaName));
    expect(schemas.has('icf_competitions')).toBe(true);
    expect(schemas.has('icf_membership')).toBe(true);

    const sql = DatabasePreviewPaneComponent.BuildSqlText(draft, false);
    expect(sql).toContain('CREATE TABLE');
    expect(sql).toContain('[icf_competitions].[TastingFlightScore]');
    expect(sql).toContain('FOREIGN KEY');
  });
});
