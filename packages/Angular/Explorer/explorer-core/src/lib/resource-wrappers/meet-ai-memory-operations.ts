import { IMetadataProvider, LogError, RunView } from '@memberjunction/core';
import { MJEnvironmentEntityExtended, UserInfoEngine, type MJTaskEntity } from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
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
  /**
   * `true` when this call did NOT execute anything because the same proposal was already executed (or is executing):
   * the result is that earlier execution's, so a second approval never creates a second task.
   */
  Duplicate?: boolean;
}

/** `MJ: User Settings` key prefix for a meeting's proposal decisions (approved / dismissed proposal ids). */
export const MEET_PROPOSAL_DECISIONS_SETTING_PREFIX = 'Meet/ProposalDecisions/';

/** The settings surface the ledger persists through (`UserInfoEngine`; injectable for tests). */
export type MeetProposalSettingsStore = Pick<UserInfoEngine, 'GetSetting' | 'SetSetting'>;

/** Persisted shape of a meeting's proposal decisions. */
interface StoredProposalDecisions {
  Approved: string[];
  Dismissed: string[];
}

/**
 * Executes each AI Memory proposal at most once and remembers the outcome. Concurrent approvals of the same proposal
 * share one execution; an approval after success returns the earlier result (`Duplicate: true`) without executing.
 * Approved and dismissed ids are persisted per meeting in the user's settings, so a reloaded room never re-offers or
 * re-executes them.
 */
export class MeetProposedActionLedger {
  private readonly inFlight = new Map<string, Promise<MeetActionExecutionResult>>();
  private readonly executed = new Set<string>();

  constructor(private readonly store: MeetProposalSettingsStore = UserInfoEngine.Instance) {}

  /** The decisions recorded for a meeting (empty when none, or no meeting). */
  public Decisions(meetingId: string | null | undefined): MeetProposalDecisions {
    const stored = this.read(meetingId);
    return { Approved: stored.Approved, Dismissed: stored.Dismissed };
  }

  /** Runs `execute` for the proposal unless it already ran (or is running) for this meeting. */
  public async ExecuteOnce(
    meetingId: string | null | undefined,
    action: MeetProposedAction,
    execute: () => Promise<MeetActionExecutionResult>,
  ): Promise<MeetActionExecutionResult> {
    const key = ledgerKey(meetingId, action.ID);
    if (this.executed.has(key) || this.read(meetingId).Approved.some((id) => sameId(id, action.ID))) {
      return { Success: true, Duplicate: true };
    }
    const running = this.inFlight.get(key);
    if (running) {
      return { ...(await running), Duplicate: true };
    }
    const run = this.runAndRecord(meetingId, action, key, execute);
    this.inFlight.set(key, run);
    try {
      return await run;
    } finally {
      this.inFlight.delete(key);
    }
  }

  /** Records a dismissal so the proposal stays hidden after a reload. */
  public RecordDismissed(meetingId: string | null | undefined, actionId: string): void {
    const stored = this.read(meetingId);
    if (!stored.Dismissed.some((id) => sameId(id, actionId))) {
      this.write(meetingId, { ...stored, Dismissed: [...stored.Dismissed, actionId] });
    }
  }

  private async runAndRecord(
    meetingId: string | null | undefined,
    action: MeetProposedAction,
    key: string,
    execute: () => Promise<MeetActionExecutionResult>,
  ): Promise<MeetActionExecutionResult> {
    const result = await execute();
    if (result.Success) {
      this.executed.add(key);
      const stored = this.read(meetingId);
      this.write(meetingId, { ...stored, Approved: [...stored.Approved, action.ID] });
    }
    return result;
  }

  private read(meetingId: string | null | undefined): StoredProposalDecisions {
    if (!meetingId?.trim()) {
      return { Approved: [], Dismissed: [] };
    }
    try {
      const raw = this.store.GetSetting(proposalSettingKey(meetingId));
      const parsed = raw ? (JSON.parse(raw) as Partial<StoredProposalDecisions>) : null;
      return {
        Approved: Array.isArray(parsed?.Approved) ? parsed.Approved.filter((id): id is string => typeof id === 'string') : [],
        Dismissed: Array.isArray(parsed?.Dismissed) ? parsed.Dismissed.filter((id): id is string => typeof id === 'string') : [],
      };
    } catch {
      return { Approved: [], Dismissed: [] };
    }
  }

  private write(meetingId: string | null | undefined, value: StoredProposalDecisions): void {
    if (!meetingId?.trim()) {
      return;
    }
    void this.store
      .SetSetting(proposalSettingKey(meetingId), JSON.stringify(value))
      .catch((err) => LogError(`MeetProposedActionLedger: persisting decisions failed: ${err instanceof Error ? err.message : String(err)}`));
  }
}

function proposalSettingKey(meetingId: string): string {
  return `${MEET_PROPOSAL_DECISIONS_SETTING_PREFIX}${meetingId.trim().toLowerCase()}`;
}

function ledgerKey(meetingId: string | null | undefined, actionId: string): string {
  return `${(meetingId ?? '').trim().toLowerCase()}|${actionId.trim().toLowerCase()}`;
}

function sameId(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Task type names a meeting action item is saved as, in preference order (the first one configured wins). */
export const MEET_ACTION_TASK_TYPE_NAMES: readonly string[] = ['Meeting Action Item', 'Action Item', 'General', 'Task'];

/**
 * Executes an approved proposed action by saving it as a real `MJ: Tasks` record (title, detail, the meeting it came
 * from) for the signed-in user. Fails honestly — with the reason — when no suitable task type is configured or the save
 * is rejected; it never reports success for work that did not persist.
 */
export async function ExecuteMeetProposedActionAsTask(
  provider: IMetadataProvider,
  action: MeetProposedAction,
  meeting: Pick<MeetingInfo, 'ID' | 'Title'> | null,
): Promise<MeetActionExecutionResult> {
  const user = provider?.CurrentUser;
  if (!user) {
    return { Success: false, ErrorMessage: 'You must be signed in to save this action.' };
  }
  try {
    const typeID = await resolveActionTaskTypeID(provider);
    if (!typeID) {
      return { Success: false, ErrorMessage: 'No task type is configured for meeting action items, so this action cannot be saved to MJ.' };
    }
    const task = await provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', user);
    task.NewRecord();
    task.Name = action.Title.trim();
    task.Description = buildTaskDescription(action, meeting);
    task.TypeID = typeID;
    task.EnvironmentID = MJEnvironmentEntityExtended.DefaultEnvironmentID;
    task.UserID = user.ID;
    task.Status = 'Pending';
    if (!(await task.Save())) {
      return { Success: false, ErrorMessage: task.LatestResult?.CompleteMessage || 'The task could not be saved.' };
    }
    return { Success: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    LogError(`ExecuteMeetProposedActionAsTask failed: ${message}`);
    return { Success: false, ErrorMessage: message };
  }
}

/** The first configured task type from {@link MEET_ACTION_TASK_TYPE_NAMES}, or `null`. */
async function resolveActionTaskTypeID(provider: IMetadataProvider): Promise<string | null> {
  const names = MEET_ACTION_TASK_TYPE_NAMES.map((n) => `'${EscapeSQLString(n)}'`).join(', ');
  const result = await RunView.FromMetadataProvider(provider).RunView<{ ID: string; Name: string }>(
    { EntityName: 'MJ: Task Types', ExtraFilter: `Name IN (${names})`, Fields: ['ID', 'Name'], ResultType: 'simple' },
    provider.CurrentUser,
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

/**
 * Answers a recap question about a meeting with the meeting's own context (title, times, transcript and chat) through
 * MJ's simple-prompt API. Returns the answer, or `Success: false` with the reason (the recap keeps the user's draft).
 */
export async function AskMeetingRecapQuestion(
  provider: IMetadataProvider,
  meeting: MeetingInfo,
  request: MeetingRecapAskAgentRequest,
  agentName: string,
): Promise<MeetingRecapAskAgentResult> {
  try {
    const context = await loadMeetingContext(provider, meeting);
    const gql = provider instanceof GraphQLDataProvider ? provider : GraphQLDataProvider.Instance;
    const result = await new GraphQLAIClient(gql).ExecuteSimplePrompt({
      systemPrompt: buildRecapSystemPrompt(agentName, meeting, context),
      messages: [{ role: 'user', message: request.Question }],
      modelPower: 'medium',
    });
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
async function loadMeetingContext(provider: IMetadataProvider, meeting: MeetingInfo): Promise<{ Transcript: string; Chat: string }> {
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
  const gql = provider instanceof GraphQLDataProvider ? provider : GraphQLDataProvider.Instance;
  const [transcript, chat] = await Promise.all([transcriptLoad, new GraphQLMeetingClient(gql).MeetingChatMessages(meeting.ID).catch(() => [])]);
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
