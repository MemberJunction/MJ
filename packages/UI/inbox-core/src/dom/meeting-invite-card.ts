/**
 * Reusable L1 Vanilla DOM builder for Outlook-caliber Meeting Invite Scheduling Cards.
 * Renders status pill, formatted local time + duration, recurrence badge, location,
 * 1-click Join link (strictly validated `https:`), Accept / Tentative / Decline segmented
 * RSVP bar with optimistic state + rollback error alert, and a collapsible `<details>`
 * attendee RSVP list. 100% semantic `--mj-*` design tokens.
 */

import {
  FormatMeetingJoinButtonLabel,
  FormatMeetingScheduleLine,
  FormatMeetingStatusPill,
  ResolveEffectiveMeetingMessageType,
  ResolveMeetingOrganizer,
  ResolveMeetingResponder,
  ShouldCheckMeetingInviteConflicts,
  SummarizeMeetingAttendees,
  ValidateSafeMeetingJoinUrl,
  type InboxMeetingMessageContext,
} from '../engines/meeting-invite.engine.js';
import type {
  InboxMeetingAttendeeModel,
  InboxMeetingInviteModel,
  InboxMeetingResponseStatus,
  InboxMeetingRsvpAction,
  InboxMessageModel,
} from '../types/inbox-models.js';
import type { CalendarConflictCheckResult, CalendarSuggestedTimeSlot } from '@memberjunction/calendar-core';
import { BuildInviteConflictSummaryLabel } from '@memberjunction/calendar-core';
import {
  CreateBtn,
  CreateEl,
  ExtractInitials,
  ResolveAvatarToneIndex,
  type InboxDomListenerBag,
} from './dom-helpers.js';

/** Options passed to {@link BuildMeetingInviteCard}. */
export interface MeetingInviteCardOptions {
  Document: Document;
  Listeners: InboxDomListenerBag;
  Message: InboxMessageModel;
  Invite: InboxMeetingInviteModel;
  /** True when the collapsible attendee `<details>` list is currently expanded. */
  IsAttendeesExpanded: boolean;
  /** Active in-flight RSVP action (renders spinner & disables buttons until settled). */
  PendingRsvpAction?: InboxMeetingRsvpAction | null;
  /** Inline rollback error text shown when an RSVP server round-trip fails. */
  InlineErrorMessage?: string | null;
  /** Polite live-region announcement text after an RSVP completes. */
  StatusAnnouncement?: string | null;
  /** Optional explicit timezone/locale override (used by deterministic tests). */
  TimeZone?: string;
  Locale?: string;
  OnRespond?: (message: InboxMessageModel, action: InboxMeetingRsvpAction) => void;
  OnToggleAttendees: (messageID: string, expanded: boolean) => void;
  OnDismissError: (messageID: string) => void;
  /** Optional live cross-calendar conflict check result from `Inbox.CheckInviteConflicts`. */
  ConflictCheck?: CalendarConflictCheckResult | null;
  /** Number of user calendars successfully checked. */
  CheckedSourceCount?: number;
  /** Optional callback triggered when the user clicks "Propose New Time" on a conflicting invite. */
  OnProposeNewTime?: (slots: CalendarSuggestedTimeSlot[]) => void;
}

interface AttendeeDisplayRow {
  Name: string;
  Email: string;
  RoleTag: string | null;
  Status: InboxMeetingResponseStatus;
}

const RSVP_OPTIONS: ReadonlyArray<{
  Action: InboxMeetingRsvpAction;
  MatchStatus: InboxMeetingResponseStatus;
  Label: string;
  IconClass: string;
  Tone: 'accepted' | 'tentative' | 'declined';
  Slug: string;
}> = [
  {
    Action: 'Accept',
    MatchStatus: 'Accepted',
    Label: 'Accept',
    IconClass: 'fa-solid fa-check',
    Tone: 'accepted',
    Slug: 'accept',
  },
  {
    Action: 'TentativelyAccept',
    MatchStatus: 'Tentative',
    Label: 'Tentative',
    IconClass: 'fa-solid fa-question',
    Tone: 'tentative',
    Slug: 'tentative',
  },
  {
    Action: 'Decline',
    MatchStatus: 'Declined',
    Label: 'Decline',
    IconClass: 'fa-solid fa-xmark',
    Tone: 'declined',
    Slug: 'decline',
  },
];

function stripSubjectPrefix(value: string | null | undefined): string {
  return (value ?? '')
    .trim()
    .replace(/^(?:(?:re|fw|fwd|invitation|accepted|declined|tentative|canceled|cancelled|updated invitation)\s*:\s*)+/i, '')
    .trim()
    .toLowerCase();
}

function shouldShowSeparateTitle(inviteTitle: string, messageSubject: string): boolean {
  const cleanTitle = stripSubjectPrefix(inviteTitle);
  if (!cleanTitle || cleanTitle === '(no subject)') return false;
  return cleanTitle !== stripSubjectPrefix(messageSubject);
}

function formatLocationDisplay(location: string | undefined, safeJoinUrl: string | undefined): string | null {
  const trimmed = location?.trim() ?? '';
  if (!trimmed) return null;
  if (safeJoinUrl && trimmed.toLowerCase() === safeJoinUrl.toLowerCase()) {
    return null;
  }
  return trimmed;
}

function formatAttendeeStatusLabel(status: InboxMeetingResponseStatus): {
  Label: string;
  IconClass: string;
  Tone: string;
} {
  switch (status) {
    case 'Organizer':
      return { Label: 'Organizer', IconClass: 'fa-solid fa-crown', Tone: 'organizer' };
    case 'Accepted':
      return { Label: 'Accepted', IconClass: 'fa-solid fa-circle-check', Tone: 'accepted' };
    case 'Tentative':
      return { Label: 'Tentative', IconClass: 'fa-solid fa-circle-question', Tone: 'tentative' };
    case 'Declined':
      return { Label: 'Declined', IconClass: 'fa-solid fa-circle-xmark', Tone: 'declined' };
    case 'NotResponded':
    default:
      return { Label: 'Awaiting reply', IconClass: 'fa-regular fa-clock', Tone: 'pending' };
  }
}

function buildMessageContext(message: InboxMessageModel): InboxMeetingMessageContext {
  return {
    Subject: message.Subject,
    SenderName: message.SenderName,
    SenderAddress: message.SenderAddress,
  };
}

function formatPersonDisplay(person: { Name?: string; Email: string }): string {
  const name = person.Name?.trim() || '';
  const email = person.Email.trim();
  if (name && email && name.toLowerCase() !== email.toLowerCase()) {
    return `${name} (${email})`;
  }
  return name || email;
}

function collectAttendeeRows(
  invite: InboxMeetingInviteModel,
  resolvedOrganizer: InboxMeetingInviteModel['Organizer'],
): AttendeeDisplayRow[] {
  const rows: AttendeeDisplayRow[] = [];
  const seen = new Set<string>();

  if (resolvedOrganizer && (resolvedOrganizer.Email || resolvedOrganizer.Name)) {
    const email = resolvedOrganizer.Email.trim();
    const name = resolvedOrganizer.Name?.trim() || email;
    const key = (email || name).toLowerCase();
    seen.add(key);
    rows.push({
      Name: name,
      Email: email,
      RoleTag: null,
      Status: 'Organizer',
    });
  }

  for (const att of invite.Attendees ?? []) {
    const row = mapAttendeeToRow(att, seen);
    if (row) rows.push(row);
  }
  return rows;
}

function mapAttendeeToRow(
  att: InboxMeetingAttendeeModel,
  seen: Set<string>,
): AttendeeDisplayRow | null {
  const email = att.Email.trim();
  const name = att.Name?.trim() || email;
  if (!email && !name) return null;
  const key = (email || name).toLowerCase();
  if (seen.has(key)) return null;
  seen.add(key);
  const roleTag = att.Type === 'Optional' ? 'Optional' : att.Type === 'Resource' ? 'Room' : null;
  return {
    Name: name,
    Email: email,
    RoleTag: roleTag,
    Status: att.ResponseStatus ?? 'NotResponded',
  };
}

function resolveCalendarHeaderIconClass(
  effectiveType: InboxMeetingInviteModel['MeetingMessageType'],
  tone: string,
): string {
  if (effectiveType === 'Cancellation' || tone === 'declined') {
    return 'fa-regular fa-calendar-xmark';
  }
  if (effectiveType === 'Response' && tone === 'tentative') {
    return 'fa-regular fa-calendar';
  }
  return 'fa-regular fa-calendar-check';
}

function buildTopStrip(
  options: MeetingInviteCardOptions,
  safeJoinUrl: string | undefined,
): HTMLElement {
  const { Document: doc, Invite: invite, Message: message } = options;
  const msgCtx = buildMessageContext(message);
  const effectiveType = ResolveEffectiveMeetingMessageType(invite, msgCtx);
  const pillInfo = FormatMeetingStatusPill(invite, msgCtx);
  const top = CreateEl(doc, 'div', 'mj-inbox-meeting-head');

  const left = CreateEl(doc, 'div', 'mj-inbox-meeting-head-main');
  const calIconWrap = CreateEl(doc, 'div', 'mj-inbox-meeting-cal-icon');
  calIconWrap.dataset['tone'] = pillInfo.Tone;
  calIconWrap.setAttribute('aria-hidden', 'true');
  calIconWrap.appendChild(
    CreateEl(doc, 'i', resolveCalendarHeaderIconClass(effectiveType, pillInfo.Tone)),
  );

  const info = CreateEl(doc, 'div', 'mj-inbox-meeting-head-copy');
  const badgeRow = CreateEl(doc, 'div', 'mj-inbox-meeting-badges');

  const statusPill = CreateEl(doc, 'span', 'mj-inbox-meeting-status-pill', pillInfo.Label);
  statusPill.dataset['tone'] = pillInfo.Tone;
  statusPill.dataset['testid'] = `inbox-meeting-status-${message.ID}`;
  badgeRow.appendChild(statusPill);

  if (invite.RecurrenceSummary) {
    const recBadge = CreateEl(doc, 'span', 'mj-inbox-meeting-recurrence');
    recBadge.dataset['testid'] = `inbox-meeting-recurrence-${message.ID}`;
    const recIcon = CreateEl(doc, 'i', 'fa-solid fa-repeat');
    recIcon.setAttribute('aria-hidden', 'true');
    recBadge.append(recIcon, doc.createTextNode(invite.RecurrenceSummary));
    badgeRow.appendChild(recBadge);
  }
  info.appendChild(badgeRow);

  if (shouldShowSeparateTitle(invite.Title, message.Subject)) {
    const titleEl = CreateEl(doc, 'div', 'mj-inbox-meeting-title', invite.Title);
    titleEl.dataset['testid'] = `inbox-meeting-title-${message.ID}`;
    info.appendChild(titleEl);
  }

  const whenText = FormatMeetingScheduleLine(invite, {
    TimeZone: options.TimeZone,
    Locale: options.Locale,
  });
  const whenEl = CreateEl(doc, 'div', 'mj-inbox-meeting-when', whenText);
  whenEl.dataset['testid'] = `inbox-meeting-when-${message.ID}`;
  info.appendChild(whenEl);

  left.append(calIconWrap, info);
  top.appendChild(left);

  if (safeJoinUrl && invite.MeetingMessageType !== 'Cancellation') {
    const joinLink = doc.createElement('a');
    joinLink.className = 'mj-inbox-meeting-join-btn';
    joinLink.href = safeJoinUrl;
    joinLink.target = '_blank';
    joinLink.rel = 'noopener noreferrer';
    joinLink.dataset['provider'] = (invite.JoinProvider ?? 'Other').toLowerCase();
    joinLink.dataset['testid'] = `inbox-meeting-join-${message.ID}`;
    const vidIcon = CreateEl(doc, 'i', 'fa-solid fa-video');
    vidIcon.setAttribute('aria-hidden', 'true');
    const joinLabel = FormatMeetingJoinButtonLabel(invite.JoinProvider);
    joinLink.append(vidIcon, CreateEl(doc, 'span', undefined, joinLabel));
    top.appendChild(joinLink);
  }

  return top;
}

function buildWhereAndOrganizerRow(
  options: MeetingInviteCardOptions,
  safeJoinUrl: string | undefined,
): HTMLElement | null {
  const { Document: doc, Invite: invite, Message: message } = options;
  const msgCtx = buildMessageContext(message);
  const effectiveType = ResolveEffectiveMeetingMessageType(invite, msgCtx);
  const locationText = formatLocationDisplay(invite.Location, safeJoinUrl);
  const actualOrganizer = ResolveMeetingOrganizer(invite, msgCtx);
  const responder = effectiveType === 'Response' ? ResolveMeetingResponder(invite, msgCtx) : undefined;
  if (!locationText && !actualOrganizer && !responder) return null;

  const row = CreateEl(doc, 'div', 'mj-inbox-meeting-meta');
  if (locationText) {
    const locItem = CreateEl(doc, 'span', 'mj-inbox-meeting-meta-item');
    locItem.dataset['testid'] = `inbox-meeting-location-${message.ID}`;
    const locIcon = CreateEl(doc, 'i', 'fa-solid fa-location-dot');
    locIcon.setAttribute('aria-hidden', 'true');
    locItem.append(locIcon, CreateEl(doc, 'span', undefined, locationText));
    row.appendChild(locItem);
  }
  if (actualOrganizer) {
    const orgItem = CreateEl(doc, 'span', 'mj-inbox-meeting-meta-item');
    orgItem.dataset['testid'] = `inbox-meeting-organizer-${message.ID}`;
    const orgIcon = CreateEl(doc, 'i', 'fa-regular fa-user');
    orgIcon.setAttribute('aria-hidden', 'true');
    orgItem.append(orgIcon, CreateEl(doc, 'span', undefined, `Organizer: ${formatPersonDisplay(actualOrganizer)}`));
    row.appendChild(orgItem);
  } else if (responder) {
    const respItem = CreateEl(doc, 'span', 'mj-inbox-meeting-meta-item');
    respItem.dataset['testid'] = `inbox-meeting-responder-${message.ID}`;
    const respIcon = CreateEl(doc, 'i', 'fa-regular fa-user');
    respIcon.setAttribute('aria-hidden', 'true');
    respItem.append(respIcon, CreateEl(doc, 'span', undefined, `Response from ${formatPersonDisplay(responder)}`));
    row.appendChild(respItem);
  }
  return row;
}

function buildRsvpBar(options: MeetingInviteCardOptions): HTMLElement | null {
  const { Document: doc, Invite: invite, Message: message, Listeners: listeners } = options;
  if (!invite.CanRespond || !ShouldCheckMeetingInviteConflicts(invite, buildMessageContext(message))) {
    return null;
  }

  const bar = CreateEl(doc, 'div', 'mj-inbox-meeting-rsvp-row');
  const seg = CreateEl(doc, 'div', 'mj-inbox-meeting-rsvp-group');
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', 'Meeting response');
  seg.dataset['testid'] = `inbox-meeting-rsvp-bar-${message.ID}`;

  const isBusy = Boolean(options.PendingRsvpAction);
  const canInvoke = Boolean(options.OnRespond);

  for (const item of RSVP_OPTIONS) {
    const isActive = invite.MyResponseStatus === item.MatchStatus;
    const isThisPending = options.PendingRsvpAction === item.Action;
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'mj-inbox-meeting-rsvp-btn';
    btn.dataset['rsvp'] = item.Action;
    btn.dataset['tone'] = item.Tone;
    btn.dataset['active'] = String(isActive);
    btn.dataset['testid'] = `inbox-meeting-rsvp-${item.Slug}-${message.ID}`;
    btn.setAttribute('aria-pressed', String(isActive));
    btn.disabled = isBusy || !canInvoke;

    const icon = CreateEl(
      doc,
      'i',
      isThisPending ? 'fa-solid fa-circle-notch fa-spin' : item.IconClass,
    );
    icon.setAttribute('aria-hidden', 'true');
    btn.append(icon, CreateEl(doc, 'span', undefined, item.Label));

    listeners.Add(btn, 'click', (evt) => {
      evt.stopPropagation();
      if (!isBusy && canInvoke) {
        options.OnRespond?.(message, item.Action);
      }
    });
    seg.appendChild(btn);
  }

  bar.appendChild(seg);
  return bar;
}

function buildAttendeesDisclosure(options: MeetingInviteCardOptions): HTMLElement | null {
  const { Document: doc, Invite: invite, Message: message, Listeners: listeners } = options;
  const resolvedOrganizer = ResolveMeetingOrganizer(invite, buildMessageContext(message));
  const sanitizedInvite: InboxMeetingInviteModel =
    resolvedOrganizer === invite.Organizer ? invite : { ...invite, Organizer: resolvedOrganizer };
  const rows = collectAttendeeRows(sanitizedInvite, resolvedOrganizer);
  if (rows.length === 0) return null;

  const summaryInfo = SummarizeMeetingAttendees(sanitizedInvite);
  const details = doc.createElement('details');
  details.className = 'mj-inbox-meeting-attendees';
  details.dataset['testid'] = `inbox-meeting-attendees-${message.ID}`;
  details.open = options.IsAttendeesExpanded;

  const summary = doc.createElement('summary');
  summary.className = 'mj-inbox-meeting-attendees-summary';
  summary.dataset['testid'] = `inbox-meeting-attendees-toggle-${message.ID}`;
  const usersIcon = CreateEl(doc, 'i', 'fa-solid fa-users mj-inbox-meeting-attendees-icon');
  usersIcon.setAttribute('aria-hidden', 'true');
  const chevIcon = CreateEl(doc, 'i', 'fa-solid fa-chevron-right mj-inbox-meeting-attendees-chevron');
  chevIcon.setAttribute('aria-hidden', 'true');
  summary.append(
    usersIcon,
    CreateEl(doc, 'span', 'mj-inbox-meeting-attendees-text', summaryInfo.SummaryText),
    chevIcon,
  );
  details.appendChild(summary);

  const list = doc.createElement('ul');
  list.className = 'mj-inbox-meeting-attendees-list';
  list.setAttribute('role', 'list');
  list.dataset['testid'] = `inbox-meeting-attendees-list-${message.ID}`;
  for (const row of rows) {
    list.appendChild(buildAttendeeRow(doc, row));
  }
  details.appendChild(list);

  listeners.Add(details, 'toggle', () => {
    options.OnToggleAttendees(message.ID, details.open);
  });

  return details;
}

function buildAttendeeRow(doc: Document, row: AttendeeDisplayRow): HTMLLIElement {
  const li = doc.createElement('li');
  li.className = 'mj-inbox-meeting-attendee-row';

  const avatar = CreateEl(doc, 'span', 'mj-inbox-avatar mj-inbox-meeting-attendee-avatar', ExtractInitials(row.Name));
  avatar.dataset['size'] = 'sm';
  avatar.dataset['tone'] = String(ResolveAvatarToneIndex(row.Email || row.Name));
  avatar.setAttribute('aria-hidden', 'true');

  const identity = CreateEl(doc, 'div', 'mj-inbox-meeting-attendee-identity');
  const nameLine = CreateEl(doc, 'div', 'mj-inbox-meeting-attendee-name-line');
  nameLine.appendChild(CreateEl(doc, 'span', 'mj-inbox-meeting-attendee-name', row.Name));
  if (row.RoleTag) {
    nameLine.appendChild(CreateEl(doc, 'span', 'mj-inbox-meeting-attendee-role', row.RoleTag));
  }
  identity.appendChild(nameLine);
  if (row.Email && row.Email.toLowerCase() !== row.Name.toLowerCase()) {
    identity.appendChild(CreateEl(doc, 'div', 'mj-inbox-meeting-attendee-email', row.Email));
  }

  const statusInfo = formatAttendeeStatusLabel(row.Status);
  const badge = CreateEl(doc, 'span', 'mj-inbox-meeting-attendee-status');
  badge.dataset['tone'] = statusInfo.Tone;
  const stIcon = CreateEl(doc, 'i', statusInfo.IconClass);
  stIcon.setAttribute('aria-hidden', 'true');
  badge.append(stIcon, CreateEl(doc, 'span', undefined, statusInfo.Label));

  li.append(avatar, identity, badge);
  return li;
}

function buildErrorNotice(options: MeetingInviteCardOptions): HTMLElement | null {
  const errorText = options.InlineErrorMessage?.trim();
  if (!errorText) return null;
  const { Document: doc, Message: message, Listeners: listeners } = options;

  const notice = CreateEl(doc, 'div', 'mj-inbox-meeting-error');
  notice.setAttribute('role', 'alert');
  notice.dataset['testid'] = `inbox-meeting-rsvp-error-${message.ID}`;
  const icon = CreateEl(doc, 'i', 'fa-solid fa-circle-exclamation');
  icon.setAttribute('aria-hidden', 'true');
  const dismissBtn = doc.createElement('button');
  dismissBtn.type = 'button';
  dismissBtn.className = 'mj-inbox-meeting-error-dismiss';
  dismissBtn.setAttribute('aria-label', 'Dismiss meeting response error');
  dismissBtn.dataset['testid'] = `inbox-meeting-rsvp-error-dismiss-${message.ID}`;
  const xIcon = CreateEl(doc, 'i', 'fa-solid fa-xmark');
  xIcon.setAttribute('aria-hidden', 'true');
  dismissBtn.appendChild(xIcon);
  listeners.Add(dismissBtn, 'click', (evt) => {
    evt.stopPropagation();
    options.OnDismissError(message.ID);
  });
  notice.append(icon, CreateEl(doc, 'span', 'mj-inbox-meeting-error-text', errorText), dismissBtn);
  return notice;
}

/**
 * Build the complete L1 Outlook-caliber Meeting Invite / Response Scheduling Card element.
 */
export function BuildMeetingInviteCard(options: MeetingInviteCardOptions): HTMLElement {
  const { Document: doc, Invite: invite, Message: message } = options;
  const msgCtx = buildMessageContext(message);
  const effectiveType = ResolveEffectiveMeetingMessageType(invite, msgCtx);
  const pillInfo = FormatMeetingStatusPill(invite, msgCtx);
  const safeJoinUrl = ValidateSafeMeetingJoinUrl(invite.JoinUrl);
  const canCheckConflicts = ShouldCheckMeetingInviteConflicts(invite, msgCtx);

  const card = CreateEl(doc, 'section', 'mj-inbox-meeting-card');
  const ariaPrefix =
    effectiveType === 'Response'
      ? 'Meeting response'
      : effectiveType === 'Cancellation'
        ? 'Meeting cancellation'
        : 'Meeting invitation';
  card.setAttribute('aria-label', `${ariaPrefix}: ${invite.Title}`);
  card.dataset['testid'] = `inbox-meeting-card-${message.ID}`;
  card.dataset['tone'] = pillInfo.Tone;

  card.appendChild(buildTopStrip(options, safeJoinUrl));

  const metaRow = buildWhereAndOrganizerRow(options, safeJoinUrl);
  if (metaRow) {
    card.appendChild(metaRow);
  }

  if (canCheckConflicts && options.ConflictCheck) {
    const summary = BuildInviteConflictSummaryLabel(options.ConflictCheck, options.CheckedSourceCount ?? 1);
    const strip = CreateEl(doc, 'div', 'mj-cal-invite-conflict');
    strip.dataset['tone'] = summary.Tone;
    strip.dataset['testid'] = `inbox-meeting-conflict-${message.ID}`;
    const head = CreateEl(doc, 'div', 'mj-cal-invite-conflict-head');
    head.appendChild(CreateEl(doc, 'span', '', summary.Text));
    if (options.OnProposeNewTime && options.ConflictCheck.SuggestedSlots.length > 0) {
      const proposeBtn = CreateBtn(doc, 'mj-cal-btn', 'Propose New Time', `inbox-meeting-propose-${message.ID}`);
      options.Listeners.Add(proposeBtn, 'click', () => {
        options.OnProposeNewTime?.(options.ConflictCheck!.SuggestedSlots);
      });
      head.appendChild(proposeBtn);
    }
    strip.appendChild(head);
    card.appendChild(strip);
  }

  const rsvpBar = buildRsvpBar(options);
  if (rsvpBar) {
    card.appendChild(rsvpBar);
  }

  const errorNotice = buildErrorNotice(options);
  if (errorNotice) {
    card.appendChild(errorNotice);
  }

  const attendees = buildAttendeesDisclosure(options);
  if (attendees) {
    card.appendChild(attendees);
  }

  if (options.StatusAnnouncement) {
    const live = CreateEl(doc, 'div', 'mj-inbox-sr-only', options.StatusAnnouncement);
    live.setAttribute('aria-live', 'polite');
    live.setAttribute('role', 'status');
    card.appendChild(live);
  }

  return card;
}
