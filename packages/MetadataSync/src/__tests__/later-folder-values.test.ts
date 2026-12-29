import { describe, it, expect } from 'vitest';
import { LaterFolderValues } from '../lib/later-folder-values';
import { RecordClaimKey } from '../lib/record-claim-key';
import type { RecordData } from '../lib/sync-engine';

describe('RecordClaimKey', () => {
  const key = (primaryKey: Record<string, unknown>): string => RecordClaimKey('E', primaryKey);

  it('leaves out the flags of a lookup key', () => {
    const lookup = '@lookup:E.EntityID=@lookup:MJ: Entities.Name=X&RoleID=@lookup:MJ: Roles.Name=UI';
    expect(key({ ID: `${lookup}?create` })).toBe(key({ ID: lookup }));
  });

  it('matches a UUID in either case, and key fields in any order', () => {
    expect(key({ A: 'AAAAAAAA-0000-4000-8000-00000000000B', B: 1 })).toBe(key({ B: 1, A: 'aaaaaaaa-0000-4000-8000-00000000000b' }));
  });

  it('keeps different records apart', () => {
    expect(key({ ID: 'Code' })).not.toBe(key({ ID: 'code' }));
    expect(key({ ID: 'what?create' })).not.toBe(key({ ID: 'what' }));
    expect(key({ ID: '@lookup:E.Name=A' })).not.toBe(key({ ID: '@lookup:E.Name=B' }));
    expect(RecordClaimKey('F', { ID: '1' })).not.toBe(key({ ID: '1' }));
  });
});

describe('LaterFolderValues', () => {
  const record = (fields: Record<string, unknown>): RecordData => ({ primaryKey: { ID: '1' }, fields });

  function indexOf(folders: Array<{ name: string; fields: Record<string, unknown>; overrides: string[] }>): LaterFolderValues {
    const index = new LaterFolderValues();
    const earlier = new Set(['/m/first']);
    for (const folder of folders) {
      index.Add({
        Directory: `/m/${folder.name}`,
        Config: { entity: 'E', overrides: [{ folder: 'first', fields: folder.overrides }] },
        Records: [record(folder.fields)],
      }, earlier);
      earlier.add(`/m/${folder.name}`);
    }
    return index;
  }

  it('holds only the listed fields, matched without regard to case', () => {
    const index = indexOf([{ name: 'second', fields: { Status: 'Active', Name: 'N' }, overrides: ['status'] }]);
    expect(index.Get('/m/first', 'E', { ID: '1' }, 'STATUS')).toBe('Active');
    expect(index.Get('/m/first', 'E', { ID: '1' }, 'Name')).toBeUndefined();
    expect(index.Get('/m/first', 'E', { ID: '2' }, 'Status')).toBeUndefined();
    expect(index.Get('/m/second', 'E', { ID: '1' }, 'Status')).toBeUndefined();
  });

  it('keeps the value of the last folder, and none when that value is a reference', () => {
    const second = { name: 'second', fields: { Status: 'Active' }, overrides: ['Status'] };
    expect(indexOf([second, { name: 'third', fields: { Status: 'Retired' }, overrides: ['Status'] }]).Get('/m/first', 'E', { ID: '1' }, 'Status')).toBe('Retired');
    expect(indexOf([second, { name: 'third', fields: { Status: '@env:S' }, overrides: ['Status'] }]).Get('/m/first', 'E', { ID: '1' }, 'Status')).toBeUndefined();
  });

  it('ignores a folder the push does not run earlier', () => {
    const index = new LaterFolderValues();
    index.Add({ Directory: '/m/second', Config: { entity: 'E', overrides: [{ folder: 'first', fields: ['Status'] }] }, Records: [record({ Status: 'Active' })] }, new Set());
    expect(index.Get('/m/first', 'E', { ID: '1' }, 'Status')).toBeUndefined();
  });
});
