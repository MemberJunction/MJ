/**
 * @module agent/agent-session-lease
 *
 * `AgentSessionLease` — liveness before recovery (D5-38, D5-43). A Model Development Agent session can be continued by
 * two runs at once (a dashboard approval's `resumeAgent` and a chat turn). A run is **live** when it is `Running` and its
 * newest heartbeat (`LastHeartbeatAt`, stamped every 30 s; stale runs are force-failed by `AgentRunWatchdog`), or its
 * `StartedAt` while no heartbeat has been stamped yet, is younger than {@link AgentSessionLease.STALE_AFTER_MINUTES},
 * measured on the database clock (`DbNow` from the session lock Query), never this process's clock.
 *
 * A run's first turn takes the session lock (`Predictive Studio: Lock Agent Session`, through `PublishLocks`' retry,
 * inside `ProviderTransactions.Run`). Under it, a live sibling run of the session that started first (by `StartedAt`,
 * then ID) holds the session: the run replies `session-busy` and runs nothing. The rule needs no write, so two runs that
 * start together both see each other and exactly one proceeds.
 */
import { RunView, type IMetadataProvider } from '@memberjunction/core';
import type { MJAIAgentRunEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';

import { PublishLocks, SYSTEM_CLOCK, type GateClock } from '../registry/publish-locks';
import { ProviderTransactions } from '../registry/provider-transactions';
import type { RegistryContext } from '../registry/registry-context';

/** The run columns liveness reads. */
export type LivenessRun = Pick<MJAIAgentRunEntity, 'Status' | 'LastHeartbeatAt' | 'StartedAt'>;

/** A sibling run that holds the session. */
export type SessionBusy = { readonly kind: 'session-busy'; readonly liveRunId: string };  // case-violation-ok-legacy-back-compat: refusal JSON shape

/** The session a turn continues: the run taking the turn and every run of the session. */
export interface SessionLockOptions {
  /** The run taking its first turn. */
  readonly CurrentRunID: string;
  /** Every run of the session (the `LastRunID` walk), the session run included. */
  readonly SessionRunIDs: readonly string[];
  /** The clock the lock wait sleeps on (tests pass a fake); liveness never reads it. */
  readonly Clock?: GateClock;
  /**
   * The conversation of the run taking the turn. With {@link AgentID}, the agent's `Running` runs in it count as
   * siblings too: a chat turn has no `LastRunID`, so a live claiming chat turn, or a concurrent chat turn, is reached
   * only through the conversation (F-002).
   */
  readonly ConversationID?: string | null;
  /** The agent whose runs in {@link ConversationID} are siblings. */
  readonly AgentID?: string;
}

/** Thrown when the session lock is not acquired within the lock wait. */
export class AgentSessionLockTimeoutError extends Error {
  constructor(public readonly SessionRunID: string, public readonly Attempts: number, public readonly LastError: string) {
    super(`Predictive Studio: the lock of agent session ${SessionRunID} was not acquired after ${Attempts} attempts (${LastError})`);
    this.name = 'AgentSessionLockTimeoutError';
  }
}

/** A sibling run row the lock reads. */
export type SiblingRow = Pick<MJAIAgentRunEntity, 'ID' | 'Status' | 'StartedAt' | 'LastHeartbeatAt'>;

/** Persisted monotonic lease record stored on the session run's `Data` JSON under {@link AgentSessionLease.LEASE_DATA_KEY}. */
export interface PersistedSessionLease {
  readonly Epoch: number;
  readonly HolderRunID: string;
  readonly FencedRunIDs: readonly string[];
}

/** Pure lease evaluation outcome under the session lock. */
export type LeaseDecision =
  | { readonly Granted: false; readonly HolderRunID: string }
  | { readonly Granted: true; readonly NextLease: PersistedSessionLease; readonly Changed: boolean };

/** Session liveness and the session lock. */
export class AgentSessionLease {
  /** How long a run stays live after its newest heartbeat (or its start), in minutes: 20 missed 30 s heartbeats (D5-38). */
  public static readonly STALE_AFTER_MINUTES = 10;
  /** The stored Query that takes the session lock and returns the database clock. */
  public static readonly LOCK_QUERY = 'Predictive Studio: Lock Agent Session';
  /** JSON property on the session run's `Data` column holding the persisted {@link PersistedSessionLease}. */
  public static readonly LEASE_DATA_KEY = '__psSessionLease';

  /** True when `run` is `Running` and heard from within {@link STALE_AFTER_MINUTES} of `dbNow` (the database clock). */
  public static IsLive(run: LivenessRun, dbNow: Date): boolean {
    if (run.Status !== 'Running') return false;
    // `??` because a run has no heartbeat until one interval after it starts (D5-43); StartedAt is never null
    const heardAt = new Date(run.LastHeartbeatAt ?? run.StartedAt).getTime();
    return dbNow.getTime() - heardAt < AgentSessionLease.STALE_AFTER_MINUTES * 60_000;
  }

  /**
   * Evaluates whether `currentRunId` may hold the session lease given the running siblings and persisted lease state.
   * Rejects fenced runs, rejects stale runs when a live sibling or another lease holder exists, preserves an active
   * live lease holder against earlier-started predecessors whose heartbeat resumed, and advances the epoch on takeover.
   */
  public static EvaluateLease(
    currentRunId: string,
    siblings: readonly SiblingRow[],
    dbNow: Date,
    existingLease: PersistedSessionLease | null,
  ): LeaseDecision {
    const fencedSet = new UUIDSet(existingLease?.FencedRunIDs ?? []);
    if (existingLease !== null && fencedSet.Has(currentRunId)) {
      return { Granted: false, HolderRunID: existingLease.HolderRunID };
    }

    const me = siblings.find((r) => UUIDsEqual(r.ID, currentRunId));
    const meIsLive = me !== undefined && AgentSessionLease.IsLive(me, dbNow);
    const otherSiblings = siblings.filter((r) => !UUIDsEqual(r.ID, currentRunId));
    const liveSiblings = otherSiblings
      .filter((r) => !fencedSet.Has(r.ID) && AgentSessionLease.IsLive(r, dbNow))
      .sort(AgentSessionLease.compareByStartAndId);
    const staleSiblings = otherSiblings.filter((r) => !AgentSessionLease.IsLive(r, dbNow));

    if (existingLease !== null && !UUIDsEqual(existingLease.HolderRunID, currentRunId)) {
      const liveHolder = liveSiblings.find((r) => UUIDsEqual(r.ID, existingLease.HolderRunID));
      if (liveHolder !== undefined) {
        return { Granted: false, HolderRunID: liveHolder.ID };
      }
      if (!meIsLive) {
        return { Granted: false, HolderRunID: liveSiblings[0]?.ID ?? existingLease.HolderRunID };
      }
    }

    if (!meIsLive && liveSiblings.length > 0) {
      return { Granted: false, HolderRunID: liveSiblings[0].ID };
    }

    const holdsLiveLease = existingLease !== null && UUIDsEqual(existingLease.HolderRunID, currentRunId) && meIsLive;
    if (!holdsLiveLease) {
      const myStart = me ? new Date(me.StartedAt).getTime() : Number.POSITIVE_INFINITY;
      const earlier = liveSiblings.filter((r) => {
        const start = new Date(r.StartedAt).getTime();
        return start < myStart || (start === myStart && r.ID.toUpperCase() < currentRunId.toUpperCase());
      });
      if (earlier.length > 0) {
        return { Granted: false, HolderRunID: earlier[0].ID };
      }
    }

    const fenced = [...(existingLease?.FencedRunIDs ?? [])];
    const fence = (id: string): void => {
      if (!UUIDsEqual(id, currentRunId) && !fencedSet.Has(id)) {
        fencedSet.Add(id);
        fenced.push(id);
      }
    };
    if (existingLease !== null && !UUIDsEqual(existingLease.HolderRunID, currentRunId)) {
      fence(existingLease.HolderRunID);
    }
    for (const stale of staleSiblings) {
      fence(stale.ID);
    }

    const holderChanged = existingLease === null || !UUIDsEqual(existingLease.HolderRunID, currentRunId);
    const fencedChanged = fenced.length !== (existingLease?.FencedRunIDs.length ?? 0);
    const nextLease: PersistedSessionLease = {
      Epoch: holderChanged ? (existingLease?.Epoch ?? 0) + 1 : existingLease.Epoch,
      HolderRunID: currentRunId,
      FencedRunIDs: fenced,
    };
    return { Granted: true, NextLease: nextLease, Changed: holderChanged || fencedChanged };
  }

  /**
   * Runs `work` under the session lock, unless another live run or newer lease epoch holds the session.
   * `work` receives the database clock read under the lock.
   *
   * @throws AgentSessionLockTimeoutError when the lock is not acquired within the lock wait
   */
  public static async WithSessionLock<T>(sessionRunId: string, work: (dbNow: Date) => Promise<T>, ctx: RegistryContext, options: SessionLockOptions): Promise<T | SessionBusy> {
    return ProviderTransactions.Run(ctx, `the turn lock of agent session ${sessionRunId}`, async () => {
      const dbNow = await AgentSessionLease.lock(sessionRunId, ctx, options.Clock ?? SYSTEM_CLOCK);
      const sessionRun = await AgentSessionLease.loadSessionRun(sessionRunId, ctx);
      const existingLease = sessionRun ? AgentSessionLease.parseLease(sessionRun.Data) : null;
      const siblings = await AgentSessionLease.runningSiblings(options, ctx);
      const decision = AgentSessionLease.EvaluateLease(options.CurrentRunID, siblings, dbNow, existingLease);
      if (decision.Granted === false) {
        return { kind: 'session-busy', liveRunId: decision.HolderRunID } as const;
      }
      if (sessionRun && decision.Changed) {
        await AgentSessionLease.persistLease(sessionRun, decision.NextLease);
      }
      return work(dbNow);
    });
  }

  /** Takes the lock and returns the database clock it read. */
  private static async lock(sessionRunId: string, ctx: RegistryContext, clock: GateClock): Promise<Date> {
    const lock = await PublishLocks.Acquire(AgentSessionLease.LOCK_QUERY, { SessionRunID: sessionRunId }, ctx, clock);
    if (lock.Acquired === false) throw new AgentSessionLockTimeoutError(sessionRunId, lock.Attempts, lock.LastError);
    const dbNow = lock.Rows[0]?.DbNow;
    if (dbNow === undefined || dbNow === null) throw new Error(`Predictive Studio: the lock of agent session ${sessionRunId} returned no database clock (is ${sessionRunId} a run?)`);
    return new Date(dbNow);
  }

  private static compareByStartAndId(a: SiblingRow, b: SiblingRow): number {
    const diff = new Date(a.StartedAt).getTime() - new Date(b.StartedAt).getTime();
    if (diff !== 0) return diff;
    return a.ID.toUpperCase().localeCompare(b.ID.toUpperCase());
  }

  /** Loads the session run entity when the provider supports `GetEntityObject`. */
  private static async loadSessionRun(sessionRunId: string, ctx: RegistryContext): Promise<MJAIAgentRunEntity | null> {
    if (typeof ctx.Provider.GetEntityObject !== 'function') return null;
    const entity = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', ctx.ContextUser);
    const loaded = await entity.Load(sessionRunId);
    return loaded ? entity : null;
  }

  /** Parses the persisted session lease from `AIAgentRun.Data` JSON, or null when absent or invalid. */
  private static parseLease(data: string | null): PersistedSessionLease | null {
    const root = AgentSessionLease.parseDataObject(data);
    const raw = root[AgentSessionLease.LEASE_DATA_KEY];
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const record = raw as Record<string, unknown>;
    if (typeof record['Epoch'] !== 'number' || !Number.isInteger(record['Epoch']) || record['Epoch'] < 1) return null;
    if (typeof record['HolderRunID'] !== 'string' || record['HolderRunID'].length === 0) return null;
    const fenced = Array.isArray(record['FencedRunIDs'])
      ? record['FencedRunIDs'].filter((x): x is string => typeof x === 'string' && x.length > 0)
      : [];
    return { Epoch: record['Epoch'], HolderRunID: record['HolderRunID'], FencedRunIDs: fenced };
  }

  /** Merges `lease` into `sessionRun.Data` under {@link LEASE_DATA_KEY} and saves it inside the active transaction. */
  private static async persistLease(sessionRun: MJAIAgentRunEntity, lease: PersistedSessionLease): Promise<void> {
    const root = AgentSessionLease.parseDataObject(sessionRun.Data);
    root[AgentSessionLease.LEASE_DATA_KEY] = lease;
    sessionRun.Data = JSON.stringify(root);
    if (!(await sessionRun.Save())) {
      throw new Error(`Predictive Studio: persisting the session lease failed: ${sessionRun.LatestResult?.CompleteMessage || 'unknown error'}`);
    }
  }

  private static parseDataObject(data: string | null): Record<string, unknown> {
    if (!data || data.trim().length === 0) return {};
    try {
      const parsed: unknown = JSON.parse(data);
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? { ...(parsed as Record<string, unknown>) }
        : {};
    } catch {
      return {};
    }
  }

  /**
   * The session's `Running` runs: its runs, the runs continuing any of them and, when the options name a conversation
   * and agent, that agent's runs in the conversation (read under the lock, not cached).
   */
  private static async runningSiblings(options: SessionLockOptions, ctx: RegistryContext): Promise<SiblingRow[]> {
    const ids = [...new UUIDSet([...options.SessionRunIDs, options.CurrentRunID])].map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    const provider: IMetadataProvider = ctx.Provider;
    const conversation = options.ConversationID && options.AgentID
      ? ` OR (ConversationID='${EscapeSQLString(options.ConversationID)}' AND AgentID='${EscapeSQLString(options.AgentID)}')`
      : '';
    const result = await RunView.FromMetadataProvider(provider).RunView<SiblingRow>({
      EntityName: 'MJ: AI Agent Runs',
      ExtraFilter: `Status='Running' AND (ID IN (${ids}) OR LastRunID IN (${ids})${conversation})`,
      Fields: ['ID', 'Status', 'StartedAt', 'LastHeartbeatAt'],
      ResultType: 'simple',
      BypassCache: true,
    }, ctx.ContextUser);
    if (!result.Success) throw new Error(`Predictive Studio: reading the running runs of an agent session failed: ${result.ErrorMessage || 'unknown error'}`);
    return result.Results;
  }
}
