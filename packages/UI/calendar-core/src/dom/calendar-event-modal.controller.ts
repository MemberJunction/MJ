import type {
  CalendarAttendeeOption,
  CalendarEventDraftInput,
  CalendarEventModel,
  CalendarSourceSummary,
  CalendarSuggestedTimeSlot,
} from '../types/calendar-models.js';
import { CalendarIdsEqual } from '../engines/calendar-ids.js';
import { ResolveCalendarFeatureVisibility } from '../engines/calendar-capability.engine.js';
import { ComputeSuggestedTimeSlots, DetectEventConflicts, ResolveEventEffectiveBoundsMs } from '../engines/calendar-conflict.engine.js';
import { AddCalendarDays, ExtractAllDayCivilDateKey, FormatCalendarDateKey } from '../engines/calendar-layout.engine.js';
import { ClearEl, CreateBtn, CreateEl, CalendarDomListenerBag } from './dom-helpers.js';

/** Callbacks for {@link MJCalendarEventModalController}. */
export interface CalendarEventModalCallbacks {
  OnSubmit?: (draft: CalendarEventDraftInput) => Promise<{ Success: boolean; ErrorMessage?: string }>;
  OnSearchAttendees?: (query: string) => Promise<CalendarAttendeeOption[]>;
  OnClose?: () => void;
}

/** Open configuration for creating or editing a calendar event. */
export interface OpenCalendarEventModalParams {
  Sources: CalendarSourceSummary[];
  ExistingEvents: CalendarEventModel[];
  /** Existing event when editing; omit when creating a new event. */
  EventToEdit?: CalendarEventModel | null;
  /** Default date key (`YYYY-MM-DD`) when creating a new event. */
  DefaultDateKey?: string;
  /** Default start hour (0..23) when clicking a grid slot. */
  DefaultStartHour?: number;
}

/**
 * L1 Vanilla DOM Create / Edit Calendar Event modal controller.
 * Enforces:
 * - **Primary Action Button (`Create Event` / `Save Changes`) ALWAYS leftmost**, Cancel on right.
 * - Metadata-driven capability gating (hides Teams/Meet toggle & room hints when provider lacks support).
 * - Smart attendee autocomplete chip input + live conflict warning & 1-click free slot suggestions.
 */
export class MJCalendarEventModalController {
  private container: HTMLElement | null = null;
  private callbacks: CalendarEventModalCallbacks;
  private readonly listeners = new CalendarDomListenerBag();
  private isOpen = false;
  private isSubmitting = false;
  private errorMessage: string | null = null;
  private sourceErrorMessage: string | null = null;
  private sources: CalendarSourceSummary[] = [];
  private allSources: CalendarSourceSummary[] = [];
  private editSourceMissing = false;
  private openerEl: HTMLElement | null = null;
  private readonly suggestionListeners = new CalendarDomListenerBag();
  private existingEvents: CalendarEventModel[] = [];
  private editingEvent: CalendarEventModel | null = null;

  // Draft form state
  private selectedSourceId = '';
  private subject = '';
  private dateStr = FormatCalendarDateKey(new Date());
  private endDateStr = FormatCalendarDateKey(new Date());
  private bodyIsHtml = false;
  private bodyDirty = false;
  private attendeesDirty = false;
  private onlineMeetingDirty = false;
  private modalSessionGen = 0;
  private attendeeSearchGen = 0;
  private isModalDestroyed = false;
  private shouldAutoFocusSubject = false;
  private startTimeStr = '14:00';
  private endTimeStr = '14:45';
  private isAllDay = false;
  private location = '';
  private isOnlineMeeting = true;
  private body = '';
  private attendees: Array<{ Email: string; DisplayName?: string; Type: 'Required' | 'Optional' }> = [];
  private attendeeSuggestions: CalendarAttendeeOption[] = [];
  private attendeeQuery = '';
  private isReadOnly = false;

  constructor(callbacks: CalendarEventModalCallbacks = {}) {
    this.callbacks = callbacks;
  }

  public Mount(container: HTMLElement): void {
    this.container = container;
    if (this.isOpen) this.render();
  }

  public Open(params: OpenCalendarEventModalParams): void {
    this.modalSessionGen++;
    this.attendeeSearchGen++;
    this.bodyDirty = false;
    this.attendeesDirty = false;
    this.onlineMeetingDirty = false;

    this.openerEl = (this.container?.ownerDocument.activeElement as HTMLElement | null) ?? null;
    this.allSources = [...params.Sources];
    const writableSources = params.Sources.filter(
      (s) => s.Capabilities.SupportsCalendarWrite && s.CanEdit && s.HealthStatus === 'Healthy',
    );
    this.sources = writableSources;
    this.existingEvents = [...params.ExistingEvents];
    this.editingEvent = params.EventToEdit ?? null;
    this.editSourceMissing = false;
    this.errorMessage = null;
    this.sourceErrorMessage = null;
    this.isSubmitting = false;
    this.attendeeSuggestions = [];
    this.attendeeQuery = '';
    this.isReadOnly = false;

    if (this.editingEvent) {
      const ev = this.editingEvent;
      this.selectedSourceId = ev.SourceID;
      const hasMatchingWritable = writableSources.some((s) => CalendarIdsEqual(s.SourceID, ev.SourceID));
      if (!hasMatchingWritable) {
        this.editSourceMissing = true;
        this.sourceErrorMessage = 'The original calendar for this event is unavailable or read-only.';
      }
      this.subject = ev.Subject;
      this.isAllDay = ev.IsAllDay;
      if (ev.IsAllDay) {
        const civilStart = ExtractAllDayCivilDateKey(ev.StartIso) ?? FormatCalendarDateKey(new Date(ev.StartIso));
        const civilExclEnd = ExtractAllDayCivilDateKey(ev.EndIso);
        const inclusiveEnd =
          civilExclEnd && civilExclEnd > civilStart ? AddCalendarDays(civilExclEnd, -1) : civilStart;
        this.dateStr = civilStart;
        this.endDateStr = inclusiveEnd;
        this.startTimeStr = '09:00';
        this.endTimeStr = '10:00';
      } else {
        const startDate = new Date(ev.StartIso);
        const endDate = new Date(ev.EndIso);
        this.dateStr = FormatCalendarDateKey(startDate);
        this.endDateStr = FormatCalendarDateKey(endDate);
        this.startTimeStr = formatHHMM(startDate);
        this.endTimeStr = formatHHMM(endDate);
      }
      this.location = ev.Location ?? '';
      this.isOnlineMeeting = Boolean(ev.OnlineMeetingUrl);
      this.body = ev.Body ?? '';
      this.bodyIsHtml = Boolean(ev.BodyIsHTML);
      this.attendees = ev.Attendees.map((a) => ({
        Email: a.Email,
        DisplayName: a.DisplayName,
        Type: a.Type,
      }));
    } else {
      const defaultSrc =
        this.sources.find((s) => s.IsPrimary && s.CanEdit) ??
        this.sources.find((s) => s.CanEdit) ??
        this.sources[0];
      this.selectedSourceId = defaultSrc?.SourceID ?? '';
      this.subject = '';
      this.dateStr = params.DefaultDateKey ?? FormatCalendarDateKey(new Date());
      this.endDateStr = this.dateStr;
      const startH = Math.max(0, Math.min(22, params.DefaultStartHour ?? 14));
      this.startTimeStr = `${String(startH).padStart(2, '0')}:00`;
      this.endTimeStr = `${String(Math.min(23, startH + 1)).padStart(2, '0')}:00`;
      this.isAllDay = false;
      this.location = '';
      this.isOnlineMeeting = Boolean(defaultSrc?.Capabilities.SupportsOnlineMeetingCreation);
      this.body = '';
      this.bodyIsHtml = false;
      this.attendees = [];
    }

    this.isOpen = true;
    this.shouldAutoFocusSubject = true;
    this.render();
  }

  /** Re-validate an open modal when host calendar sources or ReadOnly state change (H10, M7, M8, R3-M1). */
  public SyncSources(sources: CalendarSourceSummary[], readOnly = false): void {
    const prevReadOnly = this.isReadOnly;
    const prevEditMissing = this.editSourceMissing;
    const prevSourceErr = this.sourceErrorMessage;
    const prevWritableSig = this.sources.map((s) => `${s.SourceID}:${s.DisplayName}:${s.BlocksAvailability !== false}`).join('|');

    this.isReadOnly = readOnly;
    this.allSources = [...sources];
    const writable = sources.filter(
      (s) => s.Capabilities.SupportsCalendarWrite && s.CanEdit && s.HealthStatus === 'Healthy',
    );
    this.sources = writable;
    if (!this.isOpen) return;

    if (readOnly) {
      this.editSourceMissing = true;
      this.sourceErrorMessage = 'Calendar is currently read-only.';
    } else if (this.editingEvent) {
      const ok = writable.some((s) => CalendarIdsEqual(s.SourceID, this.editingEvent!.SourceID));
      this.editSourceMissing = !ok;
      this.sourceErrorMessage = ok ? null : 'The original calendar for this event is unavailable or read-only.';
    } else {
      // H10: NEVER silently redirect an open create draft to another account!
      // Retain the selectedSourceId and disable Save until the user explicitly chooses a replacement.
      const hasSelected = Boolean(this.selectedSourceId) && writable.some((s) => CalendarIdsEqual(s.SourceID, this.selectedSourceId));
      this.editSourceMissing = !hasSelected;
      this.sourceErrorMessage = hasSelected
        ? null
        : writable.length === 0
          ? 'No writable calendar is available.'
          : 'The selected calendar is no longer available. Choose another calendar to continue.';
    }

    const nextWritableSig = this.sources.map((s) => `${s.SourceID}:${s.DisplayName}:${s.BlocksAvailability !== false}`).join('|');
    const changed =
      prevReadOnly !== this.isReadOnly ||
      prevEditMissing !== this.editSourceMissing ||
      prevSourceErr !== this.sourceErrorMessage ||
      prevWritableSig !== nextWritableSig;
    if (changed) {
      this.attendeeSearchGen++;
      this.render();
    }
  }

  public UpdateCallbacks(callbacks: Partial<CalendarEventModalCallbacks>): void {
    this.callbacks = { ...this.callbacks, ...callbacks };
  }

  public Close(): void {
    this.modalSessionGen++;
    this.attendeeSearchGen++;
    this.isSubmitting = false;
    this.isOpen = false;
    this.suggestionListeners.Clear();
    this.listeners.Clear();
    if (this.container) ClearEl(this.container);
    const opener = this.openerEl;
    this.openerEl = null;
    if (opener && opener.isConnected) opener.focus();
    this.callbacks.OnClose?.();
  }

  public Destroy(): void {
    this.isModalDestroyed = true;
    this.modalSessionGen++;
    this.attendeeSearchGen++;
    this.isOpen = false;
    this.suggestionListeners.Clear();
    this.listeners.Clear();
    if (this.container) ClearEl(this.container);
    this.openerEl = null;
    this.container = null;
  }

  private getSelectedSource(): CalendarSourceSummary | undefined {
    if (this.selectedSourceId) {
      return this.sources.find((s) => CalendarIdsEqual(s.SourceID, this.selectedSourceId));
    }
    return this.editingEvent ? undefined : this.sources[0];
  }

  private computeDraftInterval(): { StartIso: string; EndIso: string } | null {
    if (!this.dateStr) return null;
    const effectiveEndDate = this.endDateStr && this.endDateStr >= this.dateStr ? this.endDateStr : this.dateStr;
    if (this.isAllDay) {
      const start = new Date(`${this.dateStr}T00:00:00.000Z`);
      const exclusiveEndKey = AddCalendarDays(effectiveEndDate, 1);
      const end = new Date(`${exclusiveEndKey}T00:00:00.000Z`);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
      return { StartIso: start.toISOString(), EndIso: end.toISOString() };
    }
    const start = new Date(`${this.dateStr}T${this.startTimeStr}:00`);
    const end = new Date(`${effectiveEndDate}T${this.endTimeStr}:00`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
    return { StartIso: start.toISOString(), EndIso: end.toISOString() };
  }

  private render(): void {
    if (!this.container || !this.isOpen) return;
    this.suggestionListeners.Clear();
    this.listeners.Clear();
    ClearEl(this.container);

    const doc = this.container.ownerDocument;
    const source = this.getSelectedSource();
    const vis = ResolveCalendarFeatureVisibility(source, this.editingEvent);
    const interval = this.computeDraftInterval();

    const backdrop = CreateEl(doc, 'div', 'mj-cal-modal-backdrop');
    backdrop.dataset['testid'] = 'calendar-event-modal-backdrop';
    this.listeners.Add(backdrop, 'click', (e) => {
      if (e.target === backdrop && !this.isSubmitting) this.Close();
    });

    const dialog = CreateEl(doc, 'div', 'mj-cal-modal');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', this.editingEvent ? 'Edit Calendar Event' : 'New Calendar Event');
    if (this.isSubmitting) dialog.setAttribute('aria-busy', 'true');
    dialog.dataset['testid'] = 'calendar-event-modal';
    this.listeners.Add(dialog, 'keydown', (ev) => {
      const ke = ev as KeyboardEvent;
      if (ke.key === 'Escape') {
        ke.preventDefault();
        ke.stopPropagation();
        if (!this.isSubmitting) this.Close();
        return;
      }
      if (ke.key === 'Tab') {
        const focusables = Array.from(
          dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'),
        );
        if (focusables.length === 0) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        if (ke.shiftKey && doc.activeElement === first) {
          ke.preventDefault();
          last.focus();
        } else if (!ke.shiftKey && doc.activeElement === last) {
          ke.preventDefault();
          first.focus();
        }
      }
    });

    // Header
    const head = CreateEl(doc, 'div', 'mj-cal-modal-head');
    const titleEl = CreateEl(
      doc,
      'h2',
      'mj-cal-modal-title',
      this.editingEvent ? 'Edit Event' : 'New Calendar Event',
    );
    const closeBtn = CreateBtn(doc, 'mj-cal-icon-btn', '×', 'calendar-modal-close-btn');
    closeBtn.setAttribute('aria-label', 'Close modal');
    closeBtn.disabled = this.isSubmitting;
    this.listeners.Add(closeBtn, 'click', () => {
      if (!this.isSubmitting) this.Close();
    });
    head.append(titleEl, closeBtn);
    dialog.appendChild(head);

    // Body — wrap editable fields in a fieldset disabled atomically while submitting
    const bodyWrap = CreateEl(doc, 'div', 'mj-cal-modal-body');
    const bodyEl = doc.createElement('fieldset');
    bodyEl.className = 'mj-cal-modal-fieldset';
    bodyEl.disabled = this.isSubmitting;
    bodyWrap.appendChild(bodyEl);

    // Source / Calendar selector — hidden on single-calendar creation (Smoke Fix #2)
    const showSourceSelector = Boolean(this.editingEvent) || this.sources.length > 1 || (this.editSourceMissing && this.sources.length > 0);
    if (showSourceSelector) {
      const srcField = CreateEl(doc, 'div', 'mj-cal-field');
      const srcLbl = CreateEl(doc, 'label', 'mj-cal-label', 'Calendar');
      srcLbl.htmlFor = 'mj-cal-modal-source';
      srcField.appendChild(srcLbl);
      const select = doc.createElement('select');
      select.id = 'mj-cal-modal-source';
      select.className = 'mj-cal-select';
      select.dataset['testid'] = 'calendar-modal-source-select';
      select.disabled = Boolean(this.editingEvent) || (this.sources.length <= 1 && !this.editSourceMissing);
      select.dataset['singleSource'] = String(this.sources.length <= 1);
      if (this.editSourceMissing && !this.editingEvent) {
        const placeholderOpt = doc.createElement('option');
        placeholderOpt.value = '';
        placeholderOpt.textContent = 'Select a calendar...';
        placeholderOpt.selected = true;
        select.appendChild(placeholderOpt);
      }
      for (const src of this.sources) {
        const opt = doc.createElement('option');
        opt.value = src.SourceID;
        opt.textContent = `${src.DisplayName} (${src.AccountEmail})`;
        if (src.SourceID === this.selectedSourceId) opt.selected = true;
        select.appendChild(opt);
      }
      this.listeners.Add(select, 'change', () => {
        if (!select.value) return;
        this.selectedSourceId = select.value;
        this.editSourceMissing = false;
        this.sourceErrorMessage = null;
        const nextSrc = this.getSelectedSource();
        this.isOnlineMeeting = Boolean(nextSrc?.Capabilities.SupportsOnlineMeetingCreation);
        this.render();
      });
      srcField.appendChild(select);
      bodyEl.appendChild(srcField);
    }

    // Subject
    const subjField = CreateEl(doc, 'div', 'mj-cal-field');
    const subjLbl = CreateEl(doc, 'label', 'mj-cal-label', 'Title');
    subjLbl.htmlFor = 'mj-cal-modal-subject';
    subjField.appendChild(subjLbl);
    const subjInput = doc.createElement('input');
    subjInput.id = 'mj-cal-modal-subject';
    subjInput.type = 'text';
    subjInput.className = 'mj-cal-input';
    subjInput.placeholder = 'e.g., Lyon Pavilion Final Sign-Off';
    subjInput.value = this.subject;
    subjInput.dataset['testid'] = 'calendar-modal-subject-input';
    this.listeners.Add(subjInput, 'input', () => {
      this.subject = subjInput.value;
    });
    subjField.appendChild(subjInput);
    bodyEl.appendChild(subjField);

    // Date & Time row
    const timeRow = CreateEl(doc, 'div', 'mj-cal-field-row');
    const dateField = CreateEl(doc, 'div', 'mj-cal-field');
    dateField.appendChild(CreateEl(doc, 'label', 'mj-cal-label', 'Date'));
    const dateInput = doc.createElement('input');
    dateInput.type = 'date';
    dateInput.className = 'mj-cal-input';
    dateInput.value = this.dateStr;
    dateInput.dataset['testid'] = 'calendar-modal-date-input';
    this.listeners.Add(dateInput, 'change', () => {
      const prevStart = this.dateStr;
      this.dateStr = dateInput.value;
      if (!this.endDateStr || this.endDateStr < this.dateStr || this.endDateStr === prevStart) {
        this.endDateStr = this.dateStr;
      }
      this.render();
    });
    dateField.appendChild(dateInput);
    const endDateLabel = CreateEl(doc, 'label', 'mj-cal-label', 'End Date');
    endDateLabel.style.marginTop = '6px';
    const endDateInput = doc.createElement('input');
    endDateInput.type = 'date';
    endDateInput.className = 'mj-cal-input';
    endDateInput.value = this.endDateStr || this.dateStr;
    endDateInput.dataset['testid'] = 'calendar-modal-end-date-input';
    this.listeners.Add(endDateInput, 'change', () => {
      this.endDateStr = endDateInput.value;
      this.render();
    });
    dateField.append(endDateLabel, endDateInput);

    const allDayField = CreateEl(doc, 'div', 'mj-cal-field');
    allDayField.appendChild(CreateEl(doc, 'label', 'mj-cal-label', 'Timing'));
    const allDayLabel = CreateEl(doc, 'label', 'mj-cal-checkbox-row');
    const allDayCheck = doc.createElement('input');
    allDayCheck.type = 'checkbox';
    allDayCheck.checked = this.isAllDay;
    allDayCheck.dataset['testid'] = 'calendar-modal-allday-checkbox';
    this.listeners.Add(allDayCheck, 'change', () => {
      this.isAllDay = allDayCheck.checked;
      this.render();
    });
    allDayLabel.append(allDayCheck, doc.createTextNode('All-day event'));
    allDayField.appendChild(allDayLabel);
    timeRow.append(dateField, allDayField);
    bodyEl.appendChild(timeRow);

    if (!this.isAllDay) {
      const hmRow = CreateEl(doc, 'div', 'mj-cal-field-row');
      const sField = CreateEl(doc, 'div', 'mj-cal-field');
      sField.appendChild(CreateEl(doc, 'label', 'mj-cal-label', 'Start Time'));
      const sInput = doc.createElement('input');
      sInput.type = 'time';
      sInput.className = 'mj-cal-input';
      sInput.value = this.startTimeStr;
      sInput.dataset['testid'] = 'calendar-modal-start-input';
      this.listeners.Add(sInput, 'change', () => {
        this.startTimeStr = sInput.value;
        this.render();
      });
      sField.appendChild(sInput);

      const eField = CreateEl(doc, 'div', 'mj-cal-field');
      eField.appendChild(CreateEl(doc, 'label', 'mj-cal-label', 'End Time'));
      const eInput = doc.createElement('input');
      eInput.type = 'time';
      eInput.className = 'mj-cal-input';
      eInput.value = this.endTimeStr;
      eInput.dataset['testid'] = 'calendar-modal-end-input';
      this.listeners.Add(eInput, 'change', () => {
        this.endTimeStr = eInput.value;
        this.render();
      });
      eField.appendChild(eInput);
      hmRow.append(sField, eField);
      bodyEl.appendChild(hmRow);
    }

    // Live conflict warning & 1-click free slot suggestions
    if (interval && !this.isAllDay) {
      const blockingSourceIds = this.allSources.length > 0
        ? new Set(this.allSources.filter((s) => s.BlocksAvailability !== false).map((s) => s.SourceID))
        : null;
      const conflictEval = DetectEventConflicts(
        {
          StartIso: interval.StartIso,
          EndIso: interval.EndIso,
          ExcludeEventID: this.editingEvent?.ID,
          ExcludeExternalEventID: this.editingEvent?.ExternalEventID,
          ExcludeSourceID: this.editingEvent?.SourceID,
          ExcludeAccountID: this.editingEvent?.AccountID,
          ExcludeICalUID: this.editingEvent?.ICalUID,
          ExcludeOccurrenceStartIso: this.editingEvent?.StartIso,
          BlockingSourceIDs: blockingSourceIds,
        },
        this.existingEvents,
      );
      if (conflictEval.HasBlockingConflict) {
        const alertBox = CreateEl(doc, 'div', 'mj-cal-conflict-alert');
        alertBox.dataset['testid'] = 'calendar-modal-conflict-alert';
        const firstConflict = conflictEval.Conflicts[0]!;
        alertBox.appendChild(
          CreateEl(doc, 'div', '', `Conflict: overlaps "${firstConflict.Subject ?? 'Busy'}" (${formatClock(firstConflict.StartIso)} – ${formatClock(firstConflict.EndIso)}).`),
        );

        const dayStart = new Date(`${this.dateStr}T08:00:00`);
        const dayEnd = new Date(`${this.dateStr}T18:00:00`);
        const durMin = Math.max(
          15,
          Math.round((new Date(interval.EndIso).getTime() - new Date(interval.StartIso).getTime()) / 60_000),
        );
        const suggested: CalendarSuggestedTimeSlot[] = ComputeSuggestedTimeSlots({
          WindowStartIso: dayStart.toISOString(),
          WindowEndIso: dayEnd.toISOString(),
          BusyIntervals: this.existingEvents
            .filter((e) => {
              if (e.IsCancelled || e.ResponseStatus === 'Declined') return false;
              if (blockingSourceIds && !blockingSourceIds.has(e.SourceID)) return false;
              if (e.IsAllDay && e.ShowAs !== 'busy' && e.ShowAs !== 'oof') return false;
              if (this.editingEvent) {
                if (CalendarIdsEqual(e.ID, this.editingEvent.ID)) return false;
                if (
                  this.editingEvent.ExternalEventID &&
                  e.ExternalEventID === this.editingEvent.ExternalEventID &&
                  CalendarIdsEqual(e.SourceID, this.editingEvent.SourceID)
                ) {
                  const distinctIcal = Boolean(
                    this.editingEvent.ICalUID &&
                      e.ICalUID &&
                      e.ICalUID.trim().toLowerCase() !== this.editingEvent.ICalUID.trim().toLowerCase(),
                  );
                  if (!distinctIcal) return false;
                }
                if (
                  this.editingEvent.ICalUID &&
                  e.ICalUID &&
                  e.ICalUID.trim().toLowerCase() === this.editingEvent.ICalUID.trim().toLowerCase() &&
                  e.StartIso === this.editingEvent.StartIso
                ) {
                  return false;
                }
              }
              return true;
            })
            .map((e) => {
              const bounds = ResolveEventEffectiveBoundsMs(e);
              if (!bounds) return null;
              return {
                SourceID: e.SourceID,
                SourceLabel: e.ProviderLabel,
                StartIso: new Date(bounds.StartMs).toISOString(),
                EndIso: new Date(bounds.EndMs).toISOString(),
                Status: e.ShowAs,
              };
            })
            .filter((b): b is NonNullable<typeof b> => b !== null),
          DurationMinutes: durMin,
          MaxSlots: 3,
        });
        if (suggested.length > 0) {
          const pills = CreateEl(doc, 'div', 'mj-cal-slot-pills');
          for (const slot of suggested) {
            const pill = CreateBtn(doc, 'mj-cal-slot-pill', `Use ${formatClock(slot.StartIso)} – ${formatClock(slot.EndIso)}`, 'calendar-modal-suggest-slot');
            this.listeners.Add(pill, 'click', () => {
              this.startTimeStr = formatHHMM(new Date(slot.StartIso));
              this.endTimeStr = formatHHMM(new Date(slot.EndIso));
              this.render();
            });
            pills.appendChild(pill);
          }
          alertBox.appendChild(pills);
        }
        bodyEl.appendChild(alertBox);
      }
    }

    // Attendees chip input + smart autocomplete
    const attField = CreateEl(doc, 'div', 'mj-cal-field');
    const attLbl = CreateEl(doc, 'label', 'mj-cal-label', 'Attendees'); attLbl.htmlFor = 'mj-cal-modal-attendees'; attField.appendChild(attLbl);
    if (this.attendees.length > 0) {
      const chips = CreateEl(doc, 'div', 'mj-cal-chips');
      for (let i = 0; i < this.attendees.length; i++) {
        const att = this.attendees[i]!;
        const chip = CreateEl(doc, 'span', 'mj-cal-chip');
        chip.appendChild(CreateEl(doc, 'span', '', att.DisplayName ? `${att.DisplayName} <${att.Email}>` : att.Email));
        const rm = CreateBtn(doc, 'mj-cal-chip-remove', '×', `calendar-modal-remove-attendee-${i}`);
        rm.setAttribute('aria-label', `Remove ${att.Email}`);
        this.listeners.Add(rm, 'click', () => {
          this.attendees.splice(i, 1);
          this.attendeesDirty = true;
          this.render();
        });
        chip.appendChild(rm);
        chips.appendChild(chip);
      }
      attField.appendChild(chips);
    }

    const attInput = doc.createElement('input');
    attInput.id = 'mj-cal-modal-attendees';
    attInput.type = 'text';
    attInput.className = 'mj-cal-input';
    attInput.value = this.attendeeQuery;
    attInput.placeholder = 'Type name or email and press Enter...';
    attInput.dataset['testid'] = 'calendar-modal-attendee-input';
    const suggestionsHost = CreateEl(doc, 'div');
    const renderSuggestions = () => {
      this.suggestionListeners.Clear();
      ClearEl(suggestionsHost);
      if (this.attendeeSuggestions.length === 0) return;
      const box = CreateEl(doc, 'div', 'mj-cal-suggestions');
      for (const opt of this.attendeeSuggestions.slice(0, 5)) {
        const btn = CreateBtn(doc, 'mj-cal-suggestion-btn', '', `calendar-attendee-suggestion-${opt.Email}`);
        btn.append(
          CreateEl(doc, 'span', '', opt.DisplayName || opt.Email),
          CreateEl(doc, 'span', 'mj-cal-card-secondary', opt.Email),
        );
        this.suggestionListeners.Add(btn, 'click', () => {
          this.addAttendee(opt.Email, opt.DisplayName);
          this.attendeeQuery = '';
          this.attendeeSuggestions = [];
          this.render();
        });
        box.appendChild(btn);
      }
      suggestionsHost.appendChild(box);
    };

    this.listeners.Add(attInput, 'keydown', (ev) => {
      const ke = ev as KeyboardEvent;
      if (ke.key === 'Enter' || ke.key === ',') {
        ke.preventDefault();
        const raw = attInput.value.trim().replace(/,$/, '');
        if (raw && raw.includes('@')) {
          this.addAttendee(raw);
          this.attendeeQuery = '';
          this.attendeeSuggestions = [];
          this.render();
        }
      }
    });
    this.listeners.Add(attInput, 'input', () => {
      this.attendeeQuery = attInput.value;
      const q = attInput.value.trim();
      if (!q || !this.callbacks.OnSearchAttendees) {
        this.attendeeSearchGen++;
        this.attendeeSuggestions = [];
        renderSuggestions();
        return;
      }
      const searchGen = ++this.attendeeSearchGen;
          const sessGen = this.modalSessionGen;
          void Promise.resolve(this.callbacks.OnSearchAttendees(q))
            .then((opts) => {
              if (this.isModalDestroyed || sessGen !== this.modalSessionGen || searchGen !== this.attendeeSearchGen) {
                return;
              }
              this.attendeeSuggestions = opts;
              renderSuggestions();
            })
            .catch(() => {
              if (this.isModalDestroyed || sessGen !== this.modalSessionGen || searchGen !== this.attendeeSearchGen) {
                return;
              }
              this.attendeeSuggestions = [];
              renderSuggestions();
            });
    });
    renderSuggestions();
    attField.append(attInput, suggestionsHost);
    bodyEl.appendChild(attField);

    // Capability-gated Online Meeting toggle (only rendered if provider supports online meeting creation!)
    if (vis.ShowOnlineMeetingToggle) {
      const onlineRow = CreateEl(doc, 'label', 'mj-cal-checkbox-row');
      onlineRow.dataset['testid'] = 'calendar-modal-online-toggle-row';
      const onlineCheck = doc.createElement('input');
      onlineCheck.type = 'checkbox';
      onlineCheck.checked = this.isOnlineMeeting;
      onlineCheck.dataset['testid'] = 'calendar-modal-online-checkbox';
      this.listeners.Add(onlineCheck, 'change', () => {
        this.isOnlineMeeting = onlineCheck.checked;
        this.onlineMeetingDirty = true;
      });
      onlineRow.append(onlineCheck, CreateEl(doc, 'span', 'mj-cal-label', vis.OnlineMeetingToggleLabel));
      bodyEl.appendChild(onlineRow);
    }

    // Location / Room field (room hint gated by provider capability!)
    const locField = CreateEl(doc, 'div', 'mj-cal-field');
    locField.appendChild(
      CreateEl(doc, 'label', 'mj-cal-label', vis.ShowRoomSelector ? 'Location or Conference Room' : 'Location'),
    );
    const locInput = doc.createElement('input');
    locInput.type = 'text';
    locInput.className = 'mj-cal-input';
    locInput.placeholder = vis.ShowRoomSelector ? 'Conference room or address' : 'Address or link';
    locInput.value = this.location;
    locInput.dataset['testid'] = 'calendar-modal-location-input';
    this.listeners.Add(locInput, 'input', () => {
      this.location = locInput.value;
    });
    locField.appendChild(locInput);
    bodyEl.appendChild(locField);

    // Agenda / Notes
    const notesField = CreateEl(doc, 'div', 'mj-cal-field');
    const notesLbl = CreateEl(doc, 'label', 'mj-cal-label', 'Agenda / Notes'); notesLbl.htmlFor = 'mj-cal-modal-notes'; notesField.appendChild(notesLbl);
    const notesArea = doc.createElement('textarea');
    notesArea.id = 'mj-cal-modal-notes';
    notesArea.className = 'mj-cal-textarea';
    notesArea.rows = 3;
    notesArea.placeholder = 'Optional agenda items or context...';
    notesArea.value = this.body;
    notesArea.dataset['testid'] = 'calendar-modal-body-input';
    this.listeners.Add(notesArea, 'input', () => {
      this.body = notesArea.value;
      this.bodyDirty = true;
    });
    notesField.appendChild(notesArea);
    bodyEl.appendChild(notesField);

    const displayedError = this.sourceErrorMessage ?? this.errorMessage;
    if (displayedError) {
      const errBox = CreateEl(doc, 'div', 'mj-cal-conflict-alert', displayedError);
      errBox.setAttribute('role', 'alert');
      bodyEl.appendChild(errBox);
    }

    dialog.appendChild(bodyWrap);

    // Footer: PRIMARY ACTION BUTTON ALWAYS LEFTMOST, Cancel on right!
    const footer = CreateEl(doc, 'div', 'mj-cal-modal-footer');
    const submitBtn = CreateBtn(
      doc,
      'mj-cal-btn mj-cal-btn-primary',
      undefined,
      'calendar-modal-submit-btn',
    );
    if (this.isSubmitting) {
      submitBtn.setAttribute('aria-busy', 'true');
      const spinner = CreateEl(doc, 'span', 'mj-cal-spinner mj-cal-spinner--sm mj-cal-spinner--on-primary');
      spinner.dataset['testid'] = 'calendar-modal-saving-spinner';
      submitBtn.append(spinner, doc.createTextNode(' Saving event...'));
    } else {
      submitBtn.textContent = this.editingEvent ? 'Save Changes' : 'Create Event';
    }
    submitBtn.disabled = this.isSubmitting || this.isReadOnly || this.editSourceMissing || !source || !source.CanEdit || !source.Capabilities.SupportsCalendarWrite;
    this.listeners.Add(submitBtn, 'click', () => {
      void this.handleSubmit();
    });

    const cancelBtn = CreateBtn(doc, 'mj-cal-btn', 'Cancel', 'calendar-modal-cancel-btn');
    cancelBtn.disabled = this.isSubmitting;
    this.listeners.Add(cancelBtn, 'click', () => {
      if (!this.isSubmitting) this.Close();
    });

    footer.append(submitBtn, cancelBtn);
    if (this.isSubmitting) {
      const statusEl = CreateEl(doc, 'span', 'mj-cal-modal-saving-status', 'Saving event...');
      statusEl.setAttribute('role', 'status');
      statusEl.dataset['testid'] = 'calendar-modal-saving-status';
      footer.appendChild(statusEl);
    }
    dialog.appendChild(footer);

    backdrop.appendChild(dialog);
    this.container.appendChild(backdrop);
    if (this.shouldAutoFocusSubject) {
      this.shouldAutoFocusSubject = false;
      const subjectEl = dialog.querySelector<HTMLInputElement>('[data-testid="calendar-modal-subject-input"]');
      subjectEl?.focus();
    }
  }

  private addAttendee(email: string, displayName?: string): void {
    const clean = email.trim();
    if (!clean) return;
    if (this.attendees.some((a) => a.Email.toLowerCase() === clean.toLowerCase())) return;
    this.attendees.push({ Email: clean, DisplayName: displayName?.trim() || undefined, Type: 'Required' });
    this.attendeesDirty = true;
  }

  private async handleSubmit(): Promise<void> {
    const source = this.getSelectedSource();
    if (this.isReadOnly || this.editSourceMissing || !source || !source.CanEdit || !source.Capabilities.SupportsCalendarWrite) return;
    if (!this.subject.trim()) {
      this.errorMessage = 'Please enter a meeting title.';
      this.render();
      return;
    }
    const interval = this.computeDraftInterval();
    if (!interval || new Date(interval.EndIso).getTime() <= new Date(interval.StartIso).getTime()) {
      this.errorMessage = 'End time must be after start time.';
      this.render();
      return;
    }

    const isEdit = Boolean(this.editingEvent);
    const draft: CalendarEventDraftInput = {
      ExistingEventID: this.editingEvent?.ID,
      ExternalEventID: this.editingEvent?.ExternalEventID,
      SourceID: source.SourceID,
      AccountID: source.AccountID,
      CalendarID: source.CalendarID,
      Subject: this.subject.trim(),
      Body: !isEdit ? (this.body.trim() || undefined) : this.bodyDirty ? this.body : undefined,
      BodyIsHTML: !isEdit || this.bodyDirty ? false : this.bodyIsHtml,
      BodyChanged: !isEdit || this.bodyDirty,
      StartIso: interval.StartIso,
      EndIso: interval.EndIso,
      TimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      IsAllDay: this.isAllDay,
      Location: this.location.trim() || undefined,
      Attendees: !isEdit || this.attendeesDirty ? [...this.attendees] : undefined,
      AttendeesChanged: !isEdit || this.attendeesDirty,
      IsOnlineMeeting:
        !isEdit || this.onlineMeetingDirty
          ? this.isOnlineMeeting && source.Capabilities.SupportsOnlineMeetingCreation
          : undefined,
      IsOnlineMeetingChanged: !isEdit || this.onlineMeetingDirty,
    };

    if (!this.callbacks.OnSubmit) {
      this.errorMessage = 'Saving calendar events is not configured in this host.';
      this.render();
      return;
    }

    const submitSessionGen = this.modalSessionGen;
    this.isSubmitting = true;
    this.errorMessage = null;
    this.render();
    try {
      const res = await this.callbacks.OnSubmit(draft);
      if (this.isModalDestroyed || submitSessionGen !== this.modalSessionGen) return;
      if (res.Success) {
        this.Close();
      } else {
        this.isSubmitting = false;
        this.errorMessage = res.ErrorMessage ?? 'Unable to save calendar event.';
        this.render();
      }
    } catch (err) {
      if (this.isModalDestroyed || submitSessionGen !== this.modalSessionGen) return;
      this.isSubmitting = false;
      this.errorMessage = err instanceof Error ? err.message : String(err);
      this.render();
    }
  }
}

function formatHHMM(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}
