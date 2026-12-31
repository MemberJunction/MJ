import { RegisterClass } from '@memberjunction/global';
import { BaseSocialMediaAction, SocialPost, SocialAnalytics, MediaFile } from '../../base/base-social.action';
import { LogStatus, RunView } from '@memberjunction/core';
import { HttpPost, IsHttpError } from '@memberjunction/network-utils';
import { BaseAction } from '@memberjunction/actions';
import { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { CredentialEngine } from '@memberjunction/credentials';

// ---------------------------------------------------------------------------
// Buffer API string unions
// ---------------------------------------------------------------------------

export type BufferPostStatus = 'draft' | 'buffer' | 'sent' | 'failed' | 'canceled' | 'approved' | 'rejected';
export type BufferShareMode = 'addToQueue' | 'shareNext' | 'shareNow' | 'customScheduled';
export type BufferSchedulingType = 'automatic' | 'notification';

const MAX_SEARCH_PAGES = 50;
const MAX_RATE_LIMIT_RETRIES = 3;

// ---------------------------------------------------------------------------
// GraphQL response types
// ---------------------------------------------------------------------------

interface GraphQLErrorEntry {
  message: string;
  locations?: Array<{ line: number; column: number }>;
  path?: string[];
  extensions?: Record<string, unknown>;
}

interface GraphQLResponse<T> {
  data?: T;
  errors?: GraphQLErrorEntry[];
}

// ---------------------------------------------------------------------------
// Buffer domain types (GraphQL schema)
// ---------------------------------------------------------------------------

export interface BufferChannel {
  id: string;
  name: string;
  service: string;
  displayName: string;
  avatar: string;
  isDisconnected: boolean;
  type: string;
  timezone: string;
  organizationId: string;
  createdAt: string;
  updatedAt: string;
  isQueuePaused: boolean;
  serviceId: string;
}

/**
 * The assets shape Buffer **returns** on a post: one object with a list per kind.
 */
export interface BufferAssets {
  images?: Array<{ url: string; thumbnailUrl?: string }>;
  videos?: Array<{ url: string; thumbnailUrl?: string }>;
  documents?: Array<{ url: string; title?: string }>;
  link?: { url: string; title?: string; description?: string; thumbnailUrl?: string };
}

/**
 * The assets shape Buffer **accepts** on createPost: `[AssetInput!]`, one entry per
 * attachment, each naming its kind.
 *
 * This is deliberately not `BufferAssets`. Buffer switched createPost's input to the
 * array form on 2026-05-25 and rejects the old `{ images: [...] }` object, but keeps
 * returning the object form on reads — so input and output genuinely differ and
 * sharing one type here would break one direction or the other.
 */
export interface BufferAssetInput {
  image?: { url: string; thumbnailUrl?: string };
  video?: { url: string; thumbnailUrl?: string };
  document?: { url: string; title?: string };
  link?: { url: string; title?: string; description?: string; thumbnailUrl?: string };
}

export interface BufferPost {
  id: string;
  text: string;
  status: BufferPostStatus;
  dueAt: string | null;
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
  channelId: string;
  channelService: string;
  schedulingType: string;
  via: string;
  assets: BufferAssets | null;
  tags: Array<{ id: string; name: string }>;
}

interface BufferPageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}

interface BufferPostsConnection {
  edges: Array<{ node: BufferPost }>;
  pageInfo: BufferPageInfo;
  totalCount: number;
}

interface BufferOrganization {
  id: string;
  name: string;
}

interface BufferAccount {
  id: string;
  name: string;
  organizations: BufferOrganization[];
}

// ---------------------------------------------------------------------------
// Query/mutation data shapes
// ---------------------------------------------------------------------------

interface AccountQueryData {
  account: BufferAccount;
}

interface ChannelsQueryData {
  channels: BufferChannel[];
}

interface PostsQueryData {
  posts: BufferPostsConnection;
}

interface PostMutationResult {
  post?: BufferPost;
  message?: string;
}

interface CreatePostMutationData {
  createPost: PostMutationResult;
}

interface DeletePostMutationData {
  deletePost: PostMutationResult;
}

// ---------------------------------------------------------------------------
// Custom error
// ---------------------------------------------------------------------------

export class BufferGraphQLError extends Error {
  public readonly Extensions?: Record<string, unknown>;

  constructor(message: string, extensions?: Record<string, unknown>) {
    super(message);
    this.name = 'BufferGraphQLError';
    this.Extensions = extensions;
  }
}

// ---------------------------------------------------------------------------
// GraphQL documents
// ---------------------------------------------------------------------------

const ACCOUNT_QUERY = `
  query GetAccount {
    account {
      id
      name
      organizations { id name }
    }
  }
`;

const CHANNELS_QUERY = `
  query GetChannels($input: ChannelsInput!) {
    channels(input: $input) {
      id name service displayName avatar
      isDisconnected type timezone organizationId
      createdAt updatedAt isQueuePaused serviceId
    }
  }
`;

const POSTS_QUERY = `
  query GetPosts($input: PostsInput!, $first: Int, $after: String) {
    posts(input: $input, first: $first, after: $after) {
      edges {
        node {
          id text status dueAt sentAt createdAt updatedAt
          channelId channelService schedulingType via
          assets {
            images { url thumbnailUrl }
            videos { url thumbnailUrl }
            documents { url title }
            link { url title description thumbnailUrl }
          }
          tags { id name }
        }
      }
      pageInfo { hasNextPage endCursor }
      totalCount
    }
  }
`;

const CREATE_POST_MUTATION = `
  mutation CreatePost($input: CreatePostInput!) {
    createPost(input: $input) {
      ... on PostActionSuccess {
        post {
          id text status dueAt sentAt createdAt
          channelId channelService
        }
      }
      ... on MutationError { message }
    }
  }
`;

const DELETE_POST_MUTATION = `
  mutation DeletePost($input: DeletePostInput!) {
    deletePost(input: $input) {
      ... on PostActionSuccess { post { id } }
      ... on MutationError { message }
    }
  }
`;

// ---------------------------------------------------------------------------
// Base action
// ---------------------------------------------------------------------------

/**
 * Base class for all Buffer social media actions.
 * Uses Buffer's GraphQL API at https://api.buffer.com.
 *
 * Migration note: replaces the deprecated v1 REST API at api.bufferapp.com/1.
 * Key concept renames: profiles → channels, updates → posts.
 */
@RegisterClass(BaseAction, 'BufferBaseAction')
export abstract class BufferBaseAction extends BaseSocialMediaAction {
  protected get platformName(): string {
    return 'Buffer';
  }

  protected get apiBaseUrl(): string {
    return 'https://api.buffer.com';
  }

  /** Common params shared by all Buffer GraphQL actions (uses oauthParams directly — Buffer v2 uses ChannelID/ChannelIDs, not v1 ProfileID). */
  protected get bufferCommonParams(): ActionParam[] {
    return [
      ...this.oauthParams,
      { Name: 'OrganizationID', Type: 'Input', Value: null },
      { Name: 'CredentialID', Type: 'Input', Value: null },
    ];
  }

  /**
   * A token resolved from the `CredentialID` param, standing in for the
   * CompanyIntegration's own token for the rest of this action run.
   */
  private _credentialAccessToken: string | null = null;
  /** Optional cancellation/timeout signal passed by ActionEngine via `RunActionParams.AbortSignal`. */
  private _abortSignal: AbortSignal | undefined = undefined;

  // -----------------------------------------------------------------------
  // Action helpers — reduce boilerplate in subclasses
  // -----------------------------------------------------------------------

  /**
   * Validate CompanyIntegrationID and initialize OAuth.
   *
   * Pass the full `RunActionParams` so the per-request provider on `params.Provider` is
   * threaded into `initializeOAuth` (multi-tenant correctness — every entity load/save
   * inside the OAuth flow binds to the request's connection, not the global default).
   *
   * `CompanyIntegrationID` stays required even when `CredentialID` is given: it is what
   * identifies *which* Buffer integration this is, and the org/channel context still
   * comes from it. `CredentialID` only changes whose token the calls are made with.
   *
   * Returns null on success, or an error result.
   */
  protected async ensureAuthenticated(params: RunActionParams): Promise<ActionResultSimple | null> {
    this._abortSignal = params.AbortSignal;
    const companyIntegrationId = this.getParamValue(params.Params, 'CompanyIntegrationID');
    if (!companyIntegrationId) {
      return { Success: false, ResultCode: 'MISSING_PARAM', Message: 'CompanyIntegrationID is required', Params: params.Params };
    }
    if (!(await this.initializeOAuth(companyIntegrationId, params))) {
      return { Success: false, ResultCode: 'INVALID_TOKEN', Message: 'Failed to initialize Buffer connection', Params: params.Params };
    }

    const credentialId = this.getParamValue(params.Params, 'CredentialID');
    if (credentialId) {
      const resolved = await this.resolveCredentialAccessToken(String(credentialId), params);
      if (typeof resolved !== 'string') return resolved;
      this._credentialAccessToken = resolved;
    }
    return null;
  }

  /**
   * Load an access token out of an `MJ: Credentials` row.
   *
   * This is the seam for acting as an identity other than the tenant's own Buffer
   * connection — publishing to an employee's personal channel, reading the queue of
   * the person who owns it. The token stays in the credential store; only its ID
   * travels through action params.
   *
   * A `CredentialID` that was supplied but cannot be read is **fatal**, never a
   * silent fallback to the CompanyIntegration token: falling back would publish
   * under the wrong identity, and the caller would have no way to notice.
   *
   * Returns the token, or an error result to hand straight back to the caller.
   */
  protected async resolveCredentialAccessToken(
    credentialId: string,
    params: RunActionParams,
  ): Promise<string | ActionResultSimple> {
    const notUsable = (detail: string): ActionResultSimple => ({
      Success: false,
      ResultCode: 'INVALID_CREDENTIAL',
      Message: `CredentialID ${credentialId} cannot be used for Buffer: ${detail}`,
      Params: params.Params,
    });

    // Resolved through CredentialEngine rather than a direct RunView, which buys three things a
    // raw read cannot: an ACCESS AUDIT TRAIL (`logAccess` writes an `MJ: Audit Logs` row carrying
    // the credential's EntityID/RecordID, and stamps LastUsedAt), JSON-schema validation of Values
    // against the credential type, and the engine's cache instead of a query per invocation.
    //
    // The audit row is the part that matters most here: this seam exists to publish under ANOTHER
    // IDENTITY, and "who posted as whom, when" should not be unrecorded.
    await CredentialEngine.Instance.Config(false, params.ContextUser);

    // IsActive is still checked HERE. CredentialEngine's by-name path filters on it, but the
    // by-ID path (`resolveCredential` -> `getCredentialById`) does not — so dropping this check
    // while switching would have quietly widened what this accepts.
    const credential = CredentialEngine.Instance.Credentials.find(
      (c) => c.ID.toLowerCase() === credentialId.toLowerCase(),
    );
    if (!credential) {
      return notUsable('not found');
    }
    if (!credential.IsActive) {
      return notUsable('not active');
    }

    let resolved: { values?: Record<string, string> };
    try {
      resolved = await CredentialEngine.Instance.getCredential<Record<string, string>>(credential.Name, {
        credentialId,
        contextUser: params.ContextUser,
        subsystem: 'Buffer',
      });
    } catch (err) {
      return notUsable(`it could not be resolved (${err instanceof Error ? err.message : String(err)})`);
    }

    const token = resolved.values?.accessToken;
    if (typeof token !== 'string' || token.length === 0) {
      return notUsable('its Values carry no accessToken');
    }
    return token;
  }

  /**
   * The token every Buffer call is made with: the `CredentialID` token when one was
   * supplied, otherwise the CompanyIntegration's own.
   */
  protected override getAccessToken(): string | null {
    return this._credentialAccessToken ?? super.getAccessToken();
  }

  /**
   * Set an output parameter value by name, pushing a new `Type: 'Output'` entry when the caller
   * (such as an AI agent) supplied only input parameters. Mirrors `connected-account-health-workflow.actions.ts`.
   */
  protected setOutputParam(params: ActionParam[], name: string, value: unknown): void {
    const param = params.find((p) => p.Name === name);
    if (param) {
      param.Value = value;
      if (param.Type === 'Input') {
        param.Type = 'Both';
      }
    } else {
      params.push({ Name: name, Value: value, Type: 'Output' });
    }
  }

  /** Standard result codes reachable by every active Buffer GraphQL action. */
  public static readonly COMMON_GQL_RESULT_CODES = [
    'SUCCESS',
    'MISSING_PARAM',
    'INVALID_TOKEN',
    'INVALID_CREDENTIAL',
    'INSUFFICIENT_PERMISSIONS',
    'POST_NOT_FOUND',
    'RATE_LIMIT',
    'TIMEOUT',
    'PLATFORM_ERROR',
  ] as const;

  /**
   * Read a boolean input parameter, accepting native booleans, `0`/`1`, and `'true'`/`'false'`/`'yes'`/`'no'`/`'1'`/`'0'`.
   * Throws on invalid non-empty values instead of silently coercing to `false`
   * (precedent: `connected-account-health-workflow.actions.ts:195-205`, `base-governed-artifact.action.ts:73-89`).
   */
  protected getBoolParam(params: ActionParam[], name: string): boolean {
    const raw = this.getParamValue(params, name);
    if (raw === undefined || raw === null) return false;
    if (typeof raw === 'boolean') return raw;
    if (typeof raw === 'number') {
      if (raw === 1) return true;
      if (raw === 0) return false;
      throw new Error(`Parameter '${name}' must be a boolean ('true' or 'false')`);
    }
    if (typeof raw === 'string') {
      const lower = raw.trim().toLowerCase();
      if (lower.length === 0) return false;
      if (lower === 'true' || lower === '1' || lower === 'yes') return true;
      if (lower === 'false' || lower === '0' || lower === 'no') return false;
    }
    throw new Error(`Parameter '${name}' must be a boolean ('true' or 'false')`);
  }

  /**
   * Read an integer input parameter, parsing numeric strings (e.g. `"10"`) from direct/model callers
   * and throwing on invalid non-integer or out-of-range values.
   */
  protected getIntParam(params: ActionParam[], name: string, defaultValue: number, min = 0): number {
    const raw = this.getParamValue(params, name);
    if (raw === undefined || raw === null || raw === '') return defaultValue;
    const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' && /^-?\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN;
    if (!Number.isInteger(parsed) || parsed < min) {
      throw new Error(`Parameter '${name}' must be an integer >= ${min}`);
    }
    return parsed;
  }

  /**
   * Formats a caught error into a human-readable message, preserving HTTP error body
   * details from `HttpError.Data` (truncated to 500 chars, never serializing headers or tokens).
   */
  protected formatBufferError(error: unknown): string {
    if (IsHttpError(error)) {
      const detail = this.extractHttpErrorDetail(error.Data);
      if (detail) {
        return `HTTP ${error.Status}: ${detail}`;
      }
      return error.message || `HTTP ${error.Status}`;
    }
    return error instanceof Error ? error.message : String(error ?? 'Unknown error occurred');
  }

  private extractHttpErrorDetail(data: unknown): string | null {
    if (data == null) return null;
    let detail: string | null = null;
    if (typeof data === 'string') {
      detail = data.trim();
    } else if (typeof data === 'object' && !Array.isArray(data)) {
      const obj = data as Record<string, unknown>;
      if (Array.isArray(obj['errors']) && obj['errors'].length > 0) {
        const first = obj['errors'][0];
        if (first && typeof first === 'object' && typeof (first as Record<string, unknown>)['message'] === 'string') {
          detail = String((first as Record<string, unknown>)['message']).trim();
        }
      }
      if (!detail && typeof obj['message'] === 'string') {
        detail = obj['message'].trim();
      }
      if (!detail && typeof obj['error'] === 'string') {
        detail = obj['error'].trim();
      }
    }
    if (!detail) return null;
    const MAX_ERROR_DETAIL_CHARS = 500;
    return detail.length > MAX_ERROR_DETAIL_CHARS ? `${detail.slice(0, MAX_ERROR_DETAIL_CHARS)}...` : detail;
  }

  /** Build a standardized error result from a caught exception. */
  protected buildErrorResult(error: unknown, verb: string, params: ActionParam[]): ActionResultSimple {
    const message = this.formatBufferError(error);
    const resultCode = this.mapBufferError(error);
    return { Success: false, ResultCode: resultCode, Message: `Failed to ${verb}: ${message}`, Params: params };
  }

  /** Group posts by day using a date accessor. */
  protected groupPostsByDay(posts: SocialPost[], dateField: 'publishedAt' | 'scheduledFor'): Record<string, number> {
    return posts.reduce(
      (acc, post) => {
        const date = dateField === 'scheduledFor' ? post.scheduledFor : post.publishedAt;
        if (date) {
          const day = date.toISOString().split('T')[0];
          acc[day] = (acc[day] || 0) + 1;
        }
        return acc;
      },
      {} as Record<string, number>,
    );
  }

  // -----------------------------------------------------------------------
  // GraphQL execution
  // -----------------------------------------------------------------------

  /** Execute a GraphQL query or mutation against the Buffer API with bounded, abortable HTTP 429 retries. */
  protected async executeGraphQL<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
    const token = this.getAccessToken();
    if (!token) {
      throw new Error('No access token available for Buffer API');
    }

    for (let attempt = 0; attempt <= MAX_RATE_LIMIT_RETRIES; attempt++) {
      if (this._abortSignal?.aborted) {
        throw new BufferGraphQLError('Buffer API request aborted before dispatch', { code: 'TIMEOUT' });
      }
      try {
        const response = await HttpPost<GraphQLResponse<T>>(
          this.apiBaseUrl,
          { query, variables },
          {
            Headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            Timeout: 30000,
            ...(this._abortSignal ? { Signal: this._abortSignal } : {}),
          },
        );

        this.throwOnGraphQLErrors(response.Data);

        if (!response.Data.data) {
          throw new Error('No data in Buffer GraphQL response');
        }

        return response.Data.data;
      } catch (error) {
        if (error instanceof BufferGraphQLError) throw error;

        if (IsHttpError(error) && error.Status === 429) {
          if (attempt >= MAX_RATE_LIMIT_RETRIES) {
            throw new BufferGraphQLError(`Buffer API rate limit exceeded after ${MAX_RATE_LIMIT_RETRIES} retries`, {
              code: 'RATE_LIMIT',
            });
          }
          const retryAfter = error.Headers['retry-after'];
          const seconds = retryAfter ? parseInt(String(retryAfter)) || 60 : 60;
          await this.waitForRateLimitOrAbort(seconds);
          continue;
        }

        throw error;
      }
    }

    throw new BufferGraphQLError(`Buffer API rate limit exceeded after ${MAX_RATE_LIMIT_RETRIES} retries`, {
      code: 'RATE_LIMIT',
    });
  }

  /**
   * Waits for a 429 retry window while honoring `RunActionParams.AbortSignal` so timed-out or
   * cancelled actions stop waiting and return `TIMEOUT` immediately, clearing the timer on abort
   * (and removing the abort listener when the timer fires) so a long `Retry-After` cannot hold the
   * process open. Note: if a mutation is aborted while already in flight, its server-side outcome
   * on Buffer is ambiguous.
   */
  protected async waitForRateLimitOrAbort(seconds: number): Promise<void> {
    const signal = this._abortSignal;
    if (signal?.aborted) {
      throw new BufferGraphQLError('Buffer API retry aborted', { code: 'TIMEOUT' });
    }
    LogStatus(`Buffer API rate limit hit. Waiting ${seconds} second(s) before retry...`);
    const ms = Math.max(0, seconds) * 1000;
    await new Promise<void>((resolve, reject) => {
      let onAbort: (() => void) | undefined;
      const timer = setTimeout(() => {
        if (onAbort && signal) {
          signal.removeEventListener('abort', onAbort);
        }
        resolve();
      }, ms);

      if (signal) {
        onAbort = () => {
          clearTimeout(timer);
          reject(new BufferGraphQLError('Buffer API retry aborted', { code: 'TIMEOUT' }));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  private throwOnGraphQLErrors<T>(body: GraphQLResponse<T>): void {
    if (body.errors?.length) {
      const first = body.errors[0];
      throw new BufferGraphQLError(first.message, first.extensions);
    }
  }

  // -----------------------------------------------------------------------
  // Organization ID resolution
  // -----------------------------------------------------------------------

  /** Resolve org ID from params or by fetching the account's first org. */
  protected async resolveOrganizationId(params: ActionParam[]): Promise<string> {
    const explicit = this.getParamValue(params, 'OrganizationID') as string | null;
    if (explicit) return explicit;

    const data = await this.executeGraphQL<AccountQueryData>(ACCOUNT_QUERY);
    const orgs = data.account.organizations;
    if (orgs.length === 0) {
      throw new Error('No organizations found for this Buffer account');
    }
    return orgs[0].id;
  }

  // -----------------------------------------------------------------------
  // Channel operations
  // -----------------------------------------------------------------------

  /** Fetch all channels for an organization. */
  protected async fetchChannels(organizationId: string): Promise<BufferChannel[]> {
    const data = await this.executeGraphQL<ChannelsQueryData>(CHANNELS_QUERY, {
      input: { organizationId },
    });
    return data.channels;
  }

  // -----------------------------------------------------------------------
  // Post operations
  // -----------------------------------------------------------------------

  /** Fetch posts with optional filters and cursor-based pagination. */
  protected async fetchPosts(
    organizationId: string,
    filters?: {
      channelIds?: string[];
      status?: BufferPostStatus;
      startDate?: string;
      endDate?: string;
      tags?: string[];
    },
    first?: number,
    after?: string,
  ): Promise<BufferPostsConnection> {
    const input = this.buildPostsInput(organizationId, filters);
    const variables: Record<string, unknown> = { input };
    if (first != null) variables.first = first;
    if (after) variables.after = after;

    const data = await this.executeGraphQL<PostsQueryData>(POSTS_QUERY, variables);
    return data.posts;
  }

  private buildPostsInput(
    organizationId: string,
    filters?: {
      channelIds?: string[];
      status?: BufferPostStatus;
      startDate?: string;
      endDate?: string;
      tags?: string[];
    },
  ): Record<string, unknown> {
    const input: Record<string, unknown> = { organizationId };
    if (!filters) return input;

    const filter: Record<string, unknown> = {};
    if (filters.channelIds?.length) filter.channelIds = filters.channelIds;
    if (filters.status) filter.status = filters.status;
    if (filters.startDate) filter.startDate = filters.startDate;
    if (filters.endDate) filter.endDate = filters.endDate;
    if (filters.tags?.length) filter.tags = filters.tags;

    if (Object.keys(filter).length > 0) input.filter = filter;
    return input;
  }

  /**
   * Create a post via the createPost mutation.
   *
   * `metadata` is Buffer's per-service extras channel, keyed by service name — e.g.
   * `{ linkedin: { annotations: [...] } }` for @mention annotations. It is passed
   * through untouched rather than modelled, because its shape belongs to whichever
   * network the channel points at and Buffer adds to it independently of this package.
   */
  protected async createBufferPost(input: {
    channelId: string;
    text: string;
    mode?: BufferShareMode;
    dueAt?: string;
    schedulingType?: BufferSchedulingType;
    assets?: BufferAssetInput[];
    tagIds?: string[];
    metadata?: Record<string, unknown>;
  }): Promise<BufferPost> {
    const normalizedInput = {
      ...input,
      schedulingType: input.schedulingType ?? ('automatic' as BufferSchedulingType),
    };
    const data = await this.executeGraphQL<CreatePostMutationData>(CREATE_POST_MUTATION, { input: normalizedInput });

    if (data.createPost.message) {
      throw new BufferGraphQLError(data.createPost.message);
    }
    if (!data.createPost.post) {
      throw new Error('createPost returned no post data');
    }

    return data.createPost.post;
  }

  /** Delete a post via the deletePost mutation. */
  protected async deleteBufferPost(postId: string): Promise<boolean> {
    const data = await this.executeGraphQL<DeletePostMutationData>(DELETE_POST_MUTATION, { input: { postId } });

    if (data.deletePost.message) {
      throw new BufferGraphQLError(data.deletePost.message);
    }

    return !!data.deletePost.post;
  }

  // -----------------------------------------------------------------------
  // Token refresh (API keys don't expire)
  // -----------------------------------------------------------------------

  protected async refreshAccessToken(): Promise<void> {
    LogStatus('Buffer API uses API keys which do not require refresh');
  }

  // -----------------------------------------------------------------------
  // Media upload — not supported as a standalone operation in the GraphQL API
  // -----------------------------------------------------------------------

  protected async uploadSingleMedia(_file: MediaFile): Promise<string> {
    throw new Error(
      'Buffer GraphQL API does not support standalone media upload. ' + 'Pass pre-hosted media URLs via the assets parameter on createPost instead.',
    );
  }

  // -----------------------------------------------------------------------
  // Post search (implements abstract from BaseSocialMediaAction)
  // -----------------------------------------------------------------------

  protected async searchPosts(params: {
    query?: string;
    hashtags?: string[];
    startDate?: Date;
    endDate?: Date;
    limit?: number;
    offset?: number;
    channelIds?: string[];
    organizationId?: string;
  }): Promise<SocialPost[]> {
    if (!params.organizationId) {
      throw new Error('OrganizationID is required for searching Buffer posts');
    }

    const filters = this.buildSearchFilters(params);
    const collected = await this.collectSearchResults(params, filters);
    const offset = params.offset || 0;
    return collected.slice(offset, offset + (params.limit || 100));
  }

  private buildSearchFilters(params: { channelIds?: string[]; startDate?: Date; endDate?: Date }): {
    channelIds?: string[];
    status: BufferPostStatus;
    startDate?: string;
    endDate?: string;
  } {
    const filters: { channelIds?: string[]; status: BufferPostStatus; startDate?: string; endDate?: string } = {
      status: 'sent',
    };
    if (params.channelIds?.length) filters.channelIds = params.channelIds;
    if (params.startDate) filters.startDate = params.startDate.toISOString();
    if (params.endDate) filters.endDate = params.endDate.toISOString();
    return filters;
  }

  private async collectSearchResults(
    params: { query?: string; hashtags?: string[]; limit?: number; offset?: number; organizationId?: string },
    filters: { channelIds?: string[]; status: BufferPostStatus; startDate?: string; endDate?: string },
  ): Promise<SocialPost[]> {
    const limit = params.limit || 100;
    const offset = params.offset || 0;
    const targetCount = offset + limit;
    const pageSize = Math.min(targetCount, 100);
    const results: SocialPost[] = [];
    let cursor: string | undefined;
    let hasMore = true;
    let pagesRead = 0;

    while (hasMore && results.length < targetCount && pagesRead < MAX_SEARCH_PAGES) {
      const connection = await this.fetchPosts(params.organizationId!, filters, pageSize, cursor);
      const posts = connection.edges.map((edge) => this.normalizePost(edge.node));
      const filtered = this.applyClientSideFilters(posts, params.query, params.hashtags);
      results.push(...filtered);

      hasMore = connection.pageInfo.hasNextPage;
      cursor = connection.pageInfo.endCursor || undefined;
      pagesRead++;
    }

    return results;
  }

  /** Apply text/hashtag filters the GraphQL API doesn't support natively. */
  private applyClientSideFilters(posts: SocialPost[], query?: string, hashtags?: string[]): SocialPost[] {
    return posts.filter((post) => {
      if (query && !post.content.toLowerCase().includes(query.toLowerCase())) {
        return false;
      }
      if (hashtags?.length) {
        const postTags = this.extractHashtags(post.content);
        const hasMatch = hashtags.some((tag) => postTags.includes(tag.toLowerCase().replace('#', '')));
        if (!hasMatch) return false;
      }
      return true;
    });
  }

  // -----------------------------------------------------------------------
  // Post normalization
  // -----------------------------------------------------------------------

  protected normalizePost(bufferPost: BufferPost): SocialPost {
    return {
      id: bufferPost.id,
      platform: 'Buffer',
      profileId: bufferPost.channelId,
      content: bufferPost.text || '',
      mediaUrls: this.extractAssetUrls(bufferPost.assets),
      publishedAt: bufferPost.sentAt ? new Date(bufferPost.sentAt) : new Date(bufferPost.createdAt),
      scheduledFor: bufferPost.dueAt ? new Date(bufferPost.dueAt) : undefined,
      platformSpecificData: {
        channelService: bufferPost.channelService,
        status: bufferPost.status,
        via: bufferPost.via,
        schedulingType: bufferPost.schedulingType,
        tags: bufferPost.tags,
      },
    };
  }

  private extractAssetUrls(assets: BufferAssets | null): string[] {
    if (!assets) return [];
    const urls: string[] = [];
    if (assets.images) urls.push(...assets.images.map((img) => img.url));
    if (assets.videos) urls.push(...assets.videos.map((vid) => vid.url));
    if (assets.documents) urls.push(...assets.documents.map((doc) => doc.url));
    if (assets.link) urls.push(assets.link.url);
    return urls;
  }

  // -----------------------------------------------------------------------
  // Analytics normalization (retained for interface compatibility;
  // the GraphQL API does not yet expose analytics)
  // -----------------------------------------------------------------------

  protected normalizeAnalytics(bufferStats: Record<string, number>): SocialAnalytics {
    return {
      impressions: bufferStats['reach'] || 0,
      engagements:
        (bufferStats['clicks'] || 0) +
        (bufferStats['favorites'] || 0) +
        (bufferStats['mentions'] || 0) +
        (bufferStats['retweets'] || 0) +
        (bufferStats['shares'] || 0) +
        (bufferStats['comments'] || 0),
      clicks: bufferStats['clicks'] || 0,
      shares: bufferStats['shares'] || bufferStats['retweets'] || 0,
      comments: bufferStats['comments'] || bufferStats['mentions'] || 0,
      likes: bufferStats['favorites'] || bufferStats['likes'] || 0,
      reach: bufferStats['reach'] || 0,
      saves: undefined,
      videoViews: undefined,
      platformMetrics: bufferStats,
    };
  }

  // -----------------------------------------------------------------------
  // Hashtag extraction
  // -----------------------------------------------------------------------

  protected extractHashtags(content: string): string[] {
    const regex = /#(\w+)/g;
    const hashtags: string[] = [];
    let match;
    while ((match = regex.exec(content)) !== null) {
      hashtags.push(match[1].toLowerCase());
    }
    return hashtags;
  }

  // -----------------------------------------------------------------------
  // Error mapping
  // -----------------------------------------------------------------------

  protected mapBufferError(error: unknown): string {
    if (error instanceof BufferGraphQLError) {
      return this.mapGraphQLErrorCode(error);
    }
    if (IsHttpError(error)) {
      if (error.IsTimeout || error.IsCancelled) {
        return 'TIMEOUT';
      }
      if (error.Status) {
        return this.mapHttpStatusCode(error.Status, error.Data);
      }
    }
    if (error instanceof Error && error.name === 'AbortError') {
      return 'TIMEOUT';
    }
    return 'PLATFORM_ERROR';
  }

  private mapGraphQLErrorCode(error: BufferGraphQLError): string {
    const code = error.Extensions?.['code'] as string | undefined;
    if (code === 'UNAUTHORIZED') return 'INVALID_TOKEN';
    if (code === 'FORBIDDEN') return 'INSUFFICIENT_PERMISSIONS';
    if (code === 'NOT_FOUND') return 'POST_NOT_FOUND';
    if (code === 'RATE_LIMIT') return 'RATE_LIMIT';
    if (code === 'TIMEOUT') return 'TIMEOUT';
    return 'PLATFORM_ERROR';
  }

  protected mapHttpStatusCode(status: number, _data: unknown): string {
    if (status === 401) return 'INVALID_TOKEN';
    if (status === 429) return 'RATE_LIMIT';
    if (status === 403) return 'INSUFFICIENT_PERMISSIONS';
    if (status === 404) return 'POST_NOT_FOUND';
    return 'PLATFORM_ERROR';
  }
}
