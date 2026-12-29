import { LogError } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import {
  IsMeetAgentBehaviorMode,
  MapMeetAgentBehaviorToTurnSettings,
  type MeetAgentBehaviorMode,
  type MeetAgentTurnAddressing,
  type MeetAgentTurnMode,
} from '@memberjunction/livekit-room-core';

/**
 * Per-host, per-meeting AI co-host behavior preference (`On Cue` / `Silent Scribe` / `Co-Host`) chosen when a meeting is
 * scheduled or edited. Meetings carry no behavior column, so the host's choice is kept as a user setting and applied
 * when that host launches the meeting (Green Room default + the scheduled agent's start-time turn settings).
 */
export const MEET_SCHEDULED_BEHAVIOR_SETTING_PREFIX = 'Meet/ScheduledAgentBehavior/';

/** The `MJ: User Settings` key for a meeting's scheduled behavior (lower-cased id: one key per meeting on any DB). */
export function MeetScheduledBehaviorSettingKey(meetingId: string): string {
  return `${MEET_SCHEDULED_BEHAVIOR_SETTING_PREFIX}${meetingId.trim().toLowerCase()}`;
}

/** The settings store the helpers use (the `UserInfoEngine` surface; injectable for tests). */
export type MeetBehaviorSettingsStore = Pick<UserInfoEngine, 'GetSetting' | 'SetSetting' | 'DeleteSetting'>;

/** Reads the host's saved behavior for `meetingId`, or `null` when none (or an unknown value) is stored. */
export function ReadMeetScheduledAgentBehavior(
  meetingId: string | null | undefined,
  store: MeetBehaviorSettingsStore = UserInfoEngine.Instance,
): MeetAgentBehaviorMode | null {
  if (!meetingId?.trim()) {
    return null;
  }
  try {
    const raw = store.GetSetting(MeetScheduledBehaviorSettingKey(meetingId))?.trim();
    return IsMeetAgentBehaviorMode(raw) ? raw : null;
  } catch (err) {
    LogError(`ReadMeetScheduledAgentBehavior: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/**
 * Saves (or, for `null`, clears) the host's behavior for `meetingId`. Returns whether the setting was persisted; a
 * failure is logged and never blocks the meeting save it accompanies.
 */
export async function SaveMeetScheduledAgentBehavior(
  meetingId: string | null | undefined,
  mode: MeetAgentBehaviorMode | null,
  store: MeetBehaviorSettingsStore = UserInfoEngine.Instance,
): Promise<boolean> {
  if (!meetingId?.trim()) {
    return false;
  }
  const key = MeetScheduledBehaviorSettingKey(meetingId);
  try {
    if (mode === null) {
      return store.GetSetting(key) === undefined ? true : await store.DeleteSetting(key);
    }
    return await store.SetSetting(key, mode);
  } catch (err) {
    LogError(`SaveMeetScheduledAgentBehavior: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/** Start-time turn settings for a scheduled agent (`StartMeetingInput.AgentTurnMode` / `AgentTurnAddressing`). */
export interface MeetScheduledAgentStartSettings {
  AgentTurnMode: MeetAgentTurnMode;
  AgentTurnAddressing: MeetAgentTurnAddressing;
}

/** Maps a behavior onto the bridge turn settings a scheduled agent should start with. */
export function MeetScheduledAgentStartSettings(mode: MeetAgentBehaviorMode): MeetScheduledAgentStartSettings {
  const settings = MapMeetAgentBehaviorToTurnSettings(mode);
  return { AgentTurnMode: settings.TurnMode, AgentTurnAddressing: settings.TurnAddressing };
}
