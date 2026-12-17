import type { Request } from 'express';
import {
  Kind,
  parse,
  visit,
  type DefinitionNode,
  type DocumentNode,
  type FieldNode,
  type OperationDefinitionNode,
} from 'graphql';

/**
 * Exact GraphQL root field names that an unauthenticated guest meeting visitor may execute
 * without a bearer token or API key. Every other query, mutation, subscription, and schema
 * introspection field remains strictly gated behind `CreateUnifiedAuthMiddleware`.
 */
export const PUBLIC_GUEST_MEETING_GRAPHQL_OPERATIONS: ReadonlySet<string> = new Set([
  'ResolveGuestMeetingPreview',
  'StartGuestMeetingSession',
  'RequestWaitingRoomAdmission',
  'PollGuestAdmissionStatus',
  'PostWaitingRoomLobbyMessage',
]);

/** Maximum query string length inspected for anonymous guest meeting GraphQL requests. */
const MAX_PUBLIC_GUEST_QUERY_LENGTH = 16_384;

/** Maximum GraphQL lexer tokens permitted on anonymous guest meeting requests. */
const MAX_PUBLIC_GUEST_QUERY_TOKENS = 1024;

/** Private non-forgeable request symbol stamping verified anonymous guest meeting requests. */
export const PUBLIC_GUEST_MEETING_REQUEST_SYMBOL = Symbol.for('@memberjunction/mjserver/public-guest-meeting-request');

/** Express request augmented with the non-forgeable anonymous guest meeting request marker. */
export interface PublicGuestMeetingExpressRequest extends Request {
  [PUBLIC_GUEST_MEETING_REQUEST_SYMBOL]?: boolean;
}

/** Normalizes a URL path (ignoring query strings and trailing slashes) for exact GraphQL route matching. */
export function NormalizeGraphQLRoutePath(rawPath: string | undefined): string {
  const value = (rawPath ?? '/').trim() || '/';
  const qIdx = value.indexOf('?');
  const withoutQuery = (qIdx === -1 ? value : value.slice(0, qIdx)).trim() || '/';
  const withLeadingSlash = withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`;
  let end = withLeadingSlash.length;
  while (end > 1 && withLeadingSlash.charCodeAt(end - 1) === 47 /* '/' */) {
    end--;
  }
  return (end === withLeadingSlash.length ? withLeadingSlash : withLeadingSlash.slice(0, end)).toLowerCase();
}

function resolveTargetOperation(ast: DocumentNode, operationName: unknown): OperationDefinitionNode | null {
  const operations: OperationDefinitionNode[] = [];
  for (const def of ast.definitions as readonly DefinitionNode[]) {
    if (def.kind === Kind.OPERATION_DEFINITION) {
      operations.push(def);
    } else if (def.kind !== Kind.FRAGMENT_DEFINITION) {
      // Refuse non-executable SDL definitions/extensions on public HTTP boundary
      return null;
    }
  }
  if (operations.length === 0) {
    return null;
  }
  if (typeof operationName === 'string' && operationName.trim().length > 0) {
    const trimmed = operationName.trim();
    const matches = operations.filter((op) => op.name?.value === trimmed);
    return matches.length === 1 ? matches[0] : null;
  }
  return operations.length === 1 ? operations[0] : null;
}

/**
 * Inspects a parsed GraphQL HTTP JSON body using the official `graphql` AST parser and returns
 * `true` ONLY when `enabled` is true, the body is a single non-batched query/mutation whose every
 * root selection is a concrete `Field` in {@link PUBLIC_GUEST_MEETING_GRAPHQL_OPERATIONS}, and no
 * schema introspection fields (`__schema` / `__type`) appear anywhere in the document.
 */
export function InspectPublicGuestMeetingGraphQLBody(body: unknown, enabled: boolean): boolean {
  if (!enabled || !body || typeof body !== 'object' || Array.isArray(body)) {
    return false;
  }

  const candidate = body as { query?: unknown; operationName?: unknown };
  if (typeof candidate.query !== 'string') {
    return false;
  }
  const queryText = candidate.query;
  if (!queryText.trim() || queryText.length > MAX_PUBLIC_GUEST_QUERY_LENGTH) {
    return false;
  }
  if (
    candidate.operationName !== undefined &&
    candidate.operationName !== null &&
    typeof candidate.operationName !== 'string'
  ) {
    return false;
  }

  let ast: DocumentNode;
  try {
    ast = parse(queryText, { maxTokens: MAX_PUBLIC_GUEST_QUERY_TOKENS });
  } catch {
    return false;
  }

  const targetOp = resolveTargetOperation(ast, candidate.operationName);
  if (!targetOp) {
    return false;
  }
  if (targetOp.operation !== 'query' && targetOp.operation !== 'mutation') {
    return false;
  }
  if (!targetOp.selectionSet || targetOp.selectionSet.selections.length === 0) {
    return false;
  }

  // Every root selection must be an explicit allowlisted Field (no fragment spreads on Query/Mutation root, no aliases bypassing Field.name)
  for (const selection of targetOp.selectionSet.selections) {
    if (selection.kind !== Kind.FIELD) {
      return false;
    }
    if (!PUBLIC_GUEST_MEETING_GRAPHQL_OPERATIONS.has(selection.name.value)) {
      return false;
    }
  }

  let hasIntrospection = false;
  visit(ast, {
    Field(node: FieldNode) {
      if (node.name.value === '__schema' || node.name.value === '__type') {
        hasIntrospection = true;
      }
    },
  });
  return !hasIntrospection;
}

/** Stamps an Express request with {@link PUBLIC_GUEST_MEETING_REQUEST_SYMBOL}. */
export function MarkPublicGuestMeetingRequest(req: Request): void {
  (req as PublicGuestMeetingExpressRequest)[PUBLIC_GUEST_MEETING_REQUEST_SYMBOL] = true;
}

/** Returns true if an Express request was explicitly stamped by {@link MarkPublicGuestMeetingRequest}. */
export function IsMarkedPublicGuestMeetingRequest(req: Request): boolean {
  return Boolean((req as PublicGuestMeetingExpressRequest)[PUBLIC_GUEST_MEETING_REQUEST_SYMBOL]);
}
