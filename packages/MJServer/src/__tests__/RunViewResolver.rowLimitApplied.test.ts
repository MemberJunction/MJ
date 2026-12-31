import 'reflect-metadata';
import { describe, it, expect } from 'vitest';
import { getMetadataStorage } from 'type-graphql';
import { EntityFieldInfo, EntityInfo } from '@memberjunction/core';
import { RunViewResolver, type RunViewGenericResult } from '../generic/RunViewResolver.js';

/**
 * `RowLimitApplied` tells a client that the entity's row cap cut a result short. The provider sets
 * it; these check that the GraphQL output types expose it and that the resolver passes it on in both
 * wire formats.
 */
class WireResultResolver extends RunViewResolver {
  public Build(rawData: Parameters<RunViewResolver['buildRunViewWireResult']>[0], wireFormat: 'row' | 'columnar'): RunViewGenericResult {
    return this.buildRunViewWireResult(rawData, 'ent-1', entity, wireFormat);
  }
}

const entity = new EntityInfo({ Fields: [new EntityFieldInfo({ Name: 'ID', IsPrimaryKey: true, Type: 'nvarchar' })] });

describe('RowLimitApplied on the RunView GraphQL results', () => {
  it('is a field of both RunView output types', () => {
    const fieldsOf = (typeName: string): string[] =>
      getMetadataStorage()
        .fields.filter((field) => field.target.name === typeName)
        .map((field) => field.name);
    expect(fieldsOf('RunViewResult')).toContain('RowLimitApplied');
    expect(fieldsOf('RunViewGenericResult')).toContain('RowLimitApplied');
  });

  it.each(['row', 'columnar'] as const)('is passed on in the %s wire format', (wireFormat) => {
    const resolver = new WireResultResolver();
    const raw = { Results: [{ ID: 'a' }, { ID: 'b' }], RowCount: 2, TotalRowCount: 5, Success: true };
    expect(resolver.Build({ ...raw, RowLimitApplied: true }, wireFormat).RowLimitApplied).toBe(true);
    expect(resolver.Build(raw, wireFormat).RowLimitApplied).toBeUndefined();
  });
});
