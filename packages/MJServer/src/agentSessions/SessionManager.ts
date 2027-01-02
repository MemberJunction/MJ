import { IMetadataProvider, IsOwnerOrSystemUser, UserInfo, LogError, LogStatus, LogWarning, RunView } from '@memberjunction/core';
import { MJLruCache, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    MJAIAgentSessionEntity,
    MJAIAgentSessionChannelEntity,
    MJConversationEntity,
} from '@memberjunction/core-entities';
import { RunWithTrustedSessionConfigWrites } from '@memberjunction/core-entities-server';
import { AIAgentPermissionHelper } from '@memberjunction/ai-engine-base';
import { RealtimeClientSessionService, RealtimeChannelServerHost, RealtimeMintSnapshotRegistry } from '@memberjunction/ai-agents';
import type { RealtimeContextNoteOptions } from '@memberjunction/ai';
import type { BridgeDisconnectReason } from '@memberjunction/ai-bridge-base';
import { ParseSessionDeadlineMs, VerifyTimeLimitClaim } from './sessionDeadline.js';
import { GetHostInstanceID } from './HostInstance.js';
import { WriteReturningVisitorRecap } from './ReturningVisitorRecap.js';
import { SessionRunIDVerifier, SessionRunIDs } from './SessionRunIDVerifier.js';
import { ResolveScopedAnonymousRunUser } from '../realtimeWidget/widgetGuestElevation.js';
import { RecordingAssemblyScheduler } from '../realtimeSessions/RecordingAssemblyScheduler.js';
import { ResolveSessionScopeIdentity } from '../realtimeSessions/sessionAccess.js';

/** Entity names — centralised so the `MJ:`-prefix convention is applied in exactly one place. */
const SESSION_ENTITY = 'MJ: AI Agent Sessions';
const SESSION_CHANNEL_ENTITY = 'MJ: AI Agent Session Channels';
const CONVERSATION_ENTITY = 'MJ: Conversations';

/**
 * Inputs for {@link SessionManager.CreateSession}. `conversationID`/`lastSessionID`/`config`
 * are optional — when no `conversationID` is supplied a fresh Conversation is created and linked.
 */
export interface CreateSessionInput {
    /** The agent the session will run. Authorized via `CanRun` before any row is written. */
    agentID: string;
    /** The owning user. Persisted as `AIAgentSession.UserID`; enforced on every inbound envelope. */
    userID: string;
    /** Existing conversation to attach to. If omitted, a new one is created and linked. */
    conversationID?: string;
    /**
     * When true, the caller already loaded and verified ownership of {@link conversationID}
     * (e.g. `RealtimeClientSessionResolver.assertConversationOwnershipForStart`), avoiding a duplicate DB read.
     */
    conversationOwnershipVerified?: boolean;
    /** Prior (closed) session being resumed — chained via `LastSessionID`. */
    lastSessionID?: string;
    /** Free-form, low-traffic session state. Serialized verbatim into `AIAgentSession.Config`. */
    config?: string;
    /**
     * Set `true` when the caller will consume initial channel startup notes collected during
     * `RealtimeChannelServerHost.OnSessionStarted` (via
     * `RealtimeChannelServerHost.Instance.ConsumeInitialContextNotes(session.ID)`) and deliver
     * them to the live realtime model (e.g. `RealtimeClientSessionResolver.StartRealtimeClientSession`).
     *
     * When omitted / `false` (bridged, meeting, telephony, and generic record sessions), no
     * `SendContextNote` sink is attached on the channel context so plugins never mistake a dead
     * collector for a live sink and plugins such as `MediaChannelServer` emit their own missing-sink
     * diagnostic warning rather than silently discarding notes.
     */
    CollectInitialContextNotes?: boolean;
}

/**
 * Why a session was closed — persisted to `AIAgentSession.CloseReason` alongside the
 * `Status = 'Closed'` transition so the admin dashboards can distinguish a user hanging up
 * (`Explicit`) from janitor reconciliation (`Janitor`, an orphan from an earlier boot), a graceful
 * host drain (`Shutdown`), a failure-path teardown (`Error`), an expired authored deadline
 * (`TimeLimit`) or a session left quiet past the idle threshold (`Idle`). `NULL` in the column means
 * "legacy/unknown" — rows closed before this column existed.
 *
 * Derived from the generated entity so the column's CHECK constraint stays the single source of truth.
 */
export type SessionCloseReason = NonNullable<MJAIAgentSessionEntity['CloseReason']>;

/**
 * The {@link SessionCloseReason} for a session whose bridged agent has left (see
 * {@link SessionManager.CloseSessionForEndedBridge}). The bridge's reason carries over where the session has the same one;
 * `HostEnded` (everyone left the room, the call hung up) closes it as `Explicit`, people ending it, as phone calls close
 * theirs.
 */
function sessionCloseReasonForBridgeEnd(reason: BridgeDisconnectReason): SessionCloseReason {
    switch (reason) {
        case 'Error':
        case 'Janitor':
        case 'Shutdown':
            return reason;
        case 'Explicit':
        case 'HostEnded':
            return 'Explicit';
    }
}

/**
 * Thrown by {@link SessionManager.CreateSession} when the caller lacks `CanRun` on the target
 * agent. No session row is created — denial happens before any write. Distinct error type so the
 * resolver layer can map it to an authorization-shaped GraphQL error rather than a generic failure.
 */
export class SessionAuthorizationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'SessionAuthorizationError';
    }
}

/**
 * Minimum interval between persisted `LastActiveAt` writes for a single session. A chatty channel
 * (e.g. an audio heartbeat every ~200ms) must not turn into a DB write storm — heartbeats inside
 * this window are coalesced in-memory and dropped. Mirrors the `SetSettingDebounced` philosophy.
 */
const HEARTBEAT_MIN_WRITE_INTERVAL_MS = 3_000;

/** Maximum preview characters included in a warning when a post-startup context note is dropped. */
const DROPPED_NOTE_PREVIEW_CHARS = 80;

/**
 * Normalized session ID → the close running for it in this process. Two closes of one session can overlap: the
 * page-close beacon lands while the End mutation's close is still in flight, a host closes the session on `pagehide`
 * as well, or the janitor sweeps a session its user is closing. Both would load the row as `Active` before either
 * saves, so both would finalize the observability runs, notify the channel plugins and write the returning-visitor
 * recap, and the later save would overwrite `CloseReason`/`ClosedAt`. A later caller joins the running close instead.
 *
 * Module scope, not an instance field: every resolver and the janitor construct their own `SessionManager`, and the
 * overlapping closes arrive through different ones. Entries are removed when their close settles, so the map holds
 * only closes in flight. Closes on two host instances can still overlap; the `Status === 'Closed'` check covers a
 * close that finished first, and only a conditional UPDATE (`WHERE Status <> 'Closed'`) would close the window fully.
 */
const inFlightSessionCloses = new Map<string, Promise<boolean>>();

/** Optional controls for {@link SessionManager.CloseSession}. */
export interface CloseSessionOptions {
    /** When true, skips generating a returning-visitor recap note (e.g. when ownership verification failed). */
    skipRecap?: boolean;
}

/**
 * Server-side lifecycle manager for `AIAgentSession` **records** (not the media/socket transport —
 * that arrives in P5). Stateless with respect to the caller: every method takes the request's
 * `contextUser` and request-scoped `IMetadataProvider` so all entity operations run under the
 * correct identity/provider and never pin the process-global provider.
 *
 * The only in-memory state it holds is a small per-session last-heartbeat-write timestamp cache used
 * purely to coalesce {@link Heartbeat} writes (see {@link heartbeatLastWrite} for why it's bounded),
 * plus the injected {@link RealtimeClientSessionService} used by {@link finalizeObservabilityRuns}; it
 * carries no user or provider state across calls.
 *
 * Responsibilities:
 * - **Create** — authorize (`CanRun`), optionally mint a Conversation, persist an `Active` session.
 * - **Close** — terminal transition; disconnect channels; idempotent.
 * - **Heartbeat** — coalesced `LastActiveAt` bump; reactivates `Idle → Active`.
 * - **MarkIdle** — `Active → Idle` transition when the last channel goes quiet.
 *
 * @remarks
 * P5 will extend {@link CloseSession} to also abort any in-flight `AIAgentRun` (via its cancellation
 * token) and call `ClientToolRequestManager.ClearSession(...)`; those resources don't exist yet at
 * this layer, so close here only reconciles the durable record + channel rows.
 */
export class SessionManager {
    /**
     * session ID (lowercased) → epoch ms of its last persisted `LastActiveAt` write. Written by
     * {@link persistHeartbeat}, read by {@link heartbeatWriteDue}/{@link shouldForceWrite}, and
     * normally deleted by {@link CloseSession}. Bounded with `MJLruCache` (rather than a plain `Map`)
     * for the same reason as `RealtimeClientSessionService.promptRunWriteChains`: `SessionManager` is
     * constructed fresh by every resolver that needs one (`AgentSessionResolver`,
     * `RealtimeClientSessionResolver`, `RealtimeBridgeResolver`) plus `SessionJanitor`'s own instance,
     * so each is itself a process-lifetime singleton with its own copy of this map. A session's
     * heartbeats land through one resolver's instance, but the overwhelmingly common close path — a
     * crashed tab, a dropped connection, any disconnect that never round-trips an explicit close
     * mutation — is reconciled by `SessionJanitor`'s staleness/shutdown sweeps through ITS OWN
     * `SessionManager`, which never touches the originating instance's map. The TTL/maxSize eviction
     * here is what keeps that scenario bounded instead of an unbounded per-instance leak.
     */
    private readonly heartbeatLastWrite = new MJLruCache<string, number>({
        maxSize: 5_000,
        ttlMs: 4 * 60 * 60 * 1000, // 4h backstop — generous vs. the janitor's 15m staleness threshold
    });

    /**
     * The {@link RealtimeClientSessionService} used to finalize a closing session's co-agent
     * observability runs (see {@link finalizeObservabilityRuns}). Defaults to a fresh instance for
     * callers that don't own a shared one (e.g. `SessionJanitor`, telephony services) — but a caller
     * that itself created the co-agent's `AIPromptRun` writes through its OWN `RealtimeClientSessionService`
     * (currently only `RealtimeClientSessionResolver`) MUST pass that same instance here. Otherwise
     * finalize's internal per-run write-chain cleanup runs against a different object than the one that
     * accumulated the chain, silently no-op'ing on the live instance (see the constructor param doc).
     */
    private readonly realtimeClientSessionService: RealtimeClientSessionService;

    /** Checks the run ids read from a session's owner-editable `Config_` before they are used. */
    private readonly runIDVerifier = new SessionRunIDVerifier();

    /**
     * @param realtimeClientSessionService The shared {@link RealtimeClientSessionService} instance to
     *   finalize observability runs through. Pass the SAME instance your resolver/service used to create
     *   and write to the session's co-agent `AIAgentRun`/`AIPromptRun` (e.g.
     *   `RealtimeClientSessionResolver`'s own field) so `CloseSession` can correctly clean up that
     *   instance's per-run state. Omit only when this `SessionManager` never closes a client-direct
     *   voice session it also originated observability writes for.
     */
    constructor(realtimeClientSessionService?: RealtimeClientSessionService) {
        this.realtimeClientSessionService = realtimeClientSessionService ?? new RealtimeClientSessionService();
    }

    /**
     * Authorize and create a new session. Flow:
     * 1. `CanRun` check on the agent — denied → {@link SessionAuthorizationError}, no row written.
     * 2. Resolve the conversation (use the supplied one, or create+link a fresh Conversation). An anonymous
     *    caller may only supply a conversation stamped with its own scope identity.
     * 3. Persist the `AIAgentSession` as `Active`, stamped with this host and `LastActiveAt = now`.
     *
     * @returns the saved {@link MJAIAgentSessionEntity}.
     * @throws {SessionAuthorizationError} when the user may not run the agent, or an anonymous caller supplies a
     *   conversation that is not its own.
     * @throws {Error} when conversation creation or session save fails.
     */
    public async CreateSession(
        input: CreateSessionInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MJAIAgentSessionEntity> {
        await this.assertCanRun(input.agentID, contextUser);
        // F-03: Validate conversationID and lastSessionID ownership for ALL non-system callers
        // (named users as well as anonymous/widget guests), not only IsMagicLinkAnonymous.
        if (input.conversationID && !input.conversationOwnershipVerified) {
            await this.assertCallerOwnsConversation(input.conversationID, contextUser, provider);
        }
        if (input.lastSessionID) {
            await this.assertCallerOwnsLastSession(input.lastSessionID, contextUser, provider);
        }

        const conversationID = input.conversationID
            ?? await this.createConversation(input, contextUser, provider);

        const session = await this.persistNewSession(input, conversationID, contextUser, provider);
        await this.notifyChannelPluginsSessionStarted(
            session,
            contextUser,
            provider,
            input.CollectInitialContextNotes === true,
        );
        return session;
    }

    /**
     * Close a session (terminal). Sets `Status = 'Closed'` + `ClosedAt = now` + `CloseReason`, then
     * disconnects all of its channel rows. Idempotent: closing an already-`Closed` session is a
     * no-op that returns `true` (and never overwrites the original `CloseReason`). A
     * missing/unloadable session returns `false`.
     *
     * @param closeReason Why the session is being closed. **Defaults to `'Explicit'`** so existing
     *   call sites (the user-initiated close mutations) stamp the common case without modification;
     *   background callers (janitor sweeps, shutdown drain, error teardowns) must pass their reason
     *   explicitly. `NULL` rows remain only for legacy data closed before the column existed.
     *   A `'TimeLimit'` is verified against the session's stored deadline ({@link VerifyTimeLimitClaim}); a claim the
     *   deadline does not back is recorded as `'Explicit'` and logged, never refused.
     *
     * Overlapping calls for one session ID in this process share one close (see {@link inFlightSessionCloses}): a later
     * caller gets the running close's result, keeps its reason, and does no close work of its own.
     *
     * @remarks P5 adds in-flight-run abort + `ClientToolRequestManager.ClearSession` here.
     */
    public async CloseSession(
        agentSessionID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        closeReason: SessionCloseReason = 'Explicit',
        preloadedChannels?: MJAIAgentSessionChannelEntity[],
        closeOptions?: CloseSessionOptions,
    ): Promise<boolean> {
        const key = NormalizeUUID(agentSessionID);
        const inFlight = inFlightSessionCloses.get(key);
        if (inFlight) {
            return inFlight;
        }
        const close = this.closeSessionOnce(agentSessionID, contextUser, provider, closeReason, preloadedChannels, closeOptions);
        inFlightSessionCloses.set(key, close);
        try {
            return await close;
        } finally {
            inFlightSessionCloses.delete(key);
        }
    }

    /** The close work behind {@link CloseSession}; runs once per overlapping set of calls for a session ID. */
    private async closeSessionOnce(
        agentSessionID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        closeReason: SessionCloseReason,
        preloadedChannels: MJAIAgentSessionChannelEntity[] | undefined,
        closeOptions?: CloseSessionOptions,
    ): Promise<boolean> {
        const session = await this.loadSession(agentSessionID, contextUser, provider);
        if (!session) {
            return false;
        }
        this.heartbeatLastWrite.Delete(agentSessionID.toLowerCase());

        if (session.Status === 'Closed') {
            this.deleteMintSnapshotBestEffort(agentSessionID);
            // Idempotent — already terminal. Still notify the channel-plugin host so a session
            // whose plugin instances live in THIS process is cleaned up even when another host
            // instance won the close race (the host no-ops for sessions it doesn't hold).
            await this.notifyChannelPluginsSessionClosed(agentSessionID, session.CloseReason ?? null);
            return true;
        }

        // Verified once: the stamped reason and the plugin notification must agree, so a client's unbacked claim steers neither.
        const verifiedReason = this.verifiedCloseReason(session, closeReason);
        const closed = await this.markSessionClosed(session, verifiedReason);
        if (!closed) {
            return false;
        }
        this.deleteMintSnapshotBestEffort(agentSessionID);
        if (session.RecordingStartedAt) {
            // A client-direct recording is assembled only after the grace period while its call is open
            // (a hidden tab must not rewrite recording.wav on every switch; see RealtimeRecordingHandler).
            // The call has ended now, so assemble it right away. The ledger's claim arbitrates instances,
            // and a recording with nothing to assemble (none, or server-bridged) is simply not claimable.
            RecordingAssemblyScheduler.Instance.ScheduleAssembly(agentSessionID, 0, false);
        }
        await this.disconnectChannels(agentSessionID, contextUser, provider, preloadedChannels);
        await this.finalizeObservabilityRuns(session, contextUser, provider);
        await this.notifyChannelPluginsSessionClosed(agentSessionID, verifiedReason);
        // Returning-visitor recap (RV2): if this session's conversation is returning-visitor-enabled,
        // summarize it into an Active memory note so the visitor's next session opens with prior context.
        // F-03: Thread session.UserID as ExpectedOwnerUserId (and honor closeOptions.skipRecap) so a
        // system-user close can never summarize another user's private conversation.
        if (!closeOptions?.skipRecap) {
            await WriteReturningVisitorRecap(session.ConversationID, session.AgentID, contextUser, provider, undefined, {
                ExpectedOwnerUserId: session.UserID,
            });
        }
        return true;
    }

    /** Evicts any cached client-session mint snapshot for `agentSessionID`; best-effort so cleanup never blocks close. */
    private deleteMintSnapshotBestEffort(agentSessionID: string): void {
        try {
            RealtimeMintSnapshotRegistry.Instance.Delete(agentSessionID);
        } catch (err) {
            LogError(
                `SessionManager.CloseSession: failed to delete mint snapshot for ${agentSessionID}: ${
                    err instanceof Error ? err.message : String(err)
                }`,
            );
        }
    }

    /**
     * Returns the reason to stamp: a `'TimeLimit'` claim the session's stored deadline does not back becomes
     * `'Explicit'` (logged with the stored deadline); every other reason passes through.
     */
    private verifiedCloseReason(session: MJAIAgentSessionEntity, closeReason: SessionCloseReason): SessionCloseReason {
        if (closeReason !== 'TimeLimit') {
            return closeReason;
        }
        const verified = VerifyTimeLimitClaim(session, Date.now());
        if (verified === 'Explicit') {
            const deadlineMs = ParseSessionDeadlineMs(session.Config_);
            LogStatus(
                `SessionManager.CloseSession: TimeLimit claim for session ${session.ID} not backed by its stored deadline ` +
                    `(${deadlineMs === null ? 'none stored' : new Date(deadlineMs).toISOString()}); closing as Explicit.`,
            );
        }
        return verified;
    }

    /**
     * Closes a session that was created for one bridged agent (a bot in a meeting room) once that agent's bridge has
     * ended, whatever ended it: the agent was stopped, the meeting was ended, everyone left, the model session was lost.
     * Without this the session stays `Active` until the janitor's staleness sweep closes it, 15 minutes or more later.
     *
     * The close is {@link CloseSession}, the one the janitor runs, with the bridge's reason: `Explicit` for a stop, an
     * ended meeting or an emptied room (`HostEnded`), otherwise the bridge's own (`Error`, `Janitor`, `Shutdown`). A
     * session already closed (by the janitor, or by its user) keeps its reason.
     *
     * Never throws: it runs as the bridge's end-of-session bookkeeping. A failure is logged and leaves the session to the
     * janitor, as before.
     *
     * @param agentSessionID The session created for the bridged agent.
     * @param reason Why the bridge ended.
     * @param contextUser The user the session was created for.
     * @param provider The metadata provider the session was created through.
     * @returns `true` when the session is (or already was) closed.
     */
    public async CloseSessionForEndedBridge(
        agentSessionID: string,
        reason: BridgeDisconnectReason,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<boolean> {
        try {
            return await this.CloseSession(agentSessionID, contextUser, provider, sessionCloseReasonForBridgeEnd(reason));
        } catch (e) {
            LogError(
                `SessionManager.CloseSessionForEndedBridge could not close agent session ${agentSessionID} after its bridge ended ` +
                    `(${reason}); the janitor will: ${e instanceof Error ? e.message : String(e)}`,
            );
            return false;
        }
    }

    /**
     * Closes a session that was created for one agent's time in a room when that agent failed to start: its model session
     * could not open, the bot's token could not be minted, the bridge did not start. The agent never joined, so no
     * end-of-session hook will close the session; without this it stays `Active` until the janitor's staleness sweep.
     *
     * The close is {@link CloseSession} with reason `Error`. A session already closed keeps its reason.
     *
     * Never throws: it runs while the caller handles the failed start, whose error is the one the caller reports. A failure
     * is logged and leaves the session to the janitor.
     *
     * @param agentSessionID The session created for the agent.
     * @param contextUser The user the session was created for.
     * @param provider The metadata provider the session was created through.
     * @returns `true` when the session is (or already was) closed.
     */
    public async CloseSessionForFailedStart(agentSessionID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<boolean> {
        try {
            return await this.CloseSession(agentSessionID, contextUser, provider, 'Error');
        } catch (e) {
            LogError(
                `SessionManager.CloseSessionForFailedStart could not close agent session ${agentSessionID} after its agent failed ` +
                    `to start; the janitor will: ${e instanceof Error ? e.message : String(e)}`,
            );
            return false;
        }
    }

    /**
     * Notifies the server-side channel-plugin host that a session started, so it can resolve the
     * ACTIVE `MJ: AI Agent Channels` rows' `ServerPluginClass` plugins (one fresh instance per
     * channel, per session) and fire their start hooks. Strictly best-effort: the host itself
     * never throws, and this guard makes session creation immune to any plugin-layer surprise.
     */
    private async notifyChannelPluginsSessionStarted(
        session: MJAIAgentSessionEntity,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        collectInitialContextNotes: boolean,
    ): Promise<void> {
        // When the caller opted in to collecting startup notes (client-direct mint), wire a
        // startup-window-only sink so RealtimeChannelServerHost captures per-channel notes during
        // OnSessionStarted. Once startup finishes, any post-startup call warns loudly rather than
        // silently accepting notes that no live model connection is listening to. When the caller
        // did NOT opt in (bridged/telephony/meeting/generic sessions), omit SendContextNote so
        // plugins never mistake a dead collector for a live sink and plugins like MediaChannelServer
        // emit their own missing-sink diagnostic warning.
        let startupWindowOpen = collectInitialContextNotes;
        const startupSink = collectInitialContextNotes
            ? (text: string, _options?: RealtimeContextNoteOptions): void => {
                  if (startupWindowOpen) {
                      return;
                  }
                  const trimmed = text?.trim() ?? '';
                  const preview = trimmed.slice(0, DROPPED_NOTE_PREVIEW_CHARS);
                  LogWarning(
                      `[SessionManager] Server channel emitted a context note for session ${session.ID} ` +
                          `(agent ${session.AgentID}) after startup collection ended — no live SendContextNote sink ` +
                          `is wired for post-startup delivery (note dropped${preview ? `: "${preview}"` : ''}).`,
                      'Realtime',
                  );
              }
            : undefined;
        try {
            await RealtimeChannelServerHost.Instance.OnSessionStarted(
                {
                    AgentSessionID: session.ID,
                    AgentID: session.AgentID,
                    UserID: session.UserID,
                    ConversationID: session.ConversationID ?? null,
                    // Hand the verbatim per-session config blob to data-aware channels (e.g. the Media
                    // channel reads a per-session mediaCollectionID override from it). Opaque here.
                    AgentSessionConfig: session.Config_ ?? null,
                    ...(startupSink ? { SendContextNote: startupSink } : {}),
                },
                contextUser,
                provider,
            );
        } catch (e) {
            LogError(`SessionManager.notifyChannelPluginsSessionStarted failed: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
            startupWindowOpen = false;
        }
    }

    /**
     * Notifies the server-side channel-plugin host that a session closed (fires each plugin's
     * `OnSessionClosed` hook and schedules disposal). Invoked from EVERY close provenance —
     * explicit hang-up, janitor sweeps, shutdown drain, and error teardowns all funnel through
     * {@link CloseSession}. Strictly best-effort, same posture as the start notification.
     */
    private async notifyChannelPluginsSessionClosed(
        agentSessionID: string,
        closeReason: SessionCloseReason | null,
    ): Promise<void> {
        try {
            await RealtimeChannelServerHost.Instance.OnSessionClosed(agentSessionID, closeReason);
        } catch (e) {
            LogError(`SessionManager.notifyChannelPluginsSessionClosed failed: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /**
     * Finalizes the co-agent observability runs a realtime voice session stored in its `Config_`
     * (see `RealtimeClientSessionResolver`). Only run ids that are records of the session are
     * finalized, because the owner can edit `Config_`. No-op when none remain. Tolerant: a
     * malformed config or a finalize failure is swallowed so it can never break session close.
     */
    private async finalizeObservabilityRuns(
        session: MJAIAgentSessionEntity,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> {
        const claimed = this.parseSessionRunConfig(session.Config_);
        if (!claimed.CoAgentRunID && !claimed.PromptRunID && !claimed.CoAgentRunStepID) {
            return;
        }
        try {
            // SCOPED-ANONYMOUS ELEVATION (issue #3371): the runs were CREATED under the system user
            // for a scoped anonymous session, so an owner-initiated (or error) close must finalize
            // under it too — the caller's role holds no grants on the AI run entities. Janitor and
            // shutdown sweeps already close as the system user and pass through unchanged.
            const runUser = ResolveScopedAnonymousRunUser(contextUser);
            const runIDs = await this.runIDVerifier.Verify(session.ID, claimed, runUser, provider);
            if (!runIDs.CoAgentRunID && !runIDs.PromptRunID && !runIDs.CoAgentRunStepID) {
                return;
            }
            await this.realtimeClientSessionService.FinalizeCoAgentRun(
                runIDs.CoAgentRunID ?? null,
                runIDs.PromptRunID ?? null,
                runUser,
                provider,
                true,
                runIDs.CoAgentRunStepID ?? null,
            );
        } catch (e) {
            LogError(`SessionManager.finalizeObservabilityRuns failed: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /** Parses the session's `Config_` for observability run ids; returns none on any error. */
    private parseSessionRunConfig(raw: string | null): SessionRunIDs {
        if (!raw) {
            return {};
        }
        try {
            const parsed = JSON.parse(raw) as { coAgentRunID?: unknown; promptRunID?: unknown; coAgentRunStepID?: unknown };
            return {
                CoAgentRunID: typeof parsed.coAgentRunID === 'string' ? parsed.coAgentRunID : undefined,
                PromptRunID: typeof parsed.promptRunID === 'string' ? parsed.promptRunID : undefined,
                CoAgentRunStepID: typeof parsed.coAgentRunStepID === 'string' ? parsed.coAgentRunStepID : undefined,
            };
        } catch {
            return {};
        }
    }

    /** The session's co-agent run id from its `Config_`, when it is a run of the session. */
    private async verifiedCoAgentRunID(
        session: MJAIAgentSessionEntity,
        runUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string | undefined> {
        const { CoAgentRunID } = this.parseSessionRunConfig(session.Config_);
        if (!CoAgentRunID) {
            return undefined;
        }
        return (await this.runIDVerifier.Verify(session.ID, { CoAgentRunID }, runUser, provider)).CoAgentRunID;
    }

    /**
     * Record activity on a session. Coalesces persisted writes so at most one `LastActiveAt` update
     * lands per session per {@link HEARTBEAT_MIN_WRITE_INTERVAL_MS}; intervening calls return `true`
     * without touching the DB. Reactivates an `Idle` session to `Active`. A `Closed` session is not
     * reactivated (returns `false`).
     */
    public async Heartbeat(
        agentSessionID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<boolean> {
        const key = agentSessionID.toLowerCase();
        const reactivating = this.shouldForceWrite(key, provider);
        if (!reactivating && !this.heartbeatWriteDue(key)) {
            return true; // coalesced — skip the DB round-trip
        }
        return this.persistHeartbeat(agentSessionID, contextUser, provider);
    }

    /**
     * Transition an `Active` session to `Idle` (e.g. when its last channel disconnects). No-op when
     * the session is already `Idle` or `Closed`. Returns `true` on success / no-op-needed.
     */
    public async MarkIdle(
        agentSessionID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<boolean> {
        const session = await this.loadSession(agentSessionID, contextUser, provider);
        if (!session) {
            return false;
        }
        if (session.Status !== 'Active') {
            return true; // only Active → Idle is meaningful
        }
        session.Status = 'Idle';
        return this.saveOrLog(session, 'MarkIdle');
    }

    // ----- internals -------------------------------------------------------------------------

    /**
     * F-03: Throws {@link SessionAuthorizationError} unless the non-system caller owns the conversation
     * it wants to bind a new session to.
     * - Anonymous callers must match the conversation's `ExternalID` against their scope identity.
     * - Named callers must load the conversation through their own RLS and match `conversation.UserID === contextUser.ID`
     *   (plus `ExternalID === scopeIdentity` when the named caller carries a resource scope).
     */
    private async assertCallerOwnsConversation(conversationID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<void> {
        if (IsOwnerOrSystemUser(contextUser)) {
            return;
        }
        if (contextUser.IsMagicLinkAnonymous) {
            await this.assertAnonymousOwnsConversation(conversationID, contextUser, provider);
            return;
        }
        const conversation = await provider.GetEntityObject<MJConversationEntity>(CONVERSATION_ENTITY, contextUser);
        const loaded = await conversation.Load(conversationID);
        const scopeIdentity = ResolveSessionScopeIdentity(contextUser);
        const ownerMatches = Boolean(conversation.UserID && UUIDsEqual(conversation.UserID, contextUser.ID));
        const scopeMatches = !scopeIdentity || conversation.ExternalID === scopeIdentity;
        if (!loaded || !ownerMatches || !scopeMatches) {
            LogError(
                `SessionManager.CreateSession: refused user ${contextUser.ID} binding a session to conversation ${conversationID} (${loaded ? 'not owned by caller' : 'not readable'}).`
            );
            throw new SessionAuthorizationError('Not authorized to start a session on this conversation.');
        }
    }

    /**
     * F-03: Throws {@link SessionAuthorizationError} unless the non-system caller owns the prior
     * session named by `lastSessionID` (and, for anonymous/scoped callers, owns its conversation scope).
     */
    private async assertCallerOwnsLastSession(lastSessionID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<void> {
        if (IsOwnerOrSystemUser(contextUser)) {
            return;
        }
        const priorSession = await provider.GetEntityObject<MJAIAgentSessionEntity>(SESSION_ENTITY, contextUser);
        const loaded = await priorSession.Load(lastSessionID);
        const ownerMatches = Boolean(priorSession.UserID && UUIDsEqual(priorSession.UserID, contextUser.ID));
        if (!loaded || !ownerMatches) {
            LogError(
                `SessionManager.CreateSession: refused user ${contextUser.ID} chaining lastSessionID ${lastSessionID} (${loaded ? 'not owned by caller' : 'not readable'}).`
            );
            throw new SessionAuthorizationError('Not authorized to resume from this prior session.');
        }
        const scopeIdentity = ResolveSessionScopeIdentity(contextUser);
        if (contextUser.IsMagicLinkAnonymous || scopeIdentity) {
            if (!priorSession.ConversationID) {
                LogError(
                    `SessionManager.CreateSession: refused scoped/anonymous user ${contextUser.ID} chaining lastSessionID ${lastSessionID} without a conversation scope.`
                );
                throw new SessionAuthorizationError('Not authorized to resume from this prior session.');
            }
            await this.assertCallerOwnsConversation(priorSession.ConversationID, contextUser, provider);
        }
    }

    /**
     * Throws {@link SessionAuthorizationError} unless the anonymous caller owns the conversation it wants to bind a
     * new session to: the conversation, read as the caller, loads, and its `ExternalID` equals the caller's scope
     * identity ({@link ResolveSessionScopeIdentity}). A caller with no scope identity is refused. Every anonymous
     * visitor shares one Anonymous user, so row-level security alone may let one visitor read another's
     * conversation; without this check the new session row and its relays would point into that conversation.
     */
    private async assertAnonymousOwnsConversation(conversationID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<void> {
        const conversation = await provider.GetEntityObject<MJConversationEntity>(CONVERSATION_ENTITY, contextUser);
        const loaded = await conversation.Load(conversationID);
        const scopeIdentity = ResolveSessionScopeIdentity(contextUser);
        if (!loaded || !scopeIdentity || conversation.ExternalID !== scopeIdentity) {
            LogError(`SessionManager.CreateSession: refused anonymous user ${contextUser.ID} binding a session to conversation ${conversationID} (${loaded ? 'not its own' : 'not readable'}).`);
            throw new SessionAuthorizationError('Not authorized to start a session on this conversation.');
        }
    }

    /** Throws {@link SessionAuthorizationError} unless the user has `CanRun` on the agent. */
    private async assertCanRun(agentID: string, contextUser: UserInfo): Promise<void> {
        const canRun = await AIAgentPermissionHelper.HasPermission(agentID, contextUser, 'run');
        if (!canRun) {
            throw new SessionAuthorizationError(
                `User ${contextUser.Email} is not permitted to open a session for agent ${agentID}`,
            );
        }
    }

    /** Creates and links a new Conversation for the session, returning its ID. */
    private async createConversation(
        input: CreateSessionInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string> {
        const conversation = await provider.GetEntityObject<MJConversationEntity>(CONVERSATION_ENTITY, contextUser);
        conversation.NewRecord();
        conversation.UserID = input.userID;
        conversation.Name = 'Agent Session';
        // Stamp the scope identity AuthorizeSessionAccess compares against (one rule, one place:
        // ResolveSessionScopeIdentity) — the token's resource scope when it has one, else an anonymous
        // visitor's mj_sid. This isolates anonymous visitors that share the Anonymous UserID, and keeps
        // the {{ScopeResourceID}} RLS filters matching the visitor's own rows. No-op for unscoped named principals.
        const scopeIdentity = ResolveSessionScopeIdentity(contextUser);
        if (scopeIdentity) {
            conversation.ExternalID = scopeIdentity;
        }

        // Returning-visitor memory (RV1/RV2/RV4) for the VOICE path: the widget guest token carries the
        // resolved VisitorKey / prior-conversation / linked identity (surfaced on ReturningVisitorContext),
        // so a server-created voice conversation gets the same anchor the text path stamps client-side.
        // The resolved counterparty reuses the existing polymorphic LinkedEntityID/LinkedRecordID pair.
        // Absent for non-widget sessions and widgets with returning-visitor memory off — a no-op default.
        const visitor = contextUser.ReturningVisitorContext;
        if (visitor?.VisitorKey) {
            conversation.VisitorKey = visitor.VisitorKey;
            if (visitor.LastConversationID) {
                conversation.LastConversationID = visitor.LastConversationID;
            }
            if (visitor.LinkedEntityID && visitor.LinkedRecordID) {
                conversation.LinkedEntityID = visitor.LinkedEntityID;
                conversation.LinkedRecordID = visitor.LinkedRecordID;
            }
        }

        const saved = await conversation.Save();
        if (!saved) {
            throw new Error(
                `Failed to create Conversation for agent session: ${conversation.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        return conversation.ID;
    }

    /** Persists the new session row as `Active` and returns the saved entity. */
    private async persistNewSession(
        input: CreateSessionInput,
        conversationID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MJAIAgentSessionEntity> {
        const session = await provider.GetEntityObject<MJAIAgentSessionEntity>(SESSION_ENTITY, contextUser);
        session.NewRecord();
        session.AgentID = input.agentID;
        session.UserID = input.userID;
        session.Status = 'Active';
        session.ConversationID = conversationID;
        session.LastSessionID = input.lastSessionID ?? null;
        session.HostInstanceID = GetHostInstanceID();
        session.Config_ = input.config ?? null;
        session.LastActiveAt = new Date();
        // Mirror the conversation's resolved counterparty onto the session's own polymorphic pair, so a
        // session carries its linked identity directly (parallels Conversation.LinkedEntityID/RecordID).
        // Sourced from the same widget visitor context; a no-op for non-widget / anonymous sessions.
        const visitor = contextUser.ReturningVisitorContext;
        if (visitor?.LinkedEntityID && visitor.LinkedRecordID) {
            session.LinkedEntityID = visitor.LinkedEntityID;
            session.LinkedRecordID = visitor.LinkedRecordID;
        }

        const saved = await session.Save();
        if (!saved) {
            throw new Error(
                `Failed to create agent session: ${session.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        return session;
    }

    /**
     * Loads a session entity by ID, returning null when it cannot be loaded. The lifecycle saves that
     * follow cannot write back the recording ledger's columns: those have `AllowUpdateAPI=0`, so they are
     * not parameters of `spUpdateAIAgentSession` (#5294, #6010).
     */
    private async loadSession(
        agentSessionID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MJAIAgentSessionEntity | null> {
        const session = await provider.GetEntityObject<MJAIAgentSessionEntity>(SESSION_ENTITY, contextUser);
        const loaded = await session.Load(agentSessionID);
        return loaded ? session : null;
    }

    /** Sets `Closed` + `ClosedAt` + `CloseReason` and saves. Returns the save result. */
    private async markSessionClosed(
        session: MJAIAgentSessionEntity,
        closeReason: SessionCloseReason,
    ): Promise<boolean> {
        session.Status = 'Closed';
        session.ClosedAt = new Date();
        session.CloseReason = closeReason;
        // The session entity refuses a server-only CloseReason from an untrusted save; this is the server's own
        // (already verified) close, so it saves inside the trusted session-write scope.
        return RunWithTrustedSessionConfigWrites(() => this.saveOrLog(session, 'CloseSession'));
    }

    /** Marks every channel row of the session `Disconnected` (with `DisconnectedAt`), if not already. */
    private async disconnectChannels(
        agentSessionID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        preloadedChannels?: MJAIAgentSessionChannelEntity[],
    ): Promise<void> {
        // Sweep callers (the janitor) close a whole page of sessions at once and pre-load every
        // session's channels in ONE batched query (see LoadActiveChannelsBySession), passing this
        // session's slice here to avoid an N+1 channel read (one RunView per closing session).
        // Every other close path passes nothing and reads just this session's channels.
        const channels = preloadedChannels
            ?? await this.loadActiveChannels([agentSessionID], contextUser, provider);
        const now = new Date();
        for (const channel of channels) {
            channel.Status = 'Disconnected';
            channel.DisconnectedAt = now;
            await this.saveOrLog(channel, 'disconnectChannels');
        }
    }

    /**
     * Loads the non-Disconnected channels for one or more sessions in a SINGLE RunView
     * (`AgentSessionID IN (...)`). Session IDs are server-generated GUIDs (never user input), so
     * inline interpolation carries no injection risk. Returns [] on empty input or load failure.
     */
    private async loadActiveChannels(
        sessionIDs: string[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MJAIAgentSessionChannelEntity[]> {
        if (sessionIDs.length === 0) {
            return [];
        }
        const inList = sessionIDs.map(id => `'${id}'`).join(',');
        const rv = RunView.FromMetadataProvider(provider);
        const result = await rv.RunView<MJAIAgentSessionChannelEntity>({
            EntityName: SESSION_CHANNEL_ENTITY,
            ExtraFilter: `AgentSessionID IN (${inList}) AND Status <> 'Disconnected'`,
            ResultType: 'entity_object',
        }, contextUser);
        if (!result.Success) {
            LogError(`SessionManager.loadActiveChannels failed to load channels: ${result.ErrorMessage}`);
            return [];
        }
        return result.Results;
    }

    /**
     * Batch-loads active channels for many sessions at once and groups them by AgentSessionID
     * (lowercased), so a sweep can disconnect a whole page of sessions with ONE query instead of
     * one-per-session. Sessions with no active channels are absent from the map (callers default
     * to []). Pass each session's slice to {@link CloseSession}'s `preloadedChannels`.
     */
    public async LoadActiveChannelsBySession(
        sessionIDs: string[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<Map<string, MJAIAgentSessionChannelEntity[]>> {
        const channels = await this.loadActiveChannels(sessionIDs, contextUser, provider);
        const bySession = new Map<string, MJAIAgentSessionChannelEntity[]>();
        for (const channel of channels) {
            const key = String(channel.AgentSessionID).toLowerCase();
            const list = bySession.get(key);
            if (list) {
                list.push(channel);
            } else {
                bySession.set(key, [channel]);
            }
        }
        return bySession;
    }

    /** True once the per-session coalescing window has elapsed since the last persisted write. */
    private heartbeatWriteDue(key: string): boolean {
        const last = this.heartbeatLastWrite.Get(key);
        return last == null || (Date.now() - last) >= HEARTBEAT_MIN_WRITE_INTERVAL_MS;
    }

    /**
     * Whether this heartbeat must write regardless of the coalescing window. We force a write the
     * first time we see a session (no cached timestamp) so an `Idle → Active` reactivation is never
     * swallowed by coalescing.
     */
    private shouldForceWrite(key: string, _provider: IMetadataProvider): boolean {
        return !this.heartbeatLastWrite.Has(key);
    }

    /** Loads, bumps `LastActiveAt`, reactivates `Idle → Active`, saves, and records the write time. */
    private async persistHeartbeat(
        agentSessionID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<boolean> {
        const session = await this.loadSession(agentSessionID, contextUser, provider);
        if (!session || session.Status === 'Closed') {
            return false;
        }
        session.LastActiveAt = new Date();
        if (session.Status === 'Idle') {
            session.Status = 'Active';
        }
        const saved = await this.saveOrLog(session, 'Heartbeat');
        if (saved) {
            this.heartbeatLastWrite.Set(agentSessionID.toLowerCase(), Date.now());
            // A live session keeps its co-agent run live too — on whichever instance gets its heartbeats —
            // or the agent-run watchdog force-fails the run mid-call. Same elevation as the finalize path.
            const runUser = ResolveScopedAnonymousRunUser(contextUser);
            this.realtimeClientSessionService.KeepCoAgentRunAlive(
                await this.verifiedCoAgentRunID(session, runUser, provider),
                provider,
                runUser,
            );
        }
        return saved;
    }

    /** Saves an entity, logging `CompleteMessage` on failure. Returns the boolean save result. */
    private async saveOrLog(
        entity: MJAIAgentSessionEntity | MJAIAgentSessionChannelEntity,
        op: string,
    ): Promise<boolean> {
        const saved = await entity.Save();
        if (!saved) {
            LogError(`SessionManager.${op} save failed: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        return saved;
    }
}
