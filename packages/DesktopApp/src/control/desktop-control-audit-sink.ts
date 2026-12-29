/**
 * @fileoverview Main-process authenticated MJ Server GraphQL {@link DesktopControlAuditSink}.
 *
 * Persists redacted {@link ControlAuditLogEntry} records to `MJ: Audit Logs` via the
 * authenticated MJAPI `CreateMJAuditLog` GraphQL mutation using the keychain session managed by
 * {@link KeychainAuthAdapter}. Fails gracefully (returning `false`) when signed out or offline
 * so {@link DesktopControlHostManager} buffers entries durably in {@link DesktopStateStore}
 * and flushes them on reconnect.
 */

import type { ControlAuditLogEntry } from '@memberjunction/ai-control-security-core';
import type { JsonObject, JsonValue, RuntimeValue } from '@memberjunction/interactive-component-types';
import type { AuthHttpClient, ShellAuthAdapter } from '../adapters/keychain-auth-adapter.js';
import type { DesktopControlAuditSink } from './desktop-control-contracts.js';

const RESOLVE_AUDIT_CONTEXT_QUERY = `
query DesktopControlResolveAuditContext {
  CurrentUser {
    ID
  }
  RunView(input: { EntityName: "MJ: Audit Log Types", MaxRows: 50 }) {
    Success
    Results {
      Data
    }
  }
}
`.trim();

const CREATE_AUDIT_LOG_MUTATION = `
mutation DesktopControlCreateAuditLog($input: CreateMJAuditLogInput!) {
  CreateMJAuditLog(input: $input) {
    ID
  }
}
`.trim();

const PREFERRED_AUDIT_LOG_TYPE_NAMES: readonly string[] = Object.freeze([
    'desktop control',
    'ai agent execution',
    'record accessed',
]);

/** Time limit of one sink request. Long enough for a slow connection, short because a desktop action waits for its audit entry. */
const AUDIT_REQUEST_TIMEOUT_MS = 10_000;

/** Configuration constructing {@link GraphQLDesktopControlAuditSink}. */
export interface GraphQLDesktopControlAuditSinkOptions {
    readonly AuthAdapter: Pick<ShellAuthAdapter, 'GetSession'>;
    readonly HttpClient?: AuthHttpClient;
    readonly DefaultAuditLogTypeId?: string;
}

interface ResolvedAuditServerContext {
    readonly ServerUrl: string;
    readonly UserId: string;
    readonly AuditLogTypeId: string;
}

/**
 * Authenticated MJAPI GraphQL audit sink writing redacted desktop control events to
 * `MJ: Audit Logs` (`CreateMJAuditLog`).
 */
export class GraphQLDesktopControlAuditSink implements DesktopControlAuditSink {
    private readonly authAdapter: Pick<ShellAuthAdapter, 'GetSession'>;
    private readonly httpClient: AuthHttpClient;
    private readonly defaultAuditLogTypeId?: string;
    private cachedContext: ResolvedAuditServerContext | null = null;

    public constructor(options: GraphQLDesktopControlAuditSinkOptions) {
        this.authAdapter = options.AuthAdapter;
        this.httpClient = options.HttpClient ?? createDefaultFetchHttpClient();
        this.defaultAuditLogTypeId = options.DefaultAuditLogTypeId;
    }

    /** Clears cached user/AuditLogType metadata (e.g., after sign-out or server switch). */
    public ResetCache(): void {
        this.cachedContext = null;
    }

    public async Emit(entry: ControlAuditLogEntry): Promise<boolean> {
        const session = await this.authAdapter.GetSession();
        if (!session || !session.AccessToken || !session.ServerUrl) {
            return false;
        }
        const graphqlUrl = normalizeGraphQLEndpoint(session.ServerUrl);
        if (!graphqlUrl) {
            return false;
        }

        const context = await this.resolveServerContext(graphqlUrl, session.AccessToken, session.UserId);
        if (!context) {
            return false;
        }

        const status =
            entry.Outcome === 'blocked' || entry.Outcome === 'denied' || entry.Outcome === 'error'
                ? 'Failed'
                : 'Success';
        const description = `[DesktopControl] ${entry.ActionVerb}: ${entry.ActionSummary}`;

        try {
            const response = await this.httpClient(graphqlUrl, {
                Method: 'POST',
                Headers: buildAuthHeaders(session.AccessToken),
                Body: JSON.stringify({
                    query: CREATE_AUDIT_LOG_MUTATION,
                    variables: {
                        input: {
                            UserID: context.UserId,
                            AuditLogTypeID: context.AuditLogTypeId,
                            Status: status,
                            Description: description,
                            Details: JSON.stringify(entry),
                        },
                    },
                }),
            });
            if (!response.Ok) {
                return false;
            }
            const body = await response.Json();
            if (hasGraphQLErrors(body)) {
                return false;
            }
            const data = readJsonObject(body, 'data');
            const created = data ? readJsonObject(data, 'CreateMJAuditLog') : null;
            const createdId = created ? Reflect.get(created, 'ID') : null;
            return typeof createdId === 'string' && createdId.length > 0;
        } catch {
            return false;
        }
    }

    private async resolveServerContext(
        graphqlUrl: string,
        accessToken: string,
        sessionUserId?: string
    ): Promise<ResolvedAuditServerContext | null> {
        if (this.cachedContext && this.cachedContext.ServerUrl === graphqlUrl) {
            return this.cachedContext;
        }
        if (sessionUserId && this.defaultAuditLogTypeId) {
            this.cachedContext = {
                ServerUrl: graphqlUrl,
                UserId: sessionUserId,
                AuditLogTypeId: this.defaultAuditLogTypeId,
            };
            return this.cachedContext;
        }

        try {
            const response = await this.httpClient(graphqlUrl, {
                Method: 'POST',
                Headers: buildAuthHeaders(accessToken),
                Body: JSON.stringify({ query: RESOLVE_AUDIT_CONTEXT_QUERY }),
            });
            if (!response.Ok) {
                return null;
            }
            const body = await response.Json();
            if (hasGraphQLErrors(body)) {
                return null;
            }
            const data = readJsonObject(body, 'data');
            if (!data) {
                return null;
            }
            const currentUser = readJsonObject(data, 'CurrentUser');
            const resolvedUserId =
                (currentUser && typeof Reflect.get(currentUser, 'ID') === 'string'
                    ? String(Reflect.get(currentUser, 'ID'))
                    : '') ||
                sessionUserId ||
                '';
            const resolvedTypeId = this.defaultAuditLogTypeId ?? pickAuditLogTypeId(data);
            if (!resolvedUserId || !resolvedTypeId) {
                return null;
            }
            this.cachedContext = {
                ServerUrl: graphqlUrl,
                UserId: resolvedUserId,
                AuditLogTypeId: resolvedTypeId,
            };
            return this.cachedContext;
        } catch {
            return null;
        }
    }
}

function normalizeGraphQLEndpoint(serverUrl: string): string | null {
    const trimmed = serverUrl.trim();
    if (!trimmed) {
        return null;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            return null;
        }
        if (parsed.pathname === '' || parsed.pathname === '/') {
            parsed.pathname = '/graphql';
        }
        return parsed.toString();
    } catch {
        return null;
    }
}

function buildAuthHeaders(accessToken: string): Record<string, string> {
    return {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
    };
}

function hasGraphQLErrors(body: JsonObject): boolean {
    const errors = Reflect.get(body, 'errors');
    return Array.isArray(errors) && errors.length > 0;
}

function readJsonObject(parent: JsonObject, key: string): JsonObject | null {
    const value = Reflect.get(parent, key);
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
        return value as JsonObject;
    }
    return null;
}

function pickAuditLogTypeId(data: JsonObject): string | null {
    const runView = readJsonObject(data, 'RunView');
    const results = runView ? Reflect.get(runView, 'Results') : null;
    if (!Array.isArray(results) || results.length === 0) {
        return null;
    }
    const parsedRows: Array<{ ID: string; Name: string }> = [];
    for (const row of results) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) {
            continue;
        }
        const rawData = Reflect.get(row, 'Data');
        const parsed = parseRowData(rawData);
        if (!parsed) {
            continue;
        }
        const id = Reflect.get(parsed, 'ID');
        const name = Reflect.get(parsed, 'Name');
        if (typeof id === 'string' && id.length > 0) {
            parsedRows.push({ ID: id, Name: typeof name === 'string' ? name.toLowerCase() : '' });
        }
    }
    for (const preferred of PREFERRED_AUDIT_LOG_TYPE_NAMES) {
        const match = parsedRows.find((r) => r.Name === preferred);
        if (match) {
            return match.ID;
        }
    }
    return parsedRows[0]?.ID ?? null;
}

function parseRowData(raw: RuntimeValue): JsonObject | null {
    if (typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw) as JsonValue;
            if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
                return parsed as JsonObject;
            }
        } catch {
            return null;
        }
    }
    if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
        return raw as JsonObject;
    }
    return null;
}

function createDefaultFetchHttpClient(): AuthHttpClient {
    return async (url, init) => {
        const res = await fetch(url, {
            method: init.Method,
            headers: init.Headers,
            body: init.Body,
            signal: AbortSignal.timeout(AUDIT_REQUEST_TIMEOUT_MS),
        });
        return {
            Ok: res.ok,
            Status: res.status,
            Json: async () => (await res.json()) as JsonObject,
        };
    };
}
