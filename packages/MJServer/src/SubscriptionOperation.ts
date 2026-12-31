import {
    getOperationAST, GraphQLError, parse, specifiedRules, validate,
    type DocumentNode, type ExecutionArgs, type GraphQLSchema,
} from 'graphql';
import { CreateOperationLimitRules, type OperationLimits } from './apolloServer/OperationLimits.js';
import { ValidateImpersonationWebSocketSubscribe } from './auth/impersonationGuard.js';
import type { UserPayload } from './types.js';

/** A subscribe message paired with its server-side connection identity and schema. */
export interface SubscriptionOperationInput {
    readonly Schema: GraphQLSchema;
    readonly Query: string;
    readonly OperationName?: string | null;
    readonly Variables?: ExecutionArgs['variableValues'];
    readonly UserPayload: UserPayload | undefined;
    readonly Limits?: Partial<OperationLimits>;
}

function refuse(message: string, code: string): readonly GraphQLError[] {
    return [new GraphQLError(message, { extensions: { code } })];
}

/** Defense-in-depth execute stub for graphql-ws: only subscriptions are supported over WebSocket. */
export function RefuseWebSocketExecute(): { errors: readonly GraphQLError[] } {
    return { errors: refuse('Only subscriptions are supported over WebSocket.', 'BAD_USER_INPUT') };
}

/** Returning execution arguments from onSubscribe transfers schema validation to this hook. */
export async function PrepareSubscriptionOperation(
    input: SubscriptionOperationInput
): Promise<ExecutionArgs | readonly GraphQLError[]> {
    const { Schema: schema, Query: query, OperationName: operationName, UserPayload: userPayload } = input;
    const userID: string | undefined = userPayload?.userRecord?.ID;
    if (typeof userID !== 'string' || !userID.trim() || userPayload?.isAnonymousGuestMeeting) {
        return refuse('Authentication required for subscriptions.', 'UNAUTHENTICATED');
    }

    const refusal = await ValidateImpersonationWebSocketSubscribe(userPayload, query, operationName);
    if (refusal?.length) {
        return refusal;
    }

    let document: DocumentNode;
    try {
        document = parse(query);
    } catch {
        return refuse('Malformed GraphQL document.', 'GRAPHQL_PARSE_FAILED');
    }

    const operation = getOperationAST(document, operationName);
    if (!operation) {
        return refuse('Unable to resolve GraphQL operation.', 'BAD_USER_INPUT');
    }
    if (operation.operation !== 'subscription') {
        return refuse('Only subscriptions are supported over WebSocket.', 'BAD_USER_INPUT');
    }

    const errors = validate(schema, document, [...specifiedRules, ...CreateOperationLimitRules(input.Limits)]);
    if (errors.length) {
        return errors;
    }

    return { schema, document, operationName, variableValues: input.Variables };
}
