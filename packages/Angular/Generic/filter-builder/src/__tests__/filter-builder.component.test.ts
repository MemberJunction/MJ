import { describe, it, expect } from 'vitest';
import type { SimpleChange } from '@angular/core';
import type { DomSanitizer } from '@angular/platform-browser';
import type { CompositeFilterDescriptor } from '@memberjunction/core';
import { FilterBuilderComponent } from '../lib/filter-builder/filter-builder.component';
import { FilterRuleComponent } from '../lib/filter-rule/filter-rule.component';
import type { FilterFieldInfo, FilterSource } from '../lib/types/filter.types';

function makeChange<T>(previousValue: T, currentValue: T, firstChange = false): SimpleChange {
  return {
    previousValue,
    currentValue,
    firstChange,
    isFirstChange: () => firstChange,
  };
}

describe('FilterBuilderComponent', () => {
  const sanitizerStub = {
    bypassSecurityTrustHtml: (html: string) => html,
  } as unknown as DomSanitizer;

  const sampleSources: FilterSource[] = [
    {
      key: 'Users',
      label: 'Users',
      fields: [{ name: 'Name', displayName: 'Name', type: 'string' }],
    },
    {
      key: 'Roles',
      label: 'Roles',
      fields: [{ name: 'Name', displayName: 'Role Name', type: 'string' }],
    },
  ];

  it('memoizes EffectiveFields across repeated reads when Sources is unchanged', () => {
    const comp = new FilterBuilderComponent(sanitizerStub);
    comp.Sources = sampleSources;

    const first = comp.EffectiveFields;
    const second = comp.EffectiveFields;

    expect(first).toBe(second);
    expect(first.map((f) => f.name)).toEqual(['Users.Name', 'Roles.Name']);
  });

  it('invalidates EffectiveFields when Sources reference changes', () => {
    const comp = new FilterBuilderComponent(sanitizerStub);
    comp.Sources = sampleSources;
    const first = comp.EffectiveFields;

    const updatedSources: FilterSource[] = [
      {
        key: 'Entities',
        label: 'Entities',
        fields: [{ name: 'BaseView', displayName: 'Base View', type: 'string' }],
      },
    ];
    comp.Sources = updatedSources;
    comp.ngOnChanges({ Sources: makeChange(sampleSources, updatedSources) });

    const second = comp.EffectiveFields;
    expect(second).not.toBe(first);
    expect(second.map((f) => f.name)).toEqual(['Entities.BaseView']);
  });

  it('returns a stable empty array reference from ResolvedSources when Sources is null', () => {
    const comp = new FilterBuilderComponent(sanitizerStub);
    comp.Sources = null;
    expect(comp.ResolvedSources).toBe(comp.ResolvedSources);
    expect(comp.ResolvedSources).toEqual([]);
  });

  it('updates InternalFilter when canonical PascalCase Filter changes in ngOnChanges', () => {
    const comp = new FilterBuilderComponent(sanitizerStub);
    const initial: CompositeFilterDescriptor = {
      logic: 'and',
      filters: [{ field: 'Users.Name', operator: 'eq', value: 'Alice' }],
    };
    comp.Filter = initial;
    comp.ngOnInit();
    expect(comp.InternalFilter.filters).toHaveLength(1);
    expect(comp.HasActiveFilters).toBe(true);

    const nextFilter: CompositeFilterDescriptor = {
      logic: 'or',
      filters: [
        { field: 'Users.Name', operator: 'contains', value: 'Bob' },
        { field: 'Roles.Name', operator: 'eq', value: 'UI' },
      ],
    };
    comp.Filter = nextFilter;
    comp.ngOnChanges({ Filter: makeChange(initial, nextFilter) });

    expect(comp.InternalFilter.logic).toBe('or');
    expect(comp.InternalFilter.filters).toHaveLength(2);
    expect(comp.HasActiveFilters).toBe(true);
  });

  it('refreshes EffectiveFields when a new fields array reference is bound without Sources', () => {
    const comp = new FilterBuilderComponent(sanitizerStub);
    const fieldsA: FilterFieldInfo[] = [{ name: 'Name', displayName: 'Name', type: 'string' }];
    const fieldsB: FilterFieldInfo[] = [
      { name: 'Name', displayName: 'Name', type: 'string' },
      { name: 'Status', displayName: 'Status', type: 'string' },
    ];
    comp.fields = fieldsA;
    expect(comp.EffectiveFields).toBe(fieldsA);

    comp.fields = fieldsB;
    expect(comp.EffectiveFields).toBe(fieldsB);
    expect(comp.EffectiveFields).toHaveLength(2);
  });

  it('preserves FilterRuleComponent.ActiveSourceKey across repeated parent EffectiveFields reads', () => {
    const builder = new FilterBuilderComponent(sanitizerStub);
    builder.Sources = sampleSources;

    const rule = new FilterRuleComponent();
    rule.Sources = builder.ResolvedSources;
    rule.fields = builder.EffectiveFields;
    rule.Filter = { field: 'Users.Name', operator: 'eq', value: 'Alice' };
    rule.ngOnInit();
    expect(rule.ActiveSourceKey).toBe('Users');

    // User switches source tab in the two-pane picker to 'Roles'
    rule.SelectSource('Roles');
    expect(rule.ActiveSourceKey).toBe('Roles');

    // Repeated change-detection ticks read builder.EffectiveFields & builder.ResolvedSources;
    // because references are memoized, Angular does not re-fire ngOnChanges and ActiveSourceKey sticks.
    const nextFields = builder.EffectiveFields;
    const nextSources = builder.ResolvedSources;
    expect(nextFields).toBe(rule.fields);
    expect(nextSources).toBe(rule.Sources);
    expect(rule.ActiveSourceKey).toBe('Roles');
  });
});
