/**
 * Unit tests for AG Grid column filter evaluation across in-memory paged datasets (`MatchesAgColumnFilterModel`).
 */
import { describe, expect, it } from 'vitest';
import type { DisplayRecord, IDataFieldSchema } from '../index.js';
import { MatchesAgColumnFilterModel } from '../dom/grid.controller.js';

const FIELDS: IDataFieldSchema[] = [
  { Name: 'ID', DisplayName: 'ID', DataType: 'string' },
  { Name: 'Name', DisplayName: 'Name', DataType: 'string' },
  { Name: 'Amount', DisplayName: 'Amount', DataType: 'number' },
  { Name: 'CreatedAt', DisplayName: 'Created', DataType: 'date' },
  { Name: 'EventAt', DisplayName: 'Event', DataType: 'date' },
  { Name: 'Active', DisplayName: 'Active', DataType: 'boolean' },
  { Name: 'Status', DisplayName: 'Status', DataType: 'string' },
  { Name: 'Secret', DisplayName: 'Secret', DataType: 'string' },
];

const FIELDS_BY_NAME = new Map<string, IDataFieldSchema>(
  FIELDS.map((f) => [f.Name.toLowerCase(), f]),
);

const SAMPLE_ROWS: DisplayRecord[] = [
  { ID: '1', Name: 'Alpha Deal', Amount: 100, CreatedAt: '2026-01-05 08:00:00', EventAt: new Date(2026, 0, 5, 8, 0, 0), Active: true, Status: 'Open', Secret: 'TopSecret' },
  { ID: '2', Name: 'Beta Renewal', Amount: 500, CreatedAt: '2026-01-05 14:30:00', EventAt: new Date(2026, 0, 13, 10, 0, 0), Active: false, Status: 'Won', Secret: 'TopSecret' },
  { ID: '3', Name: 'Gamma Expansion', Amount: 1000, CreatedAt: '2026-01-13 09:30:00', EventAt: new Date(2026, 0, 14, 9, 0, 0), Active: true, Status: 'Lost', Secret: 'TopSecret' },
  { ID: '4', Name: null, Amount: null, CreatedAt: null, EventAt: null, Active: null, Status: '', Secret: 'TopSecret' },
];

describe('MatchesAgColumnFilterModel', () => {
  it('evaluates text filters (contains, notContains, equals, notEqual, startsWith, endsWith, blank, notBlank)', () => {
    const filter = (entry: Record<string, unknown>) =>
      SAMPLE_ROWS.filter((r) => MatchesAgColumnFilterModel(r, { Name: entry }, FIELDS_BY_NAME)).map((r) => r['ID']);

    expect(filter({ filterType: 'text', type: 'contains', filter: 'beta' })).toEqual(['2']);
    expect(filter({ filterType: 'text', type: 'notContains', filter: 'beta' })).toEqual(['1', '3', '4']);
    expect(filter({ filterType: 'text', type: 'equals', filter: 'alpha deal' })).toEqual(['1']);
    expect(filter({ filterType: 'text', type: 'notEqual', filter: 'alpha deal' })).toEqual(['2', '3', '4']);
    expect(filter({ filterType: 'text', type: 'startsWith', filter: 'gam' })).toEqual(['3']);
    expect(filter({ filterType: 'text', type: 'endsWith', filter: 'renewal' })).toEqual(['2']);
    expect(filter({ filterType: 'text', type: 'blank' })).toEqual(['4']);
    expect(filter({ filterType: 'text', type: 'notBlank' })).toEqual(['1', '2', '3']);
  });

  it('evaluates number filters including inRange and blank handling', () => {
    const filter = (entry: Record<string, unknown>) =>
      SAMPLE_ROWS.filter((r) => MatchesAgColumnFilterModel(r, { Amount: entry }, FIELDS_BY_NAME)).map((r) => r['ID']);

    expect(filter({ filterType: 'number', type: 'equals', filter: 500 })).toEqual(['2']);
    expect(filter({ filterType: 'number', type: 'notEqual', filter: 500 })).toEqual(['1', '3']);
    expect(filter({ filterType: 'number', type: 'greaterThan', filter: 500 })).toEqual(['3']);
    expect(filter({ filterType: 'number', type: 'greaterThanOrEqual', filter: 500 })).toEqual(['2', '3']);
    expect(filter({ filterType: 'number', type: 'lessThan', filter: 500 })).toEqual(['1']);
    expect(filter({ filterType: 'number', type: 'lessThanOrEqual', filter: 500 })).toEqual(['1', '2']);
    expect(filter({ filterType: 'number', type: 'inRange', filter: 100, filterTo: 1000 })).toEqual(['2']);
    expect(filter({ filterType: 'number', type: 'blank' })).toEqual(['4']);
    expect(filter({ filterType: 'number', type: 'notBlank' })).toEqual(['1', '2', '3']);
  });

  it('evaluates full local date-time and Date object filters matching AG Grid semantics', () => {
    const filterCreated = (entry: Record<string, unknown>) =>
      SAMPLE_ROWS.filter((r) => MatchesAgColumnFilterModel(r, { CreatedAt: entry }, FIELDS_BY_NAME)).map((r) => r['ID']);
    const filterEvent = (entry: Record<string, unknown>) =>
      SAMPLE_ROWS.filter((r) => MatchesAgColumnFilterModel(r, { EventAt: entry }, FIELDS_BY_NAME)).map((r) => r['ID']);

    // Same-day datetime range keeps rows inside [00:00, 23:59] on Jan 5
    expect(filterCreated({ filterType: 'date', type: 'inRange', dateFrom: '2026-01-05 00:00:00', dateTo: '2026-01-05 23:59:00' })).toEqual(['1', '2']);
    // Exact datetime equality matches only exact timestamp
    expect(filterCreated({ filterType: 'date', type: 'equals', dateFrom: '2026-01-05 14:30:00' })).toEqual(['2']);
    expect(filterCreated({ filterType: 'date', type: 'equals', dateFrom: '2026-01-05 00:00:00' })).toEqual([]);
    // Mid-day greaterThan and lessThan preserve time component
    expect(filterCreated({ filterType: 'date', type: 'greaterThan', dateFrom: '2026-01-05 09:00:00' })).toEqual(['2', '3']);
    expect(filterCreated({ filterType: 'date', type: 'lessThan', dateFrom: '2026-01-05 12:00:00' })).toEqual(['1']);
    expect(filterCreated({ filterType: 'date', type: 'blank' })).toEqual(['4']);

    // Native Date values after Jan 13 midnight include Jan 13 10:00 and Jan 14 09:00
    expect(filterEvent({ filterType: 'date', type: 'greaterThan', dateFrom: '2026-01-13 00:00:00' })).toEqual(['2', '3']);
    expect(filterEvent({ filterType: 'date', type: 'greaterThan', dateFrom: '2026-01-13 09:30:00' })).toEqual(['2', '3']);
  });

  it('evaluates AG Grid boolean True/False column filters (filterType: text, type: true | false)', () => {
    const filterActive = (entry: Record<string, unknown>) =>
      SAMPLE_ROWS.filter((r) => MatchesAgColumnFilterModel(r, { Active: entry }, FIELDS_BY_NAME)).map((r) => r['ID']);

    expect(filterActive({ filterType: 'text', type: 'true' })).toEqual(['1', '3']);
    expect(filterActive({ filterType: 'text', type: 'false' })).toEqual(['2']);
  });

  it('evaluates compound AND/OR conditions (v30+ conditions array and legacy condition1/condition2), multi-column AND, and respects FLS denied fields', () => {
    const orMatches = SAMPLE_ROWS.filter((r) =>
      MatchesAgColumnFilterModel(
        r,
        {
          Status: {
            operator: 'OR',
            conditions: [
              { filterType: 'text', type: 'equals', filter: 'open' },
              { filterType: 'text', type: 'equals', filter: 'lost' },
            ],
          },
        },
        FIELDS_BY_NAME,
      ),
    ).map((r) => r['ID']);
    expect(orMatches).toEqual(['1', '3']);

    const legacyAndMatches = SAMPLE_ROWS.filter((r) =>
      MatchesAgColumnFilterModel(
        r,
        {
          Amount: {
            operator: 'AND',
            condition1: { filterType: 'number', type: 'greaterThan', filter: 100 },
            condition2: { filterType: 'number', type: 'lessThan', filter: 1000 },
          },
        },
        FIELDS_BY_NAME,
      ),
    ).map((r) => r['ID']);
    expect(legacyAndMatches).toEqual(['2']);

    // Denied field is treated as undefined so column filter never leaks FLS-denied values
    const deniedMatches = SAMPLE_ROWS.filter((r) =>
      MatchesAgColumnFilterModel(
        r,
        { Secret: { filterType: 'text', type: 'contains', filter: 'TopSecret' } },
        FIELDS_BY_NAME,
        (field) => field.toLowerCase() === 'secret',
      ),
    );
    expect(deniedMatches).toEqual([]);
  });
});
