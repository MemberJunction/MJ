import { describe, it, expect } from 'vitest';
import type { IDataFieldSchema } from '../types/dataset-schema.js';
import { ColumnLayoutEngine } from '../utils/column-layout.engine.js';

function makeSchemaField(init: Partial<IDataFieldSchema> & { Name: string }): IDataFieldSchema {
  return {
    DisplayName: init.Name,
    DataType: 'string',
    ...init,
  };
}

describe('ColumnLayoutEngine', () => {
  it('orders People default view fields in natural directory order', () => {
    const fields: IDataFieldSchema[] = [
      makeSchemaField({ Name: 'Title', Sequence: 8 }),
      makeSchemaField({ Name: 'Status', SemanticRole: 'status', Sequence: 16 }),
      makeSchemaField({ Name: 'DisplayName', SemanticRole: 'title', Sequence: 20 }),
      makeSchemaField({ Name: 'PrimaryEmail', Sequence: 40 }),
      makeSchemaField({ Name: 'PrimaryPhone', Sequence: 41 }),
      makeSchemaField({ Name: 'CurrentOrganizationName', Sequence: 43 }),
    ];

    expect(ColumnLayoutEngine.SortFieldsByImportance(fields).map((f) => f.Name)).toEqual([
      'DisplayName',
      'Title',
      'CurrentOrganizationName',
      'PrimaryEmail',
      'PrimaryPhone',
      'Status',
    ]);
  });

  it('orders Organizations default view fields in natural directory order', () => {
    const fields: IDataFieldSchema[] = [
      makeSchemaField({ Name: 'Name', SemanticRole: 'title', Sequence: 2 }),
      makeSchemaField({ Name: 'Website', Sequence: 6 }),
      makeSchemaField({ Name: 'Status', SemanticRole: 'status', Sequence: 13 }),
      makeSchemaField({ Name: 'OrganizationType', Sequence: 19 }),
      makeSchemaField({ Name: 'PrimaryAddressCity', Sequence: 29 }),
      makeSchemaField({ Name: 'PrimaryAddressCountry', Sequence: 32 }),
      makeSchemaField({ Name: 'PrimaryPhone', Sequence: 37 }),
    ];

    expect(ColumnLayoutEngine.SortFieldsByImportance(fields).map((f) => f.Name)).toEqual([
      'Name',
      'OrganizationType',
      'Website',
      'PrimaryPhone',
      'PrimaryAddressCity',
      'PrimaryAddressCountry',
      'Status',
    ]);
  });

  it('ranks __mj_ audit columns last even when DataType is datetime', () => {
    const createdAt = makeSchemaField({ Name: '__mj_CreatedAt', DataType: 'datetime' });
    expect(ColumnLayoutEngine.GetFieldPriority(createdAt)).toBe(100);
  });
});
