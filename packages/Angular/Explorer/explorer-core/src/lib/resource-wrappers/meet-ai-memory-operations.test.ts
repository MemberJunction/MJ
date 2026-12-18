import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import type { MJTaskEntity } from '@memberjunction/core-entities';
import type { MeetProposedAction } from '@memberjunction/ng-mj-livekit-room';
import {
  ExecuteMeetProposedActionAsTask,
  MEET_PROPOSAL_DECISIONS_SETTING_PREFIX,
  MeetProposedActionLedger,
  type MeetProposalSettingsStore,
} from './meet-ai-memory-operations';

/** In-memory `UserInfoEngine` settings double. */
class FakeSettings implements MeetProposalSettingsStore {
  public readonly Values = new Map<string, string>();
  public GetSetting(key: string): string | undefined {
    return this.Values.get(key);
  }
  public async SetSetting(key: string, value: string): Promise<boolean> {
    this.Values.set(key, value);
    return true;
  }
}

/** The task fields the executor writes, plus a counted Save. */
type TaskDouble = Pick<MJTaskEntity, 'Name' | 'Description' | 'TypeID' | 'EnvironmentID' | 'UserID' | 'Status' | 'NewRecord' | 'Save' | 'LatestResult'>;

function fakeProvider(save: () => Promise<boolean>): IMetadataProvider {
  const user = new UserInfo(undefined, { ID: '22222222-2222-4222-8222-222222222222', Name: 'Elena Vance', Email: 'elena@example.test' });
  const provider: Pick<IMetadataProvider, 'CurrentUser' | 'GetEntityObject'> = {
    CurrentUser: user,
    GetEntityObject: (async () => {
      const task: Partial<TaskDouble> = { NewRecord: () => true, Save: save };
      return task;
    }) as IMetadataProvider['GetEntityObject'],
  };
  return provider as IMetadataProvider;
}

const ACTION: MeetProposedAction = { ID: 'proposal-1', Title: 'Send revised MSA', Detail: 'Owner: Elena', ProposedBy: 'Sage' };
const MEETING = { ID: 'MEETING-1', Title: 'Acme Corp sync' };

describe('MeetProposedActionLedger (H5-R2)', () => {
  afterEach(() => vi.restoreAllMocks());

  const stubTaskTypes = () =>
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: async () => ({ Success: true, Results: [{ ID: 'tt-1', Name: 'Task' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '' }),
    } as Pick<RunView, 'RunView'> as RunView);

  it('executing the same proposal twice saves exactly ONE task', async () => {
    stubTaskTypes();
    const save = vi.fn(async () => true);
    const provider = fakeProvider(save);
    const ledger = new MeetProposedActionLedger(new FakeSettings());
    const run = () => ExecuteMeetProposedActionAsTask(provider, ACTION, MEETING);

    const first = await ledger.ExecuteOnce(MEETING.ID, ACTION, run);
    const second = await ledger.ExecuteOnce(MEETING.ID, ACTION, run);

    expect(first.Success).toBe(true);
    expect(second).toEqual({ Success: true, Duplicate: true });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('concurrent approvals share one execution', async () => {
    stubTaskTypes();
    let release: (ok: boolean) => void = () => undefined;
    const save = vi.fn(() => new Promise<boolean>((res) => (release = res)));
    const provider = fakeProvider(save);
    const ledger = new MeetProposedActionLedger(new FakeSettings());
    const run = () => ExecuteMeetProposedActionAsTask(provider, ACTION, MEETING);

    const a = ledger.ExecuteOnce(MEETING.ID, ACTION, run);
    const b = ledger.ExecuteOnce(MEETING.ID, ACTION, run);
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    release(true);
    const [ra, rb] = await Promise.all([a, b]);

    expect(save).toHaveBeenCalledTimes(1);
    expect(ra.Success).toBe(true);
    expect(rb).toEqual({ Success: true, Duplicate: true });
  });

  it('a failed execution is not recorded, so the user can retry', async () => {
    const ledger = new MeetProposedActionLedger(new FakeSettings());
    const execute = vi.fn(async () => ({ Success: false, ErrorMessage: 'Save rejected' }));
    expect((await ledger.ExecuteOnce(MEETING.ID, ACTION, execute)).Success).toBe(false);
    execute.mockResolvedValueOnce({ Success: true, ErrorMessage: '' });
    expect((await ledger.ExecuteOnce(MEETING.ID, ACTION, execute)).Duplicate).toBeUndefined();
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('persists approved and dismissed ids per meeting, so a fresh ledger (reload) refuses re-execution', async () => {
    const settings = new FakeSettings();
    const ledger = new MeetProposedActionLedger(settings);
    await ledger.ExecuteOnce(MEETING.ID, ACTION, async () => ({ Success: true }));
    ledger.RecordDismissed(MEETING.ID, 'proposal-2');
    await Promise.resolve();

    expect([...settings.Values.keys()]).toEqual([`${MEET_PROPOSAL_DECISIONS_SETTING_PREFIX}meeting-1`]);
    const reloaded = new MeetProposedActionLedger(settings);
    expect(reloaded.Decisions(MEETING.ID)).toEqual({ Approved: ['proposal-1'], Dismissed: ['proposal-2'] });
    const execute = vi.fn(async () => ({ Success: true }));
    expect(await reloaded.ExecuteOnce(MEETING.ID, ACTION, execute)).toEqual({ Success: true, Duplicate: true });
    expect(execute).not.toHaveBeenCalled();
  });
});
