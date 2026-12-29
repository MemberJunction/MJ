import { describe, expect, it, vi } from 'vitest';
import type { DomSanitizer } from '@angular/platform-browser';
import type { CompositeFilterDescriptor, RelatedFilterDescriptor } from '../lib/types/filter-protocol';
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

  it('offers the Relative toggle only for gt/gte/lt/lte, formats boundary labels, and preserves stored non-ordering relative rules until operator changes', () => {
    // 1. Supported ordering operators offer Relative mode; eq/neq/between do not
    for (const op of ['gt', 'gte', 'lt', 'lte'] as const) {
      const rule = new FilterRuleComponent();
      rule.fields = [{ name: 'ChangedAt', displayName: 'Changed At', type: 'date' }];
      rule.Filter = { field: 'ChangedAt', operator: op, value: '2026-09-01T00:00:00.000Z' };
      rule.ngOnInit();
      expect(rule.SupportsRelativeDate).toBe(true);
      expect(rule.ShowDateModeToggle).toBe(true);
    }
    for (const op of ['eq', 'neq', 'between'] as const) {
      const rule = new FilterRuleComponent();
      rule.fields = [{ name: 'ChangedAt', displayName: 'Changed At', type: 'date' }];
      rule.Filter = { field: 'ChangedAt', operator: op, value: '2026-09-01T00:00:00.000Z' };
      rule.ngOnInit();
      expect(rule.SupportsRelativeDate).toBe(false);
      expect(rule.ShowDateModeToggle).toBe(false);

      // Attempting SetDateMode('relative') on unsupported operator is a no-op
      const emitSpy = vi.fn();
      rule.FilterChange.subscribe(emitSpy);
      rule.SetDateMode('relative');
      expect(emitSpy).not.toHaveBeenCalled();
      expect(rule.IsRelativeDateMode).toBe(false);
    }

    // 2. Boundary preset wording matches SummaryText ("30 days ago", "7 days from now")
    const boundaryRule = new FilterRuleComponent();
    boundaryRule.fields = [{ name: 'ChangedAt', displayName: 'Changed At', type: 'date' }];
    boundaryRule.Filter = { field: 'ChangedAt', operator: 'gte', value: { relative: 'last', amount: 30, unit: 'days' } };
    boundaryRule.ngOnInit();
    expect(boundaryRule.FormatRelativePresetLabel(7)).toBe('7 days ago');
    expect(boundaryRule.FormatRelativePresetLabel(30)).toBe('30 days ago');
    expect(boundaryRule.FormatRelativePresetLabel(1)).toBe('1 day ago');
    boundaryRule.Filter = { field: 'ChangedAt', operator: 'lte', value: { relative: 'next', amount: 7, unit: 'days' } };
    expect(boundaryRule.FormatRelativePresetLabel(7)).toBe('7 days from now');
    expect(boundaryRule.FormatRelativePresetLabel(1)).toBe('1 day from now');

    // 3. Stored API-authored relative value on eq loads, shows, and round-trips unchanged;
    // changing the operator in the UI to an unsupported operator resets to an empty fixed date (null)
    const storedRule = new FilterRuleComponent();
    storedRule.fields = [{ name: 'ChangedAt', displayName: 'Changed At', type: 'date' }];
    const storedVal = { relative: 'last' as const, amount: 30, unit: 'days' as const };
    storedRule.Filter = { field: 'ChangedAt', operator: 'eq', value: storedVal };
    storedRule.ngOnInit();
    expect(storedRule.IsRelativeDateMode).toBe(true);
    expect(storedRule.SupportsRelativeDate).toBe(false);
    expect(storedRule.ShowDateModeToggle).toBe(true);
    expect(storedRule.Filter.value).toEqual(storedVal);

    const changes: unknown[] = [];
    storedRule.FilterChange.subscribe((f) => {
      changes.push(f);
      storedRule.Filter = f;
    });

    // Switching operator to another ordering operator (gte) preserves the relative value
    storedRule.OnOperatorChange('gte');
    expect(storedRule.Filter).toEqual({ field: 'ChangedAt', operator: 'gte', value: storedVal });

    // Switching operator to eq (does not offer Relative) turns the value into an empty fixed date (null)
    storedRule.OnOperatorChange('eq');
    expect(storedRule.Filter).toEqual({ field: 'ChangedAt', operator: 'eq', value: null });
    expect(storedRule.IsRelativeDateMode).toBe(false);
    expect(storedRule.ShowDateModeToggle).toBe(false);
    expect(changes).toHaveLength(2);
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
