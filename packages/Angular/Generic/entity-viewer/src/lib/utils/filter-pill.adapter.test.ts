import { describe, it, expect } from 'vitest';
import { EntityInfo, FieldPermissionAccess, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import {
  CollectListFilterIds,
  FilterPillAdapter,
  HasExtendedFilterNodes,
  type ExtendedCompositeFilterDescriptor,
} from '@memberjunction/viewing-core';

const HR_ROLE_ID = 'E1111111-1111-1111-1111-111111111111';
const INTERN_ROLE_ID = 'E2222222-2222-2222-2222-222222222222';
const LIST_VIP_ID = 'F1111111-1111-1111-1111-111111111111';
const LIST_BLOCKED_ID = 'F2222222-2222-2222-2222-222222222222';

function makeEmployeesEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E0000001-0000-0000-0000-000000000001',
    Name: 'Employees',
    DisplayName: 'Employees',
    EnableFieldLevelSecurity: true,
    Fields: [
      {
        ID: 'f-name',
        EntityID: 'E0000001-0000-0000-0000-000000000001',
        Sequence: 1,
        Name: 'FullName',
        DisplayName: 'Full Name',
        Type: 'nvarchar',
        EntityFieldPermissions: [
          { ID: 'p1', EntityFieldID: 'f-name', RoleID: INTERN_ROLE_ID, ReadAccess: FieldPermissionAccess.Allow },
          { ID: 'p2', EntityFieldID: 'f-name', RoleID: HR_ROLE_ID, ReadAccess: FieldPermissionAccess.Allow },
        ],
      },
      {
        ID: 'f-salary',
        EntityID: 'E0000001-0000-0000-0000-000000000001',
        Sequence: 2,
        Name: 'Salary',
        DisplayName: 'Salary',
        Type: 'money',
        EntityFieldPermissions: [
          { ID: 'p3', EntityFieldID: 'f-salary', RoleID: HR_ROLE_ID, ReadAccess: FieldPermissionAccess.Allow },
        ],
      },
    ],
  });
}

describe('FilterPillAdapter integration via @memberjunction/viewing-core', () => {
  it('converts simple filters, nested OR groups, and PR #7481 related/list AST nodes to readable pills and extracts list IDs', () => {
    const ast: ExtendedCompositeFilterDescriptor = {
      logic: 'and',
      filters: [
        { field: 'FullName', operator: 'contains', value: 'Alice' },
        {
          logic: 'or',
          filters: [
            { field: 'Department', operator: 'eq', value: 'Engineering' },
            { field: 'Department', operator: 'eq', value: 'Product' },
          ],
        },
        {
          related: { kind: 'reverse', relatedEntity: 'Projects', joinField: 'OwnerID' },
          quantifier: 'any',
          where: { field: 'Status', operator: 'eq', value: 'Active' },
        },
        {
          list: { listId: LIST_VIP_ID },
          quantifier: 'any',
        },
        {
          list: { listId: LIST_BLOCKED_ID },
          quantifier: 'none',
        },
      ],
    };

    expect(HasExtendedFilterNodes(ast)).toBe(true);
    expect(CollectListFilterIds(ast)).toEqual([LIST_VIP_ID, LIST_BLOCKED_ID]);

    const pills = FilterPillAdapter.ToPills(ast, {
      EntityInfo: makeEmployeesEntity(),
      ResolveListName: (id) => (id === LIST_VIP_ID ? 'VIP Customers' : undefined),
    });

    expect(pills).toHaveLength(5);
    expect(pills[0].Kind).toBe('field');
    expect(pills[0].Label).toContain('Full Name');
    expect(pills[1].Kind).toBe('group');
    expect(pills[1].Logic).toBe('or');
    expect(pills[2].Kind).toBe('related');
    expect(pills[2].RelatedEntity).toBe('Projects');
    expect(pills[3].Kind).toBe('list');
    expect(pills[3].Label).toContain('VIP Customers');
    expect(pills[4].Kind).toBe('list');
    expect(pills[4].Quantifier).toBe('none');
  });

  it('omits FLS-denied field pills for restricted users and removes individual pills immutably by path', () => {
    const entity = makeEmployeesEntity();
    const intern = new UserInfo(null as unknown as IMetadataProvider, {
      ID: 'user-intern',
      Email: 'intern@example.com',
      Type: 'User',
      UserRoles: [{ UserID: 'user-intern', RoleID: INTERN_ROLE_ID }],
    });

    const filter: ExtendedCompositeFilterDescriptor = {
      logic: 'and',
      filters: [
        { field: 'FullName', operator: 'eq', value: 'Bob' },
        { field: 'Salary', operator: 'gt', value: 150000 },
      ],
    };

    const visibleForIntern = FilterPillAdapter.ToPills(filter, { EntityInfo: entity, User: intern });
    expect(visibleForIntern).toHaveLength(1);
    expect(visibleForIntern[0].Field).toBe('FullName');

    const afterRemoval = FilterPillAdapter.RemovePill(filter, visibleForIntern[0].Path);
    expect(afterRemoval?.filters).toHaveLength(1);
    expect(filter.filters).toHaveLength(2);
  });
});
