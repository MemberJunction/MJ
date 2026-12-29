import 'reflect-metadata';

// Use the same GraphQL module as graphql-tools, as Node does when running MJAPI.
vi.mock('graphql', () => vi.importActual('graphql/index.js'));
import { describe, expect, it, vi } from 'vitest';
import { makeExecutableSchema, mergeSchemas } from '@graphql-tools/schema';
import {
  GraphQLObjectType, GraphQLScalarType, GraphQLSchema, getIntrospectionQuery, graphqlSync, printSchema,
} from 'graphql';
import { ApplyBuiltInDirectivesTransformer } from '../directives/index.js';
import { ApplyDirectivesToOwnedSchema } from '../directives/builtIn.js';

function makeSchema(): GraphQLSchema {
  const schema = makeExecutableSchema({
    typeDefs: `
      directive @RequireSystemUser on FIELD_DEFINITION
      directive @Public on FIELD_DEFINITION
      schema { query: Read, mutation: Write, subscription: Events }
      scalar Tag
      interface Label { label(key: Tag = "key"): String }
      input Filter { tag: Tag = "tag" }
      type Item implements Label {
        label(key: Tag = "key"): String
        guarded: String @RequireSystemUser
        both: String @Public @RequireSystemUser
      }
      type Read {
        item(ids: [Tag!] = ["first"], filter: Filter = {}): Item @Public
        ordinary: String
      }
      type Write { change: String @RequireSystemUser }
      type Events { next: String }
    `,
    resolvers: {
      Tag: new GraphQLScalarType({
        name: 'Tag',
        serialize: value => String(value),
        // Detect omitted or duplicated mapSchema default conversions.
        parseValue: value => 'parsed-' + String(value),
      }),
      Read: { item: () => ({ label: 'label', guarded: 'guarded', both: 'both' }) },
      Events: { next: { subscribe: async function* () { yield { next: 'change' }; } } },
    },
  });
  return mergeSchemas({ schemas: [schema] });
}

describe('MJAPI built-in directive installation', () => {
  it('retains the public copy contract and only mutates fresh, owned fields during startup', () => {
    const source = makeSchema();
    const field = source.getQueryType()!.getFields().ordinary;
    const original = field.resolve;
    const copy = ApplyBuiltInDirectivesTransformer(source);
    expect(copy).not.toBe(source);
    expect(field.resolve).toBe(original);
    expect(copy.getQueryType()!.getFields().ordinary.resolve).not.toBe(original);

    const subscription = source.getSubscriptionType()!.getFields().next;
    const subscribe = subscription.subscribe;
    const item = source.getType('Item') as GraphQLObjectType;
    const fields = item.getFields();
    const introspection = source.getType('__Type') as GraphQLObjectType;
    const introspectionResolver = introspection.getFields().name.resolve;
    const ast = fields.guarded.astNode;
    const plain = fields.label.resolve;
    const installed = ApplyDirectivesToOwnedSchema(source);

    expect(installed).toBe(source);
    expect(installed.getQueryType()!.getFields().ordinary).toBe(field);
    expect(field.resolve).not.toBe(original);
    expect(subscription.subscribe).toBe(subscribe);
    expect(subscription.resolve).toBeTypeOf('function');
    expect(introspection.getFields().name.resolve).toBe(introspectionResolver);
    expect(fields.label.resolve).toBe(plain);
    expect(fields.guarded.astNode).toBe(ast);
    expect(fields.guarded.resolve).toBeTypeOf('function');
    expect(fields.both.resolve).toBeTypeOf('function');
    expect(printSchema(installed)).toBe(printSchema(copy));
    const inspect = (schema: GraphQLSchema) => graphqlSync({ schema, source: getIntrospectionQuery() });
    expect(inspect(installed)).toEqual(inspect(copy));
  });

  it.each([
    { name: 'public copy', transform: ApplyBuiltInDirectivesTransformer },
    { name: 'owned schema', transform: ApplyDirectivesToOwnedSchema },
  ])(
    'keeps system and active-user requirements on nested fields and custom roots with $name',
    ({ transform }) => {
      const schema = transform(makeSchema());
      const run = (source: string, active: boolean, system: boolean) => graphqlSync({
        schema, source,
        contextValue: { userPayload: { userRecord: { IsActive: active }, isSystemUser: system } },
        rootValue: { change: 'done', ordinary: 'ordinary' },
      });
      const source = '{ item { label guarded both } ordinary }';
      const result = run(source, false, true);
      expect(result.data).toEqual({ item: { label: 'label', guarded: null, both: 'both' }, ordinary: null });
      expect(result.errors).toHaveLength(2);
      expect(run(source, true, false).errors).toHaveLength(2);
      expect(run(source, true, true).errors).toBeUndefined();
      expect(run('mutation { change }', true, false).errors).toHaveLength(1);
      expect(run('mutation { change }', true, true).data).toEqual({ change: 'done' });
    },
  );
});
