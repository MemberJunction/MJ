/**
 * Key that marks a refusal whose message is written for the client: a field-security refusal or
 * a read-permission refusal. It marks the thrown error or the failed view result (or cache-check
 * item) that carries it, so a transport that replaces failure messages with a fixed one can let
 * it through. A symbol key is never serialized and cannot be produced by database text; it is
 * enumerable so an object spread keeps it.
 */
export const ClientSafeRefusalKey: unique symbol = Symbol.for('MemberJunction.ClientSafeRefusal');

/** Marks `target` (an error, a failed result or a cache-check item) as a client-safe refusal and returns it. */
export function MarkClientSafeRefusal<T extends object>(target: T): T {
    (target as Record<symbol, unknown>)[ClientSafeRefusalKey] = true;
    return target;
}

/** True when `target` was marked by {@link MarkClientSafeRefusal}. */
export function IsClientSafeRefusal(target: unknown): boolean {
    return typeof target === 'object' && target !== null && (target as Record<symbol, unknown>)[ClientSafeRefusalKey] === true;
}

const messages = {
    UNAUTHENTICATED: 'Authentication required.',
    FORBIDDEN: 'Access denied.',
    ENCRYPTION_KEY_UNAVAILABLE: 'Encryption key unavailable — contact administrator',
    RESOURCE_LIMIT_EXCEEDED: 'Resource limit exceeded.',
    VIEW_EXECUTION_FAILED: 'The view query failed. Details are in the server log.',
    QUERY_EXECUTION_FAILED: 'The query failed. Details are in the server log.',
    OPERATION_FAILED: 'The operation failed.',
};

export type PublicOperationErrorCode = keyof typeof messages;

export interface PublicOperationError {
    readonly Code: PublicOperationErrorCode;
    readonly Message: string;
}

export interface OperationFailureInput {
    readonly Error?: Error;
    /** Only supply a refusal authored for the caller, never a driver response. */
    readonly Refusal?: PublicOperationError;
    readonly Operation: 'View' | 'Query' | 'Other';
}

function failure(code: PublicOperationErrorCode): PublicOperationError {
    return { Code: code, Message: messages[code] };
}

/** Construct a fresh wire value without copying diagnostic properties or inspecting exception text. */
export function ResolvePublicOperationError(input: OperationFailureInput): PublicOperationError {
    const { Error: error, Refusal: refusal } = input;
    const code = error && 'Code' in error ? error.Code : error && 'code' in error ? error.code : undefined;
    if (refusal?.Code === 'UNAUTHENTICATED' || refusal?.Code === 'FORBIDDEN') {
        return { Code: refusal.Code, Message: refusal.Message };
    }
    if (code === 'UNAUTHENTICATED' || error?.name === 'AuthenticationError') return failure('UNAUTHENTICATED');
    if (code === 'FORBIDDEN' || error?.name === 'AuthorizationError') return failure('FORBIDDEN');
    if (error && (error.name === 'FieldSecurityError' || IsClientSafeRefusal(error))) {
        return { Code: 'FORBIDDEN', Message: error.message };
    }
    if (code === 'ENCRYPTION_KEY_UNAVAILABLE' || refusal?.Code === 'ENCRYPTION_KEY_UNAVAILABLE') {
        return failure('ENCRYPTION_KEY_UNAVAILABLE');
    }
    if (code === 'RESOURCE_LIMIT_EXCEEDED' || refusal?.Code === 'RESOURCE_LIMIT_EXCEEDED') {
        return failure('RESOURCE_LIMIT_EXCEEDED');
    }
    if (refusal) return { Code: refusal.Code, Message: refusal.Message };
    if (input.Operation === 'View') return failure('VIEW_EXECUTION_FAILED');
    return failure(input.Operation === 'Query' ? 'QUERY_EXECUTION_FAILED' : 'OPERATION_FAILED');
}
