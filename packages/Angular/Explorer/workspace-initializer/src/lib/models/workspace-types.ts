/**
 * Workspace Initializer - Type Definitions
 *
 * Extracted from MJExplorer AppComponent to make workspace initialization reusable
 */

export interface WorkspaceEnvironment {
  GRAPHQL_URI: string;
  GRAPHQL_WS_URI: string;
  /** URL of the MJAPI server for non-GraphQL routes; optional (see `ResolveMJAPIURL` in `@memberjunction/core`). */
  MJAPI_URI?: string;
  MJ_CORE_SCHEMA_NAME: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface WorkspaceInitResult {
  success: boolean;
  error?: WorkspaceInitError;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface WorkspaceInitError {
  type: 'no_roles' | 'no_access' | 'token_expired' | 'network' | 'unknown';
  message: string;
  userMessage: string;
  shouldRetry: boolean;
}
