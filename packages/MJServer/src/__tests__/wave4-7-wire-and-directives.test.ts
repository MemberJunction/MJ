import 'reflect-metadata';

// Use the same GraphQL module as graphql-tools, as Node does when running MJAPI.
vi.mock('graphql', () => vi.importActual('graphql/index.js'));
import { describe, it, expect, vi } from 'vitest';
import {
  GraphQLFieldResolver,
  GraphQLResolveInfo,
} from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { ApplyDirectivesToOwnedSchema } from '../directives/builtIn.js';
import { AuthorizationError } from 'type-graphql';
import { ConfigureColumnarMemo } from '../generic/columnarWireFormat.js';
import { LocalCacheManager, EntityInfo, EntityFieldInfo, DatasetItemResultType, ProjectRowsToFields, UserInfo } from '@memberjunction/core';
import sql from 'mssql';
import {
  ApplyBuiltInDirectivesTransformer,
  RequireSystemUserDirective,
  PublicDirective,
} from '../directives/index.js';
import {
  RunViewResolver,
  RunViewResultRow,
  FrozenRowSerializationCache,
} from '../generic/RunViewResolver.js';
import {
  DatasetResolverBase,
  DatasetItemJsonCache,
} from '../resolvers/DatasetResolver.js';
import { AppContext, UserPayload } from '../types.js';

function createTestContext(options: {
  isActive?: boolean;
  isSystemUser?: boolean;
}): AppContext {
  const user = new UserInfo();
  user.IsActive = options.isActive ?? false;

  const payload: UserPayload = {
    email: 'tester@example.com',
    sessionId: 'session-wave4-7',
    isSystemUser: options.isSystemUser ?? false,
    userRecord: user,
  };

  return {
    dataSource: new sql.ConnectionPool({ server: 'localhost' }),
    dataSources: [],
    providers: [],
    userPayload: payload,
  };
}

class TestRunViewResolver extends RunViewResolver {
  public testProcessRawData(
    rawData: Record<string, unknown>[],
    entityId: string,
    entityInfo: EntityInfo,
    fields?: string[]
  ): RunViewResultRow[] {
    return this.processRawData(rawData, entityId, entityInfo, fields);
  }
}

class TestDatasetResolver extends DatasetResolverBase {
  public testSerializeDatasetItems(items: DatasetItemResultType[]): string {
    return this.SerializeDatasetItems(items);
  }
}

describe('Wave 4.7 Wire, Schema Diet & Directives Optimizations', () => {
  describe('RequireSystemUserDirective', () => {
    it('does not wrap non-@RequireSystemUser fields with a new resolver closure', () => {
      const typeDefs = `
        directive @RequireSystemUser on FIELD_DEFINITION
        type Query {
          plainField: String
          systemField: String @RequireSystemUser
        }
      `;
      const plainResolver: GraphQLFieldResolver<unknown, AppContext> = () => 'plain';
      const systemResolver: GraphQLFieldResolver<unknown, AppContext> = () => 'system';

      const schema = makeExecutableSchema({
        typeDefs,
        resolvers: {
          Query: {
            plainField: plainResolver,
            systemField: systemResolver,
          },
        },
      });

      const fieldBefore = schema.getQueryType()?.getFields().plainField;
      const transformed = RequireSystemUserDirective.transformer(schema);
      const fieldAfter = transformed.getQueryType()?.getFields().plainField;

      // The transformer must return fieldConfig unchanged when @RequireSystemUser is absent
      expect(fieldAfter?.resolve).toBe(fieldBefore?.resolve);
    });

    it('throws AuthorizationError when isSystemUser is falsy and succeeds when true', () => {
      const typeDefs = `
        directive @RequireSystemUser on FIELD_DEFINITION
        type Query {
          systemField: String @RequireSystemUser
        }
      `;
      const systemResolver: GraphQLFieldResolver<unknown, AppContext> = () => 'system-ok';
      const schema = makeExecutableSchema({
        typeDefs,
        resolvers: { Query: { systemField: systemResolver } },
      });

      const transformed = RequireSystemUserDirective.transformer(schema);
      const systemField = transformed.getQueryType()?.getFields().systemField;
      expect(systemField?.resolve).toBeDefined();

      const nonSysContext = createTestContext({ isActive: true, isSystemUser: false });
      const sysContext = createTestContext({ isActive: true, isSystemUser: true });
      const dummyInfo = {} as GraphQLResolveInfo;

      expect(() =>
        systemField?.resolve?.({}, {}, nonSysContext, dummyInfo)
      ).toThrow(AuthorizationError);

      const success = systemField?.resolve?.({}, {}, sysContext, dummyInfo);
      expect(success).toBe('system-ok');
    });
  });

  describe('PublicDirective', () => {
    it('resolves synchronous scalar fields synchronously without returning a Promise', () => {
      const typeDefs = `
        directive @Public on FIELD_DEFINITION
        type Query {
          secretScalar: String
        }
      `;
      const scalarResolver: GraphQLFieldResolver<unknown, AppContext> = () => 'sync-scalar';
      const schema = makeExecutableSchema({
        typeDefs,
        resolvers: { Query: { secretScalar: scalarResolver } },
      });

      const transformed = PublicDirective.transformer(schema);
      const secretField = transformed.getQueryType()?.getFields().secretScalar;
      expect(secretField?.resolve).toBeDefined();

      const activeContext = createTestContext({ isActive: true });
      const dummyInfo = {} as GraphQLResolveInfo;

      const directResult = secretField?.resolve?.({}, {}, activeContext, dummyInfo);
      expect(directResult).toBe('sync-scalar');
      expect(directResult instanceof Promise).toBe(false);

      // Inactive user throws AuthorizationError synchronously
      const inactiveContext = createTestContext({ isActive: false });
      expect(() =>
        secretField?.resolve?.({}, {}, inactiveContext, dummyInfo)
      ).toThrow(AuthorizationError);
    });

    it('@Public fields bypass the user active check', () => {
      const typeDefs = `
        directive @Public on FIELD_DEFINITION
        type Query {
          publicField: String @Public
        }
      `;
      const schema = makeExecutableSchema({
        typeDefs,
        resolvers: { Query: { publicField: () => 'public-data' } },
      });

      const transformed = PublicDirective.transformer(schema);
      const publicField = transformed.getQueryType()?.getFields().publicField;
      const inactiveContext = createTestContext({ isActive: false });
      const dummyInfo = {} as GraphQLResolveInfo;

      const result = publicField?.resolve?.({}, {}, inactiveContext, dummyInfo);
      expect(result).toBe('public-data');
      expect(result instanceof Promise).toBe(false);
    });
  });

  describe('ApplyBuiltInDirectivesTransformer', () => {
    it.each([
      { name: 'public copy', transform: ApplyBuiltInDirectivesTransformer },
      { name: 'owned schema', transform: ApplyDirectivesToOwnedSchema },
    ])('applies both directive rules with $name', ({ transform }) => {
      const typeDefs = `
        directive @RequireSystemUser on FIELD_DEFINITION
        directive @Public on FIELD_DEFINITION

        type Query {
          defaultField: String
          publicOnlyField: String @Public
          systemOnlyField: String @RequireSystemUser
          publicAndSystemField: String @Public @RequireSystemUser
        }
      `;

      const schema = makeExecutableSchema({
        typeDefs,
        resolvers: {
          Query: {
            defaultField: () => 'default-val',
            publicOnlyField: () => 'public-val',
            systemOnlyField: () => 'system-val',
            publicAndSystemField: () => 'both-val',
          },
        },
      });

      const transformed = transform(schema);
      const fields = transformed.getQueryType()?.getFields();
      expect(fields).toBeDefined();

      const dummyInfo = {} as GraphQLResolveInfo;
      const activeUser = createTestContext({ isActive: true, isSystemUser: false });
      const inactiveUser = createTestContext({ isActive: false, isSystemUser: false });
      const systemUser = createTestContext({ isActive: true, isSystemUser: true });
      const inactiveSystemUser = createTestContext({ isActive: false, isSystemUser: true });

      // 1. defaultField (requires active user, does not require system user)
      expect(fields?.defaultField.resolve?.({}, {}, activeUser, dummyInfo)).toBe('default-val');
      expect(() => fields?.defaultField.resolve?.({}, {}, inactiveUser, dummyInfo)).toThrow(
        AuthorizationError
      );

      // 2. publicOnlyField (bypasses active check, does not require system user)
      expect(fields?.publicOnlyField.resolve?.({}, {}, inactiveUser, dummyInfo)).toBe(
        'public-val'
      );

      // 3. systemOnlyField (requires active user AND system user)
      expect(fields?.systemOnlyField.resolve?.({}, {}, systemUser, dummyInfo)).toBe('system-val');
      expect(() => fields?.systemOnlyField.resolve?.({}, {}, activeUser, dummyInfo)).toThrow(
        AuthorizationError
      );
      expect(() => fields?.systemOnlyField.resolve?.({}, {}, inactiveSystemUser, dummyInfo)).toThrow(
        AuthorizationError
      );

      // 4. publicAndSystemField (bypasses active check via @Public, but still requires system user)
      expect(
        fields?.publicAndSystemField.resolve?.({}, {}, inactiveSystemUser, dummyInfo)
      ).toBe('both-val');
      expect(() =>
        fields?.publicAndSystemField.resolve?.({}, {}, activeUser, dummyInfo)
      ).toThrow(AuthorizationError);
    });
  });

  describe('RunViewResolver.processRawData', () => {
    const idField = new EntityFieldInfo({ Name: 'ID', IsPrimaryKey: true, Type: 'nvarchar' });
    const nameField = new EntityFieldInfo({ Name: 'Name', IsPrimaryKey: false, Type: 'nvarchar' });
    const binField = new EntityFieldInfo({ Name: 'Data', IsPrimaryKey: false, Type: 'varbinary' });

    const nonBinaryEntity = new EntityInfo({ Fields: [idField, nameField] });
    const binaryEntity = new EntityInfo({ Fields: [idField, binField] });

    it.each([0, 1])('keeps unprojected frozen rows current with a %i MiB allowance', limit => {
      ConfigureColumnarMemo(limit);
      try {
        const resolver = new TestRunViewResolver();
        const rows = [{ ID: 'r', Updated: new Date('2025-12-20') }];
        Object.defineProperty(rows, 'map', { value: 'provider metadata' });
        LocalCacheManager.FreezeSharedCachePayload({ results: rows });
        const read = () => resolver.testProcessRawData(rows, 'ent-1', nonBinaryEntity)[0];
        const original = read().Data;
        expect(read().Data).toBe(original);
        expect(read().Data).toBe(original);
        expect(FrozenRowSerializationCache.has(rows[0])).toBe(false);
        rows[0].Updated.setTime(0);
        expect(read().Data).not.toBe(original);
      } finally {
        ConfigureColumnarMemo();
      }
    });

    it('does not retain caller wrappers or stale dates for a field selection under the server budget', () => {
      ConfigureColumnarMemo(1);
      try {
        const resolver = new TestRunViewResolver();
        const source = LocalCacheManager.FreezeSharedCachePayload({
          results: [{ ID: 'row-1', Name: 'Alice', Updated: new Date('2025-12-20'), Extra: 1 }]
        }).results;
        const fields = ['ID', 'Name', 'Updated'];
        const rows = () => ProjectRowsToFields(source, fields, { PreserveFrozen: true });
        const read = () => resolver.testProcessRawData(rows(), 'ent-1', nonBinaryEntity, fields)[0];
        const first = read();
        const second = read();
        expect(second).toEqual(first);
        expect(FrozenRowSerializationCache.has(rows()[0])).toBe(false);
        second.Data = 'caller-owned';
        second.PrimaryKey.length = 0;
        const next = read();
        expect(next).toEqual(first);
        expect(next).not.toBe(second);
        expect(next.PrimaryKey).not.toBe(second.PrimaryKey);
        source[0].Updated.setTime(0);
        expect(read().Data).toBe(JSON.stringify({ ID: 'row-1', Name: 'Alice', Updated: new Date(0) }));
        expect(resolver.testProcessRawData(rows(), 'ent-2', nonBinaryEntity, fields)[0].EntityID).toBe('ent-2');
      } finally {
        ConfigureColumnarMemo();
      }
    });

    it('keeps binary field conversion outside reuse even with a frozen selection', () => {
      ConfigureColumnarMemo(1);
      try {
        const resolver = new TestRunViewResolver();
        const bytes = new Uint8Array([1, 2]);
        const row = Object.freeze({ ID: 'row-2', Data: bytes });
        const selected = [row];
        Object.freeze(selected);
        const read = () => resolver.testProcessRawData(selected, 'ent-1', binaryEntity, ['Data', 'ID'])[0];
        const expected = read().Data;
        bytes[1] = 3;
        expect(read().Data).not.toBe(expected);
        expect(FrozenRowSerializationCache.has(row)).toBe(false);
      } finally {
        ConfigureColumnarMemo();
      }
    });

    it('memoizes frozen rows in WeakMap and returns identical object references', () => {
      const resolver = new TestRunViewResolver();
      const frozenRow = Object.freeze({ ID: 'row-1', Name: 'Frozen Item' });

      const firstCall = resolver.testProcessRawData([frozenRow], 'ent-1', nonBinaryEntity);
      const secondCall = resolver.testProcessRawData([frozenRow], 'ent-1', nonBinaryEntity);

      expect(firstCall.length).toBe(1);
      expect(secondCall.length).toBe(1);
      expect(secondCall[0]).toBe(firstCall[0]);
      expect(FrozenRowSerializationCache.get(frozenRow)?.get('ent-1')).toBe(firstCall[0]);
    });

    it('skips ReplaceByteArraysWithBase64 on non-binary entities while converting byte arrays on binary entities', () => {
      const resolver = new TestRunViewResolver();

      // Non-binary entity with plain strings
      const plainRow = { ID: 'row-plain', Name: 'Sample' };
      const nonBinResult = resolver.testProcessRawData([plainRow], 'ent-1', nonBinaryEntity);
      expect(JSON.parse(nonBinResult[0].Data)).toEqual(plainRow);

      // Binary entity with Uint8Array converts to base64 string
      const binaryRow = { ID: 'row-bin', Data: new Uint8Array([1, 2, 3, 4]) };
      const binResult = resolver.testProcessRawData([binaryRow], 'ent-2', binaryEntity);
      const parsed = JSON.parse(binResult[0].Data) as Record<string, string>;
      expect(parsed.Data).toBe('AQIDBA==');
    });

    it('preserves FrozenRowSerializationCache hits for full-coverage and narrow-Fields projections on frozen cached rows', () => {
      const resolver = new TestRunViewResolver() as TestRunViewResolver & {
        testProcessRawDataWithFields(
          rawData: Record<string, unknown>[],
          entityId: string,
          entityInfo: EntityInfo,
          fields?: string[] | null,
        ): ReturnType<TestRunViewResolver['testProcessRawData']>;
      };
      const callProcess = (rows: Record<string, unknown>[], entityId: string, entityInfo: EntityInfo, fields?: string[] | null) =>
        (resolver as unknown as {
          processRawData(rawData: Record<string, unknown>[], entityId: string, entityInfo: EntityInfo, fields?: string[] | null): ReturnType<TestRunViewResolver['testProcessRawData']>;
        }).processRawData(rows, entityId, entityInfo, fields);

      const frozenCacheRows = Object.freeze([
        Object.freeze({ ID: 'row-1', Name: 'Frozen Item', Extra: 'WideColumn' }),
      ]) as unknown as Record<string, unknown>[];

      // 1. Full-coverage Fields with PreserveFrozen: true keeps the exact frozen row reference
      const fullProjected = ProjectRowsToFields(frozenCacheRows, ['Extra', 'Name', 'ID'], { PreserveFrozen: true });
      expect(fullProjected).toBe(frozenCacheRows);
      const fullFirst = callProcess(fullProjected, 'ent-fields', nonBinaryEntity, ['Extra', 'Name', 'ID']);
      const fullSecond = callProcess(fullProjected, 'ent-fields', nonBinaryEntity, ['id', ' name ', 'extra']);
      expect(fullSecond[0]).toBe(fullFirst[0]);
      expect(FrozenRowSerializationCache.get(frozenCacheRows[0])?.get('ent-fields|extra,id,name')).toBe(fullFirst[0]);

      // 2. Subset Fields with PreserveFrozen: true memoizes a frozen projected row and hits FrozenRowSerializationCache
      const subsetFirstRows = ProjectRowsToFields(frozenCacheRows, ['ID', 'Name'], { PreserveFrozen: true });
      const subsetSecondRows = ProjectRowsToFields(frozenCacheRows, [' name ', 'id'], { PreserveFrozen: true });
      expect(Object.isFrozen(subsetFirstRows[0])).toBe(true);
      expect(subsetSecondRows[0]).toBe(subsetFirstRows[0]);

      const subFirst = callProcess(subsetFirstRows, 'ent-fields', nonBinaryEntity, ['ID', 'Name']);
      const subSecond = callProcess(subsetSecondRows, 'ent-fields', nonBinaryEntity, [' name ', 'id']);
      expect(subSecond[0]).toBe(subFirst[0]);
      expect(JSON.parse(subFirst[0].Data)).toEqual({ ID: 'row-1', Name: 'Frozen Item' });
      expect(FrozenRowSerializationCache.get(subsetFirstRows[0])?.get('ent-fields|id,name')).toBe(subFirst[0]);
    });
  });

  describe('DatasetResolverBase.SerializeDatasetItems', () => {
    const resolver = new TestDatasetResolver();

    it('produces output byte-for-byte identical to JSON.stringify(items)', () => {
      const items: DatasetItemResultType[] = [
        {
          Code: 'Item1',
          EntityName: 'Entity1',
          EntityID: 'EID-1',
          LatestUpdateDate: new Date('2026-06-01T12:00:00.000Z'),
          Results: [
            { ID: 1, Label: 'One' },
            { ID: 2, Label: 'Two' },
          ],
        },
        {
          Code: 'Item2',
          EntityName: 'Entity2',
          EntityID: 'EID-2',
          Results: [{ ID: 3, Label: 'Three' }],
        },
      ];

      const serialized = resolver.testSerializeDatasetItems(items);
      const stringified = JSON.stringify(items);
      expect(serialized).toBe(stringified);
    });

    it('reuses cached item JSON when item.Results is frozen', () => {
      const rows: Record<string, unknown>[] = [
        { ID: 10, Label: 'Alpha' },
        { ID: 20, Label: 'Beta' },
      ];
      const frozenResults = Object.freeze(rows) as Record<string, unknown>[];

      const frozenItem: DatasetItemResultType = {
        Code: 'CodeFrozen',
        EntityName: 'EntityFrozen',
        EntityID: 'EID-Frozen',
        LatestUpdateDate: new Date('2026-07-01T00:00:00.000Z'),
        Results: frozenResults,
      };

      const firstOutput = resolver.testSerializeDatasetItems([frozenItem]);
      const cached = DatasetItemJsonCache.get(frozenResults);

      expect(cached).toBeDefined();
      expect(cached?.code).toBe('CodeFrozen');
      expect(cached?.itemJson).toBe(JSON.stringify(frozenItem));

      const secondOutput = resolver.testSerializeDatasetItems([frozenItem]);
      expect(secondOutput).toBe(firstOutput);
    });
  });
});
