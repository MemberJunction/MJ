/**
 * Focused L1 DOM renderer for the optional Meeting Prep Dossier detail drawer.
 * Strictly gated behind `ShowDetailDrawer` — never rendered on Data Viewing surfaces unless opted in.
 */

import type {
  CalendarEventDossierModel,
  CalendarEventModel,
  CalendarFreeBusyInterval,
  CalendarRsvpAction,
  CalendarSourceSummary,
} from '../types/calendar-models.js';
import { CalendarIdsEqual } from '../engines/calendar-ids.js';
import {
  FormatJoinMeetingButtonLabel,
  ResolveCalendarFeatureVisibility,
} from '../engines/calendar-capability.engine.js';
import {
  AddCalendarDays,
  ExtractAllDayCivilDateKey,
  ParseCalendarDateKey,
} from '../engines/calendar-layout.engine.js';
import { ValidateSafeMeetingJoinUrl } from '../engines/meeting-url.engine.js';
import { CalendarDomListenerBag, CreateBtn, CreateEl, FormatEventTimeSpan } from './dom-helpers.js';

/** Parameters for {@link RenderCalendarDossierDrawer}. */
export interface CalendarDossierRenderParams {
  Doc: Document;
  Event: CalendarEventModel;
  Sources: readonly CalendarSourceSummary[];
  AllEvents: readonly CalendarEventModel[];
  Dossier: CalendarEventDossierModel | null;
  IsLoadingDossier: boolean;
  HasDossierLoader: boolean;
  ReadOnly: boolean;
  ShowConflictIndicators: boolean;
  ShowRsvpIndicators: boolean;
  ExternalConflicts?: readonly CalendarFreeBusyInterval[];
  PendingRsvpEventIds: ReadonlySet<string>;
  RsvpErrorByEventId: ReadonlyMap<string, string>;
  Listeners: CalendarDomListenerBag;
  OnClose: () => void;
  OnEditEvent?: (event: CalendarEventModel) => void;
  OnCancelEvent?: (event: CalendarEventModel) => void;
  OnRespondRsvp?: (event: CalendarEventModel, action: CalendarRsvpAction) => void;
  OnProposeNewTime?: (event: CalendarEventModel) => void;
  OnAttachEventToRecord?: (event: CalendarEventModel) => void;
  OnOpenRecord?: (entityName: string, recordId: string) => void;
  OnOpenThread?: (threadId: string) => void;
}

/** Render the right-hand Meeting Prep Dossier drawer for a selected calendar event. */
export function RenderCalendarDossierDrawer(params: CalendarDossierRenderParams): HTMLElement {
  const { Doc, Event, Sources, Listeners } = params;
  // H6: never use a dossier belonging to a different event
  const matchingDossier =
    params.Dossier && CalendarIdsEqual(params.Dossier.Event.ID, Event.ID)
      ? params.Dossier
      : null;

  const drawer = CreateEl(Doc, 'aside', 'mj-cal-dossier');
  drawer.setAttribute('aria-label', `Meeting details: ${Event.Subject}`);
  drawer.dataset['testid'] = 'cal-dossier-drawer';

  const source = Sources.find((s) => CalendarIdsEqual(s.SourceID, Event.SourceID)) ?? null;
  const vis = ResolveCalendarFeatureVisibility(source, Event);

  drawer.appendChild(buildHeader(Doc, Event, Listeners, params.OnClose));
  drawer.appendChild(buildMetaBlock(Doc, Event));

  const actionsRow = buildActionButtons(
    Doc,
    Event,
    matchingDossier,
    params.IsLoadingDossier,
    params.HasDossierLoader,
    params.ReadOnly,
    vis,
    Listeners,
    params.OnEditEvent,
    params.OnCancelEvent,
  );
  if (actionsRow.childElementCount > 0) drawer.appendChild(actionsRow);

  if (params.ShowRsvpIndicators && !params.ReadOnly) {
    appendRsvpSection(Doc, drawer, Event, vis.CanRespondRSVP, params);
  }

  if (params.ShowConflictIndicators) {
    appendConflictAlert(Doc, drawer, Event, matchingDossier, params.AllEvents, params.ExternalConflicts);
  }

  appendAttendeesSection(Doc, drawer, Event);
  appendConnectedRecordsSection(
    Doc,
    drawer,
    Event,
    matchingDossier,
    params.IsLoadingDossier,
    params.ReadOnly,
    Listeners,
    params.OnAttachEventToRecord,
    params.OnOpenRecord,
  );
  appendRelatedThreadsSection(Doc, drawer, matchingDossier, Listeners, params.OnOpenThread);

  return drawer;
}

function buildHeader(
  doc: Document,
  event: CalendarEventModel,
  listeners: CalendarDomListenerBag,
  onClose: () => void,
): HTMLElement {
  const head = CreateEl(doc, 'div', 'mj-cal-dossier-head');
  const titleWrap = CreateEl(doc, 'div');
  const badge = CreateEl(doc, 'span', 'mj-cal-provider-chip', event.ProviderLabel);
  badge.dataset['slot'] = event.ColorSlot;
  titleWrap.appendChild(badge);
  titleWrap.appendChild(CreateEl(doc, 'h3', 'mj-cal-dossier-title', event.Subject));
  const closeBtn = CreateBtn(doc, 'mj-cal-icon-btn', '×', 'cal-dossier-close-btn');
  closeBtn.setAttribute('aria-label', 'Close meeting dossier');
  listeners.Add(closeBtn, 'click', () => onClose());
  head.append(titleWrap, closeBtn);
  return head;
}

function buildMetaBlock(doc: Document, event: CalendarEventModel): HTMLElement {
  const meta = CreateEl(doc, 'div', 'mj-cal-dossier-meta');
  if (event.IsAllDay) {
    meta.appendChild(CreateEl(doc, 'div', 'mj-cal-dossier-meta-line', formatAllDayRange(event)));
  } else {
    const startDate = new Date(event.StartIso);
    const dateLine = startDate.toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    meta.appendChild(
      CreateEl(doc, 'div', 'mj-cal-dossier-meta-line', `${dateLine} · ${FormatEventTimeSpan(event.StartIso, event.EndIso)}`),
    );
  }
  if (event.Location) {
    meta.appendChild(CreateEl(doc, 'div', 'mj-cal-dossier-meta-line', `Location: ${event.Location}`));
  }
  if (event.RecurrenceSummary) {
    meta.appendChild(CreateEl(doc, 'div', 'mj-cal-dossier-meta-line', `Repeats: ${event.RecurrenceSummary}`));
  }
  return meta;
}

function formatAllDayRange(event: CalendarEventModel): string {
  const startKey = ExtractAllDayCivilDateKey(event.StartIso);
  const endKey = ExtractAllDayCivilDateKey(event.EndIso);
  const startLabel = startKey
    ? ParseCalendarDateKey(startKey).toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    : 'All day';
  const lastInclusiveKey = endKey && startKey && endKey > startKey ? AddCalendarDays(endKey, -1) : startKey;
  if (lastInclusiveKey && startKey && lastInclusiveKey > startKey) {
    const endLabel = ParseCalendarDateKey(lastInclusiveKey).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    return `${startLabel} – ${endLabel} · All day`;
  }
  return `${startLabel} · All day`;
}

function buildActionButtons(
  doc: Document,
  event: CalendarEventModel,
  dossier: CalendarEventDossierModel | null,
  isLoadingDossier: boolean,
  hasDossierLoader: boolean,
  readOnly: boolean,
  vis: ReturnType<typeof ResolveCalendarFeatureVisibility>,
  listeners: CalendarDomListenerBag,
  onEditEvent?: (event: CalendarEventModel) => void,
  onCancelEvent?: (event: CalendarEventModel) => void,
): HTMLElement {
  const actionsRow = CreateEl(doc, 'div', 'mj-cal-dossier-actions');
  const safeJoin = ValidateSafeMeetingJoinUrl(event.OnlineMeetingUrl);
  if (safeJoin) {
    const joinLink = CreateEl(
      doc,
      'a',
      'mj-cal-btn mj-cal-btn-primary',
      FormatJoinMeetingButtonLabel(event.OnlineMeetingProvider),
    );
    joinLink.href = safeJoin;
    joinLink.target = '_blank';
    joinLink.rel = 'noopener noreferrer';
    joinLink.dataset['testid'] = 'cal-dossier-join-btn';
    actionsRow.appendChild(joinLink);
  }
  if (!readOnly && vis.CanEditEvent && onEditEvent) {
    const editBtn = CreateBtn(doc, 'mj-cal-btn', 'Edit', 'cal-dossier-edit-btn');
    // H7: merge privacy flags conservatively and require authoritative dossier when loader is configured
    const isPrivate = Boolean(event.IsPrivate || dossier?.Event.IsPrivate);
    const missingAuthoritativeDossier = hasDossierLoader && !dossier;
    const isIncomplete =
      isPrivate ||
      event.IsEditableComplete === false ||
      dossier?.Event.IsEditableComplete === false ||
      (dossier !== null && dossier.CanEdit === false) ||
      missingAuthoritativeDossier;
    editBtn.disabled = isLoadingDossier || isIncomplete;
    if (editBtn.disabled && !isLoadingDossier) {
      editBtn.title = isPrivate
        ? 'Private events cannot be edited here.'
        : 'Full event details could not be loaded for editing.';
    }
    listeners.Add(editBtn, 'click', () => {
      if (!editBtn.disabled) {
        onEditEvent(dossier ? dossier.Event : event);
      }
    });
    actionsRow.appendChild(editBtn);
  }
  if (!readOnly && vis.CanCancelEvent && onCancelEvent) {
    const cancelBtn = CreateBtn(doc, 'mj-cal-btn mj-cal-btn-danger', 'Cancel Event', 'cal-dossier-cancel-btn');
    listeners.Add(cancelBtn, 'click', () => onCancelEvent(event));
    actionsRow.appendChild(cancelBtn);
  }
  return actionsRow;
}

function appendRsvpSection(
  doc: Document,
  drawer: HTMLElement,
  event: CalendarEventModel,
  canRespondRsvp: boolean,
  params: CalendarDossierRenderParams,
): void {
  if (!canRespondRsvp || !params.OnRespondRsvp) return;

  const rsvpRow = CreateEl(doc, 'div', 'mj-cal-rsvp-row');
  rsvpRow.dataset['testid'] = 'cal-dossier-rsvp-bar';
  const evtKey = event.ID.toLowerCase();
  const isPending = params.PendingRsvpEventIds.has(evtKey);
  const choices: Array<{ Label: string; Value: CalendarRsvpAction; Status: CalendarEventModel['ResponseStatus'] }> = [
    { Label: 'Accept', Value: 'Accept', Status: 'Accepted' },
    { Label: 'Tentative', Value: 'TentativelyAccept', Status: 'Tentative' },
    { Label: 'Decline', Value: 'Decline', Status: 'Declined' },
  ];
  for (const ch of choices) {
    const btn = CreateBtn(doc, 'mj-cal-rsvp-btn', ch.Label, `cal-dossier-rsvp-${ch.Value}`);
    btn.dataset['rsvp'] = ch.Value;
    btn.setAttribute('aria-pressed', String(event.ResponseStatus === ch.Status));
    btn.disabled = isPending;
    params.Listeners.Add(btn, 'click', () => params.OnRespondRsvp?.(event, ch.Value));
    rsvpRow.appendChild(btn);
  }
  if (params.OnProposeNewTime) {
    const proposeBtn = CreateBtn(doc, 'mj-cal-rsvp-btn', 'Propose New Time', 'cal-dossier-propose-time-btn');
    proposeBtn.disabled = isPending;
    params.Listeners.Add(proposeBtn, 'click', () => params.OnProposeNewTime?.(event));
    rsvpRow.appendChild(proposeBtn);
  }
  drawer.appendChild(rsvpRow);

  const rsvpErr = params.RsvpErrorByEventId.get(evtKey);
  if (rsvpErr) {
    const errEl = CreateEl(doc, 'div', 'mj-cal-conflict-alert', rsvpErr);
    errEl.dataset['testid'] = 'cal-dossier-rsvp-error';
    drawer.appendChild(errEl);
  }
}

function appendConflictAlert(
  doc: Document,
  drawer: HTMLElement,
  event: CalendarEventModel,
  dossier: CalendarEventDossierModel | null,
  allEvents: readonly CalendarEventModel[],
  externalConflicts?: readonly CalendarFreeBusyInterval[],
): void {
  const conflicts = dossier?.Conflicts ?? externalConflicts ?? [];
  if (conflicts.length === 0 && (event.ConflictEventIDs?.length ?? 0) === 0) return;

  const conflictNames =
    conflicts.length > 0
      ? conflicts.map((c) => c.Subject || 'Busy').join(', ')
      : allEvents
          .filter((other) => (event.ConflictEventIDs ?? []).some((cid) => CalendarIdsEqual(cid, other.ID)))
          .map((other) => other.Subject)
          .join(', ');
  const alertEl = CreateEl(
    doc,
    'div',
    'mj-cal-conflict-alert',
    `Schedule overlap: conflicts with ${conflictNames || 'another meeting'}.`,
  );
  alertEl.dataset['testid'] = 'cal-dossier-conflict-alert';
  drawer.appendChild(alertEl);
}

function appendAttendeesSection(doc: Document, drawer: HTMLElement, event: CalendarEventModel): void {
  if (event.Attendees.length === 0) return;
  const attSec = CreateEl(doc, 'div', 'mj-cal-dossier-section');
  attSec.appendChild(CreateEl(doc, 'div', 'mj-cal-section-label', `Attendees (${event.Attendees.length})`));
  for (const att of event.Attendees) {
    const row = CreateEl(doc, 'div', 'mj-cal-attendee-row');
    const label = att.DisplayName ? `${att.DisplayName}` : att.Email;
    row.appendChild(
      CreateEl(doc, 'span', 'mj-cal-attendee-name', att.IsOrganizer ? `${label} (Organizer)` : label),
    );
    const status = CreateEl(
      doc,
      'span',
      'mj-cal-attendee-rsvp',
      att.Response === 'None' ? 'Pending' : att.Response,
    );
    status.dataset['status'] = att.Response;
    row.appendChild(status);
    attSec.appendChild(row);
  }
  drawer.appendChild(attSec);
}

function appendConnectedRecordsSection(
  doc: Document,
  drawer: HTMLElement,
  event: CalendarEventModel,
  dossier: CalendarEventDossierModel | null,
  isLoadingDossier: boolean,
  readOnly: boolean,
  listeners: CalendarDomListenerBag,
  onAttach?: (event: CalendarEventModel) => void,
  onOpenRecord?: (entityName: string, recordId: string) => void,
): void {
  const recSec = CreateEl(doc, 'div', 'mj-cal-dossier-section');
  const recHead = CreateEl(doc, 'div', 'mj-cal-dossier-section-head');
  const linkedRecords = dossier?.LinkedRecords ?? [];
  recHead.appendChild(CreateEl(doc, 'div', 'mj-cal-section-label', `Connected Records (${linkedRecords.length})`));
  if (!readOnly && onAttach) {
    const attachBtn = CreateBtn(doc, 'mj-cal-myday-link', '+ Attach', 'cal-dossier-attach-btn');
    listeners.Add(attachBtn, 'click', () => onAttach(event));
    recHead.appendChild(attachBtn);
  }
  recSec.appendChild(recHead);
  if (isLoadingDossier) {
    recSec.appendChild(CreateEl(doc, 'div', 'mj-cal-card-secondary', 'Loading linked records...'));
  } else if (linkedRecords.length === 0) {
    recSec.appendChild(CreateEl(doc, 'div', 'mj-cal-card-secondary', 'No linked MJ records yet.'));
  } else {
    for (const rec of linkedRecords) {
      const card = CreateBtn(doc, 'mj-cal-record-card', '', `cal-dossier-record-${rec.RecordID}`);
      card.append(
        CreateEl(doc, 'span', 'mj-cal-card-primary', rec.DisplayName),
        CreateEl(doc, 'span', 'mj-cal-card-secondary', rec.Subtitle ?? `${rec.EntityName} · ${rec.RecordID}`),
      );
      listeners.Add(card, 'click', () => onOpenRecord?.(rec.EntityName, rec.RecordID));
      recSec.appendChild(card);
    }
  }
  drawer.appendChild(recSec);
}

function appendRelatedThreadsSection(
  doc: Document,
  drawer: HTMLElement,
  dossier: CalendarEventDossierModel | null,
  listeners: CalendarDomListenerBag,
  onOpenThread?: (threadId: string) => void,
): void {
  const thSec = CreateEl(doc, 'div', 'mj-cal-dossier-section');
  const relatedThreads = dossier?.RelatedThreads ?? [];
  thSec.appendChild(CreateEl(doc, 'div', 'mj-cal-section-label', `Related Inbox Threads (${relatedThreads.length})`));
  if (relatedThreads.length === 0) {
    thSec.appendChild(CreateEl(doc, 'div', 'mj-cal-card-secondary', 'No related Inbox conversations found.'));
  } else {
    for (const th of relatedThreads) {
      const card = CreateBtn(doc, 'mj-cal-thread-card', '', `cal-dossier-thread-${th.ThreadID}`);
      card.append(
        CreateEl(doc, 'span', 'mj-cal-card-primary', th.Subject),
        CreateEl(doc, 'span', 'mj-cal-card-secondary', `${th.ParticipantSummary} · ${th.ChannelName}`),
      );
      listeners.Add(card, 'click', () => onOpenThread?.(th.ThreadID));
      thSec.appendChild(card);
    }
  }
  drawer.appendChild(thSec);
}
