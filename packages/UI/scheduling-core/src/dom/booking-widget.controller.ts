import {
  FormatViewerDateShort,
  FormatViewerTime,
  GetViewerTimeZoneAbbr,
} from '../engines/timezone-dst.engine.js';
import type {
  BookingWidgetModel,
  SchedulingHostMode,
} from '../types/scheduling-models.js';

const COMMON_IANA_TIMEZONES = [
  { Value: 'America/Chicago', Label: 'America/Chicago (CST, UTC−6)' },
  { Value: 'America/New_York', Label: 'America/New_York (EST, UTC−5)' },
  { Value: 'America/Los_Angeles', Label: 'America/Los_Angeles (PST, UTC−8)' },
  { Value: 'Europe/London', Label: 'Europe/London (GMT, UTC+0)' },
];

export interface BookingWidgetControllerCallbacks {
  OnHostModeSwitch?: (mode: SchedulingHostMode) => void;
  OnEmbedModeChange?: (embedMode: 'standalone' | 'island') => void;
  OnRiskPreviewChange?: (riskMode: 'low' | 'elevated') => void;
  OnDurationChange?: (durationMinutes: number) => void;
  OnDateSelect?: (localDate: string) => void;
  OnTimeZoneChange?: (timeZone: string) => void;
  OnSlotSelect?: (slotIso: string) => void;
  OnFieldChange?: (field: 'InviteeName' | 'InviteeEmail' | 'OtpCode', value: string) => void;
  OnIntakeAnswerChange?: (key: string, value: string) => void;
  OnConfirmBooking?: () => void;
  OnResetBooking?: () => void;
}

export interface BookingWidgetControllerOptions {
  ShowShowcaseToolbar?: boolean;
  BaseHostUrl?: string;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  textContent?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (textContent !== undefined) {
    node.textContent = textContent;
  }
  return node;
}

/**
 * Pure L1 Vanilla DOM Controller for Pillar 3:
 * MJ Pages Public & Team Booking Widget (`/book/{profile}/{event}`).
 * Zero Angular, React, or MJ runtime dependencies; embeds cleanly into MJ Pages islands,
 * MJExplorer preview panes, and React 19 L1R wrappers.
 */
export class BookingWidgetController {
  private readonly container: HTMLElement;
  private model: BookingWidgetModel;
  private callbacks: BookingWidgetControllerCallbacks;
  private readonly options: BookingWidgetControllerOptions;

  constructor(
    container: HTMLElement,
    initialModel: BookingWidgetModel,
    callbacks: BookingWidgetControllerCallbacks = {},
    options: BookingWidgetControllerOptions = {},
  ) {
    this.container = container;
    this.model = initialModel;
    this.callbacks = callbacks;
    this.options = options;
    this.Render();
  }

  public Update(model: BookingWidgetModel, callbacks?: BookingWidgetControllerCallbacks): void {
    this.model = model;
    if (callbacks) {
      this.callbacks = callbacks;
    }
    this.Render();
  }

  public Destroy(): void {
    this.container.replaceChildren();
  }

  public Render(): void {
    const root = el('div', 'mj-sched-root');
    root.setAttribute('data-mj-ui-layer', 'L1');
    root.setAttribute('data-mj-ui-name', 'mj-booking-widget');

    if (this.options.ShowShowcaseToolbar) {
      root.appendChild(this.buildShowcaseToolbar());
    }

    const frame = el('div', 'mj-sched-book-frame');
    if (this.model.EmbedMode === 'island') {
      const bar = el('div', 'mj-sched-island-bar');
      bar.appendChild(
        el(
          'span',
          undefined,
          '<mj-page-island data-widget="mj-scheduling-embed"> · Hydrated via /booking/page-island.js · Strict CSP Nonce',
        ),
      );
      bar.appendChild(
        el('span', 'mj-sched-pill mj-sched-pill--violet', 'postMessage: mjs-resize + SchedulingBookingConfirmed'),
      );
      frame.appendChild(bar);
    }

    const grid = el('div', 'mj-sched-book-grid');
    grid.appendChild(this.buildEventInfoColumn());
    grid.appendChild(this.buildCalendarColumn());
    grid.appendChild(this.buildSlotsAndIntakeColumn());
    frame.appendChild(grid);
    root.appendChild(frame);

    this.container.replaceChildren(root);
  }

  private buildShowcaseToolbar(): HTMLElement {
    const toolbar = el('div', 'mj-sched-book-toolbar');
    const left = el('div');
    left.style.display = 'flex';
    left.style.alignItems = 'center';
    left.style.gap = '10px';
    left.style.flexWrap = 'wrap';

    const evt = this.model.EventType;
    const slugPath = `/book/${evt.ProfileSlug}/${evt.EventSlug}`;
    const urlBar = el('div', 'mj-sched-url-bar');
    urlBar.appendChild(document.createTextNode(this.options.BaseHostUrl ?? 'https://book.cheese-fed.org'));
    urlBar.appendChild(el('strong', undefined, slugPath));
    left.appendChild(urlBar);

    const modeSeg = el('div', 'mj-sched-seg');
    const modes: Array<{ Mode: SchedulingHostMode; Label: string }> = [
      { Mode: 'OneOnOne', Label: 'One-on-One' },
      { Mode: 'Collective', Label: 'Collective (2 Hosts)' },
      { Mode: 'RoundRobin', Label: 'Round-Robin (AE Pool)' },
    ];
    for (const m of modes) {
      const btn = el(
        'button',
        `mj-sched-seg-btn${evt.HostMode === m.Mode ? ' mj-sched-seg-btn--active' : ''}`,
        m.Label,
      );
      btn.type = 'button';
      btn.setAttribute('data-testid', `booking-mode-${m.Mode.toLowerCase()}`);
      btn.addEventListener('click', () => this.callbacks.OnHostModeSwitch?.(m.Mode));
      modeSeg.appendChild(btn);
    }
    left.appendChild(modeSeg);
    toolbar.appendChild(left);

    const right = el('div');
    right.style.display = 'flex';
    right.style.alignItems = 'center';
    right.style.gap = '8px';
    right.style.flexWrap = 'wrap';

    const embedSeg = el('div', 'mj-sched-seg');
    for (const [val, lbl] of [
      ['standalone', 'Standalone Page'],
      ['island', 'MJ Pages Island'],
    ] as const) {
      const btn = el(
        'button',
        `mj-sched-seg-btn${this.model.EmbedMode === val ? ' mj-sched-seg-btn--active' : ''}`,
        lbl,
      );
      btn.type = 'button';
      btn.addEventListener('click', () => this.callbacks.OnEmbedModeChange?.(val));
      embedSeg.appendChild(btn);
    }
    right.appendChild(embedSeg);

    const riskSeg = el('div', 'mj-sched-seg');
    for (const [val, lbl] of [
      ['low', 'Low Risk (Instant + ICS)'],
      ['elevated', 'Elevated (Hold + OTP)'],
    ] as const) {
      const btn = el(
        'button',
        `mj-sched-seg-btn${this.model.RiskPreviewMode === val ? ' mj-sched-seg-btn--active' : ''}`,
        lbl,
      );
      btn.type = 'button';
      btn.addEventListener('click', () => this.callbacks.OnRiskPreviewChange?.(val));
      riskSeg.appendChild(btn);
    }
    right.appendChild(riskSeg);
    toolbar.appendChild(right);
    return toolbar;
  }

  private buildEventInfoColumn(): HTMLElement {
    const evt = this.model.EventType;
    const col = el('div', 'mj-sched-book-col');
    col.appendChild(el('div', 'mj-sched-org-badge', evt.OrganizationLabel));

    const hostRow = el('div');
    hostRow.style.display = 'flex';
    hostRow.style.alignItems = 'center';
    hostRow.style.gap = '10px';
    hostRow.style.marginBottom = '10px';
    const av = el('div', 'mj-sched-avatar', evt.HostInitials);
    av.style.width = '38px';
    av.style.height = '38px';
    hostRow.appendChild(av);
    const hMeta = el('div');
    hMeta.appendChild(el('div', 'mj-sched-person-name', evt.HostDisplayName));
    hMeta.appendChild(el('div', 'mj-sched-person-meta', evt.HostRoleLabel));
    hostRow.appendChild(hMeta);
    col.appendChild(hostRow);

    const heading = el('h2', undefined, evt.Name);
    heading.style.margin = '6px 0';
    heading.style.fontSize = '18px';
    col.appendChild(heading);

    const desc = el('p', 'mj-sched-panel-sub', evt.Description);
    desc.style.margin = '0 0 12px';
    col.appendChild(desc);

    col.appendChild(el('div', 'mj-sched-kicker', 'Select Duration'));
    const durPills = el('div', 'mj-sched-dur-pills');
    for (const min of evt.AllowedDurations) {
      const btn = el(
        'button',
        `mj-sched-dur-pill${this.model.SelectedDurationMinutes === min ? ' mj-sched-dur-pill--active' : ''}`,
        `${min} min`,
      );
      btn.type = 'button';
      btn.addEventListener('click', () => this.callbacks.OnDurationChange?.(min));
      durPills.appendChild(btn);
    }
    col.appendChild(durPills);

    const meta = el('div', 'mj-sched-meta-list');
    meta.appendChild(el('div', undefined, evt.LocationLabel));
    meta.appendChild(
      el(
        'div',
        undefined,
        `${evt.BufferBeforeMinutes}m buffer (conflict-only) · ${Math.round(evt.MinimumNoticeMinutes / 60)}h notice${evt.MaxBookingsPerDay ? ` · Max ${evt.MaxBookingsPerDay}/day` : ''}`,
      ),
    );
    meta.appendChild(el('div', undefined, evt.PoolSummaryLabel));
    col.appendChild(meta);

    const trust = el(
      'div',
      'mj-sched-trust-box',
      'Public Security Boundary: Anonymous GET /booking/v1/slots reads ONLY the Stored Busy Projection — zero event titles, zero busy reasons, zero live Graph/Google calls.',
    );
    col.appendChild(trust);
    return col;
  }

  private buildCalendarColumn(): HTMLElement {
    const col = el('div', 'mj-sched-book-col');
    const availableDates = Object.keys(this.model.EventType.AvailableSlotsByDate).sort();
    const anchorDate = availableDates[0] ?? this.model.SelectedDate;
    const [yearStr, monthStr] = anchorDate.split('-');
    const year = Number(yearStr) || 2027;
    const month = Number(monthStr) || 1;
    const monthDate = new Date(Date.UTC(year, month - 1, 1));
    const monthLabel = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
      monthDate,
    );

    const head = el('div', 'mj-sched-cal-head');
    head.appendChild(el('span', undefined, monthLabel));
    head.appendChild(
      el('span', 'mj-sched-pill mj-sched-pill--brand', `Rolling ${this.model.EventType.RollingHorizonDays}d`),
    );
    col.appendChild(head);

    const weekdays = el('div', 'mj-sched-cal-weekdays');
    for (const d of ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']) {
      weekdays.appendChild(el('span', undefined, d));
    }
    col.appendChild(weekdays);

    const daysGrid = el('div', 'mj-sched-cal-days');
    const firstDow = monthDate.getUTCDay();
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    for (let i = 0; i < firstDow; i++) {
      daysGrid.appendChild(el('span'));
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const isoDate = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const slots = this.model.EventType.AvailableSlotsByDate[isoDate] ?? [];
      const hasSlots = slots.length > 0;
      const isSelected = isoDate === this.model.SelectedDate;
      const btn = el(
        'button',
        `mj-sched-cal-day${hasSlots ? ' mj-sched-cal-day--avail' : ''}${isSelected ? ' mj-sched-cal-day--selected' : ''}`,
        String(day),
      );
      btn.type = 'button';
      btn.disabled = !hasSlots;
      if (hasSlots) {
        btn.addEventListener('click', () => this.callbacks.OnDateSelect?.(isoDate));
      }
      daysGrid.appendChild(btn);
    }
    col.appendChild(daysGrid);

    const tzWrap = el('div', 'mj-sched-field');
    tzWrap.style.marginTop = '16px';
    tzWrap.appendChild(el('label', undefined, 'Invitee Time Zone (IANA · DST-Safe)'));
    const select = el('select');
    select.setAttribute('data-testid', 'booking-tz-select');
    const tzOptions = COMMON_IANA_TIMEZONES.some((tz) => tz.Value === this.model.InviteeTimeZone)
      ? COMMON_IANA_TIMEZONES
      : [{ Value: this.model.InviteeTimeZone, Label: this.model.InviteeTimeZone }, ...COMMON_IANA_TIMEZONES];
    for (const tz of tzOptions) {
      const opt = el('option', undefined, tz.Label);
      opt.value = tz.Value;
      opt.selected = tz.Value === this.model.InviteeTimeZone;
      select.appendChild(opt);
    }
    select.addEventListener('change', () => this.callbacks.OnTimeZoneChange?.(select.value));
    tzWrap.appendChild(select);
    tzWrap.appendChild(
      el(
        'div',
        'mj-sched-panel-sub',
        'Bookings store UTC + Anchor TZ + Local Wall Time + Offset to detect DST rule changes.',
      ),
    );
    col.appendChild(tzWrap);
    return col;
  }

  private buildSlotsAndIntakeColumn(): HTMLElement {
    const col = el('div', 'mj-sched-book-col');
    const slots = this.model.EventType.AvailableSlotsByDate[this.model.SelectedDate] ?? [];
    const chosenIso = this.model.SelectedSlotIso ?? slots[0] ?? null;
    const tz = this.model.InviteeTimeZone;

    const head = el('div');
    head.style.display = 'flex';
    head.style.alignItems = 'center';
    head.style.justifyContent = 'space-between';
    head.style.gap = '8px';
    const titleWrap = el('div');
    const headingText = chosenIso
      ? `${FormatViewerDateShort(chosenIso, tz)} · ${GetViewerTimeZoneAbbr(chosenIso, tz)}`
      : this.model.SelectedDate;
    titleWrap.appendChild(el('div', 'mj-sched-panel-title', headingText));
    titleWrap.appendChild(el('div', 'mj-sched-panel-sub', 'Select a start time to acquire a 5-minute reservation hold'));
    head.appendChild(titleWrap);
    head.appendChild(el('span', 'mj-sched-pill mj-sched-pill--success', 'Slot-Only Projection'));
    col.appendChild(head);

    const slotGrid = el('div', 'mj-sched-slot-grid');
    if (slots.length === 0) {
      slotGrid.appendChild(
        el('div', 'mj-sched-panel-sub', 'No available time slots for this date.'),
      );
    }
    slots.forEach((iso, idx) => {
      const active = iso === chosenIso;
      const btn = el('button', `mj-sched-slot-btn${active ? ' mj-sched-slot-btn--active' : ''}`);
      btn.type = 'button';
      btn.setAttribute('data-testid', `booking-slot-${idx}`);
      btn.appendChild(el('span', undefined, FormatViewerTime(iso, tz)));
      btn.appendChild(el('span', undefined, `${this.model.SelectedDurationMinutes}m`));
      btn.addEventListener('click', () => this.callbacks.OnSlotSelect?.(iso));
      slotGrid.appendChild(btn);
    });
    col.appendChild(slotGrid);

    if (this.model.ConfirmedReceipt) {
      col.appendChild(this.buildConfirmedBox());
    } else {
      col.appendChild(this.buildIntakeBox(chosenIso));
    }
    return col;
  }

  private buildIntakeBox(chosenIso: string | null): HTMLElement {
    const card = el('div', 'mj-sched-intake-card');
    const top = el('div');
    top.style.display = 'flex';
    top.style.justifyContent = 'space-between';
    top.style.alignItems = 'center';
    top.style.marginBottom = '10px';
    top.appendChild(el('strong', undefined, 'Intake & Risk-Based Verification'));
    let holdPillText = 'Select a slot';
    if (chosenIso) {
      const formattedTime = FormatViewerTime(chosenIso, this.model.InviteeTimeZone);
      if (this.model.HoldSecondsRemaining != null && this.model.HoldSecondsRemaining > 0) {
        const mins = Math.floor(this.model.HoldSecondsRemaining / 60);
        const secs = String(this.model.HoldSecondsRemaining % 60).padStart(2, '0');
        holdPillText = `Hold ${mins}:${secs} · ${formattedTime}`;
      } else {
        holdPillText = `Selected · ${formattedTime}`;
      }
    }
    top.appendChild(el('span', 'mj-sched-pill mj-sched-pill--brand', holdPillText));
    card.appendChild(top);

    const row1 = el('div', 'mj-sched-form-grid');
    const nameField = el('div', 'mj-sched-field');
    nameField.appendChild(el('label', undefined, 'Your Name'));
    const nameInput = el('input');
    nameInput.type = 'text';
    nameInput.value = this.model.InviteeName;
    nameInput.setAttribute('data-testid', 'booking-invitee-name');
    nameInput.addEventListener('input', () => this.callbacks.OnFieldChange?.('InviteeName', nameInput.value));
    nameField.appendChild(nameInput);
    row1.appendChild(nameField);

    const emailField = el('div', 'mj-sched-field');
    emailField.appendChild(el('label', undefined, 'Work Email'));
    const emailInput = el('input');
    emailInput.type = 'email';
    emailInput.value = this.model.InviteeEmail;
    emailInput.setAttribute('data-testid', 'booking-invitee-email');
    emailInput.addEventListener('input', () => this.callbacks.OnFieldChange?.('InviteeEmail', emailInput.value));
    emailField.appendChild(emailInput);
    row1.appendChild(emailField);
    card.appendChild(row1);

    if (this.model.EventType.InlineQuestions.length > 0) {
      const qRow = el('div', 'mj-sched-form-grid');
      qRow.style.marginTop = '8px';
      for (const q of this.model.EventType.InlineQuestions) {
        const f = el('div', 'mj-sched-field');
        f.appendChild(el('label', undefined, q.Label));
        const curVal = this.model.IntakeAnswers[q.Key] ?? q.DefaultValue ?? '';
        if (q.Kind === 'select' && q.Options) {
          const sel = el('select');
          for (const opt of q.Options) {
            const o = el('option', undefined, opt.Label);
            o.value = opt.Value;
            o.selected = opt.Value === curVal;
            sel.appendChild(o);
          }
          sel.addEventListener('change', () => this.callbacks.OnIntakeAnswerChange?.(q.Key, sel.value));
          f.appendChild(sel);
        } else {
          const inp = el('input');
          inp.type = 'text';
          inp.value = curVal;
          inp.addEventListener('input', () => this.callbacks.OnIntakeAnswerChange?.(q.Key, inp.value));
          f.appendChild(inp);
        }
        qRow.appendChild(f);
      }
      card.appendChild(qRow);
    }

    if (this.options.ShowShowcaseToolbar) {
      const orgSize = this.model.IntakeAnswers['orgSize'];
      if (orgSize) {
        const routeText =
          orgSize === 'ent'
            ? 'Routing Preview: 500+ Enterprise → Balanced Round-Robin AE Pool (Cold-start seeded)'
            : orgSize === 'artisan'
              ? 'Routing Preview: Artisan Producer → Claire Donovan (Direct 1:1)'
              : 'Routing Preview: Mid-Market (50–499) → Regional Partnerships Desk';
        card.appendChild(el('div', 'mj-sched-route-callout', routeText));
      }
    }

    if (this.model.RiskPreviewMode === 'elevated') {
      const otpRow = el('div', 'mj-sched-otp-row');
      otpRow.appendChild(
        el('span', undefined, 'Elevated risk: 6-digit verification code sent to work email (slot stays held!)'),
      );
      const otpInput = el('input', 'mj-sched-otp-input');
      otpInput.type = 'text';
      otpInput.maxLength = 6;
      otpInput.value = this.model.OtpCode;
      otpInput.addEventListener('input', () => this.callbacks.OnFieldChange?.('OtpCode', otpInput.value));
      otpRow.appendChild(otpInput);
      card.appendChild(otpRow);
    }

    if (this.model.ErrorMessage) {
      const err = el('div', 'mj-sched-pill mj-sched-pill--danger', this.model.ErrorMessage);
      err.style.marginTop = '10px';
      card.appendChild(err);
    }

    const foot = el('div');
    foot.style.marginTop = '12px';
    foot.style.display = 'flex';
    foot.style.alignItems = 'center';
    foot.style.justifyContent = 'space-between';
    foot.style.gap = '10px';
    foot.appendChild(
      el(
        'span',
        'mj-sched-panel-sub',
        this.model.RiskPreviewMode === 'elevated'
          ? 'Elevated risk: Hold active while verifying 6-digit OTP'
          : 'Low risk: Instant host-only event + neutral MJ ICS confirm email',
      ),
    );
    const confirmBtn = el(
      'button',
      'mj-sched-btn mj-sched-btn--primary',
      this.model.IsSubmitting ? 'Confirming…' : 'Confirm Booking',
    );
    confirmBtn.type = 'button';
    confirmBtn.disabled = !chosenIso || Boolean(this.model.IsSubmitting);
    confirmBtn.setAttribute('data-testid', 'booking-confirm-btn');
    confirmBtn.addEventListener('click', () => this.callbacks.OnConfirmBooking?.());
    foot.appendChild(confirmBtn);
    card.appendChild(foot);
    return card;
  }

  private buildConfirmedBox(): HTMLElement {
    const rec = this.model.ConfirmedReceipt!;
    const box = el('div', 'mj-sched-confirmed-box');
    box.setAttribute('data-testid', 'booking-confirmed-box');
    const top = el('div');
    top.style.display = 'flex';
    top.style.justifyContent = 'space-between';
    top.style.alignItems = 'center';
    top.style.marginBottom = '6px';
    top.appendChild(el('strong', undefined, `Booking Confirmed (Rev ${rec.Revision})`));
    const resetBtn = el('button', 'mj-sched-btn mj-sched-btn--sm', 'Book Another');
    resetBtn.type = 'button';
    resetBtn.addEventListener('click', () => this.callbacks.OnResetBooking?.());
    top.appendChild(resetBtn);
    box.appendChild(top);

    const summary = el('div', undefined, rec.SummaryText);
    summary.style.fontSize = '12.5px';
    summary.style.marginBottom = '10px';
    box.appendChild(summary);

    const pills = el('div', 'mj-sched-steps');
    pills.appendChild(el('span', 'mj-sched-pill mj-sched-pill--success', 'Signed Reschedule Link (Rev-Bound)'));
    pills.appendChild(el('span', 'mj-sched-pill', 'Signed Cancel Link'));
    pills.appendChild(el('span', 'mj-sched-pill mj-sched-pill--violet', rec.ConferenceLabel));
    box.appendChild(pills);
    return box;
  }
}
