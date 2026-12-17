/**
 * @fileoverview {@link LiveKitTokenService} — mints scoped LiveKit access tokens (JWTs) server-side via
 * `livekit-server-sdk`. This is the missing browser-facing seam: the bridge already joins the *agent bot*
 * with an MJ-minted token, but a *human* participant needs their own scoped token for the same room. The
 * service mints both, encoding room + grants + role metadata, and never exposes the API secret to clients.
 *
 * Credentials resolve from explicit config or the standard `LIVEKIT_URL` / `LIVEKIT_API_KEY` /
 * `LIVEKIT_API_SECRET` environment variables (the MJ deployment supplies them; never inline secrets).
 *
 * @module @memberjunction/livekit-room-server
 */

import { AccessToken, type VideoGrant } from 'livekit-server-sdk';

/** Resolved LiveKit server credentials + URL. */
export interface LiveKitServerConfig {
  /** The LiveKit server URL clients connect to (e.g. `wss://livekit.myorg.com`). */
  ServerUrl: string;
  /** The LiveKit API key. */
  ApiKey: string;
  /** The LiveKit API secret (server-only — never sent to clients). */
  ApiSecret: string;
}

/** JSON-serializable primitive or nested structure permitted in token metadata. */
export type TokenMetadataValue =
  | string
  | number
  | boolean
  | null
  | TokenMetadataValue[]
  | { [key: string]: TokenMetadataValue };

/** Strongly-typed JSON object map for LiveKit participant metadata. */
export type TokenMetadataMap = Record<string, TokenMetadataValue>;

/** The role a minted token grants, stamped into participant metadata for UI role resolution. */
export type LiveKitTokenRole = 'host' | 'agent' | 'participant' | 'observer';

/** Default observer token lifetime in seconds (5 minutes). */
export const DEFAULT_OBSERVER_TTL_SECONDS = 300;

/** Options for {@link LiveKitTokenService.MintObserverToken}. */
export interface MintObserverTokenOptions {
  /** Whether the observer is hidden from other room participants (`VideoGrant.hidden`). Default: `true`. */
  Hidden?: boolean;
  /** Whether the observer may publish media initially. Default: `false`. */
  CanPublish?: boolean;
  /** Whether the observer may publish data-channel messages initially. Default: `false`. */
  CanPublishData?: boolean;
  /** Token lifetime in seconds. Default: `300` ({@link DEFAULT_OBSERVER_TTL_SECONDS}). */
  TtlSeconds?: number;
  /** Extra metadata merged into the participant metadata JSON. */
  Metadata?: TokenMetadataMap;
  /** LiveKit participant attributes carried on join. */
  Attributes?: Record<string, string>;
}

/** Parameters for minting a single access token. */
export interface MintTokenParams {
  /** The room name the token authorizes joining. */
  RoomName: string;
  /** The participant identity to embed (stable, application-assigned). */
  Identity: string;
  /** The display name to publish. */
  DisplayName?: string;
  /** The role stamped into participant metadata (drives the UI's agent/host badges). */
  Role?: LiveKitTokenRole;
  /** Whether the participant may publish media. Default: true. */
  CanPublish?: boolean;
  /** Whether the participant may subscribe to others. Default: true. */
  CanSubscribe?: boolean;
  /** Whether the participant may publish data-channel messages. Default: true (false for `'observer'`). */
  CanPublishData?: boolean;
  /**
   * Whether the participant is hidden from other participants in the room (`VideoGrant.hidden`).
   * Omit to preserve default visible behavior for existing roles.
   */
  Hidden?: boolean;
  /** Token lifetime in seconds. Default: 3600 (1 hour). */
  TtlSeconds?: number;
  /** Extra metadata merged into the participant metadata JSON. */
  Metadata?: Record<string, string | number | boolean | object | null | undefined>;
  /**
   * LiveKit participant attributes the participant carries from the moment it joins (e.g. `mj.agentWatches` on an
   * agent's bot). Attributes are shared with every participant and announced on change.
   */
  Attributes?: Record<string, string>;
}

/** Options for minting an agent bot LiveKit token via {@link LiveKitTokenService.MintBotToken}. */
export interface MintBotTokenOptions {
  /** Refuses bot token minting when the target room uses client-side end-to-end encryption (E2EE). */
  E2EEEnabled?: boolean;
}

/** A minted token plus the connection coordinates a client needs to join. */
export interface MintedToken {
  /** The LiveKit server URL to connect to. */
  ServerUrl: string;
  /** The signed JWT access token. */
  Token: string;
  /** The participant identity embedded in the token. */
  Identity: string;
  /** The room name the token authorizes. */
  RoomName: string;
}

/**
 * The LiveKit participant identity a signed-in MJ user joins a room with. Everything that mints a token for a user, and
 * everything that later looks for that user in a room (the handoff engine watching for a person to appear), derives it
 * here so the two can never disagree.
 */
export function LiveKitUserIdentity(userID: string): string {
  return `user-${userID}`.toLowerCase();
}

/**
 * The canonical LiveKit participant identity assigned to an external guest upon Waiting Room admission.
 * Used consistently across token minting, room presence detection, and host moderation/ban enforcement.
 */
export function GuestParticipantIdentity(waitingRoomEntryID: string): string {
  return `guest-${waitingRoomEntryID}`.toLowerCase();
}

/**
 * The canonical LiveKit participant identity assigned to an external guest joining directly (without a Waiting Room entry).
 * Used consistently across direct guest token minting and host moderation/ban enforcement.
 */
export function DirectGuestParticipantIdentity(participantID: string): string {
  return `guest-direct-${participantID}`.toLowerCase();
}

/** Mints scoped LiveKit access tokens. Stateless apart from its resolved credentials. */
export class LiveKitTokenService {
  private readonly config: LiveKitServerConfig;

  /**
   * @param config Explicit credentials; any omitted field falls back to the corresponding environment
   *   variable (`LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`).
   */
  constructor(config?: Partial<LiveKitServerConfig>) {
    this.config = {
      ServerUrl: config?.ServerUrl ?? process.env.LIVEKIT_URL ?? '',
      ApiKey: config?.ApiKey ?? process.env.LIVEKIT_API_KEY ?? '',
      ApiSecret: config?.ApiSecret ?? process.env.LIVEKIT_API_SECRET ?? '',
    };
  }

  /** Whether the service has the credentials needed to mint tokens. */
  public get IsConfigured(): boolean {
    return Boolean(this.config.ServerUrl && this.config.ApiKey && this.config.ApiSecret);
  }

  /** The configured server URL (for callers that need to return it to clients). */
  public get ServerUrl(): string {
    return this.config.ServerUrl;
  }

  /**
   * Mints an access token for the given parameters.
   *
   * @param params The token parameters (room, identity, grants, role).
   * @returns The minted token + connection coordinates.
   * @throws {Error} when credentials are not configured.
   */
  public async MintToken(params: MintTokenParams): Promise<MintedToken> {
    this.AssertConfigured();
    const at = new AccessToken(this.config.ApiKey, this.config.ApiSecret, {
      identity: params.Identity,
      name: params.DisplayName,
      ttl: params.TtlSeconds ?? 3600,
      metadata: this.buildMetadata(params),
      attributes: params.Attributes,
    });
    at.addGrant(this.buildGrant(params));
    const token = await at.toJwt();
    return { ServerUrl: this.config.ServerUrl, Token: token, Identity: params.Identity, RoomName: params.RoomName };
  }

  /**
   * Mints a token for a HUMAN participant (publish + subscribe + data, defaulting to `participant` role
   * or `host` when the caller is the meeting host).
   *
   * @param roomName The room to join.
   * @param identity The participant identity.
   * @param displayName The display name.
   * @param ttlSeconds Optional token lifetime.
   * @param role Optional participant role (`'host'` or `'participant'`).
   */
  public MintClientToken(
    roomName: string,
    identity: string,
    displayName?: string,
    ttlSeconds?: number,
    role: 'host' | 'participant' = 'participant',
  ): Promise<MintedToken> {
    return this.MintToken({ RoomName: roomName, Identity: identity, DisplayName: displayName, Role: role, TtlSeconds: ttlSeconds });
  }

  /**
   * Mints a token for the AGENT bot (publish + subscribe + data, `agent` role metadata so the UI badges
   * it correctly). Selectively grants `canUpdateOwnMetadata: true` (D7) so the bot can publish its
   * own `lk.agent.state` attribute while human and guest tokens remain locked down. Refuses E2EE rooms
   * because the server/worker has no E2EE key material.
   *
   * @param roomName The room to join.
   * @param identity The bot identity.
   * @param displayName The bot display name.
   * @param attributes Participant attributes the bot carries from the moment it joins (e.g. `mj.agentWatches`).
   * @param options Optional security guardrails such as E2EE refusal.
   */
  public MintBotToken(
    roomName: string,
    identity: string,
    displayName?: string,
    attributes?: Record<string, string>,
    options?: MintBotTokenOptions,
  ): Promise<MintedToken> {
    if (options?.E2EEEnabled === true) {
      return Promise.reject(
        new Error(
          `Refusing bot token for E2EE room "${roomName}": AI agent bots cannot join end-to-end encrypted rooms without key escrow.`,
        ),
      );
    }
    return this.MintToken({ RoomName: roomName, Identity: identity, DisplayName: displayName, Role: 'agent', Attributes: attributes });
  }

  /**
   * Mints a token for a room OBSERVER (`observer` role metadata, `Hidden: true` and subscribe-only by default so
   * the observer neither appears in participant rosters nor publishes media/data unless explicitly promoted).
   *
   * **Authorization precondition:** This is a low-level server primitive that performs no authorization checks
   * itself. Callers MUST authorize the requesting user via {@link RoomAuthorizationService.AuthorizeRoomObservation}
   * before calling `MintObserverToken`.
   *
   * @param roomName The room to observe.
   * @param identity The observer participant identity.
   * @param displayName Optional display name.
   * @param options Optional observer grant/metadata overrides.
   */
  public MintObserverToken(
    roomName: string,
    identity: string,
    displayName?: string,
    options?: MintObserverTokenOptions,
  ): Promise<MintedToken> {
    return this.MintToken({
      RoomName: roomName,
      Identity: identity,
      DisplayName: displayName,
      Role: 'observer',
      Hidden: options?.Hidden ?? true,
      CanPublish: options?.CanPublish ?? false,
      CanPublishData: options?.CanPublishData ?? false,
      TtlSeconds: options?.TtlSeconds ?? DEFAULT_OBSERVER_TTL_SECONDS,
      Metadata: options?.Metadata,
      Attributes: options?.Attributes,
    });
  }

  /** Builds the LiveKit video grant from the params (selectively allows own metadata/attributes only for `'agent'` role; observer defaults publish/data off). */
  private buildGrant(params: MintTokenParams): VideoGrant {
    const isObserver = params.Role === 'observer';
    const grant: VideoGrant = {
      roomJoin: true,
      room: params.RoomName,
      canPublish: params.CanPublish ?? !isObserver,
      canSubscribe: params.CanSubscribe ?? true,
      canPublishData: params.CanPublishData ?? !isObserver,
      ...(params.Role === 'agent' ? { canUpdateOwnMetadata: true } : {}),
    };
    if (params.Hidden !== undefined) {
      grant.hidden = params.Hidden;
    }
    return grant;
  }

  /** Builds the participant metadata JSON string, always stamping the role for UI resolution. */
  private buildMetadata(params: MintTokenParams): string {
    return JSON.stringify({ mjRole: params.Role ?? 'participant', ...(params.Metadata ?? {}) });
  }

  /**
   * Throws a clear error when credentials are missing. Public so a caller that must fail before doing costly work (the
   * room coordinator, before it opens a model session) gets the same error minting would.
   */
  public AssertConfigured(): void {
    if (!this.IsConfigured) {
      throw new Error(
        'LiveKitTokenService is not configured. Set LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET ' +
          '(or pass them to the constructor) before minting tokens.',
      );
    }
  }
}
