import type { GraphQLFormattedError } from 'graphql';
import { SerializeValidationErrors } from '@memberjunction/global';
import { ContainsExecutedSQL, IsClientSafeRefusal, ResolvePublicOperationError, StripExecutedSQL, UnwrapSQLExecutionError } from '@memberjunction/core';

const CONSTRAINT_VIOLATION_KINDS = ['unique', 'foreign_key_in_use', 'foreign_key_missing'] as const;

function readConstraintViolation(value: unknown): { Kind: string; EntityName: string; FieldNames: string[]; RelatedEntityName: string | null } | null {
    if (typeof value !== 'object' || value === null) return null;
    const candidate = value as Record<string, unknown>;
    const kind = CONSTRAINT_VIOLATION_KINDS.find((k) => k === candidate.Kind);
    if (!kind || typeof candidate.EntityName !== 'string') return null;
    const fieldNames = Array.isArray(candidate.FieldNames) ? candidate.FieldNames.filter((f): f is string => typeof f === 'string') : [];
    const related = typeof candidate.RelatedEntityName === 'string' ? candidate.RelatedEntityName : null;
    return { Kind: kind, EntityName: candidate.EntityName, FieldNames: fieldNames, RelatedEntityName: related };
}

// Framework and policy codes carry stable client semantics. Never forward arbitrary extension values.
const requestFailures = new Map<string, string>([
    ['GRAPHQL_PARSE_FAILED', 'Malformed GraphQL document.'],
    ['GRAPHQL_VALIDATION_FAILED', 'GraphQL validation failed.'],
    ['BAD_USER_INPUT', 'Invalid input.'],
    ['BAD_REQUEST', 'Invalid request.'],
    ['FEATURE_DISABLED', 'This feature is disabled.'],
    ['IMPERSONATION_READ_ONLY', 'This session is read-only.'],
    ['OPERATION_LIMIT_EXCEEDED', 'GraphQL operation limit exceeded.'],
    ['REMOTE_BROWSER_REFUSED', 'Remote browser viewing is not permitted.'],
    ['CREATE_ENTITY_ERROR', 'The record could not be created.'],
    ['SAVE_ENTITY_ERROR', 'The record could not be saved.'],
    ['DELETE_ENTITY_ERROR', 'The record could not be deleted.'],
]);

const writeCodes = new Set(['SAVE_ENTITY_ERROR', 'CREATE_ENTITY_ERROR', 'DELETE_ENTITY_ERROR', 'CONCURRENT_MODIFICATION_CONFLICT']);

function cleanMessage(message: string): string {
    return UnwrapSQLExecutionError(StripExecutedSQL(message));
}

export function SafeValidationErrors(errors: readonly unknown[] | undefined) {
    return SerializeValidationErrors(errors).map(error => ({
        ...error, Message: cleanMessage(error.Message), Value: null,
    }));
}

function writeExtensions(code: string, input: NonNullable<GraphQLFormattedError['extensions']>) {
    const validationErrors = SafeValidationErrors(Array.isArray(input.validationErrors) ? input.validationErrors : undefined);
    const constraintViolation = readConstraintViolation(input.constraintViolation);
    return {
        code,
        ...(typeof input.entityName === 'string' && { entityName: input.entityName }),
        ...(validationErrors.length && { validationErrors }),
        ...(input.messageIncludesValidationErrors === true && { messageIncludesValidationErrors: true }),
        ...(constraintViolation && { constraintViolation }),
        ...(Array.isArray(input.conflictingFields) && { conflictingFields: input.conflictingFields.filter(field => typeof field === 'string') }),
    };
}

/** Apollo supplies the original error separately. Preserve only location data and a public code. */
export function StripSQLFromGraphQLError<T>(formatted: GraphQLFormattedError, original?: T): GraphQLFormattedError {
    const source = original instanceof Error && 'originalError' in original && original.originalError instanceof Error
        ? original.originalError : original;
    // Apollo wraps validation errors and replaces their code.
    const code = source instanceof Error && 'extensions' in source && source.extensions &&
        typeof source.extensions === 'object' && 'code' in source.extensions && source.extensions.code === 'OPERATION_LIMIT_EXCEEDED'
        ? 'OPERATION_LIMIT_EXCEEDED' : formatted.extensions?.code;
    if (source instanceof Error && IsClientSafeRefusal(source) && typeof code === 'string' && writeCodes.has(code)) {
        return {
            message: cleanMessage(source.message), path: formatted.path, locations: formatted.locations,
            extensions: writeExtensions(code, formatted.extensions ?? {}),
        };
    }
    if (source instanceof Error && IsClientSafeRefusal(source) && code === 'REMOTE_BROWSER_REFUSED') {
        return {
            message: cleanMessage(source.message), path: formatted.path, locations: formatted.locations,
            extensions: { code: 'REMOTE_BROWSER_REFUSED' },
        };
    }
    const authCode = code === 'UNAUTHORIZED' ? 'FORBIDDEN' : code;
    const failure = ResolvePublicOperationError({
        Operation: 'Other',
        Error: source instanceof Error ? source : undefined,
        Refusal: authCode === 'UNAUTHENTICATED' || authCode === 'FORBIDDEN'
            ? { Code: authCode, Message: authCode === 'FORBIDDEN' ? 'Access denied.' : 'Authentication required.' }
            : undefined,
    });
    const isSafeGraphQLProtocolMessage =
        (code === 'GRAPHQL_VALIDATION_FAILED' || code === 'BAD_USER_INPUT') &&
        !ContainsExecutedSQL(formatted.message) &&
        /^(?:Cannot query field |Unknown type |Unknown argument |Variable "|Field "|Expected type |Argument |Fragment |Syntax Error:)/.test(formatted.message);
    const requestMessage = failure.Code === 'OPERATION_FAILED' && typeof code === 'string'
        ? (isSafeGraphQLProtocolMessage ? formatted.message : requestFailures.get(code))
        : undefined;
    return {
        message: requestMessage ?? failure.Message,
        path: formatted.path,
        locations: formatted.locations,
        extensions: { code: requestMessage ? code : failure.Code },
    };
}
