/**
 * Single coordinated overlay / drawer state machine for the MJ Meet room.
 *
 * Every transient surface in the room — the right drawer and its tabs, the dock popovers, the
 * modals, and the stage mode — is one immutable state value advanced by one pure reducer. That makes
 * mutual exclusion a property of the reducer rather than a convention every component has to
 * remember:
 *
 * - Exactly ONE transient surface is active at a time: the drawer, a popover, or a modal. Opening any
 *   one of them closes the other two, so AI Memory + Devices or People & AI + Invite can never stack.
 * - Exactly one right drawer exists; switching tabs (`memory` / `people` / `chat`) swaps its content,
 *   never stacks a second panel.
 * - The drawer tab hidden by a popover/modal is remembered in `ReturnDrawer`: closing that popover or
 *   modal (explicitly or with `Escape`) reopens it, so a quick Devices check does not lose the drawer.
 * - `Escape` closes the one active surface.
 */

/** The right drawer's active tab (`none` = closed). */
export type MeetDrawerTab = 'none' | 'memory' | 'people' | 'chat';

/** The dock popover currently open (`none` = closed). */
export type MeetPopover = 'none' | 'devices' | 'share' | 'more' | 'layout';

/** The modal currently open (`none` = closed). */
export type MeetModal = 'none' | 'invite' | 'schedule';

/** What the main stage shows. */
export type MeetStageMode = 'video' | 'whiteboard';

/** The coordinated overlay state. */
export interface MeetOverlayCoordinatorState {
  ActiveDrawer: MeetDrawerTab;
  ActivePopover: MeetPopover;
  ActiveModal: MeetModal;
  StageMode: MeetStageMode;
  /**
   * The drawer tab a popover or modal displaced (`none` = nothing to restore). Not a visible surface: it only
   * records which drawer tab reopens when that popover/modal closes. Optional for states built by hand.
   */
  ReturnDrawer?: MeetDrawerTab;
}

/** Actions accepted by {@link ReduceMeetOverlayState}. */
export type MeetOverlayAction =
  | { Type: 'OpenDrawer'; Tab: Exclude<MeetDrawerTab, 'none'> }
  | { Type: 'ToggleDrawer'; Tab: Exclude<MeetDrawerTab, 'none'> }
  | { Type: 'CloseDrawer' }
  | { Type: 'OpenPopover'; Popover: Exclude<MeetPopover, 'none'> }
  | { Type: 'TogglePopover'; Popover: Exclude<MeetPopover, 'none'> }
  | { Type: 'ClosePopover' }
  | { Type: 'OpenModal'; Modal: Exclude<MeetModal, 'none'> }
  | { Type: 'CloseModal' }
  | { Type: 'SetStageMode'; Mode: MeetStageMode }
  | { Type: 'Escape' }
  | { Type: 'CloseAll' };

/** The initial (everything closed, video stage) state. */
export const INITIAL_MEET_OVERLAY_STATE: Readonly<MeetOverlayCoordinatorState> = Object.freeze({
  ActiveDrawer: 'none',
  ActivePopover: 'none',
  ActiveModal: 'none',
  StageMode: 'video',
  ReturnDrawer: 'none',
});

/** Creates a fresh overlay state, optionally seeded with partial overrides. */
export function CreateMeetOverlayState(seed: Partial<MeetOverlayCoordinatorState> = {}): MeetOverlayCoordinatorState {
  return NormalizeMeetOverlayState({ ...INITIAL_MEET_OVERLAY_STATE, ...seed });
}

/**
 * Restores the exclusion invariants on an arbitrary state (e.g. one assembled from independent
 * `@Input()`s): one active surface, with a modal winning over a popover, and either winning over the
 * drawer (which is remembered in `ReturnDrawer`).
 */
export function NormalizeMeetOverlayState(state: MeetOverlayCoordinatorState): MeetOverlayCoordinatorState {
  let next = state;
  if (next.ActiveModal !== 'none' && next.ActivePopover !== 'none') {
    next = { ...next, ActivePopover: 'none' };
  }
  if ((next.ActiveModal !== 'none' || next.ActivePopover !== 'none') && next.ActiveDrawer !== 'none') {
    next = { ...next, ReturnDrawer: next.ActiveDrawer, ActiveDrawer: 'none' };
  }
  return next;
}

/**
 * Pure reducer advancing the overlay state. Returns the same reference when the action is a no-op so
 * callers can cheaply skip change emission (`next === prev`).
 */
export function ReduceMeetOverlayState(
  state: MeetOverlayCoordinatorState,
  action: MeetOverlayAction,
): MeetOverlayCoordinatorState {
  switch (action.Type) {
    case 'OpenDrawer':
      return patch(state, { ActiveDrawer: action.Tab, ActivePopover: 'none', ActiveModal: 'none', ReturnDrawer: 'none' });
    case 'ToggleDrawer':
      return patch(state, {
        ActiveDrawer: state.ActiveDrawer === action.Tab ? 'none' : action.Tab,
        ActivePopover: 'none',
        ActiveModal: 'none',
        ReturnDrawer: 'none',
      });
    case 'CloseDrawer':
      return patch(state, { ActiveDrawer: 'none', ReturnDrawer: 'none' });
    case 'OpenPopover':
      return patch(state, { ...displaceDrawer(state), ActivePopover: action.Popover, ActiveModal: 'none' });
    case 'TogglePopover':
      return state.ActivePopover === action.Popover
        ? patch(state, restoreDrawer(state, { ActivePopover: 'none' }))
        : patch(state, { ...displaceDrawer(state), ActivePopover: action.Popover, ActiveModal: 'none' });
    case 'ClosePopover':
      return state.ActivePopover === 'none' ? state : patch(state, restoreDrawer(state, { ActivePopover: 'none' }));
    case 'OpenModal':
      return patch(state, { ...displaceDrawer(state), ActiveModal: action.Modal, ActivePopover: 'none' });
    case 'CloseModal':
      return state.ActiveModal === 'none' ? state : patch(state, restoreDrawer(state, { ActiveModal: 'none' }));
    case 'SetStageMode':
      return patch(state, restoreDrawer(state, { StageMode: action.Mode, ActivePopover: 'none' }));
    case 'Escape':
      return reduceEscape(state);
    case 'CloseAll':
      return patch(state, { ActiveDrawer: 'none', ActivePopover: 'none', ActiveModal: 'none', ReturnDrawer: 'none' });
    default:
      return state;
  }
}

/** Hides the open drawer behind a popover/modal, remembering its tab (keeps an already-remembered tab). */
function displaceDrawer(state: MeetOverlayCoordinatorState): Partial<MeetOverlayCoordinatorState> {
  if (state.ActiveDrawer === 'none') {
    return {};
  }
  return { ActiveDrawer: 'none', ReturnDrawer: state.ActiveDrawer };
}

/**
 * Applies `changes` and, when they leave no popover or modal open, reopens the drawer tab a popover/modal displaced.
 */
function restoreDrawer(
  state: MeetOverlayCoordinatorState,
  changes: Partial<MeetOverlayCoordinatorState>,
): Partial<MeetOverlayCoordinatorState> {
  const popover = changes.ActivePopover ?? state.ActivePopover;
  const modal = changes.ActiveModal ?? state.ActiveModal;
  const returnTo = state.ReturnDrawer ?? 'none';
  if (popover !== 'none' || modal !== 'none' || returnTo === 'none') {
    return changes;
  }
  return { ...changes, ActiveDrawer: returnTo, ReturnDrawer: 'none' };
}

/** Whether any transient layer (drawer, popover, or modal) is open. */
export function HasOpenMeetOverlay(state: MeetOverlayCoordinatorState): boolean {
  return state.ActiveDrawer !== 'none' || state.ActivePopover !== 'none' || state.ActiveModal !== 'none';
}

function reduceEscape(state: MeetOverlayCoordinatorState): MeetOverlayCoordinatorState {
  if (state.ActiveModal !== 'none') {
    return patch(state, restoreDrawer(state, { ActiveModal: 'none' }));
  }
  if (state.ActivePopover !== 'none') {
    return patch(state, restoreDrawer(state, { ActivePopover: 'none' }));
  }
  if (state.ActiveDrawer !== 'none') {
    return patch(state, { ActiveDrawer: 'none', ReturnDrawer: 'none' });
  }
  return state;
}

function patch(
  state: MeetOverlayCoordinatorState,
  changes: Partial<MeetOverlayCoordinatorState>,
): MeetOverlayCoordinatorState {
  const next = { ...state, ...changes };
  const unchanged =
    next.ActiveDrawer === state.ActiveDrawer &&
    next.ActivePopover === state.ActivePopover &&
    next.ActiveModal === state.ActiveModal &&
    next.StageMode === state.StageMode &&
    (next.ReturnDrawer ?? 'none') === (state.ReturnDrawer ?? 'none');
  return unchanged ? state : next;
}
