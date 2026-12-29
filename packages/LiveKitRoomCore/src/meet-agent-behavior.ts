/**
 * Intent-first AI co-host behavior presets for MJ Meet.
 *
 * Users pick *what they want the agent to do* (`On Cue`, `Silent Scribe`, `Co-Host`); this module maps
 * that intent onto the realtime bridge's turn-taking knobs (`TurnMode` / `TurnAddressing`) and onto
 * voice-output semantics. Pure, framework-free, and the single place the mapping lives so the green
 * room, the in-call `People & AI` drawer, and any server caller agree.
 *
 * The bridge's own turn modes (see `@memberjunction/ai-realtime-bridge-base` `BridgeTurnMode`):
 * - `Passive` — generate only when addressed.
 * - `Active`  — proactive in silence windows.
 * - `Hybrid`  — speak when addressed, chip in via chat otherwise.
 */

/** What the user asks the AI co-host to be. */
export type MeetAgentBehaviorMode = 'on_cue' | 'silent_scribe' | 'co_host';

/** Bridge turn mode a behavior maps to (mirrors the bridge's `BridgeTurnMode` union). */
export type MeetAgentTurnMode = 'Passive' | 'Active' | 'Hybrid';

/** Bridge addressing mode a behavior maps to (mirrors the bridge's `TurnAddressingMode` union). */
export type MeetAgentTurnAddressing = 'Auto' | 'ModelSide' | 'Regex';

/** How the agent's voice output behaves under a preset. */
export type MeetAgentVoiceOutput = 'Speaks' | 'Muted';

/** The default behavior: the agent speaks when it is named. */
export const DEFAULT_MEET_AGENT_BEHAVIOR_MODE: MeetAgentBehaviorMode = 'on_cue';

/** Full description of a behavior preset — UI copy plus the bridge settings it implies. */
export interface MeetAgentBehaviorPreset {
  Mode: MeetAgentBehaviorMode;
  /** Chip label, e.g. `On Cue`. */
  Label: string;
  /** One-line chip subtitle, e.g. `Speaks when named`. */
  Hint: string;
  /** Font Awesome icon class for the chip. */
  Icon: string;
  TurnMode: MeetAgentTurnMode;
  TurnAddressing: MeetAgentTurnAddressing;
  VoiceOutput: MeetAgentVoiceOutput;
  /** Whether the agent captures notes, decisions and action items into meeting memory. */
  CapturesMemory: boolean;
  /** Whether the agent may contribute without being addressed (voice or chat). */
  Proactive: boolean;
}

/** Ordered catalog of behavior presets (chip order in the UI). */
export const MEET_AGENT_BEHAVIOR_PRESETS: ReadonlyArray<MeetAgentBehaviorPreset> = [
  {
    Mode: 'on_cue',
    Label: 'On Cue',
    Hint: 'Speaks when named',
    Icon: 'fa-solid fa-hand',
    TurnMode: 'Passive',
    TurnAddressing: 'Auto',
    VoiceOutput: 'Speaks',
    CapturesMemory: true,
    Proactive: false,
  },
  {
    Mode: 'silent_scribe',
    Label: 'Silent Scribe',
    Hint: 'Notes & tasks; voice muted for you',
    Icon: 'fa-solid fa-feather-pointed',
    TurnMode: 'Passive',
    TurnAddressing: 'Regex',
    VoiceOutput: 'Muted',
    CapturesMemory: true,
    Proactive: false,
  },
  {
    Mode: 'co_host',
    Label: 'Co-Host',
    Hint: 'Proactive partner',
    Icon: 'fa-solid fa-wand-magic-sparkles',
    TurnMode: 'Hybrid',
    TurnAddressing: 'Auto',
    VoiceOutput: 'Speaks',
    CapturesMemory: true,
    Proactive: true,
  },
];

/** Type guard for {@link MeetAgentBehaviorMode}. */
export function IsMeetAgentBehaviorMode(value: string | null | undefined): value is MeetAgentBehaviorMode {
  return MEET_AGENT_BEHAVIOR_PRESETS.some(p => p.Mode === value);
}

/** Returns the preset for a mode, falling back to {@link DEFAULT_MEET_AGENT_BEHAVIOR_MODE} for unknown input. */
export function GetMeetAgentBehaviorPreset(mode: string | null | undefined): MeetAgentBehaviorPreset {
  const match = MEET_AGENT_BEHAVIOR_PRESETS.find(p => p.Mode === mode);
  if (match) {
    return match;
  }
  return MEET_AGENT_BEHAVIOR_PRESETS.find(p => p.Mode === DEFAULT_MEET_AGENT_BEHAVIOR_MODE) ?? MEET_AGENT_BEHAVIOR_PRESETS[0];
}

/** Bridge turn-taking settings for a behavior mode. */
export interface MeetAgentTurnSettings {
  TurnMode: MeetAgentTurnMode;
  TurnAddressing: MeetAgentTurnAddressing;
  /** `true` when the agent's spoken output should be muted / passive (scribe-only). */
  MuteVoiceOutput: boolean;
}

/** Maps a behavior mode onto the bridge's turn-taking settings. */
export function MapMeetAgentBehaviorToTurnSettings(mode: string | null | undefined): MeetAgentTurnSettings {
  const preset = GetMeetAgentBehaviorPreset(mode);
  return {
    TurnMode: preset.TurnMode,
    TurnAddressing: preset.TurnAddressing,
    MuteVoiceOutput: preset.VoiceOutput === 'Muted',
  };
}

/**
 * Best-effort reverse mapping from bridge settings back to a behavior mode — used to label an agent
 * already seated with explicit turn settings. Muted output always reads as `silent_scribe`; `Active`
 * or `Hybrid` reads as `co_host`; everything else is `on_cue`.
 */
export function InferMeetAgentBehaviorMode(
  turnMode: string | null | undefined,
  voiceMuted: boolean = false,
): MeetAgentBehaviorMode {
  if (voiceMuted) {
    return 'silent_scribe';
  }
  if (turnMode === 'Active' || turnMode === 'Hybrid') {
    return 'co_host';
  }
  return 'on_cue';
}

/** Live presence status shown on the AI tile and the top-bar presence pill. */
export type MeetAgentPresenceStatus = 'On Cue' | 'Listening' | 'Speaking' | 'Thinking' | 'Voice muted' | 'Scribing';

/**
 * Resolves the human status label for an agent from its behavior, pause state, and raw LiveKit agent
 * state (`listening` / `thinking` / `speaking` / `idle` ...).
 */
export function ResolveMeetAgentPresenceStatus(
  mode: string | null | undefined,
  paused: boolean,
  agentState: string | null | undefined,
): MeetAgentPresenceStatus {
  if (paused) {
    // The user muted the agent's voice in their room; the agent itself keeps listening and taking notes.
    return 'Voice muted';
  }
  const state = (agentState ?? '').toLowerCase();
  if (state === 'speaking') {
    return 'Speaking';
  }
  if (state === 'thinking') {
    return 'Thinking';
  }
  const preset = GetMeetAgentBehaviorPreset(mode);
  if (preset.VoiceOutput === 'Muted') {
    return 'Scribing';
  }
  if (state === 'listening') {
    return 'Listening';
  }
  return preset.Proactive ? 'Listening' : 'On Cue';
}
