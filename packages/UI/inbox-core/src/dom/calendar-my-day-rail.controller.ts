import type { CalendarEventModel } from '../types/calendar-models.js';
import {
  ComputeMyDaySummary,
  ComputeWorkweekDateKeys,
  FormatCalendarDateKey,
  ParseCalendarDateKey,
} from '../engines/calendar-layout.engine.js';
import { FormatJoinMeetingButtonLabel } from '../engines/calendar-capability.engine.js';
import { ValidateSafeMeetingJoinUrl } from '../engines/meeting-invite.engine.js';
import { ClearEl, CreateBtn, CreateEl, InboxDomListenerBag } from './dom-helpers.js';

/** Callbacks exposed by {@link MJInboxMyDayRailController}. */
export interface InboxMyDayRailCallbacks {
  OnClose?: () => void;
  OnOpenFullCalendar?: (dateKey: string) => void;
  OnSelectEvent?: (event: CalendarEventModel) => void;
  OnCreateEvent?: (dateKey: string) => void;
  OnJoinMeeting?: (url: string, event: CalendarEventModel) => void;
}

/** Options for {@link MJInboxMyDayRailController}. */
export interface InboxMyDayRailOptions {
  Events: CalendarEventModel[];
  SelectedDateKey?: string;
  Now?: Date;
  CanCreateEvent?: boolean;
  Callbacks?: InboxMyDayRailCallbacks;
}

/**
 * L1 Vanilla DOM controller for the collapsible **My Day / Today's Agenda** split rail
 * mounted alongside the Unified Inbox thread list & reader.
 */
// mj-ui-layers-allow: child L1 controller mounted by MJInboxWorkspaceController in @memberjunction/ng-inbox-workspace and @memberjunction/inbox-react
export class MJInboxMyDayRailController {
  private container: HTMLElement | null = null;
  private events: CalendarEventModel[];
  private selectedDateKey: string;
  private now: Date;
  private readonly hasFixedNow: boolean;
  private liveClockTimer: ReturnType<typeof setInterval> | null = null;
  private isDestroyed = false;
  private canCreateEvent: boolean;
  private callbacks: InboxMyDayRailCallbacks;
  private readonly listeners = new InboxDomListenerBag();

  constructor(options: InboxMyDayRailOptions) {
    this.events = [...options.Events];
    this.hasFixedNow = Boolean(options.Now);
    this.now = options.Now ?? new Date();
    this.selectedDateKey = options.SelectedDateKey ?? FormatCalendarDateKey(this.now);
    this.canCreateEvent = options.CanCreateEvent ?? true;
    this.callbacks = options.Callbacks ?? {};
  }

  public Mount(container: HTMLElement): void {
    this.container = container;
    if (!this.hasFixedNow && !this.liveClockTimer) {
      const liveClockIntervalMs = 60_000; // keep Up Next countdown fresh every minute
      this.liveClockTimer = setInterval(() => {
        if (this.isDestroyed || !this.container) return;
        this.now = new Date();
        this.render();
      }, liveClockIntervalMs);
    }
    this.render();
  }

  public Update(options: Partial<InboxMyDayRailOptions>): void {
    if (options.Events) this.events = [...options.Events];
    if (options.SelectedDateKey) this.selectedDateKey = options.SelectedDateKey;
    if (options.Now) this.now = options.Now;
    if (typeof options.CanCreateEvent === 'boolean') this.canCreateEvent = options.CanCreateEvent;
    if (options.Callbacks) this.callbacks = { ...this.callbacks, ...options.Callbacks };
    this.render();
  }

  public Destroy(): void {
    this.isDestroyed = true;
    if (this.liveClockTimer) {
      clearInterval(this.liveClockTimer);
      this.liveClockTimer = null;
    }
    this.listeners.Clear();
    if (this.container) ClearEl(this.container);
    this.container = null;
  }

  private render(): void {
    if (!this.container) return;
    this.listeners.Clear();
    ClearEl(this.container);

    const doc = this.container.ownerDocument;
    const aside = CreateEl(doc, 'aside', 'mj-cal-myday-rail');
    aside.setAttribute('aria-label', 'My Day Agenda');
    aside.dataset['testid'] = 'inbox-my-day-rail';

    const selectedDate = ParseCalendarDateKey(this.selectedDateKey);
    const headerDateText = selectedDate.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });

    const head = CreateEl(doc, 'div', 'mj-cal-myday-head');
    const title = CreateEl(doc, 'span', 'mj-cal-myday-title', `My Day · ${headerDateText}`);
    const closeBtn = CreateBtn(doc, 'mj-cal-icon-btn', '×', 'inbox-my-day-close-btn');
    closeBtn.setAttribute('aria-label', 'Close My Day rail');
    this.listeners.Add(closeBtn, 'click', () => this.callbacks.OnClose?.());
    head.append(title, closeBtn);
    aside.appendChild(head);

    // 5-day compact workweek strip
    const workweek = ComputeWorkweekDateKeys(this.selectedDateKey);
    const daysRow = CreateEl(doc, 'div', 'mj-cal-myday-days');
    for (const dayKey of workweek) {
      const d = ParseCalendarDateKey(dayKey);
      const dayBtn = CreateBtn(doc, 'mj-cal-myday-day', '', `myday-day-${dayKey}`);
      dayBtn.dataset['selected'] = String(dayKey === this.selectedDateKey);
      const dow = CreateEl(doc, 'span', '', d.toLocaleDateString('en-US', { weekday: 'narrow' }));
      const num = CreateEl(doc, 'strong', '', String(d.getDate()));
      dayBtn.append(dow, num);
      this.listeners.Add(dayBtn, 'click', () => {
        this.selectedDateKey = dayKey;
        this.render();
      });
      daysRow.appendChild(dayBtn);
    }
    aside.appendChild(daysRow);

    // Navigation & quick schedule row (Primary action leftmost when create is enabled)
    const linkRow = CreateEl(doc, 'div', 'mj-cal-myday-head');
    const openFullBtn = CreateBtn(doc, 'mj-cal-myday-link', 'Open Full Calendar →', 'myday-open-calendar-btn');
    this.listeners.Add(openFullBtn, 'click', () => this.callbacks.OnOpenFullCalendar?.(this.selectedDateKey));
    linkRow.appendChild(openFullBtn);
    if (this.canCreateEvent) {
      const quickNew = CreateBtn(doc, 'mj-cal-myday-link', '+ Event', 'myday-new-event-btn');
      this.listeners.Add(quickNew, 'click', () => this.callbacks.OnCreateEvent?.(this.selectedDateKey));
      linkRow.appendChild(quickNew);
    }
    aside.appendChild(linkRow);

    const summary = ComputeMyDaySummary(this.events, this.selectedDateKey, this.now);
    const spotlight = summary.CurrentEvent ?? summary.UpNextEvent;

    if (spotlight) {
      const spotCard = CreateEl(doc, 'div', 'mj-cal-myday-spotlight');
      spotCard.dataset['testid'] = 'myday-spotlight-card';
      const kicker = CreateEl(doc, 'div', 'mj-cal-myday-kicker');
      const kickerLeft = CreateEl(doc, 'span', '', summary.CurrentEvent ? '● HAPPENING NOW' : '● UP NEXT');
      const kickerRight = CreateEl(
        doc,
        'span',
        '',
        summary.CurrentEvent
          ? 'In progress'
          : summary.MinutesUntilUpNext != null
            ? `In ${summary.MinutesUntilUpNext} min`
            : '',
      );
      kicker.append(kickerLeft, kickerRight);

      const spotTitle = CreateEl(doc, 'div', 'mj-cal-card-primary', spotlight.Subject);
      const spotTime = CreateEl(doc, 'div', 'mj-cal-card-secondary', formatTimeRange(spotlight));
      spotCard.append(kicker, spotTitle, spotTime);

      const spotActions = CreateEl(doc, 'div', 'mj-cal-dossier-actions');
      const safeJoin = ValidateSafeMeetingJoinUrl(spotlight.OnlineMeetingUrl);
      if (safeJoin) {
        // Primary Action Button ALWAYS leftmost
        const joinBtn = CreateBtn(
          doc,
          'mj-cal-btn mj-cal-btn-primary',
          FormatJoinMeetingButtonLabel(spotlight.OnlineMeetingProvider),
          'myday-spotlight-join-btn',
        );
        this.listeners.Add(joinBtn, 'click', () => {
          if (this.callbacks.OnJoinMeeting) {
            this.callbacks.OnJoinMeeting(safeJoin, spotlight);
          } else {
            doc.defaultView?.open(safeJoin, '_blank', 'noopener,noreferrer');
          }
        });
        spotActions.appendChild(joinBtn);
      }
      const detailsBtn = CreateBtn(doc, 'mj-cal-btn', 'Prep Dossier', 'myday-spotlight-details-btn');
      this.listeners.Add(detailsBtn, 'click', () => this.callbacks.OnSelectEvent?.(spotlight));
      spotActions.appendChild(detailsBtn);
      spotCard.appendChild(spotActions);
      aside.appendChild(spotCard);
    }

    // All-day items
    if (summary.AllDayEvents.length > 0) {
      const allDayLabel = CreateEl(doc, 'div', 'mj-cal-section-label', 'All Day');
      aside.appendChild(allDayLabel);
      for (const evt of summary.AllDayEvents) {
        const pill = CreateBtn(doc, 'mj-cal-allday-pill', evt.Subject, `myday-allday-${evt.ExternalEventID}`);
        this.listeners.Add(pill, 'click', () => this.callbacks.OnSelectEvent?.(evt));
        aside.appendChild(pill);
      }
    }

    // Later today list
    const laterHeader = CreateEl(
      doc,
      'div',
      'mj-cal-section-label',
      summary.LaterTodayEvents.length > 0 ? 'Later Today' : 'Schedule',
    );
    aside.appendChild(laterHeader);

    if (summary.LaterTodayEvents.length === 0 && !spotlight) {
      const empty = CreateEl(doc, 'div', 'mj-cal-card-secondary', 'No meetings scheduled for this day.');
      aside.appendChild(empty);
    } else {
      for (const evt of summary.LaterTodayEvents) {
        const row = CreateBtn(doc, 'mj-cal-myday-item', '', `myday-item-${evt.ExternalEventID}`);
        const timeEl = CreateEl(doc, 'span', 'mj-cal-myday-time', formatStartOnly(evt));
        const dot = CreateEl(doc, 'span', 'mj-cal-source-dot');
        dot.dataset['slot'] = evt.ColorSlot;
        const meta = CreateEl(doc, 'div', 'mj-cal-source-meta');
        const evtTitle = CreateEl(doc, 'span', 'mj-cal-card-primary', evt.Subject);
        const subText = `${evt.ProviderLabel}${evt.ResponseStatus === 'None' && !evt.IsOrganizer ? ' · Pending RSVP' : ''}`;
        const evtSub = CreateEl(doc, 'span', 'mj-cal-card-secondary', subText);
        meta.append(evtTitle, evtSub);
        if ((evt.ConflictEventIDs?.length ?? 0) > 0) {
          const warn = CreateEl(doc, 'span', 'mj-cal-conflict-tag', 'Overlap');
          meta.appendChild(warn);
        }
        row.append(timeEl, dot, meta);
        this.listeners.Add(row, 'click', () => this.callbacks.OnSelectEvent?.(evt));
        aside.appendChild(row);
      }
    }

    this.container.appendChild(aside);
  }
}

function formatStartOnly(evt: CalendarEventModel): string {
  const s = new Date(evt.StartIso);
  if (Number.isNaN(s.getTime())) return '';
  return s.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

function formatTimeRange(evt: CalendarEventModel): string {
  const s = new Date(evt.StartIso);
  const e = new Date(evt.EndIso);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return '';
  const startText = s.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const endText = e.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return `${startText} – ${endText}`;
}
