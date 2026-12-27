import { describe, it, expect } from 'vitest';
import {
  CreateEmptyFilter,
  CreateFilterRule,
  GetDefaultOperator,
  GetDefaultValue,
  EMPTY_FILTER
} from '../lib/types/filter.types';
import { IsCompositeFilter, IsSimpleFilter } from '../lib/types/filter-protocol';
import type { FilterDescriptor, CompositeFilterDescriptor } from '../lib/types/filter-protocol';
import type {
  FilterFieldType,
  FilterFieldInfo
} from '../lib/types/filter.types';
import { FilterRuleComponent } from '../lib/filter-rule/filter-rule.component';
import type { ElementRef } from '@angular/core';

describe('IsCompositeFilter', () => {
  it('should return true for composite filters', () => {
    const composite: CompositeFilterDescriptor = {
      logic: 'and',
      filters: []
    };
    expect(IsCompositeFilter(composite)).toBe(true);
  });

  it('should return false for simple filters', () => {
    const simple: FilterDescriptor = {
      field: 'Name',
      operator: 'eq',
      value: 'test'
    };
    expect(IsCompositeFilter(simple)).toBe(false);
  });

  it('should return true for nested composite filters', () => {
    const nested: CompositeFilterDescriptor = {
      logic: 'or',
      filters: [
        { logic: 'and', filters: [] }
      ]
    };
    expect(IsCompositeFilter(nested)).toBe(true);
  });
});

describe('IsSimpleFilter', () => {
  it('should return true for simple filters', () => {
    const simple: FilterDescriptor = {
      field: 'Status',
      operator: 'contains',
      value: 'active'
    };
    expect(IsSimpleFilter(simple)).toBe(true);
  });

  it('should return false for composite filters', () => {
    const composite: CompositeFilterDescriptor = {
      logic: 'and',
      filters: []
    };
    expect(IsSimpleFilter(composite)).toBe(false);
  });
});

describe('CreateEmptyFilter', () => {
  it('should create a filter with and logic and empty filters array', () => {
    const filter = CreateEmptyFilter();
    expect(filter.logic).toBe('and');
    expect(filter.filters).toEqual([]);
  });

  it('should create independent instances', () => {
    const f1 = CreateEmptyFilter();
    const f2 = CreateEmptyFilter();
    f1.filters.push({ field: 'test', operator: 'eq', value: 1 });
    expect(f2.filters).toHaveLength(0);
  });
});

describe('EMPTY_FILTER', () => {
  it('should have and logic and empty filters', () => {
    expect(EMPTY_FILTER.logic).toBe('and');
    expect(EMPTY_FILTER.filters).toEqual([]);
  });
});

describe('CreateFilterRule', () => {
  it('should create a string filter rule by default', () => {
    const rule = CreateFilterRule('Name');
    expect(rule.field).toBe('Name');
    expect(rule.operator).toBe('contains');
    expect(rule.value).toBe('');
  });

  it('should create a number filter rule', () => {
    const rule = CreateFilterRule('Age', 'number');
    expect(rule.field).toBe('Age');
    expect(rule.operator).toBe('eq');
    expect(rule.value).toBeNull();
  });

  it('should create a boolean filter rule', () => {
    const rule = CreateFilterRule('IsActive', 'boolean');
    expect(rule.operator).toBe('eq');
    expect(rule.value).toBe(true);
  });

  it('should create a date filter rule', () => {
    const rule = CreateFilterRule('CreatedAt', 'date');
    expect(rule.operator).toBe('gte');
    expect(rule.value).toBeNull();
  });

  it('should create a lookup filter rule', () => {
    const rule = CreateFilterRule('CategoryID', 'lookup');
    expect(rule.operator).toBe('eq');
    expect(rule.value).toBeNull();
  });
});

describe('GetDefaultOperator', () => {
  it('should return contains for string', () => {
    expect(GetDefaultOperator('string')).toBe('contains');
  });

  it('should return eq for number', () => {
    expect(GetDefaultOperator('number')).toBe('eq');
  });

  it('should return eq for boolean', () => {
    expect(GetDefaultOperator('boolean')).toBe('eq');
  });

  it('should return gte for date', () => {
    expect(GetDefaultOperator('date')).toBe('gte');
  });

  it('should return eq for lookup', () => {
    expect(GetDefaultOperator('lookup')).toBe('eq');
  });

  it('should return eq for unknown type', () => {
    expect(GetDefaultOperator('unknown' as FilterFieldType)).toBe('eq');
  });
});

describe('GetDefaultValue', () => {
  it('should return empty string for string', () => {
    expect(GetDefaultValue('string')).toBe('');
  });

  it('should return null for number', () => {
    expect(GetDefaultValue('number')).toBeNull();
  });

  it('should return true for boolean', () => {
    expect(GetDefaultValue('boolean')).toBe(true);
  });

  it('should return null for date', () => {
    expect(GetDefaultValue('date')).toBeNull();
  });

  it('should return null for lookup', () => {
    expect(GetDefaultValue('lookup')).toBeNull();
  });
});

describe('FilterRuleComponent field filtering and drop-up positioning', () => {
  const sampleFields: FilterFieldInfo[] = [
    { name: 'JobTypeID', displayName: 'Job Type ID', type: 'lookup', sqlType: 'uniqueidentifier', description: 'Foreign key to Scheduled Job Types' },
    { name: 'CronExpression', displayName: 'Cron Expression', type: 'string', sqlType: 'nvarchar', description: 'Standard 5-field cron schedule expression' },
    { name: 'NextRunAt', displayName: 'Next Run At', type: 'date', sqlType: 'datetimeoffset', description: 'UTC timestamp of next scheduled execution' }
  ];

  it('filters fields by displayName, name, description, or sqlType', () => {
    const comp = new FilterRuleComponent({ nativeElement: { contains: () => false } } as unknown as ElementRef);
    comp.fields = sampleFields;
    comp.Filter = { field: 'JobTypeID', operator: 'eq', value: null };

    expect(comp.FilteredFields()).toHaveLength(3);

    comp.OnFieldSearchInput('cron');
    expect(comp.FilteredFields().map(f => f.name)).toEqual(['CronExpression']);

    comp.OnFieldSearchInput('timestamp');
    expect(comp.FilteredFields().map(f => f.name)).toEqual(['NextRunAt']);

    comp.OnFieldSearchInput('uniqueidentifier');
    expect(comp.FilteredFields().map(f => f.name)).toEqual(['JobTypeID']);
  });

  it('flips dropdown above trigger when space below is insufficient', () => {
    const comp = new FilterRuleComponent({ nativeElement: { contains: () => false } } as unknown as ElementRef);
    comp.fields = sampleFields;
    comp.Filter = { field: 'JobTypeID', operator: 'eq', value: null };

    const originalWindow = globalThis.window;
    Object.defineProperty(globalThis, 'window', {
      value: { innerHeight: 800, innerWidth: 1200 },
      configurable: true
    });

    try {
      comp.FieldDropdownBtn = {
        nativeElement: {
          parentElement: null,
          getBoundingClientRect: () => ({ top: 700, bottom: 740, left: 200, width: 220 }),
          focus: () => {}
        }
      } as unknown as ElementRef<HTMLButtonElement>;

      comp.ToggleFieldDropdown();
      expect(comp.FieldDropdownOpen).toBe(true);
      expect(comp.DropdownDropUp).toBe(true);
      expect(comp.DropdownMenuStyle['top']).toBe('auto');
      expect(comp.DropdownMenuStyle['bottom']).toBe('104px');
    } finally {
      Object.defineProperty(globalThis, 'window', {
        value: originalWindow,
        configurable: true
      });
    }
  });

  it('calculates drop-up bottom offset relative to transformed ancestor bottom edge', () => {
    const comp = new FilterRuleComponent({ nativeElement: { contains: () => false } } as unknown as ElementRef);
    comp.fields = sampleFields;
    comp.Filter = { field: 'JobTypeID', operator: 'eq', value: null };

    const originalWindow = globalThis.window;
    const originalGetComputedStyle = globalThis.getComputedStyle;
    const transformedAncestor = {
      parentElement: null,
      getBoundingClientRect: () => ({ top: 60, bottom: 900, left: 40, width: 1120 })
    };
    Object.defineProperty(globalThis, 'window', {
      value: { innerHeight: 1000, innerWidth: 1200 },
      configurable: true
    });
    Object.defineProperty(globalThis, 'getComputedStyle', {
      value: (el: unknown) => ({ transform: el === transformedAncestor ? 'matrix(1, 0, 0, 1, 0, 0)' : 'none' }),
      configurable: true
    });

    try {
      comp.FieldDropdownBtn = {
        nativeElement: {
          parentElement: transformedAncestor,
          getBoundingClientRect: () => ({ top: 780, bottom: 820, left: 200, width: 220 }),
          focus: () => {}
        }
      } as unknown as ElementRef<HTMLButtonElement>;

      comp.ToggleFieldDropdown();
      expect(comp.DropdownDropUp).toBe(true);
      // 900 (ancestorRect.bottom) - 780 (rect.top) + 4 = 124px
      expect(comp.DropdownMenuStyle['bottom']).toBe('124px');
      expect(comp.DropdownMenuStyle['left']).toBe('160px');
    } finally {
      Object.defineProperty(globalThis, 'window', {
        value: originalWindow,
        configurable: true
      });
      Object.defineProperty(globalThis, 'getComputedStyle', {
        value: originalGetComputedStyle,
        configurable: true
      });
    }
  });

  it('uses FilteredFields in OnFieldKeydown so Enter selects the visible filtered field', () => {
    const comp = new FilterRuleComponent({ nativeElement: { contains: () => false } } as unknown as ElementRef);
    comp.fields = sampleFields;
    comp.Filter = { field: 'JobTypeID', operator: 'eq', value: null };
    comp.FieldDropdownOpen = true;
    comp.OnFieldSearchInput('Next Run');

    comp.OnFieldKeydown({
      key: 'Enter',
      defaultPrevented: false,
      preventDefault: () => {},
      stopPropagation: () => {}
    } as unknown as KeyboardEvent);

    expect(comp.SelectedField?.name).toBe('NextRunAt');
  });

  it('updates SelectedField and ActiveSourceKey when canonical PascalCase Filter or Sources change in ngOnChanges', () => {
    const comp = new FilterRuleComponent({ nativeElement: { contains: () => false } } as unknown as ElementRef);
    const sources = [
      { key: 'Users', label: 'Users', fields: [{ name: 'Name', displayName: 'Name', type: 'string' as const }] },
      { key: 'Roles', label: 'Roles', fields: [{ name: 'Name', displayName: 'Role Name', type: 'string' as const }] },
    ];
    comp.Sources = sources;
    comp.fields = [
      { name: 'Users.Name', displayName: 'Name', type: 'string' },
      { name: 'Roles.Name', displayName: 'Role Name', type: 'string' },
    ];
    comp.Filter = { field: 'Users.Name', operator: 'eq', value: 'Alice' };
    comp.ngOnInit();
    expect(comp.ActiveSourceKey).toBe('Users');

    // Selecting a second source preserves ActiveSourceKey when no fields change fires.
    comp.ActiveSourceKey = 'Roles';
    expect(comp.ActiveSourceKey).toBe('Roles');

    // Canonical PascalCase Filter change updates SelectedField and ActiveSourceKey.
    const nextRule: FilterDescriptor = { field: 'Roles.Name', operator: 'eq', value: 'UI' };
    comp.Filter = nextRule;
    comp.ngOnChanges({
      Filter: {
        previousValue: { field: 'Users.Name', operator: 'eq', value: 'Alice' },
        currentValue: nextRule,
        firstChange: false,
        isFirstChange: () => false,
      },
    });
    expect(comp.SelectedField?.name).toBe('Roles.Name');
    expect(comp.ActiveSourceKey).toBe('Roles');
  });
});
