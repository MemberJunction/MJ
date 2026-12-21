import { DirectableGraphQLObject, FieldMapper, MapperKind, getDirective, mapSchema, parseInputValue, serializeInputValue } from '@graphql-tools/utils';
import {
  GraphQLArgument, GraphQLFieldResolver, GraphQLInputField, GraphQLSchema,
  defaultFieldResolver, isInputObjectType, isInterfaceType, isObjectType,
} from 'graphql';
import { AuthorizationError } from 'type-graphql';
import { AppContext } from '../types.js';

type Resolver = GraphQLFieldResolver<unknown, AppContext>;
type DirectiveField = DirectableGraphQLObject & { resolve?: Resolver };

function rootNames(schema: GraphQLSchema): Set<string | undefined> {
  return new Set([schema.getQueryType()?.name, schema.getMutationType()?.name, schema.getSubscriptionType()?.name]);
}

/** Both traversal strategies use exactly the same checks and resolver fallback. */
function guardedResolver(schema: GraphQLSchema, field: DirectiveField, root: boolean): Resolver | undefined {
  const requireSystemUser = !!getDirective(schema, field, 'RequireSystemUser')?.[0];
  // Leave the many plain columns on generated object types alone.
  if (!root && !requireSystemUser) return undefined;
  const isPublic = !!getDirective(schema, field, 'Public')?.[0];
  if (isPublic && !requireSystemUser) return undefined;

  const { resolve = defaultFieldResolver } = field;
  return (source, args, context, info) => {
    if (!isPublic && !context?.userPayload?.userRecord?.IsActive) {
      throw new AuthorizationError();
    }
    if (requireSystemUser && !context?.userPayload?.isSystemUser) {
      throw new AuthorizationError('Operation not permitted for this user');
    }
    return resolve(source, args, context, info);
  };
}

/** Public API. A caller may still be using the input schema, so return a separate graph. */
export function ApplyBuiltInDirectivesTransformer(schema: GraphQLSchema): GraphQLSchema {
  const roots = rootNames(schema);
  const wrap: FieldMapper = (field, _name, typeName) => {
    const resolve = guardedResolver(schema, field, roots.has(typeName));
    return resolve ? { ...field, resolve } : field;
  };
  return mapSchema(schema, {
    [MapperKind.ROOT_FIELD]: wrap,
    [MapperKind.OBJECT_FIELD]: wrap,
  });
}

/**
 * Only for MJAPI's fresh mergeSchemas result, before passing it to plugins or serving it.
 * Retain the original field metadata and subscribers. Never modify shared introspection types.
 */
export function ApplyDirectivesToOwnedSchema(schema: GraphQLSchema): GraphQLSchema {
  const roots = rootNames(schema);
  const args: GraphQLArgument[] = [];
  const inputs: GraphQLInputField[] = [];
  for (const type of Object.values(schema.getTypeMap())) {
    if (type.name.startsWith('__')) continue;
    if (isInputObjectType(type)) {
      for (const input of Object.values(type.getFields())) {
        if (input.defaultValue !== undefined) inputs.push(input);
      }
    } else if (isObjectType(type) || isInterfaceType(type)) {
      const root = roots.has(type.name);
      const object = isObjectType(type);
      for (const field of Object.values(type.getFields())) {
        for (const arg of field.args) {
          if (arg.defaultValue !== undefined) args.push(arg);
        }
        if (object) {
          const resolve = guardedResolver(schema, field, root);
          if (resolve) field.resolve = resolve;
        }
      }
    }
  }

  // mapSchema also round-trips argument and input defaults, including custom scalars.
  // Keep its order (arguments before input fields, serialize all before parsing).
  const defaults = [...args, ...inputs];
  for (const field of defaults) field.defaultValue = serializeInputValue(field.type, field.defaultValue);
  for (const field of defaults) {
    if (field.defaultValue !== undefined) field.defaultValue = parseInputValue(field.type, field.defaultValue);
  }
  return schema;
}
