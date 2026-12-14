import { FieldMapper, MapperKind, getDirective, mapSchema } from '@graphql-tools/utils';
import { GraphQLFieldResolver, GraphQLSchema, defaultFieldResolver } from 'graphql';
import { AuthorizationError } from 'type-graphql';
import { AppContext } from '../types.js';

export * from './Public.js';
export * from './RequireSystemUser.js';

/**
 * Applies both @RequireSystemUser and @Public directive rules in a single schema pass.
 *
 * Scoped to `MapperKind.ROOT_FIELD` (Query / Mutation / Subscription operations) plus a
 * directive-presence fast-path on `MapperKind.OBJECT_FIELD` so non-root entity fields without
 * `@RequireSystemUser` keep their native default resolver without allocating per-column closures
 * across thousands of generated `@ObjectType()` columns.
 */
export function ApplyBuiltInDirectivesTransformer(schema: GraphQLSchema): GraphQLSchema {
  const rootTypeNames = new Set<string>(
    [
      schema.getQueryType()?.name,
      schema.getMutationType()?.name,
      schema.getSubscriptionType()?.name,
    ].filter((name): name is string => Boolean(name))
  );

  const wrapRootField: FieldMapper = (fieldConfig) => {
    const requireSystemUser = !!getDirective(schema, fieldConfig, 'RequireSystemUser')?.[0];
    const isPublic = !!getDirective(schema, fieldConfig, 'Public')?.[0];

    // If @Public is present and @RequireSystemUser is NOT present, no auth check is needed
    if (isPublic && !requireSystemUser) {
      return fieldConfig;
    }

    const { resolve = defaultFieldResolver } = fieldConfig;

    if (requireSystemUser && !isPublic) {
      const directiveResolver: GraphQLFieldResolver<unknown, AppContext> = (
        source,
        args,
        context,
        info
      ) => {
        if (!context?.userPayload?.userRecord?.IsActive) {
          throw new AuthorizationError();
        }
        if (!context?.userPayload?.isSystemUser) {
          throw new AuthorizationError('Operation not permitted for this user');
        }
        return resolve(source, args, context, info);
      };
      return { ...fieldConfig, resolve: directiveResolver };
    }

    if (requireSystemUser && isPublic) {
      const directiveResolver: GraphQLFieldResolver<unknown, AppContext> = (
        source,
        args,
        context,
        info
      ) => {
        if (!context?.userPayload?.isSystemUser) {
          throw new AuthorizationError('Operation not permitted for this user');
        }
        return resolve(source, args, context, info);
      };
      return { ...fieldConfig, resolve: directiveResolver };
    }

    // Default: not @Public, not @RequireSystemUser -> check active user
    const directiveResolver: GraphQLFieldResolver<unknown, AppContext> = (
      source,
      args,
      context,
      info
    ) => {
      if (!context?.userPayload?.userRecord?.IsActive) {
        throw new AuthorizationError();
      }
      return resolve(source, args, context, info);
    };
    return { ...fieldConfig, resolve: directiveResolver };
  };

  const wrapGuardedObjectField: FieldMapper = (fieldConfig, _fieldName, typeName, currentSchema) => {
    // Root fields are handled by ROOT_FIELD; skip here to avoid double-wrapping.
    if (rootTypeNames.has(typeName)) {
      return fieldConfig;
    }
    // Non-root @ObjectType() fields only need a wrapper when explicitly annotated with @RequireSystemUser.
    if (!getDirective(currentSchema, fieldConfig, 'RequireSystemUser')?.[0]) {
      return fieldConfig;
    }
    return wrapRootField(fieldConfig, _fieldName, typeName, currentSchema);
  };

  return mapSchema(schema, {
    [MapperKind.ROOT_FIELD]: wrapRootField,
    [MapperKind.OBJECT_FIELD]: wrapGuardedObjectField,
  });
}

