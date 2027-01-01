import { FieldSecurityError, IsClientSafeRefusal } from './entityInfo';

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
    if (code === 'ENCRYPTION_KEY_UNAVAILABLE') return failure('ENCRYPTION_KEY_UNAVAILABLE');
    if (code === 'RESOURCE_LIMIT_EXCEEDED' || refusal?.Code === 'RESOURCE_LIMIT_EXCEEDED') {
        if (error && IsClientSafeRefusal(error) && error.message) {
            return { Code: 'RESOURCE_LIMIT_EXCEEDED', Message: error.message };
        }
        return failure('RESOURCE_LIMIT_EXCEEDED');
    }
    if (error && (error.name === FieldSecurityError.ErrorName || IsClientSafeRefusal(error))) {
        return { Code: 'FORBIDDEN', Message: error.message };
    }
    if (refusal) return { Code: refusal.Code, Message: refusal.Message };
    if (input.Operation === 'View') return failure('VIEW_EXECUTION_FAILED');
    return failure(input.Operation === 'Query' ? 'QUERY_EXECUTION_FAILED' : 'OPERATION_FAILED');
}
