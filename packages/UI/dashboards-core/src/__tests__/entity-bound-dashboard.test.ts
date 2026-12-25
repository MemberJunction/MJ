import { describe, expect, it } from 'vitest';
import { CompositeKey, EntityInfo, KeyValuePair } from '@memberjunction/core';
import {
    BuildBoundRecordPropertyValues,
    BuildDashboardConfig,
    GetDashboardBoundEntityName,
    IsEntityBoundDashboard,
    MatchDashboardsForEntity,
    ParseDashboardConfig,
    ValidateDashboardConfig,
    type DashboardMatchCandidate,
    type DashboardProperty,
} from '../index.js';

function makeEntity(spec: {
    Name: string;
    CodeName?: string;
    BaseTable?: string;
    PrimaryKeys: Array<{ Name: string }>;
    Fields?: Array<{ Name: string; DisplayName?: string; IsPrimaryKey?: boolean; RelatedEntity?: string }>;
}): EntityInfo {
    const pkNames = new Set(spec.PrimaryKeys.map(pk => pk.Name));
    const fields = spec.Fields ?? spec.PrimaryKeys.map(pk => ({ Name: pk.Name, IsPrimaryKey: true }));
    return new EntityInfo({
        ID: `entity-${spec.Name}`,
        Name: spec.Name,
        CodeName: spec.CodeName ?? spec.Name.replace(/[^A-Za-z0-9]/g, ''),
        BaseTable: spec.BaseTable ?? spec.Name.replace(/[^A-Za-z0-9]/g, ''),
        Fields: fields.map(f => ({
            Name: f.Name,
            DisplayName: f.DisplayName ?? f.Name,
            IsPrimaryKey: f.IsPrimaryKey ?? pkNames.has(f.Name),
            RelatedEntity: f.RelatedEntity ?? '',
        })),
    });
}

describe('Entity-Bound Dashboard L0 helpers', () => {
    const personEntity = makeEntity({
        Name: 'MJ_BizApps_Common: People',
        CodeName: 'People',
        BaseTable: 'Person',
        PrimaryKeys: [{ Name: 'ID' }],
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: 'FullName' },
            { Name: 'Email' },
        ],
    });

    const compositeEntity = makeEntity({
        Name: 'MJ_BizApps_Common: Org Memberships',
        CodeName: 'OrgMemberships',
        BaseTable: 'OrgMembership',
        PrimaryKeys: [{ Name: 'OrgID' }, { Name: 'PersonID' }],
        Fields: [
            { Name: 'OrgID', IsPrimaryKey: true, RelatedEntity: 'MJ_BizApps_Common: Organizations' },
            { Name: 'PersonID', IsPrimaryKey: true, RelatedEntity: 'MJ_BizApps_Common: People' },
            { Name: 'Role' },
        ],
    });

    const orderEntity = makeEntity({
        Name: 'MJ_BizApps_Orders: Order Headers',
        CodeName: 'OrderHeaders',
        BaseTable: 'OrderHeader',
        PrimaryKeys: [{ Name: 'ID' }],
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: 'OrderNumber' },
            { Name: 'BillToPersonID', DisplayName: 'Bill To Person', RelatedEntity: 'MJ_BizApps_Common: People' },
            { Name: 'ShipToPersonID', DisplayName: 'Ship To Person', RelatedEntity: 'MJ_BizApps_Common: People' },
            { Name: 'BillToOrganizationID', DisplayName: 'Bill To Organization', RelatedEntity: 'MJ_BizApps_Common: Organizations' },
            { Name: 'SecretPersonID', DisplayName: 'Secret Person', RelatedEntity: 'MJ_BizApps_Common: People' },
        ],
    });

    it('detects and extracts BoundEntityName across config objects, JSON strings, and entity shapes', () => {
        expect(IsEntityBoundDashboard(null)).toBe(false);
        expect(IsEntityBoundDashboard({})).toBe(false);
        expect(IsEntityBoundDashboard({ BoundEntityName: '   ' })).toBe(false);
        expect(GetDashboardBoundEntityName('not-json')).toBeNull();

        expect(IsEntityBoundDashboard({ BoundEntityName: 'MJ: AI Agents' })).toBe(true);
        expect(GetDashboardBoundEntityName({ BoundEntityName: '  MJ: AI Agents  ' })).toBe('MJ: AI Agents');
        expect(GetDashboardBoundEntityName(JSON.stringify({ layout: null, BoundEntityName: 'MJ: Users' }))).toBe('MJ: Users');
        expect(GetDashboardBoundEntityName({ UIConfigDetails: JSON.stringify({ layoutMode: 'card-grid', BoundEntityName: 'MJ: Entities' }) })).toBe('MJ: Entities');
    });

    it('round-trips BoundEntityName cleanly through BuildDashboardConfig and ParseDashboardConfig for both Card Grid and Golden Layout', () => {
        const cgJson = BuildDashboardConfig(
            [{ ViewID: '11111111-1111-1111-1111-111111111111', Title: 'Activity', ColSpan: 6 }],
            { LayoutMode: 'card-grid', BoundEntityName: 'MJ: AI Agents' },
        );
        const parsedCg = ParseDashboardConfig(cgJson);
        expect(parsedCg.LayoutMode).toBe('card-grid');
        expect(parsedCg.BoundEntityName).toBe('MJ: AI Agents');
        expect(IsEntityBoundDashboard(cgJson)).toBe(true);

        const glJson = BuildDashboardConfig(
            [{ QueryID: '22222222-2222-2222-2222-222222222222', Title: 'Metrics' }],
            { LayoutMode: 'golden-layout', BoundEntityName: 'MJ: Users' },
        );
        const parsedGl = ParseDashboardConfig(glJson);
        expect(parsedGl.LayoutMode).toBe('golden-layout');
        expect(parsedGl.BoundEntityName).toBe('MJ: Users');
    });

    it('validates BoundEntityName in ValidateDashboardConfig', () => {
        expect(ValidateDashboardConfig({ layout: null, settings: { theme: 'light', showHeaders: true, enablePopout: false, enableMaximize: true, enableDragDrop: true, enableResize: true }, BoundEntityName: 'MJ: AI Agents' })).toEqual([]);
        const errs = ValidateDashboardConfig({ layout: null, settings: { theme: 'light', showHeaders: true, enablePopout: false, enableMaximize: true, enableDragDrop: true, enableResize: true }, BoundEntityName: '   ' });
        expect(errs.length).toBe(1);
    });

    it('builds single-PK bound property values including exact PK, RecordID, <EntityShortName>ID aliases, and @record.* fields', () => {
        const declaredProps: DashboardProperty[] = [
            { Name: 'PersonID', Type: 'uuid', IsRequired: true },
            { Name: 'Email', Type: 'string' },
        ];
        const values = BuildBoundRecordPropertyValues(
            personEntity,
            { ID: 'AAAA1111-2222-3333-4444-555566667777', FullName: 'Ada Lovelace', Email: 'ada@example.com' },
            declaredProps,
        );
        expect(values['ID']).toBe('AAAA1111-2222-3333-4444-555566667777');
        expect(values['RecordID']).toBe('AAAA1111-2222-3333-4444-555566667777');
        expect(values['PersonID']).toBe('AAAA1111-2222-3333-4444-555566667777');
        expect(values['@record.ID']).toBe('AAAA1111-2222-3333-4444-555566667777');
        expect(values['@record.FullName']).toBe('Ada Lovelace');
        expect(values['Email']).toBe('ada@example.com');
    });

    it('builds composite-PK bound property values from both CompositeKey and compact URL segment', () => {
        const ck = new CompositeKey();
        ck.KeyValuePairs = [
            new KeyValuePair('OrgID', 'ORG-01'),
            new KeyValuePair('PersonID', 'PER-99'),
        ];
        const fromCk = BuildBoundRecordPropertyValues(compositeEntity, ck, [
            { Name: 'OrgID', Type: 'string', IsRequired: true },
            { Name: 'PersonID', Type: 'string', IsRequired: true },
        ]);
        expect(fromCk['OrgID']).toBe('ORG-01');
        expect(fromCk['PersonID']).toBe('PER-99');
        expect(fromCk['@record.OrgID']).toBe('ORG-01');
        expect(fromCk['@record.PersonID']).toBe('PER-99');
        expect(fromCk['RecordID']).toBe('OrgID|ORG-01||PersonID|PER-99');

        const fromSegment = BuildBoundRecordPropertyValues(compositeEntity, 'OrgID|ORG-01||PersonID|PER-99');
        expect(fromSegment['OrgID']).toBe('ORG-01');
        expect(fromSegment['PersonID']).toBe('PER-99');
    });

    it('ranks Direct Matches and Related FK Matches cleanly while respecting FLS denied fields', () => {
        const dashboards: DashboardMatchCandidate[] = [
            {
                ID: 'd1',
                Name: 'Order 360',
                Type: 'Config',
                UIConfigDetails: JSON.stringify({ layoutMode: 'card-grid', BoundEntityName: 'MJ_BizApps_Orders: Order Headers' }),
            },
            {
                ID: 'd2',
                Name: 'Person 360',
                Type: 'Config',
                UIConfigDetails: JSON.stringify({ layoutMode: 'card-grid', BoundEntityName: 'MJ_BizApps_Common: People' }),
            },
            {
                ID: 'd3',
                Name: 'Organization 360',
                Type: 'Config',
                UIConfigDetails: JSON.stringify({ layout: null, BoundEntityName: 'MJ_BizApps_Common: Organizations' }),
            },
            {
                ID: 'd4',
                Name: 'Executive Home (Standalone)',
                Type: 'Config',
                UIConfigDetails: JSON.stringify({ layoutMode: 'card-grid' }),
            },
            {
                ID: 'd5',
                Name: 'Code Dashboard',
                Type: 'Code',
                UIConfigDetails: JSON.stringify({ BoundEntityName: 'MJ_BizApps_Orders: Order Headers' }),
            },
        ];

        const matched = MatchDashboardsForEntity(dashboards, orderEntity, {
            DeniedFieldNames: new Set(['SecretPersonID']),
        });

        expect(matched.DirectMatches.map(m => m.DashboardName)).toEqual(['Order 360']);
        expect(matched.DirectMatches[0].MatchKind).toBe('direct');
        expect(matched.DirectMatches[0].LayoutMode).toBe('card-grid');

        expect(matched.ForeignKeyMatches.map(m => `${m.DashboardName} via ${m.SourceForeignKeyField}`)).toEqual([
            'Organization 360 via BillToOrganizationID',
            'Person 360 via BillToPersonID',
            'Person 360 via ShipToPersonID',
        ]);
        expect(matched.ForeignKeyMatches.some(m => m.SourceForeignKeyField === 'SecretPersonID')).toBe(false);
    });
});

describe('PK type validation & DashboardPropertyResolver standalone isolation (M6, M12)', () => {
  it('rejects non-UUID values for uniqueidentifier PK fields', () => {
    const agentEntity = new EntityInfo({
      ID: 'E-A',
      Name: 'MJ: AI Agents',
      Fields: [{ Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }],
    });
    expect(BuildBoundRecordPropertyValues(agentEntity, '1) OR (1=1')).toEqual({});
    expect(BuildBoundRecordPropertyValues(agentEntity, { ID: 'not-a-uuid', Name: 'Bad' })['ID']).toBeUndefined();
  });

  it('does not expose undeclared host values on standalone DashboardPropertyResolver instances', async () => {
    const { DashboardPropertyResolver } = await import('../dashboard-properties.js');
    const resolver = new DashboardPropertyResolver([{ Name: 'Region', Type: 'string' }], () => ({}));
    resolver.SetHostValues({ Region: 'West', SecretExtra: 'hidden', RecordID: 'should-not-leak' });
    const standalone = resolver.ValuesFor('panel-1');
    expect(standalone['Region']).toBe('West');
    expect(standalone['SecretExtra']).toBeUndefined();
    expect(standalone['RecordID']).toBeUndefined();

    resolver.SetAllowBoundRecordKeys(true);
    const bound = resolver.ValuesFor('panel-1');
    expect(bound['RecordID']).toBe('should-not-leak');
  });
});
