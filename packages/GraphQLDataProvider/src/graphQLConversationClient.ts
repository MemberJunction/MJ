import { gql } from "graphql-request";
import { GraphQLDataProvider } from "./graphQLDataProvider";

/** One persisted step of an agent run, as returned by the durable tail query. */
export interface ConversationRunEvent {
    /** Monotonic position within the run — the cursor value to page from. */
    Seq: number;
    StepType: string;
    StepName: string;
    Status: string;
    Success?: boolean;
    ErrorMessage?: string;
    StartedAt: string;
    CompletedAt?: string;
}

/** Result of one tail call. */
export interface ConversationTailResult {
    Success: boolean;
    Message: string;
    Events: ConversationRunEvent[];
    /** Cursor to pass as `sinceSeq` next time. Never rewinds. */
    LatestSeq: number;
    /** True while the run is still executing. False means terminal — stop tailing. */
    IsInFlight: boolean;
    RunID?: string;
    RunStatus?: string;
    /** The run's persisted result, populated only once the run is terminal. */
    FinalPayload?: string;
    /** `ConversationDetail.Status` — what the chat UI renders from. */
    DetailStatus?: string;
}

const TAIL_QUERY = gql`
    query TailConversationEvents($conversationDetailID: String!, $sinceSeq: Int) {
        TailConversationEvents(conversationDetailID: $conversationDetailID, sinceSeq: $sinceSeq) {
            Success
            Message
            Events {
                Seq
                StepType
                StepName
                Status
                Success
                ErrorMessage
                StartedAt
                CompletedAt
            }
            LatestSeq
            IsInFlight
            RunID
            RunStatus
            FinalPayload
            DetailStatus
        }
    }
`;

/** Result of a Home Conversation GraphQL query or mutation. */
export interface HomeConversationResult {
    Success: boolean;
    Message: string;
    ConversationID?: string | null;
    AgentID: string;
    Created?: boolean;
}

const GET_HOME_CONVERSATION_QUERY = gql`
    query GetHomeConversation($agentID: String!) {
        GetHomeConversation(agentID: $agentID) {
            Success
            Message
            ConversationID
            AgentID
        }
    }
`;

const RESOLVE_OR_CREATE_HOME_CONVERSATION_MUTATION = gql`
    mutation ResolveOrCreateHomeConversation($agentID: String!, $environmentID: String, $conversationName: String) {
        ResolveOrCreateHomeConversation(
            agentID: $agentID
            environmentID: $environmentID
            conversationName: $conversationName
        ) {
            Success
            Message
            ConversationID
            AgentID
            Created
        }
    }
`;

const SET_HOME_CONVERSATION_MUTATION = gql`
    mutation SetHomeConversation($agentID: String!, $conversationID: String) {
        SetHomeConversation(agentID: $agentID, conversationID: $conversationID) {
            Success
            Message
            ConversationID
            AgentID
        }
    }
`;

/**
 * Client for durable conversation server operations:
 * - Resumable agent-run progress tailing (`TailConversationEvents`, MJ #4222)
 * - Per-(user, agent) home conversation resolution and reassignment
 */
export class GraphQLConversationClient {
    private _dataProvider: GraphQLDataProvider;

    constructor(dataProvider: GraphQLDataProvider) {
        this._dataProvider = dataProvider;
    }

    /**
     * Reads the authenticated user's configured home conversation ID for `agentID` without creating one.
     */
    public async GetHomeConversation(agentID: string): Promise<HomeConversationResult> {
        try {
            const result = await this._dataProvider.ExecuteGQL(GET_HOME_CONVERSATION_QUERY, { agentID });
            const response = (result as { GetHomeConversation?: HomeConversationResult })?.GetHomeConversation;
            if (!response) {
                return { Success: false, Message: 'Invalid response from server', ConversationID: null, AgentID: agentID };
            }
            return response;
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            return { Success: false, Message: `GetHomeConversation failed: ${message}`, ConversationID: null, AgentID: agentID };
        }
    }

    /**
     * Resolves (or lazily creates on the server) the authenticated user's durable home conversation
     * for `agentID`. Serialized server-side per `(user, agent)` so concurrent callers never race.
     */
    public async ResolveOrCreateHomeConversation(
        agentID: string,
        environmentID?: string | null,
        conversationName?: string | null
    ): Promise<HomeConversationResult> {
        try {
            const result = await this._dataProvider.ExecuteGQL(RESOLVE_OR_CREATE_HOME_CONVERSATION_MUTATION, {
                agentID,
                environmentID: environmentID ?? null,
                conversationName: conversationName ?? null,
            });
            const response = (
                result as { ResolveOrCreateHomeConversation?: HomeConversationResult }
            )?.ResolveOrCreateHomeConversation;
            if (!response) {
                return { Success: false, Message: 'Invalid response from server', ConversationID: null, AgentID: agentID, Created: false };
            }
            return response;
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            return {
                Success: false,
                Message: `ResolveOrCreateHomeConversation failed: ${message}`,
                ConversationID: null,
                AgentID: agentID,
                Created: false,
            };
        }
    }

    /**
     * Sets (or clears when `conversationID` is null) the authenticated user's home conversation
     * pointer for `agentID`. Redirects future activity only.
     */
    public async SetHomeConversation(
        agentID: string,
        conversationID: string | null
    ): Promise<HomeConversationResult> {
        try {
            const result = await this._dataProvider.ExecuteGQL(SET_HOME_CONVERSATION_MUTATION, {
                agentID,
                conversationID: conversationID ?? null,
            });
            const response = (result as { SetHomeConversation?: HomeConversationResult })?.SetHomeConversation;
            if (!response) {
                return { Success: false, Message: 'Invalid response from server', ConversationID: null, AgentID: agentID };
            }
            return response;
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            return {
                Success: false,
                Message: `SetHomeConversation failed: ${message}`,
                ConversationID: null,
                AgentID: agentID,
            };
        }
    }

    /**
     * Read agent-run events for a conversation detail from a cursor forward.
     *
     * @param conversationDetailID The message to tail.
     * @param sinceSeq Highest `Seq` already seen; 0 or omitted reads from the start.
     * @returns Never throws — a transport failure comes back as `Success: false` with the caller's
     *     cursor preserved, because this IS the recovery path and throwing from it would break the
     *     reconciliation it exists to serve.
     */
    public async TailConversationEvents(conversationDetailID: string, sinceSeq: number = 0): Promise<ConversationTailResult> {
        const from = Math.max(0, Math.floor(sinceSeq));
        try {
            const result = await this._dataProvider.ExecuteGQL(TAIL_QUERY, { conversationDetailID, sinceSeq: from });
            const response = (result as { TailConversationEvents?: ConversationTailResult })?.TailConversationEvents;
            if (!response) {
                return this.failure(from, 'Invalid response from server');
            }
            return {
                ...response,
                Events: response.Events ?? [],
                LatestSeq: typeof response.LatestSeq === 'number' ? response.LatestSeq : from
            };
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            return this.failure(from, `TailConversationEvents failed: ${message}`);
        }
    }

    private failure(sinceSeq: number, message: string): ConversationTailResult {
        return {
            Success: false,
            Message: message,
            Events: [],
            // Hold the caller's cursor. Resetting to 0 on a transient failure would replay the
            // whole run on the next successful call.
            LatestSeq: sinceSeq,
            // Fail safe: an unread run is assumed still running. Reporting terminal from a failed
            // read would let the caller mark a live message complete with no answer on it.
            IsInFlight: true
        };
    }
}
