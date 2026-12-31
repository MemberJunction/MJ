/**
 * @fileoverview {@link LiveKitSipService}: the server-side LiveKit SIP and room-presence operations MJ needs to put
 * phone calls into rooms.
 *
 * LiveKit SIP is the SIP gateway in front of a LiveKit deployment. A carrier's SIP trunk (Twilio Elastic SIP Trunking,
 * Telnyx, SignalWire, a customer SBC, …) points at it; an **inbound trunk** says which numbers LiveKit accepts calls for
 * and a **dispatch rule** says which room an accepted call lands in; an **outbound trunk** is how LiveKit reaches the
 * carrier to place calls. Bring-your-own-carrier: nothing here is carrier-specific beyond the optional
 * {@link SIP_CARRIER_PRESETS} hints. This service wraps what MJ does with it:
 *
 * - **inbound routing**: make sure an inbound trunk and an `individual` dispatch rule exist, so a call to one of the
 *   configured numbers lands in a fresh room named `<prefix>…` (idempotent: it finds before it creates);
 * - **dial out**: `createSipParticipant`, which makes the room call a phone number and adds that call to the room as a
 *   participant (an outbound call, a fallback leg, a blind transfer to a number);
 * - **presence**: whether a given participant is currently in a room, and removing one (hanging up a SIP leg);
 * - **BYO trunks**: idempotently create an outbound trunk for a customer's carrier, and remove trunks / dispatch rules.
 *
 * Every number crossing this API is validated as E.164 before LiveKit is called, and SIP digest credentials are never
 * logged or echoed back: summaries expose only whether a trunk uses auth, and SDK errors are redacted.
 *
 * The SDK clients are injected (`SipClientLike`, `RoomServiceClientLike`) so the logic is unit-tested without a network.
 * Credentials come from the same `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` the token service uses.
 *
 * @module @memberjunction/livekit-room-server
 */

import { ParticipantInfo_State, RoomServiceClient, SipClient } from 'livekit-server-sdk';
import { LogStatus } from '@memberjunction/core';
import { LiveKitTokenService, type LiveKitServerConfig } from './livekit-token-service';
import { WsToHttpUrl } from './livekit-egress-service';

/** The `ParticipantInfo.Kind` value LiveKit gives a SIP participant (`ParticipantInfo.Kind.SIP`). */
export const LIVEKIT_PARTICIPANT_KIND_SIP = 3;

/** Participant attributes LiveKit SIP sets on a phone participant. */
export const LIVEKIT_SIP_ATTRIBUTES = {
  /** The caller's number. */
  CallerNumber: 'sip.phoneNumber',
  /** The number that was dialed (the trunk number). */
  DialedNumber: 'sip.trunkPhoneNumber',
  CallStatus: 'sip.callStatus',
  CallID: 'sip.callID',
} as const;

/** How long the LiveKit API is given to answer a dial request that waits for the call to be answered. */
export const SIP_DIAL_REQUEST_TIMEOUT_SECONDS = 60;

/** The longest one dialed call may last. A safety ceiling; the call's own duration cap is enforced by MJ. */
export const SIP_DIAL_MAX_DURATION_SECONDS = 3600;

/** The SIP operations the service uses (a `Pick` so tests inject a fake). */
export type SipClientLike = Pick<
  SipClient,
  | 'createSipParticipant'
  | 'listSipInboundTrunk'
  | 'listSipOutboundTrunk'
  | 'createSipInboundTrunk'
  | 'createSipOutboundTrunk'
  | 'deleteSipTrunk'
  | 'listSipDispatchRule'
  | 'createSipDispatchRule'
  | 'deleteSipDispatchRule'
>;

/** The SDK's SIP transport enum, derived from `SipClient` (the SDK does not re-export `SIPTransport` itself). */
type LiveKitSipTransport = NonNullable<Parameters<SipClient['createSipOutboundTrunk']>[3]>['transport'];

/** How LiveKit talks SIP to the carrier. `auto` lets LiveKit choose. */
export type SipTrunkTransport = 'auto' | 'udp' | 'tcp' | 'tls';

/** `SipTrunkTransport` → the protocol enum value (`SIP_TRANSPORT_AUTO = 0` … `SIP_TRANSPORT_TLS = 3` in livekit/protocol). */
const SIP_TRANSPORT_VALUES: Record<SipTrunkTransport, LiveKitSipTransport> = { auto: 0, udp: 1, tcp: 2, tls: 3 };

/** Carriers MJ ships configuration hints for. Any other carrier or SBC is `custom`. */
export type SipCarrier = 'telnyx' | 'signalwire' | 'twilio-elastic-sip' | 'custom';

/** Configuration hints for a BYO carrier's outbound trunk. */
export interface SipCarrierPreset {
  Carrier: SipCarrier;
  DisplayName: string;
  /** What the outbound trunk `Address` usually looks like for this carrier. */
  AddressHint: string;
  /** A shape the address is expected to match; a mismatch is reported as a warning, never an error. */
  AddressPattern?: RegExp;
  DefaultTransport: SipTrunkTransport;
  /** Whether the carrier normally authenticates LiveKit's outbound calls with SIP digest credentials. */
  ExpectsDigestAuth: boolean;
}

/**
 * Outbound-trunk hints per carrier. **Not live-verified**: the host shapes come from each carrier's documentation;
 * confirm against a real trunk before relying on them. They only produce warnings, so a carrier that changes its
 * hostnames cannot block a deployment.
 */
export const SIP_CARRIER_PRESETS: Readonly<Record<SipCarrier, SipCarrierPreset>> = {
  telnyx: {
    Carrier: 'telnyx',
    DisplayName: 'Telnyx Elastic SIP (credential connection)',
    AddressHint: 'sip.telnyx.com',
    AddressPattern: /^sip\.telnyx\.com(:\d+)?$/i,
    DefaultTransport: 'auto',
    ExpectsDigestAuth: true,
  },
  signalwire: {
    Carrier: 'signalwire',
    DisplayName: 'SignalWire SIP trunk',
    AddressHint: '<space>.sip.signalwire.com',
    AddressPattern: /^[a-z0-9-]+\.sip\.signalwire\.com(:\d+)?$/i,
    DefaultTransport: 'auto',
    ExpectsDigestAuth: true,
  },
  'twilio-elastic-sip': {
    Carrier: 'twilio-elastic-sip',
    DisplayName: 'Twilio Elastic SIP Trunking',
    AddressHint: '<trunk>.pstn.twilio.com',
    AddressPattern: /^[a-z0-9-]+\.pstn(\.[a-z0-9-]+)?\.twilio\.com(:\d+)?$/i,
    DefaultTransport: 'auto',
    ExpectsDigestAuth: true,
  },
  custom: {
    Carrier: 'custom',
    DisplayName: 'Customer SBC / other carrier',
    AddressHint: '<sbc-host>[:port]',
    DefaultTransport: 'auto',
    ExpectsDigestAuth: false,
  },
};

/** Thrown before LiveKit is called when a request is malformed (bad E.164, missing address, …). */
export class SipConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SipConfigurationError';
  }
}

/** The room operations the service uses (a `Pick` so tests inject a fake). */
export type RoomServiceClientLike = Pick<RoomServiceClient, 'listRooms' | 'listParticipants' | 'removeParticipant'>;

/** One participant in a room, reduced to what MJ looks at. */
export interface RoomParticipantSummary {
  Identity: string;
  Name: string;
  /** True for a phone (SIP) participant. */
  IsSip: boolean;
  /** True once the participant's media connection is established. */
  IsConnected: boolean;
  Attributes: Record<string, string>;
}

/** A SIP trunk, reduced to what MJ validates and reports. */
export interface SipTrunkSummary {
  TrunkID: string;
  Name: string;
  Numbers: string[];
}

/** What a dial-out needs. */
export interface DialSipParticipantParams {
  RoomName: string;
  /** The outbound trunk to dial through. */
  TrunkID: string;
  /** The number to dial, E.164. */
  Number: string;
  /** The identity the call joins the room with (stable, so presence can be checked). */
  ParticipantIdentity: string;
  DisplayName?: string;
  /** The caller ID to present. Defaults to the trunk's number. */
  FromNumber?: string;
  /** Seconds the number may ring. */
  RingTimeoutSeconds?: number;
  /** Block until the call is answered (default true). */
  WaitUntilAnswered?: boolean;
}

/** What inbound routing needs. */
export interface EnsureInboundRoutingParams {
  /** The numbers LiveKit accepts calls for. */
  Numbers: string[];
  /** Calls land in a room whose name starts with this. */
  RoomPrefix: string;
  /** A name for anything created. */
  Name?: string;
  /** Source addresses allowed to call the trunk (the carrier's signalling addresses). Empty allows any. */
  AllowedAddresses?: string[];
  /** SIP digest credentials the carrier must present, when the trunk uses them. */
  AuthUsername?: string;
  AuthPassword?: string;
}

/** The outcome of {@link LiveKitSipService.EnsureInboundRouting}. */
export interface InboundRoutingResult {
  TrunkID: string;
  DispatchRuleID: string;
  /** True when this call created the trunk. */
  CreatedTrunk: boolean;
  /** True when this call created the dispatch rule. */
  CreatedDispatchRule: boolean;
}

/** What a BYO outbound trunk needs. */
export interface EnsureOutboundTrunkParams {
  /** The carrier, for address hints and defaults. */
  Carrier: SipCarrier;
  /** The carrier's SIP host (and optional port) LiveKit sends calls to, e.g. `sip.telnyx.com`. No scheme. */
  Address: string;
  /** The caller-ID numbers this trunk may present (E.164). */
  Numbers: string[];
  /** A name for the trunk. */
  Name?: string;
  /** Defaults to the carrier preset's transport. */
  Transport?: SipTrunkTransport;
  /** SIP digest credentials the carrier expects from LiveKit. Never logged. */
  AuthUsername?: string;
  AuthPassword?: string;
  /** ISO 3166-1 alpha-2 country the carrier should route from, when the carrier needs it. */
  DestinationCountry?: string;
}

/** The outcome of {@link LiveKitSipService.EnsureOutboundTrunk}. */
export interface OutboundTrunkResult {
  TrunkID: string;
  /** True when this call created the trunk. */
  Created: boolean;
  /** Non-fatal observations (e.g. the address does not look like the carrier's). */
  Warnings: string[];
}

/** An outbound trunk, reduced to what is safe to show: never the digest password, never the username. */
export interface SipOutboundTrunkSummary extends SipTrunkSummary {
  Address: string;
  /** True when the trunk carries SIP digest credentials. */
  UsesDigestAuth: boolean;
}

/** A dispatch rule, reduced to what MJ reports. */
export interface SipDispatchRuleSummary {
  DispatchRuleID: string;
  Name: string;
  TrunkIDs: string[];
  /** `individual` rules create a room per call; `direct` rules send every call to one room. */
  Kind: 'individual' | 'direct' | 'other';
  /** The room prefix (individual) or room name (direct). */
  Room: string;
}

/** SIP and presence operations against a LiveKit deployment. */
export class LiveKitSipService {
  private readonly config: Partial<LiveKitServerConfig>;
  private sip?: SipClientLike;
  private rooms?: RoomServiceClientLike;

  /**
   * @param config Explicit credentials; omitted fields fall back to the `LIVEKIT_*` environment variables.
   * @param sip Injectable SIP client (tests); defaults to a real `SipClient`, built on first use.
   * @param rooms Injectable room-service client (tests); defaults to a real `RoomServiceClient`, built on first use.
   */
  constructor(config?: Partial<LiveKitServerConfig>, sip?: SipClientLike, rooms?: RoomServiceClientLike) {
    this.config = config ?? {};
    this.sip = sip;
    this.rooms = rooms;
  }

  /** Whether the LiveKit credentials needed to call the API are present. */
  public get IsConfigured(): boolean {
    return new LiveKitTokenService(this.config).IsConfigured;
  }

  // ── presence ─────────────────────────────────────────────────────────────────

  /** The names of the currently active rooms on the LiveKit server, optionally filtered to those starting with `prefix`. */
  public async ListRooms(prefix?: string): Promise<string[]> {
    const rooms = await this.roomClient().listRooms();
    const names = rooms.map((r) => r.name).filter((n): n is string => Boolean(n));
    return prefix ? names.filter((n) => n.startsWith(prefix)) : names;
  }

  /** The participants currently in a room. A room that does not exist (nobody has joined) has none. */
  public async ListParticipants(roomName: string): Promise<RoomParticipantSummary[]> {
    const participants = await this.roomClient().listParticipants(roomName);
    return participants.map((p) => ({
      Identity: p.identity,
      Name: p.name,
      IsSip: p.kind === LIVEKIT_PARTICIPANT_KIND_SIP,
      IsConnected: p.state === ParticipantInfo_State.JOINED || p.state === ParticipantInfo_State.ACTIVE,
      Attributes: { ...p.attributes },
    }));
  }

  /** Whether a participant with this identity is in the room with an established connection. */
  public async IsParticipantPresent(roomName: string, identity: string): Promise<boolean> {
    const wanted = identity.toLowerCase();
    const participants = await this.ListParticipants(roomName);
    return participants.some((p) => p.IsConnected && p.Identity.toLowerCase() === wanted);
  }

  /** Removes a participant from a room (hangs up a phone leg). */
  public async RemoveParticipant(roomName: string, identity: string): Promise<void> {
    await this.roomClient().removeParticipant(roomName, identity);
  }

  // ── dial out ─────────────────────────────────────────────────────────────────

  /**
   * Calls a number and adds the call to the room. By default the request blocks until the call is answered, so a
   * resolved promise means the other side picked up; a throw means it did not (busy, no answer, refused).
   */
  public async DialIntoRoom(params: DialSipParticipantParams): Promise<void> {
    requireE164(params.Number, 'Number');
    if (params.FromNumber !== undefined && params.FromNumber.trim() !== '') {
      requireE164(params.FromNumber, 'FromNumber');
    }
    await this.withRedactedErrors([], () =>
      this.sipClient().createSipParticipant(params.TrunkID, params.Number, params.RoomName, {
        participantIdentity: params.ParticipantIdentity,
        participantName: params.DisplayName,
        fromNumber: params.FromNumber,
        ringingTimeout: params.RingTimeoutSeconds,
        maxCallDuration: SIP_DIAL_MAX_DURATION_SECONDS,
        waitUntilAnswered: params.WaitUntilAnswered ?? true,
        timeout: SIP_DIAL_REQUEST_TIMEOUT_SECONDS,
      }),
    );
  }

  // ── trunks and routing ───────────────────────────────────────────────────────

  /** The inbound trunks LiveKit has, optionally only those that include one of the numbers. */
  public async ListInboundTrunks(numbers?: string[]): Promise<SipTrunkSummary[]> {
    const trunks = await this.withRedactedErrors([], () => this.sipClient().listSipInboundTrunk(numbers?.length ? { numbers } : undefined));
    return trunks.map((t) => ({ TrunkID: t.sipTrunkId, Name: t.name, Numbers: [...t.numbers] }));
  }

  /** The outbound trunks LiveKit has. */
  public async ListOutboundTrunks(): Promise<SipTrunkSummary[]> {
    const trunks = await this.withRedactedErrors([], () => this.sipClient().listSipOutboundTrunk());
    return trunks.map((t) => ({ TrunkID: t.sipTrunkId, Name: t.name, Numbers: [...t.numbers] }));
  }

  /** Whether the outbound trunk id exists on this LiveKit deployment. */
  public async OutboundTrunkExists(trunkID: string): Promise<boolean> {
    const trunks = await this.ListOutboundTrunks();
    return trunks.some((t) => t.TrunkID === trunkID);
  }

  /**
   * Makes sure calls to `Numbers` land in a new room named `<RoomPrefix>…`: finds (or creates) the inbound trunk for
   * the numbers and an `individual` dispatch rule with the prefix on it. Safe to run on every start: it only creates
   * what is missing.
   */
  public async EnsureInboundRouting(params: EnsureInboundRoutingParams): Promise<InboundRoutingResult> {
    requireE164List(params.Numbers, 'Numbers');
    const name = params.Name ?? 'MemberJunction inbound';
    const existingTrunk = (await this.ListInboundTrunks(params.Numbers)).find((t) => params.Numbers.every((n) => t.Numbers.includes(n)));
    const trunk = existingTrunk ?? (await this.createInboundTrunk(name, params));
    const rule = await this.findDispatchRule(trunk.TrunkID, params.RoomPrefix);
    if (rule) {
      return { TrunkID: trunk.TrunkID, DispatchRuleID: rule, CreatedTrunk: !existingTrunk, CreatedDispatchRule: false };
    }
    const created = await this.withRedactedErrors([], () =>
      this.sipClient().createSipDispatchRule({ type: 'individual', roomPrefix: params.RoomPrefix }, { name: `${name} dispatch`, trunkIds: [trunk.TrunkID] }),
    );
    LogStatus(`[LiveKitSip] created dispatch rule ${created.sipDispatchRuleId} (rooms '${params.RoomPrefix}…') on trunk ${trunk.TrunkID}.`);
    return { TrunkID: trunk.TrunkID, DispatchRuleID: created.sipDispatchRuleId, CreatedTrunk: !existingTrunk, CreatedDispatchRule: true };
  }

  private async createInboundTrunk(name: string, params: EnsureInboundRoutingParams): Promise<SipTrunkSummary> {
    const created = await this.withRedactedErrors([params.AuthPassword, params.AuthUsername], () =>
      this.sipClient().createSipInboundTrunk(name, params.Numbers, {
        allowedAddresses: params.AllowedAddresses?.length ? params.AllowedAddresses : undefined,
        authUsername: params.AuthUsername,
        authPassword: params.AuthPassword,
      }),
    );
    LogStatus(`[LiveKitSip] created inbound trunk ${created.sipTrunkId} for ${params.Numbers.length} number(s).`);
    return { TrunkID: created.sipTrunkId, Name: created.name, Numbers: [...created.numbers] };
  }

  /** The id of an `individual` dispatch rule on the trunk whose room prefix matches, if there is one. */
  private async findDispatchRule(trunkID: string, roomPrefix: string): Promise<string | undefined> {
    const rules = await this.withRedactedErrors([], () => this.sipClient().listSipDispatchRule({ trunkIds: [trunkID] }));
    const match = rules.find((r) => r.rule?.rule.case === 'dispatchRuleIndividual' && r.rule.rule.value.roomPrefix === roomPrefix);
    return match?.sipDispatchRuleId;
  }

  // ── BYO outbound trunks and cleanup ──────────────────────────────────────────

  /** The outbound trunks LiveKit has, with their carrier address. Credentials are reduced to a flag. */
  public async ListOutboundTrunkDetails(): Promise<SipOutboundTrunkSummary[]> {
    const trunks = await this.withRedactedErrors([], () => this.sipClient().listSipOutboundTrunk());
    return trunks.map((t) => ({
      TrunkID: t.sipTrunkId,
      Name: t.name,
      Numbers: [...t.numbers],
      Address: t.address,
      UsesDigestAuth: Boolean(t.authUsername || t.authPassword),
    }));
  }

  /**
   * Makes sure LiveKit has an outbound trunk to a customer's carrier (Telnyx, SignalWire, Twilio Elastic SIP, an SBC)
   * for `Numbers`: reuses one with the same address that already covers every number, otherwise creates it. Numbers
   * are validated as E.164 and the address as a bare host before LiveKit is called. Digest credentials are passed
   * through to LiveKit only; they never appear in logs, results or error messages.
   */
  public async EnsureOutboundTrunk(params: EnsureOutboundTrunkParams): Promise<OutboundTrunkResult> {
    requireE164List(params.Numbers, 'Numbers');
    const address = NormalizeSipAddress(params.Address);
    const preset = SIP_CARRIER_PRESETS[params.Carrier] ?? SIP_CARRIER_PRESETS.custom;
    const warnings = DescribeOutboundTrunkWarnings(preset, address, Boolean(params.AuthUsername && params.AuthPassword));
    const existing = (await this.ListOutboundTrunkDetails()).find(
      (t) => t.Address.toLowerCase() === address.toLowerCase() && params.Numbers.every((n) => t.Numbers.includes(n)),
    );
    if (existing) {
      return { TrunkID: existing.TrunkID, Created: false, Warnings: warnings };
    }
    const name = params.Name ?? `MemberJunction ${preset.DisplayName}`;
    const created = await this.withRedactedErrors([params.AuthPassword, params.AuthUsername], () =>
      this.sipClient().createSipOutboundTrunk(name, address, params.Numbers, {
        transport: SIP_TRANSPORT_VALUES[params.Transport ?? preset.DefaultTransport],
        destinationCountry: params.DestinationCountry,
        authUsername: params.AuthUsername,
        authPassword: params.AuthPassword,
      }),
    );
    LogStatus(
      `[LiveKitSip] created outbound trunk ${created.sipTrunkId} (${preset.Carrier} → ${address}, ${params.Numbers.length} number(s), ` +
        `digest auth: ${params.AuthPassword ? MaskSipCredential(params.AuthPassword) : 'none'}).`,
    );
    return { TrunkID: created.sipTrunkId, Created: true, Warnings: warnings };
  }

  /** The dispatch rules LiveKit has, optionally only those attached to one trunk. */
  public async ListDispatchRules(trunkID?: string): Promise<SipDispatchRuleSummary[]> {
    const rules = await this.withRedactedErrors([], () => this.sipClient().listSipDispatchRule(trunkID ? { trunkIds: [trunkID] } : undefined));
    return rules.map((r) => {
      const rule = r.rule?.rule;
      const kind: SipDispatchRuleSummary['Kind'] =
        rule?.case === 'dispatchRuleIndividual' ? 'individual' : rule?.case === 'dispatchRuleDirect' ? 'direct' : 'other';
      const room =
        rule?.case === 'dispatchRuleIndividual' ? rule.value.roomPrefix : rule?.case === 'dispatchRuleDirect' ? rule.value.roomName : '';
      return { DispatchRuleID: r.sipDispatchRuleId, Name: r.name, TrunkIDs: [...r.trunkIds], Kind: kind, Room: room };
    });
  }

  /** Deletes a SIP trunk (inbound or outbound) — e.g. when a customer moves to another carrier. */
  public async DeleteTrunk(trunkID: string): Promise<void> {
    if (!trunkID?.trim()) {
      throw new SipConfigurationError('DeleteTrunk requires a trunk id.');
    }
    await this.withRedactedErrors([], () => this.sipClient().deleteSipTrunk(trunkID));
    LogStatus(`[LiveKitSip] deleted trunk ${trunkID}.`);
  }

  /** Deletes a dispatch rule. */
  public async DeleteDispatchRule(dispatchRuleID: string): Promise<void> {
    if (!dispatchRuleID?.trim()) {
      throw new SipConfigurationError('DeleteDispatchRule requires a dispatch rule id.');
    }
    await this.withRedactedErrors([], () => this.sipClient().deleteSipDispatchRule(dispatchRuleID));
    LogStatus(`[LiveKitSip] deleted dispatch rule ${dispatchRuleID}.`);
  }

  /**
   * Runs a SIP SDK call, rethrowing any failure with the given credentials and the LiveKit API secret removed. Every
   * `sipClient()` call goes through here: SDK/transport errors can echo request data, and the secret must never escape.
   */
  private async withRedactedErrors<T>(secrets: ReadonlyArray<string | undefined>, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error: unknown) {
      const apiSecret = this.config.ApiSecret ?? process.env.LIVEKIT_API_SECRET;
      const message = RedactSipSecrets(error instanceof Error ? error.message : String(error), [...secrets, apiSecret]);
      throw new Error(message);
    }
  }

  // ── clients ──────────────────────────────────────────────────────────────────

  private sipClient(): SipClientLike {
    if (!this.sip) {
      const { host, apiKey, apiSecret } = this.credentials();
      this.sip = new SipClient(host, apiKey, apiSecret);
    }
    return this.sip;
  }

  private roomClient(): RoomServiceClientLike {
    if (!this.rooms) {
      const { host, apiKey, apiSecret } = this.credentials();
      this.rooms = new RoomServiceClient(host, apiKey, apiSecret);
    }
    return this.rooms;
  }

  /** The HTTP(S) host and API credentials, or a clear error when they are not configured. */
  private credentials(): { host: string; apiKey: string; apiSecret: string } {
    const tokens = new LiveKitTokenService(this.config);
    if (!tokens.IsConfigured) {
      throw new Error('LiveKit is not configured. Set LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET.');
    }
    return {
      host: WsToHttpUrl(tokens.ServerUrl),
      apiKey: this.config.ApiKey ?? process.env.LIVEKIT_API_KEY ?? '',
      apiSecret: this.config.ApiSecret ?? process.env.LIVEKIT_API_SECRET ?? '',
    };
  }
}

// ── validation and masking helpers ───────────────────────────────────────────────

/** ITU-T E.164: `+`, a non-zero country-code digit, 7–15 digits in total. */
const E164_NUMBER = /^\+[1-9]\d{6,14}$/;

/** A bare SIP host (DNS name or IPv4) with an optional port: no scheme, user, path or whitespace. */
const SIP_HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::\d{1,5})?$/i;

/** Whether a value is a plausible E.164 number. */
export function IsValidSipE164(value: string | null | undefined): boolean {
  return typeof value === 'string' && E164_NUMBER.test(value);
}

/** Throws {@link SipConfigurationError} unless `value` is E.164. The number itself is masked in the message. */
function requireE164(value: string | null | undefined, field: string): void {
  if (!IsValidSipE164(value)) {
    throw new SipConfigurationError(`${field} must be an E.164 phone number (+<country><number>); got ${MaskSipNumber(value ?? '')}.`);
  }
}

function requireE164List(values: readonly string[] | null | undefined, field: string): void {
  if (!values || values.length === 0) {
    throw new SipConfigurationError(`${field} must list at least one E.164 phone number.`);
  }
  values.forEach((v, i) => requireE164(v, `${field}[${i}]`));
}

/** Strips a `sip:` / `sips:` scheme and validates a bare host[:port]. */
export function NormalizeSipAddress(address: string): string {
  const host = (address ?? '').trim().replace(/^sips?:/i, '');
  if (!SIP_HOST.test(host)) {
    throw new SipConfigurationError('Address must be the carrier SIP host (optionally with :port), e.g. sip.telnyx.com.');
  }
  return host;
}

/** Non-fatal checks of an outbound trunk against its carrier preset. */
export function DescribeOutboundTrunkWarnings(preset: SipCarrierPreset, address: string, hasDigestAuth: boolean): string[] {
  const warnings: string[] = [];
  if (preset.AddressPattern && !preset.AddressPattern.test(address)) {
    warnings.push(`Address '${address}' does not look like a ${preset.DisplayName} host (expected ${preset.AddressHint}).`);
  }
  if (preset.ExpectsDigestAuth && !hasDigestAuth) {
    warnings.push(`${preset.DisplayName} usually authenticates outbound calls with SIP digest credentials; none were given (IP-based auth must then be set up on the carrier).`);
  }
  return warnings;
}

/** A credential for logs: never any of its characters, only whether it is set. */
export function MaskSipCredential(value: string | null | undefined): string {
  return value ? '[set]' : '[not set]';
}

/** A phone number for logs: everything but the last four characters becomes `*`. */
export function MaskSipNumber(value: string): string {
  const trimmed = (value ?? '').trim();
  const visibleSuffixLength = 4; // the conventional, non-identifying last-four suffix
  return trimmed.length <= visibleSuffixLength ? '*'.repeat(trimmed.length) : '*'.repeat(trimmed.length - visibleSuffixLength) + trimmed.slice(-visibleSuffixLength);
}

/** Removes every non-trivial secret from `text`. */
export function RedactSipSecrets(text: string, secrets: ReadonlyArray<string | null | undefined>): string {
  const minSecretLength = 4; // shorter values are not credentials; replacing them would garble the message
  return secrets
    .filter((s): s is string => typeof s === 'string' && s.length >= minSecretLength)
    .sort((a, b) => b.length - a.length)
    .reduce((acc, secret) => acc.split(secret).join('[REDACTED]'), text);
}
