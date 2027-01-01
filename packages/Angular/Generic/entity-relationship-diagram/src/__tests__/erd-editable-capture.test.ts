import { describe, it, expect } from 'vitest';
import type { EntityInfo, UserInfo } from '@memberjunction/core';
import { BuildAuthorizedErdCaptureScope } from '../lib/utils/erd-editable-capture';

function makeMockEntity(params: {
  id: string;
  name: string;
  schema: string;
  canRead?: boolean;
  deniedFields?: string[];
  fields: Array<{
    id: string;
    name: string;
    type?: string;
    seq: number;
    pk?: boolean;
    nullable?: boolean;
    relatedEntityId?: string;
  }>;
}): EntityInfo {
  const fields = params.fields.map((f) => ({
    ID: f.id,
    Name: f.name,
    Type: f.type ?? 'nvarchar',
    Length: 100,
    Sequence: f.seq,
    IsPrimaryKey: Boolean(f.pk),
    AllowsNull: Boolean(f.nullable),
    IsUnique: Boolean(f.pk),
    RelatedEntityID: f.relatedEntityId ?? null,
  }));
  const pks = fields.filter((f) => f.IsPrimaryKey);
  return {
    ID: params.id,
    Name: params.name,
    SchemaName: params.schema,
    Fields: fields,
    PrimaryKeys: pks,
    FirstPrimaryKey: pks[0],
    GetUserPermisions: () => ({ CanRead: params.canRead !== false }),
    get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
    GetDeniedReadFields: () => params.deniedFields ?? [],
  } as unknown as EntityInfo;
}

describe('BuildAuthorizedErdCaptureScope — FLS & Entity Security Scrubbing', () => {
  const viewer = { ID: 'u-11111111-1111-1111-1111-111111111111', Name: 'Claire' } as unknown as UserInfo;

  it('scrubs unreadable entities, denied FLS columns, and FKs touching denied fields', () => {
    const members = makeMockEntity({
      id: '11111111-1111-1111-1111-111111111111',
      name: 'ICF: Members',
      schema: 'icf',
      deniedFields: ['TaxID', 'ConfidentialTierID'],
      fields: [
        { id: 'f-m-id', name: 'ID', type: 'uniqueidentifier', seq: 1, pk: true },
        { id: 'f-m-name', name: 'DisplayName', type: 'nvarchar', seq: 2 },
        { id: 'f-m-tax', name: 'TaxID', type: 'nvarchar', seq: 3 },
        {
          id: 'f-m-tier',
          name: 'ConfidentialTierID',
          type: 'uniqueidentifier',
          seq: 4,
          relatedEntityId: '22222222-2222-2222-2222-222222222222',
        },
      ],
    });
    const orders = makeMockEntity({
      id: '22222222-2222-2222-2222-222222222222',
      name: 'ICF: Orders',
      schema: 'icf',
      fields: [
        { id: 'f-o-id', name: 'ID', type: 'uniqueidentifier', seq: 1, pk: true },
        {
          id: 'f-o-member',
          name: 'MemberID',
          type: 'uniqueidentifier',
          seq: 2,
          relatedEntityId: '11111111-1111-1111-1111-111111111111',
        },
      ],
    });
    const restrictedPayroll = makeMockEntity({
      id: '33333333-3333-3333-3333-333333333333',
      name: 'ICF: Payroll',
      schema: 'hr',
      canRead: false,
      fields: [{ id: 'f-p-id', name: 'ID', type: 'uniqueidentifier', seq: 1, pk: true }],
    });

    const result = BuildAuthorizedErdCaptureScope([members, orders, restrictedPayroll], [], viewer, {
      Title: 'ICF Core Domain ERD',
      IncludeSchemaZones: true,
    });

    expect(result.AuthorizedEntityCount).toBe(2);
    expect(result.AuthorizedForeignKeyCount).toBe(1);
    expect(result.Document.SchemaVersion).toBe(2);
    expect(result.Document.Preset).toBe('erd');
    expect(result.Document.Nodes).toHaveLength(2);
    expect(result.Document.Groups.length).toBeGreaterThanOrEqual(1);

    const serialized = JSON.stringify(result.Document);
    expect(serialized).not.toContain('TaxID');
    expect(serialized).not.toContain('ConfidentialTierID');
    expect(serialized).not.toContain('ICF: Payroll');
  });

  it('omits schema zones when IncludeSchemaZones is false', () => {
    const members = makeMockEntity({
      id: '11111111-1111-1111-1111-111111111111',
      name: 'ICF: Members',
      schema: 'icf',
      fields: [{ id: 'f-m-id', name: 'ID', type: 'uniqueidentifier', seq: 1, pk: true }],
    });

    const result = BuildAuthorizedErdCaptureScope([members], [], viewer, {
      Title: 'Flat ERD',
      IncludeSchemaZones: false,
    });

    expect(result.Document.Groups).toHaveLength(0);
    expect(result.Document.Nodes[0].GroupID).toBeUndefined();
  });

  it('H1 regression: rejects empty visible selection without falling back to allEntities and preserves measured positions, collapsed state, and viewport', () => {
    const ent = makeMockEntity({
      id: '11111111-1111-4111-8111-111111111111',
      name: 'MoreCheese: Events',
      schema: 'morecheese_events',
      fields: [
        { id: 'f1', name: 'ID', seq: 1, pk: true },
        { id: 'f2', name: 'Name', seq: 2 },
      ],
    });
    const emptyRes = BuildAuthorizedErdCaptureScope([], [ent], null, { Title: 'Empty Scope' });
    expect(emptyRes.AuthorizedEntityCount).toBe(0);
    expect(emptyRes.Document.Nodes).toHaveLength(0);

    const measuredRes = BuildAuthorizedErdCaptureScope([ent], [ent], null, {
      Title: 'Measured Layout',
      NodePositions: { '11111111-1111-4111-8111-111111111111': { x: 412, y: 268 } },
      ShowFieldDetails: false,
      InitialViewport: { PageID: 'page_erd_1', Center: { X: 300, Y: 200 }, Zoom: 0.85 },
    });
    expect(measuredRes.AuthorizedEntityCount).toBe(1);
    expect(measuredRes.Document.Nodes[0]?.Position).toEqual({ X: 412, Y: 268 });
    expect(measuredRes.Document.Nodes[0]?.Collapsed).toBe(true);
    expect(measuredRes.Document.InitialViewport).toEqual({ PageID: 'page_erd_1', Center: { X: 300, Y: 200 }, Zoom: 0.85 });
  });
});
