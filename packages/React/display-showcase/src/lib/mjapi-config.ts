/**
 * Resolves live MJAPI connection settings from environment variables and URL query parameters.
 * Zero hardcoded mock data or fallback datasets.
 */

export const DEFAULT_MJAPI_BASE_URL = 'http://localhost:4085';

export interface MJAPIConnectionSettings {
  BaseUrl: string;
  GraphQLUrl: string;
  WsUrl: string;
  Token: string;
  UserApiKey: string;
}

export interface MJAPIConnectionInput {
  BaseUrl?: string | null;
  WsUrl?: string | null;
  Token?: string | null;
  UserApiKey?: string | null;
}

export interface NormalizedEndpoints {
  BaseUrl: string;
  GraphQLUrl: string;
  WsUrl: string;
}

/**
 * Normalizes an MJAPI base or GraphQL endpoint URL into canonical HTTP + WS endpoints.
 * Throws a descriptive error when the URL is empty or not an HTTP(S) URL.
 */
export function NormalizeMJAPIEndpoints(rawUrl: string, explicitWsUrl?: string | null): NormalizedEndpoints {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('MJAPI URL is required (for example http://localhost:4085).');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid MJAPI URL "${trimmed}". Expected an http:// or https:// URL.`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported MJAPI protocol "${parsed.protocol}". Use http:// or https://.`);
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  const isGraphQLPath = /\/graphql$/i.test(normalizedPath);
  const graphQLPath = isGraphQLPath ? normalizedPath : `${normalizedPath}/graphql`;
  const basePath = isGraphQLPath ? normalizedPath.replace(/\/graphql$/i, '') : normalizedPath;

  const baseUrl = `${parsed.origin}${basePath}`;
  const graphQLUrl = `${parsed.origin}${graphQLPath}`;

  const wsTrimmed = explicitWsUrl?.trim() ?? '';
  if (wsTrimmed) {
    return { BaseUrl: baseUrl, GraphQLUrl: graphQLUrl, WsUrl: wsTrimmed };
  }

  const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  return {
    BaseUrl: baseUrl,
    GraphQLUrl: graphQLUrl,
    WsUrl: `${wsProtocol}//${parsed.host}${graphQLPath}`,
  };
}

/**
 * Resolves initial connection settings from `VITE_*` environment variables and optional URL query params.
 * Supported query params: `?mjapi=http://localhost:4085`.
 * Tokens and API keys are never read from query params to avoid leaking secrets in URLs/logs.
 */
export function ResolveInitialConnectionSettings(
  env: MJAPIConnectionInput,
  search: string = '',
): MJAPIConnectionSettings {
  const params = new URLSearchParams(search);
  const urlOverride = params.get('mjapi')?.trim();
  const rawBaseUrl = urlOverride || env.BaseUrl?.trim() || DEFAULT_MJAPI_BASE_URL;

  const endpoints = NormalizeMJAPIEndpoints(rawBaseUrl, env.WsUrl);
  return {
    BaseUrl: endpoints.BaseUrl,
    GraphQLUrl: endpoints.GraphQLUrl,
    WsUrl: endpoints.WsUrl,
    Token: env.Token?.trim() ?? '',
    UserApiKey: env.UserApiKey?.trim() ?? '',
  };
}

/** Classifies a connection/request error message into actionable UI state categories. */
export type MJAPIErrorKind = 'auth' | 'network' | 'graphql' | 'unknown';

export function ClassifyMJAPIError(message: string): MJAPIErrorKind {
  const lower = message.toLowerCase();
  if (
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('unauthorized') ||
    lower.includes('unauthenticated') ||
    lower.includes('forbidden') ||
    lower.includes('invalid token') ||
    lower.includes('jwt') ||
    lower.includes('api key') ||
    lower.includes('no roles') ||
    lower.includes('not logged in')
  ) {
    return 'auth';
  }
  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('econnrefused') ||
    lower.includes('err_connection') ||
    lower.includes('load failed') ||
    lower.includes('timeout') ||
    lower.includes('network')
  ) {
    return 'network';
  }
  if (lower.includes('graphql') || lower.includes('syntax error') || lower.includes('validation')) {
    return 'graphql';
  }
  return 'unknown';
}

/** Converts an arbitrary caught value into a readable error message. */
export function FormatErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
