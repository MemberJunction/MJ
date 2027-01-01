import { IMetadataProvider, LogError, RunView, type UserInfo } from '@memberjunction/core';
import { MJEnvironmentEntityExtended, UserInfoEngine, type MJTaskEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, MJGlobal, RegisterClassEx, RequiresSubclass, UUIDsEqual, type ClassRegistration } from '@memberjunction/global';
import { GraphQLAIClient, GraphQLDataProvider, GraphQLMeetingClient, type MeetingInfo } from '@memberjunction/graphql-dataprovider';
import type {
  MeetingRecapAskAgentRequest,
  MeetingRecapAskAgentResult,
  MeetProposalDecisions,
  MeetProposedAction,
} from '@memberjunction/ng-mj-livekit-room';

/**
 * Explorer (L3) operations behind Meet's AI Memory: executing an approved proposed action against MJ, and answering a
 * recap question with the meeting's own context. Both return acknowledged results — the UI reports success only when
 * the operation actually succeeded.
 */

/** The outcome an executor acknowledges a proposed action with. */
export interface MeetActionExecutionResult {
  Success: boolean;
  ErrorMessage?: string;
  /** Optional ID of the created task record when persisted. */
  TaskID?: string;
  /** Optional entity name the follow-up task was written to (e.g. `'MJ: Tasks'` or `'MJ_BizApps_Tasks: Tasks'`). */
  TargetEntityName?: string;
  /**
   * `true` when this call did NOT execute anything because the same proposal was already executed (or is executing):
   * the result is that earlier execution's, so a second approval never creates a second task.
   */
  Duplicate?: boolean;
}

/** Input passed to an {@link IBaseMeetingFollowUpTaskWriter} when persisting an approved AI Memory action item. */
export interface MeetingFollowUpTaskInput {
  Action: MeetProposedAction;
  Meeting: Pick<MeetingInfo, 'ID' | 'Title'> | null;
}

/**
 * Pluggable strategy contract for saving approved MJ Meet AI Memory follow-up actions as tasks.
 *
 * MemberJunction Core ships {@link CoreMeetingFollowUpTaskWriter} targeting `MJ: Tasks` at effective
 * priority `0`. Downstream Open Apps (such as `bizapps-tasks`) register a higher-priority subclass of
 * {@link BaseMeetingFollowUpTaskWriter} via `@RegisterClassEx` targeting `MJ_BizApps_Tasks: Tasks`
 * with zero compile-time coupling from Core to BizApps.
 */
export interface IBaseMeetingFollowUpTaskWriter {
  /**
   * Optional runtime eligibility probe (e.g., verifying `provider.EntityByName('MJ_BizApps_Tasks: Tasks')`
   * exists in the active metadata). Returning `false` falls through to the next lower-priority writer.
   */
  CanWrite?(provider: IMetadataProvider): boolean;
  /** Persists the approved meeting action item as a task and returns an acknowledged result. */
  WriteFollowUpTask(
    provider: IMetadataProvider,
    input: MeetingFollowUpTaskInput,
  ): Promise<MeetActionExecutionResult>;
}

/**
 * Abstract ClassFactory base class for {@link IBaseMeetingFollowUpTaskWriter} strategies.
 * Register concrete writers with `@RegisterClassEx(BaseMeetingFollowUpTaskWriter, { key, priority })`.
 */
@RequiresSubclass()
export abstract class BaseMeetingFollowUpTaskWriter implements IBaseMeetingFollowUpTaskWriter {
  public CanWrite(_provider: IMetadataProvider): boolean {
    return true;
  }

  public abstract WriteFollowUpTask(
    provider: IMetadataProvider,
    input: MeetingFollowUpTaskInput,
  ): Promise<MeetActionExecutionResult>;
}

/** `MJ: User Settings` key prefix for a meeting's proposal decisions (approved / dismissed proposal ids). */
export const MEET_PROPOSAL_DECISIONS_SETTING_PREFIX = 'Meet/ProposalDecisions/';

/** ClassFactory key for the built-in Core `MJ: Tasks` follow-up writer. */
export const CORE_MEETING_FOLLOW_UP_TASK_WRITER_KEY = 'CoreTasks';

/**
 * Default `ClassFactory` lazy-discovery key probed by {@link ResolveMeetingFollowUpTaskWriterAsync}
 * before falling back to {@link CoreMeetingFollowUpTaskWriter}. Open Apps registering a deferred
 * follow-up task writer chunk (e.g. `bizapps-tasks`) should register under this key.
 */
export const DEFAULT_MEETING_FOLLOW_UP_TASK_WRITER_LAZY_KEY = 'BizAppsTasksFollowUpWriter';

/** Explicit registration priority for the built-in Core writer (positive so ClassFactory never auto-increments it above app overrides). */
const CORE_WRITER_CLASS_FACTORY_PRIORITY = 1; // Explicit > 0 avoids ClassFactory auto-increment outranking pre-registered higher-priority plugins
/** Logical effective priority for the built-in Core writer (`0`, so any downstream writer at priority >= 1 wins). */
const CORE_WRITER_EFFECTIVE_PRIORITY = 0; // Baseline default priority; downstream BizApps writers register at priority > 0

/** The settings surface the ledger persists through (`UserInfoEngine` or a provider-scoped store). */
export type MeetProposalSettingsStore = Pick<UserInfoEngine, 'GetSetting' | 'SetSetting'>;

/** Resolver returning the settings store bound to the currently active provider and principal (or `null` if unavailable). */
export type MeetProposalSettingsStoreResolver = () => MeetProposalSettingsStore | null;

/**
 * Returns the primary `UserInfoEngine.Instance` settings store ONLY when `UserInfoEngine.Instance`
 * is fully loaded (both general and client-sensitive caches) specifically for `expectedUserID` (R4-M3).
 * Returns `null` when `expectedUserID` is missing, during account transitions, or when either loaded
 * user identity is missing or conflicts with `expectedUserID`, so stale settings are never exposed.
 */
export function GetPrimaryMeetProposalSettingsStore(expectedUserID?: string | null): MeetProposalSettingsStore | null {
  const targetUserId = expectedUserID?.trim();
  if (!targetUserId) {
    return null;
  }
  const engine = UserInfoEngine.Instance;
  const loadedForUser = engine.LoadedForUserId?.trim();
  const sensitiveLoadedForUser = engine.ClientSensitiveLoadedForUserId?.trim();
  if (
    !engine.Loaded ||
    !loadedForUser ||
    !sensitiveLoadedForUser ||
    !UUIDsEqual(loadedForUser, targetUserId) ||
    !UUIDsEqual(sensitiveLoadedForUser, targetUserId)
  ) {
    return null;
  }
  return engine;
}

/** Creates an isolated in-memory settings store for secondary providers so decisions never leak into primary `UserInfoEngine.Instance` (R3-H7). */
export function CreateInMemoryMeetProposalSettingsStore(): MeetProposalSettingsStore {
  const values = new Map<string, string>();
  return {
    GetSetting: (key: string) => values.get(key),
    SetSetting: async (key: string, value: string) => {
      values.set(key, value);
      return true;
    },
  };
}

/** Persisted shape of a meeting's proposal decisions. */
interface StoredProposalDecisions {
  Approved: string[];
  Dismissed: string[];
}

/**
 * Executes each AI Memory proposal at most once per meeting and principal scope, remembering the outcome.
 * Concurrent approvals of the same proposal share one execution; an approval after success returns the earlier
 * result (`Duplicate: true`) without executing. Approved and dismissed ids are persisted per meeting in the user's
 * settings, so a reloaded room never re-offers or re-executes them.
 */
export class MeetProposedActionLedger {
  private readonly inFlight = new Map<string, Promise<MeetActionExecutionResult>>();
  private readonly executed = new Set<string>();
  /** In-memory merged decisions per `(scope, meetingId)` so concurrent approvals never clobber each other (R2-M12). */
  private readonly mergedDecisions = new Map<string, StoredProposalDecisions>();
  /** Per-`(scope, meetingId)` serial persistence chain preventing out-of-order `SetSetting` overwrites (R2-M12). */
  private readonly writeQueues = new Map<string, Promise<void>>();

  constructor(
    private readonly storeOrResolver: MeetProposalSettingsStore | MeetProposalSettingsStoreResolver = UserInfoEngine.Instance,
    private readonly scopeResolver?: () => string | null | undefined,
  ) {}

  /** The decisions recorded for a meeting under the current principal/provider scope. */
  public Decisions(meetingId: string | null | undefined): MeetProposalDecisions {
    const scope = this.currentScope();
    const store = this.resolveStore();
    const stored = this.readMerged(scope, store, meetingId);
    return { Approved: [...stored.Approved], Dismissed: [...stored.Dismissed] };
  }

  /** Runs `execute` for the proposal unless it already ran (or is running) for this meeting and principal scope. */
  public async ExecuteOnce(
    meetingId: string | null | undefined,
    action: MeetProposedAction,
    execute: () => Promise<MeetActionExecutionResult>,
  ): Promise<MeetActionExecutionResult> {
    const capturedScope = this.currentScope();
    const capturedStore = this.resolveStore();
    const key = ledgerKey(capturedScope, meetingId, action.ID);
    if (this.executed.has(key) || this.readMerged(capturedScope, capturedStore, meetingId).Approved.some((id) => sameId(id, action.ID))) {
      return { Success: true, Duplicate: true };
    }
    const running = this.inFlight.get(key);
    if (running) {
      return { ...(await running), Duplicate: true };
    }
    const run = this.runAndRecord(capturedScope, capturedStore, meetingId, action, key, execute);
    this.inFlight.set(key, run);
    try {
      return await run;
    } finally {
      this.inFlight.delete(key);
    }
  }

  /** Records a dismissal so the proposal stays hidden after a reload under the current scope. */
  public RecordDismissed(meetingId: string | null | undefined, actionId: string): void {
    const scope = this.currentScope();
    const store = this.resolveStore();
    const stored = this.readMerged(scope, store, meetingId);
    if (!stored.Dismissed.some((id) => sameId(id, actionId))) {
      const updated: StoredProposalDecisions = {
        Approved: [...stored.Approved],
        Dismissed: [...stored.Dismissed, actionId],
      };
      this.commitDecisionSnapshot(scope, store, meetingId, updated);
    }
  }

  private resolveStore(): MeetProposalSettingsStore | null {
    return typeof this.storeOrResolver === 'function' ? this.storeOrResolver() : this.storeOrResolver;
  }

  private currentScope(): string {
    return (this.scopeResolver?.() ?? '').trim().toLowerCase();
  }

  private async runAndRecord(
    capturedScope: string,
    capturedStore: MeetProposalSettingsStore | null,
    meetingId: string | null | undefined,
    action: MeetProposedAction,
    key: string,
    execute: () => Promise<MeetActionExecutionResult>,
  ): Promise<MeetActionExecutionResult> {
    const result = await execute();
    if (result.Success) {
      this.executed.add(key);
      const current = this.readMerged(capturedScope, capturedStore, meetingId);
      const updated: StoredProposalDecisions = {
        Approved: current.Approved.some((id) => sameId(id, action.ID))
          ? [...current.Approved]
          : [...current.Approved, action.ID],
        Dismissed: [...current.Dismissed],
      };
      await this.commitDecisionSnapshot(capturedScope, capturedStore, meetingId, updated);
    }
    return result;
  }

  private scopeMeetingKey(scope: string, meetingId: string): string {
    return `${scope}|${meetingId.trim().toLowerCase()}`;
  }

  private readMerged(
    scope: string,
    store: MeetProposalSettingsStore | null,
    meetingId: string | null | undefined,
  ): StoredProposalDecisions {
    if (!meetingId?.trim()) {
      return { Approved: [], Dismissed: [] };
    }
    const smKey = this.scopeMeetingKey(scope, meetingId);
    const inMem = this.mergedDecisions.get(smKey);
    // R3-H7: Only read from `store` when active scope & store still match the captured scope/store.
    const fromStore =
      store && this.currentScope() === scope && this.resolveStore() === store
        ? this.readFromStore(store, meetingId)
        : { Approved: [], Dismissed: [] };
    if (!inMem) {
      return fromStore;
    }
    const approved = mergeUniqueIds(fromStore.Approved, inMem.Approved);
    const dismissed = mergeUniqueIds(fromStore.Dismissed, inMem.Dismissed);
    return { Approved: approved, Dismissed: dismissed };
  }

  private readFromStore(store: MeetProposalSettingsStore, meetingId: string): StoredProposalDecisions {
    try {
      const raw = store.GetSetting(proposalSettingKey(meetingId));
      const parsed = raw ? (JSON.parse(raw) as Partial<StoredProposalDecisions>) : null;
      return {
        Approved: Array.isArray(parsed?.Approved) ? parsed.Approved.filter((id): id is string => typeof id === 'string') : [],
        Dismissed: Array.isArray(parsed?.Dismissed) ? parsed.Dismissed.filter((id): id is string => typeof id === 'string') : [],
      };
    } catch {
      return { Approved: [], Dismissed: [] };
    }
  }

  private commitDecisionSnapshot(
    capturedScope: string,
    capturedStore: MeetProposalSettingsStore | null,
    meetingId: string | null | undefined,
    value: StoredProposalDecisions,
  ): Promise<void> {
    if (!meetingId?.trim()) {
      return Promise.resolve();
    }
    const smKey = this.scopeMeetingKey(capturedScope, meetingId);
    this.mergedDecisions.set(smKey, value);

    // R2-H7 & R3-H7: Refuse persisting capturedScope's decisions into another active user's or provider's settings store.
    if (!capturedStore || this.currentScope() !== capturedScope || this.resolveStore() !== capturedStore) {
      LogError(
        `MeetProposedActionLedger: active principal/provider scope changed before persisting decisions for meeting '${meetingId}'; skipping cross-scope settings write.`,
      );
      return Promise.resolve();
    }

    const runWrite = async (): Promise<void> => {
      if (this.currentScope() !== capturedScope || this.resolveStore() !== capturedStore) {
        LogError(
          `MeetProposedActionLedger: active principal/provider scope changed while queued for meeting '${meetingId}'; skipping cross-scope settings write.`,
        );
        return;
      }
      const latest = this.mergedDecisions.get(smKey) ?? value;
      const ok = await capturedStore.SetSetting(proposalSettingKey(meetingId), JSON.stringify(latest));
      if (!ok) {
        LogError(`MeetProposedActionLedger: SetSetting returned false while persisting decisions for meeting '${meetingId}'.`);
      }
    };
    const prev = this.writeQueues.get(smKey);
    const next = (prev ? prev.catch(() => undefined).then(runWrite) : runWrite()).catch((err) => {
      LogError(`MeetProposedActionLedger: persisting decisions failed: ${err instanceof Error ? err.message : String(err)}`);
    });
    const tracked = next.finally(() => {
      if (this.writeQueues.get(smKey) === tracked) {
        this.writeQueues.delete(smKey);
      }
    });
    this.writeQueues.set(smKey, tracked);
    return next;
  }
}

function mergeUniqueIds(base: readonly string[], extra: readonly string[]): string[] {
  const out = [...base];
  for (const id of extra) {
    if (!out.some((existing) => sameId(existing, id))) {
      out.push(id);
    }
  }
  return out;
}

function proposalSettingKey(meetingId: string): string {
  return `${MEET_PROPOSAL_DECISIONS_SETTING_PREFIX}${meetingId.trim().toLowerCase()}`;
}

function ledgerKey(scope: string, meetingId: string | null | undefined, actionId: string): string {
  return `${scope}|${(meetingId ?? '').trim().toLowerCase()}|${actionId.trim().toLowerCase()}`;
}

function sameId(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Task type names a meeting action item is saved as, in preference order (the first one configured wins). */
export const MEET_ACTION_TASK_TYPE_NAMES: readonly string[] = ['Meeting Action Item', 'Action Item', 'General', 'Task'];

/**
 * Default MemberJunction Core follow-up task writer targeting `MJ: Tasks` at effective priority `0`.
 * Any downstream Open App (such as `bizapps-tasks`) that registers a higher-priority
 * {@link BaseMeetingFollowUpTaskWriter} automatically supersedes this default when eligible.
 */
@RegisterClassEx(BaseMeetingFollowUpTaskWriter, {
  key: CORE_MEETING_FOLLOW_UP_TASK_WRITER_KEY,
  priority: CORE_WRITER_CLASS_FACTORY_PRIORITY,
  metadata: { TargetEntity: 'MJ: Tasks' },
  className: 'CoreMeetingFollowUpTaskWriter',
  baseClassName: 'BaseMeetingFollowUpTaskWriter',
})
export class CoreMeetingFollowUpTaskWriter extends BaseMeetingFollowUpTaskWriter {
  public override async WriteFollowUpTask(
    provider: IMetadataProvider,
    input: MeetingFollowUpTaskInput,
  ): Promise<MeetActionExecutionResult> {
    const user = provider?.CurrentUser;
    if (!user) {
      return { Success: false, ErrorMessage: 'You must be signed in to save this action.' };
    }
    const typeID = await resolveActionTaskTypeID(provider, user);
    if (!typeID) {
      return { Success: false, ErrorMessage: 'No task type is configured for meeting action items, so this action cannot be saved to MJ.' };
    }
    // R3-H6: Revalidate captured principal before creating and before saving task so an account switch never writes under the wrong user!
    if (!provider.CurrentUser || !UUIDsEqual(provider.CurrentUser.ID, user.ID)) {
      return { Success: false, ErrorMessage: 'Active user changed while creating follow-up task; operation aborted.' };
    }
    const task = await provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', user);
    task.NewRecord();
    task.Name = input.Action.Title.trim();
    task.Description = buildTaskDescription(input.Action, input.Meeting);
    task.TypeID = typeID;
    task.EnvironmentID = MJEnvironmentEntityExtended.DefaultEnvironmentID;
    task.UserID = user.ID;
    task.Status = 'Pending';
    if (!provider.CurrentUser || !UUIDsEqual(provider.CurrentUser.ID, user.ID)) {
      return { Success: false, ErrorMessage: 'Active user changed before saving follow-up task; operation aborted.' };
    }
    if (!(await task.Save())) {
      return { Success: false, ErrorMessage: task.LatestResult?.CompleteMessage || 'The task could not be saved.' };
    }
    // R4-M2: Revalidate principal AFTER Save() so an account switch during the save never returns the previous user's TaskID under the new account.
    if (!provider.CurrentUser || !UUIDsEqual(provider.CurrentUser.ID, user.ID)) {
      return { Success: false, ErrorMessage: 'Active user changed while saving follow-up task.' };
    }
    const result: MeetActionExecutionResult = { Success: true, TargetEntityName: 'MJ: Tasks' };
    if (task.ID) {
      result.TaskID = String(task.ID);
    }
    return result;
  }
}

/**
 * Resolves the highest-priority eligible {@link IBaseMeetingFollowUpTaskWriter} synchronously from
 * already-loaded `ClassFactory` registrations. Propagates constructor or `CanWrite` errors instead of
 * silently masking a broken plugin behind Core fallback; falls through ONLY on explicit `CanWrite() === false`.
 */
export function ResolveMeetingFollowUpTaskWriter(provider: IMetadataProvider): IBaseMeetingFollowUpTaskWriter {
  const registrations = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseMeetingFollowUpTaskWriter);
  const candidates = deduplicateAndSortWriterRegistrations(registrations);
  for (const reg of candidates) {
    const instance = instantiateWriterRegistrationOrThrow(reg);
    const eligible = typeof instance.CanWrite === 'function' ? instance.CanWrite(provider) : true;
    if (eligible) {
      return instance;
    }
  }
  return new CoreMeetingFollowUpTaskWriter();
}

/**
 * Async sibling of {@link ResolveMeetingFollowUpTaskWriter} that first gives any registered
 * `ClassFactory` lazy loaders a chance to load deferred Open App follow-up writer chunks before
 * selecting the highest-priority eligible writer.
 */
export async function ResolveMeetingFollowUpTaskWriterAsync(
  provider: IMetadataProvider,
  lazyKeyHint?: string,
): Promise<IBaseMeetingFollowUpTaskWriter> {
  const probeKey = lazyKeyHint?.trim() || DEFAULT_MEETING_FOLLOW_UP_TASK_WRITER_LAZY_KEY;
  await MJGlobal.Instance.ClassFactory.GetRegistrationAsync(BaseMeetingFollowUpTaskWriter, probeKey);
  return ResolveMeetingFollowUpTaskWriter(provider);
}

/**
 * Executes an approved proposed action by delegating to the highest-priority eligible
 * {@link IBaseMeetingFollowUpTaskWriter} (defaulting to Core `MJ: Tasks`, or a higher-priority
 * app writer such as `bizapps-tasks`). Passes a minimal freshly constructed meeting DTO so
 * unrelated `MeetingInfo` fields never leak to plugins. Fails honestly when persistence fails.
 */
export async function ExecuteMeetProposedActionAsTask(
  provider: IMetadataProvider,
  action: MeetProposedAction,
  meeting: Pick<MeetingInfo, 'ID' | 'Title'> | null,
  writerOverride?: IBaseMeetingFollowUpTaskWriter,
): Promise<MeetActionExecutionResult> {
  const user = provider?.CurrentUser;
  if (!user) {
    return { Success: false, ErrorMessage: 'You must be signed in to save this action.' };
  }
  try {
    const writer = writerOverride ?? (await ResolveMeetingFollowUpTaskWriterAsync(provider));
    // R3-H6: Revalidate captured principal AFTER async writer discovery so an account switch aborts before delegation!
    if (!provider.CurrentUser || !UUIDsEqual(provider.CurrentUser.ID, user.ID)) {
      return { Success: false, ErrorMessage: 'Active user changed during follow-up task writer resolution; operation aborted.' };
    }
    const minimalInput: MeetingFollowUpTaskInput = {
      Action: {
        ID: action.ID,
        Title: action.Title,
        Detail: action.Detail,
        ProposedBy: action.ProposedBy,
      },
      Meeting: meeting ? { ID: meeting.ID, Title: meeting.Title } : null,
    };
    return await writer.WriteFollowUpTask(provider, minimalInput);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    LogError(`ExecuteMeetProposedActionAsTask failed: ${message}`);
    return { Success: false, ErrorMessage: message };
  }
}

function effectiveWriterPriority(reg: ClassRegistration): number {
  if (reg.SubClass === CoreMeetingFollowUpTaskWriter) {
    return CORE_WRITER_EFFECTIVE_PRIORITY;
  }
  return reg.Priority;
}

function deduplicateAndSortWriterRegistrations(registrations: readonly ClassRegistration[]): ClassRegistration[] {
  const bestByCtor = new Map<unknown, { Reg: ClassRegistration; Priority: number; Index: number }>();
  for (let i = 0; i < registrations.length; i++) {
    const reg = registrations[i];
    const priority = effectiveWriterPriority(reg);
    const prev = bestByCtor.get(reg.SubClass);
    if (!prev || priority > prev.Priority || (priority === prev.Priority && i > prev.Index)) {
      bestByCtor.set(reg.SubClass, { Reg: reg, Priority: priority, Index: i });
    }
  }
  return [...bestByCtor.values()]
    .sort((a, b) => {
      if (b.Priority !== a.Priority) {
        return b.Priority - a.Priority;
      }
      return b.Index - a.Index;
    })
    .map((entry) => entry.Reg);
}

function instantiateWriterRegistrationOrThrow(reg: ClassRegistration): IBaseMeetingFollowUpTaskWriter {
  const Ctor = reg.SubClass as new () => IBaseMeetingFollowUpTaskWriter;
  if (typeof Ctor !== 'function') {
    throw new Error(`Meeting follow-up task writer '${reg.Key ?? 'unknown'}' is not constructible.`);
  }
  return new Ctor();
}

/** The first configured task type from {@link MEET_ACTION_TASK_TYPE_NAMES}, or `null`. */
async function resolveActionTaskTypeID(provider: IMetadataProvider, contextUser: UserInfo): Promise<string | null> {
  const names = MEET_ACTION_TASK_TYPE_NAMES.map((n) => `'${EscapeSQLString(n)}'`).join(', ');
  const result = await RunView.FromMetadataProvider(provider).RunView<{ ID: string; Name: string }>(
    { EntityName: 'MJ: Task Types', ExtraFilter: `Name IN (${names})`, Fields: ['ID', 'Name'], ResultType: 'simple' },
    contextUser,
  );
  if (!result.Success) {
    return null;
  }
  const rows = result.Results ?? [];
  for (const name of MEET_ACTION_TASK_TYPE_NAMES) {
    const match = rows.find((r) => r.Name.trim().toLowerCase() === name.toLowerCase());
    if (match) {
      return match.ID;
    }
  }
  return null;
}

function buildTaskDescription(action: MeetProposedAction, meeting: Pick<MeetingInfo, 'ID' | 'Title'> | null): string {
  const lines = [action.Detail?.trim() || null];
  if (action.ProposedBy?.trim()) {
    lines.push(`Proposed by ${action.ProposedBy.trim()}`);
  }
  if (meeting) {
    lines.push(`From meeting: ${meeting.Title || meeting.ID}`);
  }
  return lines.filter((l): l is string => Boolean(l)).join('\n');
}

interface RecapProviderIdentitySnapshot {
  UserID: string;
  ConfigRef: unknown;
  URL: string;
  WSURL: string;
  UserAPIKey: string;
  MJAPIKey: string;
  /** Canonical sorted JSON of scope-relevant dynamic headers (excluding diagnostic session header) — R7-H1. */
  DynamicHeadersSignature: string;
}

/**
 * Serializes all dynamic headers that can affect tenant/organization data scope on `GraphQLDataProvider`
 * (mirroring `GraphQLDataProvider.beforeDatasetHeaderChange`, which excludes only `x-mj-diagnostic-session`).
 */
function serializeScopeDynamicHeaders(provider: GraphQLDataProvider): string {
  if (typeof provider.GetDynamicHeaders !== 'function') {
    return '[]';
  }
  const headers = provider.GetDynamicHeaders();
  if (!headers) {
    return '[]';
  }
  const entries: Array<[string, string]> = [];
  for (const [k, v] of headers.entries()) {
    const normKey = k.trim().toLowerCase();
    if (normKey === 'x-mj-diagnostic-session') {
      continue;
    }
    entries.push([normKey, String(v ?? '')]);
  }
  entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return JSON.stringify(entries);
}

function captureRecapProviderSnapshot(provider: GraphQLDataProvider): RecapProviderIdentitySnapshot | null {
  const userId = provider.CurrentUser?.ID?.trim();
  if (!userId) {
    return null;
  }
  const cfg = provider.ConfigData;
  return {
    UserID: userId,
    ConfigRef: cfg,
    URL: (cfg?.URL ?? '').trim().toLowerCase(),
    WSURL: (cfg?.WSURL ?? '').trim().toLowerCase(),
    UserAPIKey: (cfg?.UserAPIKey ?? '').trim(),
    MJAPIKey: (cfg?.MJAPIKey ?? '').trim(),
    DynamicHeadersSignature: serializeScopeDynamicHeaders(provider),
  };
}

function matchesRecapProviderSnapshot(
  provider: GraphQLDataProvider,
  snapshot: RecapProviderIdentitySnapshot,
): boolean {
  const currentUserId = provider.CurrentUser?.ID?.trim();
  if (!currentUserId || !UUIDsEqual(currentUserId, snapshot.UserID)) {
    return false;
  }
  const cfg = provider.ConfigData;
  return (
    cfg === snapshot.ConfigRef &&
    (cfg?.URL ?? '').trim().toLowerCase() === snapshot.URL &&
    (cfg?.WSURL ?? '').trim().toLowerCase() === snapshot.WSURL &&
    (cfg?.UserAPIKey ?? '').trim() === snapshot.UserAPIKey &&
    (cfg?.MJAPIKey ?? '').trim() === snapshot.MJAPIKey &&
    serializeScopeDynamicHeaders(provider) === snapshot.DynamicHeadersSignature
  );
}

function createScopedRecapPromptProvider(
  provider: GraphQLDataProvider,
  snapshot: RecapProviderIdentitySnapshot,
): GraphQLDataProvider {
  const scoped = Object.create(provider) as GraphQLDataProvider;
  const assertSameScope = (): void => {
    if (!matchesRecapProviderSnapshot(provider, snapshot)) {
      throw new Error('Active user or server connection changed during GraphQL retry; request aborted.');
    }
  };
  scoped.ExecuteGQL = (
    query: string,
    variables?: Parameters<GraphQLDataProvider['ExecuteGQL']>[1],
    refreshTokenIfNeeded = true,
    options?: Parameters<GraphQLDataProvider['ExecuteGQL']>[3],
  ) => {
    assertSameScope();
    return provider.ExecuteGQL(query, variables, refreshTokenIfNeeded, {
      ...options,
      CheckRetryScope: () => {
        options?.CheckRetryScope?.();
        assertSameScope();
      },
    });
  };
  return scoped;
}

/**
 * Answers a recap question about a meeting with the meeting's own context (title, times, transcript and chat) through
 * MJ's simple-prompt API on the SAME provider that owns the meeting's transcript (never falls back to global
 * `GraphQLDataProvider.Instance`, preventing cross-provider transcript disclosure).
 */
export async function AskMeetingRecapQuestion(
  provider: IMetadataProvider,
  meeting: MeetingInfo,
  request: MeetingRecapAskAgentRequest,
  agentName: string,
): Promise<MeetingRecapAskAgentResult> {
  if (!(provider instanceof GraphQLDataProvider)) {
    return {
      Success: false,
      ErrorMessage: `${agentName} requires a GraphQL data provider bound to this meeting's server.`,
    };
  }
  const snapshot = captureRecapProviderSnapshot(provider);
  if (!snapshot) {
    return {
      Success: false,
      ErrorMessage: `You must be signed in to ask ${agentName} about this meeting.`,
    };
  }
  try {
    const context = await loadMeetingContext(provider, meeting);
    // R5-H4: Revalidate principal & GraphQL connection identity BEFORE prompt submission so an in-place
    // account or server reconfiguration never leaks the prior session's transcript into the new session!
    if (!matchesRecapProviderSnapshot(provider, snapshot)) {
      return {
        Success: false,
        ErrorMessage: 'Active user or server connection changed while loading meeting context; request aborted.',
      };
    }
    // R6-H1: Wrap provider with CheckRetryScope so automatic JWT_EXPIRED refresh/replay can NEVER send the
    // captured transcript across a switched connection or principal.
    const scopedPromptProvider = createScopedRecapPromptProvider(provider, snapshot);
    const result = await new GraphQLAIClient(scopedPromptProvider).ExecuteSimplePrompt({
      systemPrompt: buildRecapSystemPrompt(agentName, meeting, context),
      messages: [{ role: 'user', message: request.Question }],
      modelPower: 'medium',
    });
    // R5-H4: Revalidate again before delivering the answer to the caller.
    if (!matchesRecapProviderSnapshot(provider, snapshot)) {
      return {
        Success: false,
        ErrorMessage: 'Active user or server connection changed while answering this recap question; result discarded.',
      };
    }
    if (!result.success || !result.result?.trim()) {
      return { Success: false, ErrorMessage: result.error || `${agentName} did not return an answer.` };
    }
    return { Success: true, Answer: result.result.trim() };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    LogError(`AskMeetingRecapQuestion failed: ${message}`);
    return { Success: false, ErrorMessage: message };
  }
}

/** The meeting's transcript lines and chat, as plain text for the prompt. */
async function loadMeetingContext(provider: GraphQLDataProvider, meeting: MeetingInfo): Promise<{ Transcript: string; Chat: string }> {
  const transcriptLoad = meeting.TranscriptID
    ? RunView.FromMetadataProvider(provider).RunView<{ SpeakerLabel: string | null; Text: string | null }>(
        {
          EntityName: 'MJ: Transcript Segments',
          ExtraFilter: `TranscriptID='${EscapeSQLString(meeting.TranscriptID)}'`,
          Fields: ['SpeakerLabel', 'Text'],
          OrderBy: 'Sequence ASC, StartMs ASC',
          ResultType: 'simple',
        },
        provider.CurrentUser,
      )
    : Promise.resolve(null);
  const [transcript, chat] = await Promise.all([transcriptLoad, new GraphQLMeetingClient(provider).MeetingChatMessages(meeting.ID).catch(() => [])]);
  const transcriptText = transcript?.Success
    ? (transcript.Results ?? []).map((r) => `${r.SpeakerLabel?.trim() || 'Speaker'}: ${r.Text ?? ''}`).join('\n')
    : '';
  const chatText = chat
    .filter((m) => !m.IsDeleted)
    .map((m) => `${m.SenderDisplayName}: ${m.Body}`)
    .join('\n');
  return { Transcript: transcriptText, Chat: chatText };
}

function buildRecapSystemPrompt(agentName: string, meeting: MeetingInfo, context: { Transcript: string; Chat: string }): string {
  return [
    `You are ${agentName}, answering questions about one meeting using ONLY the context below.`,
    'If the context does not contain the answer, say so plainly. Be concise.',
    '',
    `Meeting: ${meeting.Title}`,
    `Started: ${meeting.StartedAt ?? meeting.ScheduledStartAt ?? 'unknown'}`,
    `Ended: ${meeting.EndedAt ?? 'unknown'}`,
    '',
    'Transcript:',
    context.Transcript || '(no transcript was captured)',
    '',
    'Meeting chat:',
    context.Chat || '(no chat messages)',
  ].join('\n');
}
