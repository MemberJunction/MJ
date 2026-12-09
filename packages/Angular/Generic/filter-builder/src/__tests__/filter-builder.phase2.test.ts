import { describe, expect, it, vi } from 'vitest';
import type { DomSanitizer } from '@angular/platform-browser';
import type { CompositeFilterDescriptor, RelatedFilterDescriptor } from '@memberjunction/core';
import { FilterBuilderComponent } from '../lib/filter-builder/filter-builder.component';
import { FilterGroupComponent } from '../lib/filter-group/filter-group.component';
import { FilterRuleComponent } from '../lib/filter-rule/filter-rule.component';
import {
  CreateListFilter,
  CreateRelatedFilter,
  RelatedOptionKey,
  type FilterListOption,
  type FilterRelatedOption,
} from '../lib/types/filter.types';

describe('Phase 2 Filter Builder UI — Related, List & Relative Date Authoring', () => {
  const sanitizerStub = {
    bypassSecurityTrustHtml: (html: string) => html,
  } as unknown as DomSanitizer;

  const userRolesOption: FilterRelatedOption = {
    Key: RelatedOptionKey({ kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' }),
    Label: 'User Roles',
    Description: 'Roles assigned to this user',
    Reference: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
    Fields: [{ name: 'Role', displayName: 'Role', type: 'string' }],
  };

  const rolesOption: FilterRelatedOption = {
    Key: RelatedOptionKey({ kind: 'forward', field: 'RoleID', relatedEntity: 'MJ: Roles' }),
    Label: 'Role → Roles',
    Reference: { kind: 'forward', field: 'RoleID', relatedEntity: 'MJ: Roles' },
    Fields: [{ name: 'Name', displayName: 'Role Name', type: 'string' }],
  };

  const listOptions: FilterListOption[] = [
    { ListID: '11111111-2222-3333-4444-555555555555', Name: 'VIP Users' },
    { ListID: '66666666-7777-8888-9999-aaaaaaaaaaaa', Name: 'Suppressed Users' },
  ];

  it('toggles FilterRuleComponent date rules between Fixed and RelativeDateValue and clamps amounts', () => {
    const rule = new FilterRuleComponent();
    rule.fields = [{ name: 'ChangedAt', displayName: 'Changed At', type: 'date' }];
    rule.Filter = { field: 'ChangedAt', operator: 'gte', value: '2026-09-01T00:00:00.000Z' };
    rule.ngOnInit();

    const emitted: unknown[] = [];
    rule.FilterChange.subscribe((f) => {
      emitted.push(f);
      rule.Filter = f;
    });

    expect(rule.IsRelativeDateMode).toBe(false);
    expect(rule.GetDateInputValue()).toBe('2026-09-01');

    // Switch to Relative mode -> defaults to last 30 days
    rule.SetDateMode('relative');
    expect(rule.IsRelativeDateMode).toBe(true);
    expect(rule.RelativeDateDirection).toBe('last');
    expect(rule.RelativeDateAmount).toBe(30);
    expect(rule.GetDateInputValue()).toBe('');

    // Change direction and preset amount
    rule.OnRelativeDateDirectionChange('next');
    rule.OnRelativeDateAmountChange(90);
    expect(rule.Filter.value).toEqual({ relative: 'next', amount: 90, unit: 'days' });

    // Clamps out-of-range amount to 3650
    rule.OnRelativeDateAmountChange(9999);
    expect(rule.Filter.value).toEqual({ relative: 'next', amount: 3650, unit: 'days' });

    // Switch back to Fixed mode -> resolves to ISO date string
    rule.SetDateMode('fixed');
    expect(rule.IsRelativeDateMode).toBe(false);
    expect(typeof rule.Filter.value).toBe('string');
    expect(rule.GetDateInputValue()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(emitted.length).toBeGreaterThanOrEqual(4);
  });

  it('authors and mutates RelatedFilterDescriptor and ListFilterDescriptor nodes in FilterGroupComponent', () => {
    const group = new FilterGroupComponent();
    group.fields = [{ name: 'Name', displayName: 'Name', type: 'string' }];
    group.RelatedOptions = [userRolesOption, rolesOption];
    group.ListOptions = listOptions;
    group.Filter = { logic: 'and', filters: [] };
    group.IsRoot = true;
    group.Depth = 0;
    group.MaxDepth = 3;

    const spy = vi.fn((next: CompositeFilterDescriptor) => {
      group.Filter = next;
    });
    group.FilterChange.subscribe(spy);

    // Add related node
    group.AddRelated();
    expect(group.Filter.filters).toHaveLength(1);
    expect(group.IsRelated(group.Filter.filters[0])).toBe(true);
    const rel = group.AsRelated(group.Filter.filters[0]);
    expect(rel.quantifier).toBe('any');
    expect(group.GetRelatedFields(rel)).toEqual(userRolesOption.Fields);

    // Switch quantifier to 'none' and switch relationship option
    group.OnRelatedQuantifierChange(0, 'none');
    expect(group.AsRelated(group.Filter.filters[0]).quantifier).toBe('none');

    group.OnRelatedReferenceChange(0, rolesOption.Key);
    const switched = group.AsRelated(group.Filter.filters[0]);
    expect(switched.quantifier).toBe('none');
    expect(switched.related).toEqual(rolesOption.Reference);

    // Add list node and toggle quantifier + list selection
    group.AddList();
    expect(group.Filter.filters).toHaveLength(2);
    expect(group.IsList(group.Filter.filters[1])).toBe(true);
    expect(group.HasListOption(listOptions[0].ListID.toUpperCase())).toBe(true);

    group.OnListQuantifierChange(1, 'none');
    group.OnListIdChange(1, listOptions[1].ListID);
    expect(group.AsList(group.Filter.filters[1])).toEqual({
      list: { listId: listOptions[1].ListID },
      quantifier: 'none',
    });
  });

  it('counts related and list nodes in FilterBuilderComponent and renders summary HTML cleanly', () => {
    const builder = new FilterBuilderComponent(sanitizerStub);
    builder.fields = [{ name: 'Name', displayName: 'Name', type: 'string' }];
    builder.RelatedOptions = [userRolesOption];
    builder.ListOptions = listOptions;

    const related: RelatedFilterDescriptor = CreateRelatedFilter(userRolesOption, 'any');
    const listNode = CreateListFilter(listOptions[0].ListID, 'none');
    builder.Filter = {
      logic: 'and',
      filters: [related, listNode],
    };
    builder.ngOnInit();

    expect(builder.GetFilterCount()).toBe(2);
    expect(builder.HasActiveFilters).toBe(true);
    const html = String(builder.GetFilterSummaryHtml());
    expect(html).toContain('MJ: User Roles');
    expect(html).toContain(listOptions[0].ListID);
  });
});
