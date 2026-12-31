import {
  FormatViewerTime,
  GetLocalWallParts,
  GetViewerTimeZoneAbbr,
} from '../engines/timezone-dst.engine.js';
import type {
  SchedulingAccountModel,
  SchedulingParticipantLane,
  SchedulingSlotCandidate,
  TeamSchedulerModel,
} from '../types/scheduling-models.js';

const TIMELINE_START_HOUR = 8; // 8:00 AM timeline start in viewer timezone
const TIMELINE_TOTAL_MINUTES = 540; // 9-hour working timeline span (8:00 AM to 5:00 PM)
const TIMELINE_HOURS = ['8 AM', '9 AM', '10 AM', '11 AM', '12 PM', '1 PM', '2 PM', '3 PM', '4 PM'];

export interface TeamSchedulerControllerCallbacks {
  OnPerspectiveChange?: (perspective: 'Owner' | 'Colleague') => void;
  OnDurationChange?: (durationMinutes: number) => void;
  OnAccountToggle?: (accountID: string, includeInFreeBusy: boolean) => void;
  OnShadowToggle?: (accountID: string, enabled: boolean) => void;
  OnSimulateExpiredToggle?: () => void;
  OnSlotSelect?: (slotIndex: number) => void;
  OnScheduleDispatch?: (slot: SchedulingSlotCandidate) => void;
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

function offsetMinutesFromTimelineStart(iso: string, timeZone: string): number {
  const parts = GetLocalWallParts(Date.parse(iso), timeZone);
  return (parts.Hour - TIMELINE_START_HOUR) * 60 + parts.Minute;
}

/**
 * Pure L1 Vanilla DOM Controller for Pillar 1:
 * Multi-Account Unified Availability & Cross-Account Team Scheduling Assistant.
 * Renders cleanly into any DOM container (Angular L2/L3A or React L1R/L2R) with zero framework coupling.
 */
export class TeamSchedulerController {
  private readonly container: HTMLElement;
  private model: TeamSchedulerModel;
  private callbacks: TeamSchedulerControllerCallbacks;

  constructor(
    container: HTMLElement,
    initialModel: TeamSchedulerModel,
    callbacks: TeamSchedulerControllerCallbacks = {},
  ) {
    this.container = container;
    this.model = initialModel;
    this.callbacks = callbacks;
    this.Render();
  }

  public Update(model: TeamSchedulerModel, callbacks?: TeamSchedulerControllerCallbacks): void {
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
    root.setAttribute('data-mj-ui-name', 'mj-team-scheduler');

    const grid = el('div', 'mj-sched-team-grid');
    grid.appendChild(this.buildAccountsPanel());
    grid.appendChild(this.buildRightColumn());
    root.appendChild(grid);

    this.container.replaceChildren(root);
  }

  private buildAccountsPanel(): HTMLElement {
    const panel = el('aside', 'mj-sched-panel');
    const head = el('div', 'mj-sched-panel-head');
    head.appendChild(el('div', 'mj-sched-panel-title', 'Connected Calendars'));
    const acctCount = this.model.Accounts.length;
    head.appendChild(
      el('span', 'mj-sched-pill mj-sched-pill--brand', `${acctCount} ${acctCount === 1 ? 'Account' : 'Accounts'}`),
    );
    panel.appendChild(head);

    const body = el('div', 'mj-sched-panel-body');
    if (this.model.Accounts.length === 0) {
      body.appendChild(
        el(
          'div',
          'mj-sched-panel-sub',
          'No calendar availability accounts configured yet.',
        ),
      );
    } else {
      for (const acct of this.model.Accounts) {
        body.appendChild(this.buildAccountCard(acct));
      }
    }

    if (this.callbacks.OnSimulateExpiredToggle) {
      const hasExpired = this.model.Accounts.some((a) => a.HealthStatus === 'TokenExpired');
      const simBtn = el(
        'button',
        'mj-sched-btn mj-sched-btn--sm mj-sched-btn--full',
        hasExpired ? 'Restore Expired OAuth Token' : 'Simulate OAuth Token Expired',
      );
      simBtn.type = 'button';
      simBtn.setAttribute('data-testid', 'sched-sim-expired-btn');
      simBtn.style.marginTop = '12px';
      simBtn.addEventListener('click', () => this.callbacks.OnSimulateExpiredToggle?.());
      body.appendChild(simBtn);
    }

    panel.appendChild(body);
    return panel;
  }

  private buildAccountCard(acct: SchedulingAccountModel): HTMLElement {
    const card = el('div', 'mj-sched-acct-card');
    const top = el('div', 'mj-sched-acct-top');
    const nameWrap = el('div', 'mj-sched-acct-name');
    const dotClass = acct.AccentToken && acct.AccentToken !== 'brand'
      ? `mj-sched-acct-dot mj-sched-acct-dot--${acct.AccentToken}`
      : 'mj-sched-acct-dot';
    nameWrap.appendChild(el('span', dotClass));
    nameWrap.appendChild(document.createTextNode(acct.DisplayName));
    top.appendChild(nameWrap);

    const badgeClass =
      acct.HealthStatus === 'TokenExpired'
        ? 'mj-sched-pill mj-sched-pill--danger'
        : acct.IsDefaultWriteTarget
          ? 'mj-sched-pill mj-sched-pill--success'
          : acct.ConflictCheckOnly
            ? 'mj-sched-pill'
            : 'mj-sched-pill mj-sched-pill--violet';
    const badgeLabel =
      acct.HealthStatus === 'TokenExpired'
        ? 'Token Expired'
        : acct.IsDefaultWriteTarget
          ? 'Primary'
          : acct.ConflictCheckOnly
            ? 'Conflict-Only'
            : 'Synced';
    top.appendChild(el('span', badgeClass, badgeLabel));
    card.appendChild(top);

    card.appendChild(el('div', 'mj-sched-acct-email', acct.AccountIdentifier));

    const includeRow = el('div', 'mj-sched-rule-row');
    const includeLbl = el('label');
    const chk = el('input');
    chk.type = 'checkbox';
    chk.checked = acct.IncludeInFreeBusy;
    chk.setAttribute('data-account-id', acct.ID);
    chk.addEventListener('change', () => this.callbacks.OnAccountToggle?.(acct.ID, chk.checked));
    includeLbl.appendChild(chk);
    includeLbl.appendChild(document.createTextNode('Include in Unified Free/Busy'));
    includeRow.appendChild(includeLbl);

    const scopeTone = acct.AvailabilityScope === 'PublicOnly' ? 'mj-sched-pill mj-sched-pill--warning' : 'mj-sched-pill';
    includeRow.appendChild(el('span', scopeTone, acct.AvailabilityScope));
    card.appendChild(includeRow);

    if (acct.ShadowSyncTargetName) {
      const shadowRow = el('div', 'mj-sched-rule-row');
      const shadowLbl = el('label');
      const schk = el('input');
      schk.type = 'checkbox';
      schk.checked = Boolean(acct.ShadowSyncEnabled);
      schk.addEventListener('change', () => this.callbacks.OnShadowToggle?.(acct.ID, schk.checked));
      shadowLbl.appendChild(schk);
      shadowLbl.appendChild(document.createTextNode(`Shadow Busy → ${acct.ShadowSyncTargetName}`));
      shadowRow.appendChild(shadowLbl);
      card.appendChild(shadowRow);
    }

    return card;
  }

  private buildRightColumn(): HTMLElement {
    const col = el('div');
    col.appendChild(this.buildTimelinePanel());
    col.appendChild(this.buildBottomPanels());
    return col;
  }

  private buildTimelinePanel(): HTMLElement {
    const panel = el('div', 'mj-sched-panel');
    const head = el('div', 'mj-sched-panel-head');
    const titleBox = el('div');
    titleBox.appendChild(el('div', 'mj-sched-panel-title', `Cross-Account Team Scheduling Assistant · ${this.model.DateIso}`));
    titleBox.appendChild(
      el(
        'div',
        'mj-sched-panel-sub',
        `Privacy-stripped union across opted-in accounts (${this.model.TimeZone})`,
      ),
    );
    head.appendChild(titleBox);

    const controls = el('div');
    controls.style.display = 'flex';
    controls.style.gap = '8px';
    controls.style.flexWrap = 'wrap';
    controls.appendChild(this.buildPerspectiveSeg());
    controls.appendChild(this.buildDurationSeg());
    head.appendChild(controls);
    panel.appendChild(head);

    const body = el('div', 'mj-sched-panel-body');
    body.appendChild(this.buildPrivacyBanner());
    body.appendChild(this.buildTimelineTable());
    body.appendChild(this.buildRecommendationsSection());
    panel.appendChild(body);
    return panel;
  }

  private buildPerspectiveSeg(): HTMLElement {
    const seg = el('div', 'mj-sched-seg');
    const options: Array<{ Value: 'Owner' | 'Colleague'; Label: string }> = [
      { Value: 'Owner', Label: 'Owner View' },
      { Value: 'Colleague', Label: 'What Colleagues See' },
    ];
    for (const opt of options) {
      const btn = el(
        'button',
        `mj-sched-seg-btn${this.model.Perspective === opt.Value ? ' mj-sched-seg-btn--active' : ''}`,
        opt.Label,
      );
      btn.type = 'button';
      btn.setAttribute('data-testid', `sched-perspective-${opt.Value.toLowerCase()}`);
      btn.addEventListener('click', () => this.callbacks.OnPerspectiveChange?.(opt.Value));
      seg.appendChild(btn);
    }
    return seg;
  }

  private buildDurationSeg(): HTMLElement {
    const seg = el('div', 'mj-sched-seg');
    for (const dur of [30, 45, 60]) {
      const btn = el(
        'button',
        `mj-sched-seg-btn${this.model.DurationMinutes === dur ? ' mj-sched-seg-btn--active' : ''}`,
        `${dur}m`,
      );
      btn.type = 'button';
      btn.addEventListener('click', () => this.callbacks.OnDurationChange?.(dur));
      seg.appendChild(btn);
    }
    return seg;
  }

  private buildPrivacyBanner(): HTMLElement {
    const isOwner = this.model.Perspective === 'Owner';
    const hasExpired = this.model.Accounts.some((a) => a.IncludeInFreeBusy && a.HealthStatus === 'TokenExpired');
    const banner = el(
      'div',
      `mj-sched-privacy-banner${isOwner && hasExpired ? ' mj-sched-privacy-banner--warn' : ''}`,
    );
    banner.setAttribute('data-testid', 'sched-privacy-banner');

    const text = el('span');
    if (isOwner && hasExpired) {
      text.textContent =
        'Owner Alert (Private): One connected calendar OAuth token expired — fail-closed blocks bookings until re-authorized. Colleagues see only generic Busy.';
    } else if (isOwner) {
      text.textContent =
        'Owner View: You see your own event labels across opted-in calendars. Colleagues receive stripped Free/Busy blocks only, and PublicOnly calendars stay hidden from internal peers.';
    } else {
      text.textContent =
        'What Colleagues See (Zero-Leak Projection): Zero titles, zero attendees, zero tenant counts. PublicOnly calendars are excluded and any unverified source collapses silently to Busy.';
    }
    banner.appendChild(text);

    const badge = el(
      'span',
      isOwner && hasExpired
        ? 'mj-sched-pill mj-sched-pill--warning'
        : isOwner
          ? 'mj-sched-pill mj-sched-pill--brand'
          : 'mj-sched-pill mj-sched-pill--success',
      isOwner && hasExpired
        ? '1 Source Unverified (Owner Only)'
        : isOwner
          ? 'Coverage: 100% Verified'
          : 'Sanitized BusyOnly',
    );
    banner.appendChild(badge);
    return banner;
  }

  private buildTimelineTable(): HTMLElement {
    const wrap = el('div', 'mj-sched-timeline-wrap');
    const table = el('table', 'mj-sched-timeline-table');
    table.setAttribute('aria-label', 'Team Unified Availability');

    const thead = el('thead');
    const headRow = el('tr');
    headRow.appendChild(el('th', 'mj-sched-col-person', 'Participant · Opted-In Sources'));
    for (const hr of TIMELINE_HOURS) {
      headRow.appendChild(el('th', undefined, hr));
    }
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = el('tbody');
    const activeAccountMap = new Map<string, SchedulingAccountModel>(
      this.model.Accounts.map((a) => [a.ID, a]),
    );
    const hasExpired = this.model.Accounts.some((a) => a.IncludeInFreeBusy && a.HealthStatus === 'TokenExpired');
    const selectedSlot = this.model.RecommendedSlots[this.model.SelectedSlotIndex] ?? null;

    for (const person of this.model.Participants) {
      tbody.appendChild(this.buildParticipantRow(person, activeAccountMap, hasExpired, selectedSlot));
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    return wrap;
  }

  private buildParticipantRow(
    person: SchedulingParticipantLane,
    activeAccounts: Map<string, SchedulingAccountModel>,
    hasExpired: boolean,
    selectedSlot: SchedulingSlotCandidate | null,
  ): HTMLElement {
    const tr = el('tr');
    const isOwnerView = this.model.Perspective === 'Owner';

    const pCell = el('td');
    const pWrap = el('div', 'mj-sched-person-cell');
    const avClass = person.AvatarTone === 'brand'
      ? 'mj-sched-avatar'
      : `mj-sched-avatar mj-sched-avatar--${person.AvatarTone}`;
    pWrap.appendChild(el('div', avClass, person.Initials));

    const nameCol = el('div');
    nameCol.appendChild(el('div', 'mj-sched-person-name', person.DisplayName));
    const subtitle = person.IsOwner && !isOwnerView ? 'MJ User · Unified Availability' : person.Subtitle;
    nameCol.appendChild(el('div', 'mj-sched-person-meta', subtitle));
    pWrap.appendChild(nameCol);
    pCell.appendChild(pWrap);
    tr.appendChild(pCell);

    const laneCell = el('td');
    laneCell.colSpan = TIMELINE_HOURS.length;
    const track = el('div', 'mj-sched-lane-track');
    const gridlines = el('div', 'mj-sched-lane-grid');
    for (let i = 0; i < TIMELINE_HOURS.length; i++) {
      gridlines.appendChild(el('span'));
    }
    track.appendChild(gridlines);

    if (person.IsOwner && hasExpired) {
      const expiredBlock = el(
        'div',
        `mj-sched-evt-block ${isOwnerView ? 'mj-sched-evt-block--unverified' : 'mj-sched-evt-block--busy'}`,
        isOwnerView ? 'Unverified · Connected Calendar Token Expired (Fail-Closed)' : 'Busy',
      );
      expiredBlock.style.left = '0%';
      expiredBlock.style.width = '100%';
      track.appendChild(expiredBlock);
    }

    for (const b of person.Blocks) {
      if (b.AccountID) {
        const acct = activeAccounts.get(b.AccountID);
        if (acct && !acct.IncludeInFreeBusy) {
          continue;
        }
        if (acct && acct.HealthStatus === 'TokenExpired') {
          continue;
        }
      }
      if (!isOwnerView && b.Scope !== 'Both') {
        continue;
      }
      const startMin = Math.max(0, offsetMinutesFromTimelineStart(b.StartIso, this.model.TimeZone));
      const endMin = Math.min(TIMELINE_TOTAL_MINUTES, offsetMinutesFromTimelineStart(b.EndIso, this.model.TimeZone));
      if (endMin <= startMin) {
        continue;
      }
      const clsMap: Record<string, string> = {
        Busy: 'mj-sched-evt-block--busy',
        Tentative: 'mj-sched-evt-block--tentative',
        OOO: 'mj-sched-evt-block--ooo',
        Unverified: isOwnerView ? 'mj-sched-evt-block--unverified' : 'mj-sched-evt-block--busy',
        External: 'mj-sched-evt-block--external',
      };
      const label = isOwnerView ? b.OwnerLabel : b.ColleagueLabel;
      const blockEl = el('div', `mj-sched-evt-block ${clsMap[b.Status] ?? 'mj-sched-evt-block--busy'}`, label);
      blockEl.style.left = `${((startMin / TIMELINE_TOTAL_MINUTES) * 100).toFixed(2)}%`;
      blockEl.style.width = `${(((endMin - startMin) / TIMELINE_TOTAL_MINUTES) * 100).toFixed(2)}%`;
      blockEl.title = label;
      track.appendChild(blockEl);
    }

    if (selectedSlot && !hasExpired) {
      const sMin = Math.max(0, offsetMinutesFromTimelineStart(selectedSlot.StartIso, this.model.TimeZone));
      const hl = el('div', 'mj-sched-slot-highlight');
      hl.style.left = `${((sMin / TIMELINE_TOTAL_MINUTES) * 100).toFixed(2)}%`;
      hl.style.width = `${((this.model.DurationMinutes / TIMELINE_TOTAL_MINUTES) * 100).toFixed(2)}%`;
      track.appendChild(hl);
    }

    laneCell.appendChild(track);
    tr.appendChild(laneCell);
    return tr;
  }

  private buildRecommendationsSection(): HTMLElement {
    const wrap = el('div');
    wrap.style.marginTop = '14px';
    wrap.appendChild(el('div', 'mj-sched-kicker', 'Recommended Mutual Windows (All Internal Hosts Verified Free)'));

    const hasExpired = this.model.Accounts.some((a) => a.IncludeInFreeBusy && a.HealthStatus === 'TokenExpired');
    const strip = el('div', 'mj-sched-rec-strip');
    if (this.model.RecommendedSlots.length === 0) {
      strip.appendChild(
        el(
          'div',
          'mj-sched-panel-sub',
          hasExpired
            ? 'Mutual slots paused while an opted-in calendar token is expired.'
            : 'No open mutual windows found for this date and duration.',
        ),
      );
    }
    this.model.RecommendedSlots.forEach((slot, idx) => {
      const isSelected = idx === this.model.SelectedSlotIndex && !hasExpired;
      const card = el('button', `mj-sched-rec-card${isSelected ? ' mj-sched-rec-card--selected' : ''}`);
      card.type = 'button';
      card.disabled = hasExpired;
      card.setAttribute('data-testid', `sched-rec-slot-${idx}`);

      const top = el('div');
      top.style.display = 'flex';
      top.style.justifyContent = 'space-between';
      top.style.alignItems = 'center';
      top.style.width = '100%';
      const endIso = new Date(Date.parse(slot.StartIso) + this.model.DurationMinutes * 60_000).toISOString();
      const rangeText = `${FormatViewerTime(slot.StartIso, this.model.TimeZone)} – ${FormatViewerTime(endIso, this.model.TimeZone)}`;
      top.appendChild(el('strong', undefined, rangeText));
      top.appendChild(
        el(
          'span',
          `mj-sched-pill ${isSelected ? 'mj-sched-pill--success' : 'mj-sched-pill--brand'}`,
          hasExpired ? 'Fail-Closed' : slot.Label,
        ),
      );
      card.appendChild(top);

      const note = el('span', 'mj-sched-panel-sub', slot.Note);
      card.appendChild(note);
      card.addEventListener('click', () => this.callbacks.OnSlotSelect?.(idx));
      strip.appendChild(card);
    });
    wrap.appendChild(strip);
    return wrap;
  }

  private buildBottomPanels(): HTMLElement {
    const grid = el('div', 'mj-sched-team-bottom');
    const hasExpired = this.model.Accounts.some((a) => a.IncludeInFreeBusy && a.HealthStatus === 'TokenExpired');
    const selected = this.model.RecommendedSlots[this.model.SelectedSlotIndex] ?? null;

    // Left: Two-Phase Dispatch
    const dispatchPanel = el('div', 'mj-sched-panel');
    const dHead = el('div', 'mj-sched-panel-head');
    dHead.appendChild(el('div', 'mj-sched-panel-title', 'Safe Two-Phase Schedule Dispatch'));
    const slotLabel = hasExpired
      ? 'Paused (Unverified Source)'
      : selected
        ? `${FormatViewerTime(selected.StartIso, this.model.TimeZone)} ${GetViewerTimeZoneAbbr(selected.StartIso, this.model.TimeZone)}`
        : 'No Slot Selected';
    dHead.appendChild(el('span', 'mj-sched-pill mj-sched-pill--brand', slotLabel));
    dispatchPanel.appendChild(dHead);

    const dBody = el('div', 'mj-sched-panel-body');
    const steps = el('div', 'mj-sched-steps');
    for (const s of [
      '1. Sorted AppLock / AdvisoryLock',
      '2. BypassCache Overlap Check',
      '3. Live Provider Re-Verify',
      '4. Create Host-Only Event',
      '5. Commit DB → Patch Attendees',
    ]) {
      steps.appendChild(el('span', 'mj-sched-pill', s));
    }
    dBody.appendChild(steps);

    const foot = el('div');
    foot.style.display = 'flex';
    foot.style.alignItems = 'center';
    foot.style.justifyContent = 'space-between';
    foot.style.gap = '10px';
    foot.appendChild(
      el(
        'span',
        'mj-sched-panel-sub',
        this.model.StatusMessage ?? `Write destination: ${this.model.WriteTargetLabel}`,
      ),
    );
    const dispatchBtn = el(
      'button',
      'mj-sched-btn mj-sched-btn--primary',
      this.model.IsDispatching ? 'Scheduling…' : 'Schedule Meeting',
    );
    dispatchBtn.type = 'button';
    dispatchBtn.disabled = hasExpired || !selected || Boolean(this.model.IsDispatching);
    dispatchBtn.setAttribute('data-testid', 'sched-dispatch-btn');
    dispatchBtn.addEventListener('click', () => {
      if (selected) {
        this.callbacks.OnScheduleDispatch?.(selected);
      }
    });
    foot.appendChild(dispatchBtn);
    dBody.appendChild(foot);
    dispatchPanel.appendChild(dBody);
    grid.appendChild(dispatchPanel);

    // Right: Phase 5 Shadow Sync opt-in hook
    const shadowPanel = el('div', 'mj-sched-panel');
    const sHead = el('div', 'mj-sched-panel-head');
    sHead.appendChild(el('div', 'mj-sched-panel-title', 'Busy-Block Shadow Sync (Phase 5 Opt-In)'));
    sHead.appendChild(el('span', 'mj-sched-pill mj-sched-pill--violet', '30d Cap · Loop-Proof'));
    shadowPanel.appendChild(sHead);

    const sBody = el('div', 'mj-sched-panel-body');
    const acctMap = new Map<string, SchedulingAccountModel>(this.model.Accounts.map((a) => [a.ID, a]));
    const activeShadows = this.model.ShadowPreviewItems.filter((item) => {
      const a = acctMap.get(item.AccountID);
      return a ? a.IncludeInFreeBusy && Boolean(a.ShadowSyncEnabled) : true;
    });
    if (activeShadows.length === 0) {
      sBody.appendChild(
        el(
          'div',
          'mj-sched-panel-sub',
          'Shadow sync disabled — unified availability still protects all MJ scheduling flows.',
        ),
      );
    } else {
      for (const item of activeShadows) {
        const row = el('div', 'mj-sched-shadow-item');
        const left = el('div');
        left.appendChild(el('div', 'mj-sched-person-name', item.TargetLabel));
        const srcText =
          this.model.Perspective === 'Owner' ? `From: ${item.SourceLabel}` : 'From: External Source (Redacted)';
        left.appendChild(el('div', 'mj-sched-person-meta', srcText));
        row.appendChild(left);
        row.appendChild(el('span', 'mj-sched-pill', item.CorrelationBadge));
        sBody.appendChild(row);
      }
    }
    shadowPanel.appendChild(sBody);
    grid.appendChild(shadowPanel);

    return grid;
  }
}
