/**
 * Metadata fingerprints per schema: a metadata-only change — an entity setting written by
 * `mj sync push`, a field's value list edited by hand — must dirty its schema even though CodeGen's
 * own new/modified lists never saw it, while an unchanged database stays on the fast path.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, it, expect, afterEach } from 'vitest';
import {
  ComputeSchemaFingerprints,
  ReadSchemaFingerprints,
  SCHEMA_FINGERPRINT_STORE_VERSION,
  SchemaFingerprintStorePath,
  SchemasWithChangedMetadata,
  SnapshotOwnData,
  WriteSchemaFingerprints,
  type FingerprintableEntity,
} from '../Misc/schema-fingerprint';
import { ResolveDirtySchemasForEmit, SchemasToEmit } from '../Misc/schema-emit';

class FakeValue {
  public Value: string;
  public __mj_UpdatedAt = new Date();
  constructor(value: string) { this.Value = value; }
}

class FakeField {
  public Name: string;
  public Type = 'nvarchar';
  public __mj_UpdatedAt = new Date();
  public _codeNameCache: string | null = null;
  private _values: FakeValue[];
  constructor(name: string, values: string[] = []) {
    this.Name = name;
    this._values = values.map((v) => new FakeValue(v));
  }
  get EntityFieldValues(): FakeValue[] { return this._values; }
  get FieldPermissions(): object[] { return []; }
}

class FakeEntity implements FingerprintableEntity {
  public Name: string;
  public SchemaName: string;
  public AuditRecordAccess = false;
  public AllowDeleteAPI = true;
  public __mj_UpdatedAt = new Date();
  public _cacheThatMoves = Math.random();
  private _fields: FakeField[];
  constructor(name: string, schema: string, fields: FakeField[] = [new FakeField('ID')]) {
    this.Name = name;
    this.SchemaName = schema;
    this._fields = fields;
  }
  get Fields(): FakeField[] { return this._fields; }
  get RelatedEntities(): object[] { return []; }
  get Permissions(): object[] { return []; }
  get Settings(): object[] { return []; }
  get FieldCategories(): Record<string, object> | null { return null; }
  get OrganicKeys(): object[] { return []; }
  get UniqueKeySets(): object[] { return []; }
  get AlternateBaseViews(): object[] { return []; }
}

function world(): FakeEntity[] {
  return [
    new FakeEntity('Orders', 'sales', [new FakeField('ID'), new FakeField('Status', ['Open', 'Closed'])]),
    new FakeEntity('Customers', 'sales'),
    new FakeEntity('MJ: Record Access Audit Logs', '__mj'),
  ];
}

describe('SnapshotOwnData', () => {
  it('drops _-prefixed caches and __mj_ stamps, functions, and sorts keys', () => {
    const snap = SnapshotOwnData({ b: 1, a: 'x', _cache: 9, __mj_UpdatedAt: new Date(), fn: () => 1 });
    expect(snap).toEqual({ a: 'x', b: 1 });
    expect(Object.keys(snap as object)).toEqual(['a', 'b']);
  });

  it('cuts cycles instead of recursing forever', () => {
    const a: { Name: string; Self?: object } = { Name: 'a' };
    a.Self = a;
    expect(SnapshotOwnData(a)).toEqual({ Name: 'a', Self: '[cycle]' });
  });
});

describe('ComputeSchemaFingerprints', () => {
  it('is stable for unchanged metadata, whatever the timestamps, caches and load order', () => {
    const first = ComputeSchemaFingerprints(world());
    const second = ComputeSchemaFingerprints([...world()].reverse());
    expect(second).toEqual(first);
    expect([...first.keys()].sort()).toEqual(['__mj', 'sales']);
  });

  it('changes only the schema whose entity setting changed (AuditRecordAccess set by mj sync push)', () => {
    const before = ComputeSchemaFingerprints(world());
    const changed = world();
    changed[2].AuditRecordAccess = true;
    const after = ComputeSchemaFingerprints(changed);
    expect(after.get('__mj')).not.toBe(before.get('__mj'));
    expect(after.get('sales')).toBe(before.get('sales'));
  });

  it('sees a value-list edit, a removed field and a removed entity', () => {
    const before = ComputeSchemaFingerprints(world()).get('sales');

    const valueList = world();
    valueList[0] = new FakeEntity('Orders', 'sales', [new FakeField('ID'), new FakeField('Status', ['Open', 'Closed', 'Void'])]);
    expect(ComputeSchemaFingerprints(valueList).get('sales')).not.toBe(before);

    const fieldGone = world();
    fieldGone[0] = new FakeEntity('Orders', 'sales', [new FakeField('ID')]);
    expect(ComputeSchemaFingerprints(fieldGone).get('sales')).not.toBe(before);

    expect(ComputeSchemaFingerprints(world().slice(1)).get('sales')).not.toBe(before);
  });
});

describe('SchemasWithChangedMetadata', () => {
  it('marks every schema when nothing was recorded', () => {
    expect(SchemasWithChangedMetadata(ComputeSchemaFingerprints(world()), null)).toEqual(new Set(['__mj', 'sales']));
  });

  it('marks none when nothing changed, and only the changed schema otherwise', () => {
    const recorded = { Version: SCHEMA_FINGERPRINT_STORE_VERSION, Schemas: Object.fromEntries(ComputeSchemaFingerprints(world())) };
    expect(SchemasWithChangedMetadata(ComputeSchemaFingerprints(world()), recorded).size).toBe(0);

    const changed = world();
    changed[2].AllowDeleteAPI = false;
    expect(SchemasWithChangedMetadata(ComputeSchemaFingerprints(changed), recorded)).toEqual(new Set(['__mj']));
  });

  it('feeds the dirty set so the changed schema is re-emitted under dirtySchemaOnly', () => {
    const entities = world();
    const dirty = ResolveDirtySchemasForEmit(entities, [], false, true, ['__mj']);
    expect(SchemasToEmit(['__mj', 'sales'], dirty, () => true)).toEqual(['__mj']);
  });
});

describe('fingerprint store', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

  function tempProject(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-fingerprint-'));
    dirs.push(dir);
    return dir;
  }

  it('lives under node_modules/.cache beside the config', () => {
    expect(SchemaFingerprintStorePath('/proj')).toBe(path.join('/proj', 'node_modules', '.cache', 'mj-codegen', 'schema-fingerprints.json'));
  });

  it('round-trips, and reads a missing, corrupt or old-version record as none', () => {
    const store = SchemaFingerprintStorePath(tempProject());
    expect(ReadSchemaFingerprints(store)).toBeNull();

    const fingerprints = ComputeSchemaFingerprints(world());
    expect(WriteSchemaFingerprints(store, fingerprints)).toBeNull();
    expect(ReadSchemaFingerprints(store)).toEqual({ Version: SCHEMA_FINGERPRINT_STORE_VERSION, Schemas: Object.fromEntries(fingerprints) });

    fs.writeFileSync(store, '{not json');
    expect(ReadSchemaFingerprints(store)).toBeNull();
    fs.writeFileSync(store, JSON.stringify({ Version: SCHEMA_FINGERPRINT_STORE_VERSION + 1, Schemas: {} }));
    expect(ReadSchemaFingerprints(store)).toBeNull();
  });

  it('reports a write failure instead of throwing', () => {
    const project = tempProject();
    fs.writeFileSync(path.join(project, 'node_modules'), 'a file where the directory should be');
    expect(WriteSchemaFingerprints(SchemaFingerprintStorePath(project), new Map())).toEqual(expect.any(String));
  });
});
