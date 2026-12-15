import { Arg, Ctx, Mutation, Query, Resolver } from 'type-graphql';
import { LogError, Metadata } from '@memberjunction/core';
import { AppContext } from '../types.js';
import { GetReadWriteProvider } from '../util.js';
import { ResolverBase } from '../generic/ResolverBase.js';
import { RefuseScopeLimitedPrincipals } from '../auth/scopeLimitedAccess.js';
import { Public } from '../directives/index.js';
import {
  CreateMeetingGuestInviteInput,
  CreateMeetingGuestInviteResult,
  DecideWaitingRoomEntryInput,
  GuestMeetingPreviewType,
  GuestMeetingSessionResult,
  PollGuestAdmissionInput,
  PostWaitingRoomLobbyMessageInput,
  RequestWaitingRoomAdmissionInput,
  StartGuestMeetingSessionInput,
  WaitingRoomAdmissionResult,
  WaitingRoomEntryType,
} from './meetings/meetingTypes.js';
import {
  AdmitAllWaitingRoomOp,
  AdmitWaitingRoomEntryOp,
  CreateMeetingGuestInviteOp,
  DenyWaitingRoomEntryOp,
  ListWaitingRoomEntriesOp,
  PollGuestAdmissionStatusOp,
  PostWaitingRoomLobbyMessageOp,
  RequestWaitingRoomAdmissionOp,
  ResolveGuestMeetingPreviewOp,
  StartGuestMeetingSessionOp,
} from './meetings/guestMeetingOperations.js';

/**
 * Fail-closed external guest meeting resolver modeled on {@link PublicGuestShareResolver}.
 *
 * Security boundary:
 * - Guest operations enforce either `JoinCode` + optional `Passcode` (with dual-key rate limiting)
 *   or an `MJ: Meetings` scoped Magic Link (`MagicLinkScope { ResourceType: 'MJ: Meetings', ResourceID }`).
 * - Waiting Room polling and request APIs NEVER emit a LiveKit JWT while `Status === 'Waiting'`.
 * - Host Waiting Room management (`ListWaitingRoomEntries`, `AdmitWaitingRoomEntry`,
 *   `AdmitAllWaitingRoom`, `DenyWaitingRoomEntry`, `CreateMeetingGuestInvite`) is strictly
 *   annotated with {@link RefuseScopeLimitedPrincipals} and verifies Host/CoHost ownership.
 */
@Resolver()
export class GuestMeetingResolver extends ResolverBase {
  @Public()
  @Query(() => GuestMeetingPreviewType)
  async ResolveGuestMeetingPreview(
    @Arg('joinCode', () => String, { nullable: true }) joinCode: string | undefined,
    @Arg('meetingID', () => String, { nullable: true }) meetingID: string | undefined,
    @Ctx() { userPayload, providers }: AppContext,
  ): Promise<GuestMeetingPreviewType> {
    try {
      const provider = GetReadWriteProvider(providers) ?? Metadata.Provider;
      return await ResolveGuestMeetingPreviewOp(provider, {
        joinCode,
        meetingID,
        magicLinkScopes: userPayload?.magicLinkScopes,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[GuestMeetingResolver] ResolveGuestMeetingPreview exception: ${msg}`);
      return { Success: false, ErrorCode: 'SERVER_ERROR', ErrorMessage: msg };
    }
  }

  @Public()
  @Mutation(() => GuestMeetingSessionResult)
  async StartGuestMeetingSession(
    @Arg('input', () => StartGuestMeetingSessionInput) input: StartGuestMeetingSessionInput,
    @Ctx() { userPayload, providers, ClientIp }: AppContext,
  ): Promise<GuestMeetingSessionResult> {
    try {
      const user = userPayload?.userRecord ? this.GetUserFromPayload(userPayload) : undefined;
      const provider = GetReadWriteProvider(providers) ?? Metadata.Provider;
      return await StartGuestMeetingSessionOp(provider, input, {
        clientIp: ClientIp,
        sessionId: user?.AnonymousVisitorID || userPayload?.sessionId,
        magicLinkScopes: userPayload?.magicLinkScopes,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[GuestMeetingResolver] StartGuestMeetingSession exception: ${msg}`);
      return { Success: false, ErrorCode: 'SERVER_ERROR', ErrorMessage: msg };
    }
  }

  @Public()
  @Mutation(() => WaitingRoomAdmissionResult)
  async RequestWaitingRoomAdmission(
    @Arg('input', () => RequestWaitingRoomAdmissionInput) input: RequestWaitingRoomAdmissionInput,
    @Ctx() { userPayload, providers, ClientIp }: AppContext,
  ): Promise<WaitingRoomAdmissionResult> {
    try {
      const user = userPayload?.userRecord ? this.GetUserFromPayload(userPayload) : undefined;
      const provider = GetReadWriteProvider(providers) ?? Metadata.Provider;
      return await RequestWaitingRoomAdmissionOp(provider, input, {
        magicLinkScopes: userPayload?.magicLinkScopes,
        user,
        sessionId: user?.AnonymousVisitorID || userPayload?.sessionId,
        clientIp: ClientIp,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[GuestMeetingResolver] RequestWaitingRoomAdmission exception: ${msg}`);
      return { Success: false, ErrorCode: 'SERVER_ERROR', ErrorMessage: msg };
    }
  }

  @Public()
  @Query(() => WaitingRoomAdmissionResult)
  async PollGuestAdmissionStatus(
    @Arg('input', () => PollGuestAdmissionInput) input: PollGuestAdmissionInput,
    @Ctx() { userPayload, providers, ClientIp }: AppContext,
  ): Promise<WaitingRoomAdmissionResult> {
    try {
      const user = userPayload?.userRecord ? this.GetUserFromPayload(userPayload) : undefined;
      const provider = GetReadWriteProvider(providers) ?? Metadata.Provider;
      return await PollGuestAdmissionStatusOp(provider, input, {
        magicLinkScopes: userPayload?.magicLinkScopes,
        user,
        sessionId: user?.AnonymousVisitorID || userPayload?.sessionId,
        clientIp: ClientIp,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[GuestMeetingResolver] PollGuestAdmissionStatus exception: ${msg}`);
      return { Success: false, ErrorCode: 'SERVER_ERROR', ErrorMessage: msg };
    }
  }

  @Public()
  @Mutation(() => WaitingRoomAdmissionResult)
  async PostWaitingRoomLobbyMessage(
    @Arg('input', () => PostWaitingRoomLobbyMessageInput) input: PostWaitingRoomLobbyMessageInput,
    @Ctx() { userPayload, providers }: AppContext,
  ): Promise<WaitingRoomAdmissionResult> {
    try {
      const user = userPayload?.userRecord ? this.GetUserFromPayload(userPayload) : undefined;
      const provider = GetReadWriteProvider(providers) ?? Metadata.Provider;
      return await PostWaitingRoomLobbyMessageOp(provider, input, {
        user,
        magicLinkScopes: userPayload?.magicLinkScopes,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[GuestMeetingResolver] PostWaitingRoomLobbyMessage exception: ${msg}`);
      return { Success: false, ErrorCode: 'SERVER_ERROR', ErrorMessage: msg };
    }
  }

  @RefuseScopeLimitedPrincipals()
  @Query(() => [WaitingRoomEntryType])
  async ListWaitingRoomEntries(
    @Arg('meetingID', () => String) meetingID: string,
    @Ctx() { userPayload, providers }: AppContext,
  ): Promise<WaitingRoomEntryType[]> {
    try {
      const user = this.GetUserFromPayload(userPayload);
      const provider = GetReadWriteProvider(providers) ?? Metadata.Provider;
      await this.CheckAPIKeyScopeAuthorization('meeting:read', '*', userPayload);
      return await ListWaitingRoomEntriesOp(provider, user, meetingID);
    } catch (error) {
      LogError(`[GuestMeetingResolver] ListWaitingRoomEntries exception: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  @RefuseScopeLimitedPrincipals()
  @Mutation(() => WaitingRoomAdmissionResult)
  async AdmitWaitingRoomEntry(
    @Arg('input', () => DecideWaitingRoomEntryInput) input: DecideWaitingRoomEntryInput,
    @Ctx() { userPayload, providers }: AppContext,
  ): Promise<WaitingRoomAdmissionResult> {
    try {
      const user = this.GetUserFromPayload(userPayload);
      const provider = GetReadWriteProvider(providers) ?? Metadata.Provider;
      await this.CheckAPIKeyScopeAuthorization('meeting:update', '*', userPayload);
      return await AdmitWaitingRoomEntryOp(provider, user, input);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[GuestMeetingResolver] AdmitWaitingRoomEntry exception: ${msg}`);
      return { Success: false, ErrorCode: 'SERVER_ERROR', ErrorMessage: msg };
    }
  }

  @RefuseScopeLimitedPrincipals()
  @Mutation(() => [WaitingRoomEntryType])
  async AdmitAllWaitingRoom(
    @Arg('meetingID', () => String) meetingID: string,
    @Ctx() { userPayload, providers }: AppContext,
  ): Promise<WaitingRoomEntryType[]> {
    try {
      const user = this.GetUserFromPayload(userPayload);
      const provider = GetReadWriteProvider(providers) ?? Metadata.Provider;
      await this.CheckAPIKeyScopeAuthorization('meeting:update', '*', userPayload);
      return await AdmitAllWaitingRoomOp(provider, user, meetingID);
    } catch (error) {
      LogError(`[GuestMeetingResolver] AdmitAllWaitingRoom exception: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  @RefuseScopeLimitedPrincipals()
  @Mutation(() => WaitingRoomAdmissionResult)
  async DenyWaitingRoomEntry(
    @Arg('input', () => DecideWaitingRoomEntryInput) input: DecideWaitingRoomEntryInput,
    @Ctx() { userPayload, providers }: AppContext,
  ): Promise<WaitingRoomAdmissionResult> {
    try {
      const user = this.GetUserFromPayload(userPayload);
      const provider = GetReadWriteProvider(providers) ?? Metadata.Provider;
      await this.CheckAPIKeyScopeAuthorization('meeting:update', '*', userPayload);
      return await DenyWaitingRoomEntryOp(provider, user, input);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[GuestMeetingResolver] DenyWaitingRoomEntry exception: ${msg}`);
      return { Success: false, ErrorCode: 'SERVER_ERROR', ErrorMessage: msg };
    }
  }

  @RefuseScopeLimitedPrincipals()
  @Mutation(() => CreateMeetingGuestInviteResult)
  async CreateMeetingGuestInvite(
    @Arg('input', () => CreateMeetingGuestInviteInput) input: CreateMeetingGuestInviteInput,
    @Ctx() { userPayload, providers }: AppContext,
  ): Promise<CreateMeetingGuestInviteResult> {
    try {
      const user = this.GetUserFromPayload(userPayload);
      const provider = GetReadWriteProvider(providers) ?? Metadata.Provider;
      await this.CheckAPIKeyScopeAuthorization('meeting:update', '*', userPayload);
      return await CreateMeetingGuestInviteOp(provider, user, input);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[GuestMeetingResolver] CreateMeetingGuestInvite exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }
}

export * from './meetings/guestMeetingOperations.js';
