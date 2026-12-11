import { describe, it, expect, beforeEach } from 'vitest';

// Mock @memberjunction/global to prevent RegisterClass issues
import { vi } from 'vitest';
vi.mock('@memberjunction/global', () => ({
  RegisterClass: vi.fn(() => (target: Function) => target),
  MJGlobal: { Instance: { ClassFactory: { CreateInstance: vi.fn() } } },
}));

import { FieldMapper } from '../FieldMapper';

describe('FieldMapper', () => {
  let mapper: FieldMapper;

  beforeEach(() => {
    mapper = new FieldMapper();
  });

  describe('MapFieldName', () => {
    it('should map __mj_CreatedAt to _mj__CreatedAt', () => {
      expect(mapper.MapFieldName('__mj_CreatedAt')).toBe('_mj__CreatedAt');
    });

    it('should map __mj_UpdatedAt to _mj__UpdatedAt', () => {
      expect(mapper.MapFieldName('__mj_UpdatedAt')).toBe('_mj__UpdatedAt');
    });

    it('should map __mj_DeletedAt to _mj__DeletedAt', () => {
      expect(mapper.MapFieldName('__mj_DeletedAt')).toBe('_mj__DeletedAt');
    });

    it('should map __mj_integration_SyncStatus to _mj__integration_SyncStatus', () => {
      expect(mapper.MapFieldName('__mj_integration_SyncStatus')).toBe('_mj__integration_SyncStatus');
    });

    it('should map __mj_integration_LastSyncedAt to _mj__integration_LastSyncedAt', () => {
      expect(mapper.MapFieldName('__mj_integration_LastSyncedAt')).toBe('_mj__integration_LastSyncedAt');
    });

    it('should map any __mj_ prefixed field generically', () => {
      expect(mapper.MapFieldName('__mj_SomeNewField')).toBe('_mj__SomeNewField');
    });

    it('should return original name for unmapped fields', () => {
      expect(mapper.MapFieldName('ID')).toBe('ID');
      expect(mapper.MapFieldName('Name')).toBe('Name');
      expect(mapper.MapFieldName('Email')).toBe('Email');
    });

    it('should return original name for empty string', () => {
      expect(mapper.MapFieldName('')).toBe('');
    });
  });

  describe('ReverseMapFieldName', () => {
    it('should reverse map _mj__CreatedAt to __mj_CreatedAt', () => {
      expect(mapper.ReverseMapFieldName('_mj__CreatedAt')).toBe('__mj_CreatedAt');
    });

    it('should reverse map _mj__UpdatedAt to __mj_UpdatedAt', () => {
      expect(mapper.ReverseMapFieldName('_mj__UpdatedAt')).toBe('__mj_UpdatedAt');
    });

    it('should reverse map _mj__DeletedAt to __mj_DeletedAt', () => {
      expect(mapper.ReverseMapFieldName('_mj__DeletedAt')).toBe('__mj_DeletedAt');
    });

    it('should reverse map _mj__integration_SyncStatus to __mj_integration_SyncStatus', () => {
      expect(mapper.ReverseMapFieldName('_mj__integration_SyncStatus')).toBe('__mj_integration_SyncStatus');
    });

    it('should reverse map _mj__integration_LastSyncedAt to __mj_integration_LastSyncedAt', () => {
      expect(mapper.ReverseMapFieldName('_mj__integration_LastSyncedAt')).toBe('__mj_integration_LastSyncedAt');
    });

    it('should return original name for unmapped fields', () => {
      expect(mapper.ReverseMapFieldName('ID')).toBe('ID');
      expect(mapper.ReverseMapFieldName('Name')).toBe('Name');
    });

    it('should return original name for empty string', () => {
      expect(mapper.ReverseMapFieldName('')).toBe('');
    });
  });

  describe('MapFields', () => {
    it('should map __mj_ fields in object', () => {
      const obj: Record<string, unknown> = {
        ID: '123',
        Name: 'Test',
        __mj_CreatedAt: '2024-01-01',
        __mj_UpdatedAt: '2024-01-02',
      };

      const result = mapper.MapFields(obj);

      expect(result).toBe(obj); // Mutates in place
      expect(obj._mj__CreatedAt).toBe('2024-01-01');
      expect(obj._mj__UpdatedAt).toBe('2024-01-02');
      expect(obj.__mj_CreatedAt).toBeUndefined();
      expect(obj.__mj_UpdatedAt).toBeUndefined();
      expect(obj.ID).toBe('123');
      expect(obj.Name).toBe('Test');
    });

    it('should return the same object (mutated in place)', () => {
      const obj: Record<string, unknown> = { __mj_CreatedAt: 'date' };
      const result = mapper.MapFields(obj);
      expect(result).toBe(obj);
    });

    it('should handle object with no mappable fields', () => {
      const obj: Record<string, unknown> = { ID: '123', Name: 'Test' };
      mapper.MapFields(obj);

      expect(obj.ID).toBe('123');
      expect(obj.Name).toBe('Test');
    });

    it('should handle empty object', () => {
      const obj: Record<string, unknown> = {};
      const result = mapper.MapFields(obj);
      expect(result).toEqual({});
    });

    it('should handle undefined input', () => {
      const result = mapper.MapFields(undefined);
      expect(result).toBeUndefined();
    });

    it('should handle all __mj_ fields including integration fields', () => {
      const obj: Record<string, unknown> = {
        __mj_CreatedAt: 'date1',
        __mj_UpdatedAt: 'date2',
        __mj_DeletedAt: 'date3',
        __mj_integration_SyncStatus: 'Active',
        __mj_integration_LastSyncedAt: 'date4',
      };

      mapper.MapFields(obj);

      expect(obj._mj__CreatedAt).toBe('date1');
      expect(obj._mj__UpdatedAt).toBe('date2');
      expect(obj._mj__DeletedAt).toBe('date3');
      expect(obj._mj__integration_SyncStatus).toBe('Active');
      expect(obj._mj__integration_LastSyncedAt).toBe('date4');
      expect(obj.__mj_CreatedAt).toBeUndefined();
      expect(obj.__mj_UpdatedAt).toBeUndefined();
      expect(obj.__mj_DeletedAt).toBeUndefined();
      expect(obj.__mj_integration_SyncStatus).toBeUndefined();
      expect(obj.__mj_integration_LastSyncedAt).toBeUndefined();
    });
  });

  describe('ReverseMapFields', () => {
    it('should reverse map _mj__ fields in object', () => {
      const obj: Record<string, unknown> = {
        ID: '123',
        _mj__CreatedAt: '2024-01-01',
        _mj__UpdatedAt: '2024-01-02',
      };

      const result = mapper.ReverseMapFields(obj);

      expect(result).toBe(obj); // Mutates in place
      expect(obj.__mj_CreatedAt).toBe('2024-01-01');
      expect(obj.__mj_UpdatedAt).toBe('2024-01-02');
      expect(obj._mj__CreatedAt).toBeUndefined();
      expect(obj._mj__UpdatedAt).toBeUndefined();
    });

    it('should handle object with no reverse-mappable fields', () => {
      const obj: Record<string, unknown> = { ID: '123', Name: 'Test' };
      mapper.ReverseMapFields(obj);
      expect(obj.ID).toBe('123');
      expect(obj.Name).toBe('Test');
    });

    it('should handle empty object', () => {
      const obj: Record<string, unknown> = {};
      const result = mapper.ReverseMapFields(obj);
      expect(result).toEqual({});
    });

    it('should reverse map all three _mj__ fields', () => {
      const obj: Record<string, unknown> = {
        _mj__CreatedAt: 'date1',
        _mj__UpdatedAt: 'date2',
        _mj__DeletedAt: 'date3',
      };

      mapper.ReverseMapFields(obj);

      expect(obj.__mj_CreatedAt).toBe('date1');
      expect(obj.__mj_UpdatedAt).toBe('date2');
      expect(obj.__mj_DeletedAt).toBe('date3');
    });
  });

  describe('round-trip mapping', () => {
    it('should preserve data through MapFields then ReverseMapFields', () => {
      const original: Record<string, unknown> = {
        ID: '123',
        Name: 'Test',
        __mj_CreatedAt: '2024-01-01',
        __mj_UpdatedAt: '2024-01-02',
        __mj_DeletedAt: null,
      };

      // First map forward
      mapper.MapFields(original);
      expect(original._mj__CreatedAt).toBe('2024-01-01');

      // Then reverse map back
      mapper.ReverseMapFields(original);
      expect(original.__mj_CreatedAt).toBe('2024-01-01');
      expect(original.__mj_UpdatedAt).toBe('2024-01-02');
      expect(original.__mj_DeletedAt).toBeNull();
    });
  });

  describe('statelessness (justifies the shared singleton instance)', () => {
    it('a single instance correctly maps many independent objects in sequence', () => {
      // The data provider reuses ONE FieldMapper across every row of every RunView. This
      // verifies the mapper carries no per-call state that could bleed between objects.
      const shared = new FieldMapper();
      for (let i = 0; i < 100; i++) {
        const row: Record<string, unknown> = { ID: String(i), [`__mj_CreatedAt`]: `t${i}` };
        shared.MapFields(row);
        expect(row[`_mj__CreatedAt`]).toBe(`t${i}`);
        expect(row.__mj_CreatedAt).toBeUndefined();
        shared.ReverseMapFields(row);
        expect(row.__mj_CreatedAt).toBe(`t${i}`);
        expect(row._mj__CreatedAt).toBeUndefined();
      }
    });
  });

  describe('MapFieldsToCopy', () => {
    it('returns the same keys, values and key order as MapFields on a spread copy', () => {
      const row = { ID: '1', __mj_CreatedAt: 'c', Name: 'n', __mj_UpdatedAt: 'u', Email: 'e' };
      const expected = mapper.MapFields({ ...row });
      const actual = mapper.MapFieldsToCopy(row);
      expect(actual).toEqual(expected);
      expect(Object.keys(actual)).toEqual(Object.keys(expected!));
      expect(Object.keys(actual)).toEqual(['ID', 'Name', 'Email', '_mj__CreatedAt', '_mj__UpdatedAt']);
    });

    it('never modifies the source object, so frozen cache rows are safe', () => {
      const row = Object.freeze({ ID: '1', __mj_CreatedAt: 'c' });
      const copy = mapper.MapFieldsToCopy(row);
      expect(copy).not.toBe(row);
      expect(row).toEqual({ ID: '1', __mj_CreatedAt: 'c' });
      expect(copy).toEqual({ ID: '1', _mj__CreatedAt: 'c' });
    });

    it('returns a new object even when no field needs renaming', () => {
      const row = { ID: '1', Name: 'n' };
      const copy = mapper.MapFieldsToCopy(row);
      expect(copy).not.toBe(row);
      expect(copy).toEqual(row);
    });

    it('lets a renamed field overwrite an existing transport-named field, as MapFields does', () => {
      const row = { _mj__CreatedAt: 'old', ID: '1', __mj_CreatedAt: 'new' };
      const actual = mapper.MapFieldsToCopy(row);
      expect(actual).toEqual(mapper.MapFields({ ...row }));
      expect(Object.keys(actual)).toEqual(Object.keys(mapper.MapFields({ ...row })!));
      expect(actual._mj__CreatedAt).toBe('new');
    });

    it('copies own fields only, like a spread', () => {
      const proto = { Inherited: 'x' };
      const row = Object.create(proto) as Record<string, unknown>;
      row.ID = '1';
      expect(mapper.MapFieldsToCopy(row)).toEqual({ ID: '1' });
    });

    it('keeps nested values by reference (a shallow copy, like the spread it replaces)', () => {
      const nested = { a: 1 };
      const copy = mapper.MapFieldsToCopy({ Data: nested });
      expect(copy.Data).toBe(nested);
    });

    it('uses an overridden MapFieldName', () => {
      class UpperMapper extends FieldMapper {
        public override MapFieldName(fieldName: string): string {
          return fieldName === 'id' ? 'ID' : super.MapFieldName(fieldName);
        }
      }
      const row = { id: '1', Name: 'n', __mj_CreatedAt: 'c' };
      const upper = new UpperMapper();
      expect(upper.MapFieldsToCopy(row)).toEqual(upper.MapFields({ ...row }));
    });
  });
});
