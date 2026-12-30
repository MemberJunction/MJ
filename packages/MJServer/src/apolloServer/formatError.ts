import type { GraphQLFormattedError } from 'graphql';
import {
    ContainsExecutedSQL,
    IsClientSafeRefusal,
    ResolvePublicOperationError,
    StripExecutedSQL,
    UnwrapSQLExecutionError,
} from '@memberjunction/core';

interface SerializedValidationError {
    Source: string;
    Message: string;
    Value: null;
    Type: string;
}

// Framework and policy codes carry stable client semantics. Never forward arbitrary extension values.
const requestFailures = new Map<string, string>([
    ['GRAPHQL_PARSE_FAILED', 'Malformed GraphQL document.'],
    ['GRAPHQL_VALIDATION_FAILED', 'GraphQL validation failed.'],
    ['BAD_USER_INPUT', 'Invalid input.'],
    ['BAD_REQUEST', 'Invalid request.'],
    ['FEATURE_DISABLED', 'This feature is disabled.'],
    ['OPERATION_LIMIT_EXCEEDED', 'GraphQL operation limit exceeded.'],
    ['CREATE_ENTITY_ERROR', 'The record could not be created.'],
    ['SAVE_ENTITY_ERROR', 'The record could not be saved.'],
    ['DELETE_ENTITY_ERROR', 'The record could not be deleted.'],
]);

const writeCodes = new Set(['SAVE_ENTITY_ERROR', 'CREATE_ENTITY_ERROR', 'DELETE_ENTITY_ERROR', 'CONCURRENT_MODIFICATION_CONFLICT']);

function cleanMessage(message: string): string {
    return UnwrapSQLExecutionError(StripExecutedSQL(message));
}

export function SafeValidationErrors(errors: readonly unknown[] | undefined): SerializedValidationError[] {
    if (!Array.isArray(errors)) return [];
    const safe: SerializedValidationError[] = [];
    for (const raw of errors) {
        if (!raw || typeof raw !== 'object') continue;
        const entry = raw as Record<string, unknown>;
        const message = typeof entry.Message === 'string' ? entry.Message :
            typeof entry.message === 'string' ? entry.message : '';
        if (!message.trim()) continue;
        safe.push({
            Source: typeof entry.Source === 'string' ? entry.Source : '',
            Message: cleanMessage(message),
            Value: null,
            Type: typeof entry.Type === 'string' ? entry.Type : 'Failure',
        });
    }
    return safe;
}

function writeExtensions(code: string, input: NonNullable<GraphQLFormattedError['extensions']>): Record<string, unknown> {
    const validationErrors = SafeValidationErrors(Array.isArray(input.validationErrors) ? input.validationErrors : undefined);
    return {
        code,
        ...(typeof input.entityName === 'string' && { entityName: input.entityName }),
        ...(validationErrors.length && { validationErrors }),
        ...(input.messageIncludesValidationErrors === true && { messageIncludesValidationErrors: true }),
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
            message: cleanMessage(source.message),
            path: formatted.path,
            locations: formatted.locations,
            extensions: writeExtensions(code, formatted.extensions ?? {}),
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
        /^(?:Cannot query field |Unknown type |Variable "|Field "|Expected type |Argument |Fragment |Syntax Error:)/.test(formatted.message);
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
