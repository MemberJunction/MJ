import { describe, it, expect, vi } from 'vitest';
import { EntityFieldInfo, EntityInfo, UserInfo, type CompositeFilterDescriptor } from '@memberjunction/core';
import {
  CollectListFilterIds,
  FilterPillAdapter,
  HasExtendedFilterNodes,
  IsListFilterDescriptor,
  IsRelatedFilterDescriptor,
  IsRelativeDateValue,
  type ExtendedCompositeFilterDescriptor,
  type ListFilterDescriptor,
  type RelatedFilterDescriptor,
  type RelativeDateValue,
} from './filter-pill.adapter.js';

function makeEntity(deniedReadFields: string[] = []): EntityInfo {
  const fields = [
    new EntityFieldInfo({ ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }),
    new EntityFieldInfo({ ID: 'F2', Name: 'Name', DisplayName: 'Account Name', Type: 'nvarchar' }),
    new EntityFieldInfo({ ID: 'F3', Name: 'Status', DisplayName: 'Status', Type: 'nvarchar' }),
    new EntityFieldInfo({ ID: 'F4', Name: 'AnnualRevenue', DisplayName: 'Annual Revenue', Type: 'decimal' }),
    new EntityFieldInfo({ ID: 'F5', Name: 'CreatedAt', DisplayName: 'Created At', Type: 'datetimeoffset' }),
    new EntityFieldInfo({ ID: 'F6', Name: 'SecretScore', DisplayName: 'Secret Score', Type: 'int' }),
  ];
  const entity = new EntityInfo({
    ID: 'E1',
    Name: 'Accounts',
    BaseTable: 'Account',
    BaseView: 'vwAccounts',
  });
  Object.defineProperty(entity, 'Fields', { value: fields, configurable: true });
  const deniedSet = new Set(deniedReadFields.map((f) => f.toLowerCase()));
  entity.EnableFieldLevelSecurity = true;
  entity.GetDeniedReadFields = vi.fn(() => deniedSet);
  return entity;
}

describe('FilterPillAdapter & PR #7481 Discriminated Unions', () => {
  it('recognizes RelativeDateValue, RelatedFilterDescriptor, and ListFilterDescriptor type guards', () => {
    const relDate: RelativeDateValue = { relative: 'last', amount: 30, unit: 'days' };
    expect(IsRelativeDateValue(relDate)).toBe(true);
    expect(IsRelativeDateValue({ relative: 'next', amount: 7, unit: 'days' })).toBe(true);
    expect(IsRelativeDateValue({ relative: 'last', amount: '30', unit: 'days' })).toBe(false);

    const reverseRel: RelatedFilterDescriptor = {
      related: { kind: 'reverse', relatedEntity: 'Contacts', joinField: 'AccountID' },
      quantifier: 'any',
      where: { logic: 'and', filters: [{ field: 'IsPrimary', operator: 'eq', value: true }] },
    };
    const forwardRel: RelatedFilterDescriptor = {
      related: { kind: 'forward', relatedEntity: 'Organizations', field: 'OrganizationID' },
      quantifier: 'none',
    };
    const polyRel: RelatedFilterDescriptor = {
      related: {
        kind: 'polymorphic',
        relatedEntity: 'Tasks',
        recordIdField: 'RecordID',
        entityIdField: 'EntityID',
      },
      quantifier: 'any',
    };
    expect(IsRelatedFilterDescriptor(reverseRel)).toBe(true);
    expect(IsRelatedFilterDescriptor(forwardRel)).toBe(true);
    expect(IsRelatedFilterDescriptor(polyRel)).toBe(true);
    expect(IsRelatedFilterDescriptor({ related: { kind: 'invalid', relatedEntity: 'X' }, quantifier: 'any' })).toBe(false);

    const listNode: ListFilterDescriptor = {
      list: { listId: 'AABBCCDD-1111-2222-3333-444455556666' },
      quantifier: 'any',
    };
    expect(IsListFilterDescriptor(listNode)).toBe(true);
    expect(IsListFilterDescriptor({ list: { listId: 123 }, quantifier: 'any' })).toBe(false);
  });

  it('CollectListFilterIds extracts deduplicated list IDs across root, nested groups, and related.where', () => {
    const ast: ExtendedCompositeFilterDescriptor = {
      logic: 'and',
      filters: [
        { list: { listId: 'list-1111' }, quantifier: 'any' },
        {
          logic: 'or',
          filters: [
            { list: { listId: 'list-2222' }, quantifier: 'none' },
            { list: { listId: 'list-1111' }, quantifier: 'any' },
          ],
        },
        {
          related: { kind: 'reverse', relatedEntity: 'Contacts', joinField: 'AccountID' },
          quantifier: 'any',
          where: {
            logic: 'and',
            filters: [{ list: { listId: 'list-3333' }, quantifier: 'any' }],
          },
        },
      ],
    };

    expect(CollectListFilterIds(ast)).toEqual(['list-1111', 'list-2222', 'list-3333']);
    expect(HasExtendedFilterNodes(ast)).toBe(true);
  });

  it('formats standard field pills, relative date pills, related pills, and list pills with ResolveListName and #<shortId> fallback', () => {
    const entity = makeEntity();
    const ast: ExtendedCompositeFilterDescriptor = {
      logic: 'and',
      filters: [
        { field: 'Name', operator: 'startswith', value: 'Acme' },
        { field: 'CreatedAt', operator: 'gte', value: { relative: 'last', amount: 14, unit: 'days' } },
        {
          related: { kind: 'reverse', relatedEntity: 'Contacts', joinField: 'AccountID' },
          quantifier: 'any',
          where: { logic: 'and', filters: [{ field: 'Status', operator: 'eq', value: 'Active' }] },
        },
        { list: { listId: 'abcdef12-3456-7890-abcd-ef1234567890' }, quantifier: 'any' },
        { list: { listId: '99887766-5544-3322-1100-aabbccddeeff' }, quantifier: 'none' },
      ],
    };

    const pills = FilterPillAdapter.ToPills(ast, {
      EntityInfo: entity,
      ResolveListName: (id) => (id.startsWith('abcdef12') ? 'VIP Accounts' : undefined),
    });

    expect(pills).toHaveLength(5);
    expect(pills[0]).toMatchObject({ Kind: 'field', Label: 'Account Name starts with Acme', Path: [0] });
    expect(pills[1]).toMatchObject({ Kind: 'field', Label: 'Created At >= last 14 days', Path: [1] });
    expect(pills[2]).toMatchObject({
      Kind: 'related',
      RelatedEntity: 'Contacts',
      Quantifier: 'any',
      Label: 'Has Contacts (Status = Active)',
      Path: [2],
    });
    expect(pills[3]).toMatchObject({
      Kind: 'list',
      ListId: 'abcdef12-3456-7890-abcd-ef1234567890',
      Quantifier: 'any',
      Label: 'In list: VIP Accounts',
      Path: [3],
    });
    expect(pills[4]).toMatchObject({
      Kind: 'list',
      ListId: '99887766-5544-3322-1100-aabbccddeeff',
      Quantifier: 'none',
      Label: 'Not in list: #99887766',
      Path: [4],
    });
  });

  it('omits FLS-denied fields and fields outside AllowedFields from emitted pills', () => {
    const entity = makeEntity(['SecretScore']);
    const user = new UserInfo({ ID: 'U1', Name: 'Restricted User', Email: 'u@test.com' });
    const filter: CompositeFilterDescriptor = {
      logic: 'and',
      filters: [
        { field: 'SecretScore', operator: 'gt', value: 80 },
        { field: 'Status', operator: 'eq', value: 'Open' },
        { field: 'AnnualRevenue', operator: 'gte', value: 1000 },
      ],
    };

    const pillsByFls = FilterPillAdapter.ToPills(filter, { EntityInfo: entity, User: user });
    expect(pillsByFls.map((p) => p.Field)).toEqual(['Status', 'AnnualRevenue']);

    const pillsByAllowlist = FilterPillAdapter.ToPills(filter, {
      EntityInfo: entity,
      AllowedFields: new Set(['Status']),
    });
    expect(pillsByAllowlist.map((p) => p.Field)).toEqual(['Status']);
  });

  it('RemovePill immutably deletes a target node and prunes empty nested groups', () => {
    const filter: ExtendedCompositeFilterDescriptor = {
      logic: 'and',
      filters: [
        { field: 'Status', operator: 'eq', value: 'Active' },
        {
          logic: 'or',
          filters: [{ list: { listId: 'list-1' }, quantifier: 'any' }],
        },
      ],
    };

    const afterGroupLeafRemoved = FilterPillAdapter.RemovePill(filter, [1, 0]);
    expect(afterGroupLeafRemoved.filters).toHaveLength(1);
    expect(afterGroupLeafRemoved.filters[0]).toEqual({ field: 'Status', operator: 'eq', value: 'Active' });
    // Original object untouched
    expect(filter.filters).toHaveLength(2);
  });

  it('detects HasExtendedFilterNodes false for pure legacy filters and true for RelativeDateValue', () => {
    const legacy: CompositeFilterDescriptor = {
      logic: 'and',
      filters: [{ field: 'Status', operator: 'eq', value: 'Active' }],
    };
    expect(HasExtendedFilterNodes(legacy)).toBe(false);

    const withRelative: CompositeFilterDescriptor = {
      logic: 'and',
      filters: [{ field: 'CreatedAt', operator: 'gte', value: { relative: 'last', amount: 7, unit: 'days' } }],
    };
    expect(HasExtendedFilterNodes(withRelative)).toBe(true);
  });

  it('formats singular relative date, polymorphic related pills, and preserves related leaf where against parent FLS sets', () => {
    const entity = makeEntity(['Status']);
    const user = new UserInfo({ ID: 'U1', Name: 'Restricted', Email: 'r@test.com' });
    const ast: ExtendedCompositeFilterDescriptor = {
      logic: 'and',
      filters: [
        { field: 'CreatedAt', operator: 'gte', value: { relative: 'last', amount: 1, unit: 'days' } },
        {
          related: {
            kind: 'polymorphic',
            relatedEntity: 'Tasks',
            recordIdField: 'RecordID',
            entityIdField: 'EntityID',
          },
          quantifier: 'none',
          where: { field: 'Status', operator: 'eq', value: 'Open' },
        },
      ],
    };

    const pills = FilterPillAdapter.ToPills(ast, {
      EntityInfo: entity,
      User: user,
      AllowedFields: new Set(['CreatedAt']),
    });
    expect(pills).toHaveLength(2);
    expect(pills[0].Label).toBe('Created At >= last 1 day');
    expect(pills[1].Kind).toBe('related');
    expect(pills[1].Label).toBe('No Tasks (Status = Open)');
  });
});
