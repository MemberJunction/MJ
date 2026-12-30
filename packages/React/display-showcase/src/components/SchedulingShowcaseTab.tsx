import type { ShowcaseEventRecord } from './DisplayStage.js';
import { useCallback, useMemo, useState } from 'react';
import {
  BuildIcfBookingWidgetFixture,
  BuildIcfTeamSchedulerFixture,
  FormatViewerDateShort,
  FormatViewerTime,
  GetViewerTimeZoneAbbr,
  type BookingWidgetModel,
  type SchedulingHostMode,
  type TeamSchedulerModel,
} from '@memberjunction/scheduling-core';
import { MJBookingWidget, MJTeamScheduler } from '@memberjunction/scheduling-react';
import '@memberjunction/scheduling-core/scheduling-widgets.css';

export interface SchedulingShowcaseTabProps {
  OnRecordEvent?: (entry: ShowcaseEventRecord) => void;
}

/**
 * Interactive L2R/L5R React Display Showcase panel demonstrating BOTH:
 * - Pillar 1: Multi-Account Unified Free/Busy & Cross-Account Team Scheduling Assistant
 * - Pillar 3: MJ Pages Public & Team Booking Widget (/book/{profile}/{event})
 */
export function SchedulingShowcaseTab(props: SchedulingShowcaseTabProps) {
  const [subTab, setSubTab] = useState<'team' | 'booking'>(() => {
    if (typeof window !== 'undefined') {
      return new URLSearchParams(window.location.search).get('schedView') === 'booking' ? 'booking' : 'team';
    }
    return 'team';
  });

  const [teamModel, setTeamModel] = useState<TeamSchedulerModel>(() => BuildIcfTeamSchedulerFixture());
  const [bookingModel, setBookingModel] = useState<BookingWidgetModel>(() => BuildIcfBookingWidgetFixture('OneOnOne'));

  const teamCallbacks = useMemo(
    () => ({
      OnPerspectiveChange: (perspective: 'Owner' | 'Colleague') => {
        setTeamModel((prev) => ({ ...prev, Perspective: perspective }));
        props.OnRecordEvent?.({ ID: `sched-${Date.now()}`, Timestamp: new Date().toLocaleTimeString(), Widget: 'MJTeamScheduler', EventName: 'SchedulingPerspective', Cancelable: false, Canceled: false, Detail: perspective });
      },
      OnDurationChange: (durationMinutes: number) => {
        setTeamModel((prev) => ({ ...prev, DurationMinutes: durationMinutes }));
      },
      OnAccountToggle: (accountID: string, includeInFreeBusy: boolean) => {
        setTeamModel((prev) => ({
          ...prev,
          Accounts: prev.Accounts.map((a) => (a.ID === accountID ? { ...a, IncludeInFreeBusy: includeInFreeBusy } : a)),
        }));
      },
      OnShadowToggle: (accountID: string, enabled: boolean) => {
        setTeamModel((prev) => ({
          ...prev,
          Accounts: prev.Accounts.map((a) => (a.ID === accountID ? { ...a, ShadowSyncEnabled: enabled } : a)),
        }));
      },
      OnSimulateExpiredToggle: () => {
        setTeamModel((prev) => ({
          ...prev,
          Accounts: prev.Accounts.map((a) =>
            a.ID === 'acct-board-m365'
              ? { ...a, HealthStatus: a.HealthStatus === 'TokenExpired' ? 'Healthy' : 'TokenExpired' }
              : a,
          ),
        }));
      },
      OnSlotSelect: (slotIndex: number) => {
        setTeamModel((prev) => ({ ...prev, SelectedSlotIndex: slotIndex, StatusMessage: null }));
      },
      OnScheduleDispatch: (slot: { StartIso: string }) => {
        const label = FormatViewerTime(slot.StartIso, teamModel.TimeZone);
        const abbr = GetViewerTimeZoneAbbr(slot.StartIso, teamModel.TimeZone);
        setTeamModel((prev) => ({
          ...prev,
          StatusMessage: `Scheduled ${label} ${abbr}: AppLock acquired → Host-only event created → DB committed → Attendees patched.`,
        }));
        props.OnRecordEvent?.({ ID: `sched-${Date.now()}`, Timestamp: new Date().toLocaleTimeString(), Widget: 'MJTeamScheduler', EventName: 'SchedulingDispatch', Cancelable: false, Canceled: false, Detail: `${label} ${abbr}` });
      },
    }),
    [props, teamModel.TimeZone],
  );

  const handleModeSwitch = useCallback((mode: SchedulingHostMode) => {
    setBookingModel((prev) => {
      const next = BuildIcfBookingWidgetFixture(mode);
      return {
        ...next,
        EmbedMode: prev.EmbedMode,
        RiskPreviewMode: prev.RiskPreviewMode,
        InviteeTimeZone: prev.InviteeTimeZone,
      };
    });
  }, []);

  const bookingCallbacks = useMemo(
    () => ({
      OnHostModeSwitch: handleModeSwitch,
      OnEmbedModeChange: (embedMode: 'standalone' | 'island') =>
        setBookingModel((prev) => ({ ...prev, EmbedMode: embedMode })),
      OnRiskPreviewChange: (riskMode: 'low' | 'elevated') =>
        setBookingModel((prev) => ({ ...prev, RiskPreviewMode: riskMode })),
      OnDurationChange: (durationMinutes: number) =>
        setBookingModel((prev) => ({ ...prev, SelectedDurationMinutes: durationMinutes, ConfirmedReceipt: null })),
      OnDateSelect: (localDate: string) =>
        setBookingModel((prev) => {
          const slots = prev.EventType.AvailableSlotsByDate[localDate] ?? [];
          return {
            ...prev,
            SelectedDate: localDate,
            SelectedSlotIso: slots[0] ?? null,
            ConfirmedReceipt: null,
          };
        }),
      OnTimeZoneChange: (tz: string) => setBookingModel((prev) => ({ ...prev, InviteeTimeZone: tz })),
      OnSlotSelect: (slotIso: string) =>
        setBookingModel((prev) => ({ ...prev, SelectedSlotIso: slotIso, ConfirmedReceipt: null })),
      OnFieldChange: (field: 'InviteeName' | 'InviteeEmail' | 'OtpCode', value: string) =>
        setBookingModel((prev) => ({ ...prev, [field]: value })),
      OnIntakeAnswerChange: (key: string, value: string) =>
        setBookingModel((prev) => ({ ...prev, IntakeAnswers: { ...prev.IntakeAnswers, [key]: value } })),
      OnConfirmBooking: () =>
        setBookingModel((prev) => {
          const iso = prev.SelectedSlotIso ?? '2027-01-14T16:30:00Z';
          const abbr = GetViewerTimeZoneAbbr(iso, prev.InviteeTimeZone);
          const summary = `${prev.EventType.Name} (${prev.SelectedDurationMinutes} min) reserved for ${prev.InviteeName} (${prev.InviteeEmail}) on ${FormatViewerDateShort(iso, prev.InviteeTimeZone)} at ${FormatViewerTime(iso, prev.InviteeTimeZone)} ${abbr}.`;
          props.OnRecordEvent?.({ ID: `sched-${Date.now()}`, Timestamp: new Date().toLocaleTimeString(), Widget: 'MJBookingWidget', EventName: 'SchedulingBookingConfirmed', Cancelable: false, Canceled: false, Detail: summary });
          return {
            ...prev,
            ConfirmedReceipt: {
              BookingID: 'bk-demo-001',
              SummaryText: summary,
              Revision: 1,
              RescheduleUrl: '/booking/v1/manage/demo-reschedule',
              CancelUrl: '/booking/v1/manage/demo-cancel',
              ConferenceLabel: 'Teams / Async Fallback Ready',
            },
          };
        }),
      OnResetBooking: () => setBookingModel((prev) => ({ ...prev, ConfirmedReceipt: null })),
    }),
    [handleModeSwitch, props],
  );

  return (
    <section
      style={{ display: 'flex', flexDirection: 'column', gap: '14px', padding: '16px', width: '100%' }}
      data-testid="scheduling-showcase-tab"
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '16px' }}>Unified Multi-Account Scheduling &amp; MJ Pages Booking</h2>
          <p style={{ margin: '2px 0 0', fontSize: '12px', color: 'var(--mj-text-muted)' }}>
            Pure L0/L1 (@memberjunction/scheduling-core) mounted via L1R React 19 (@memberjunction/scheduling-react)
          </p>
        </div>
        <div className="showcase-segmented" role="group" aria-label="Scheduling showcase view">
          <button
            type="button"
            className="showcase-segmented-btn"
            aria-pressed={subTab === 'team'}
            onClick={() => setSubTab('team')}
            data-testid="scheduling-subtab-team"
          >
            1. Unified Free/Busy &amp; Team Scheduler
          </button>
          <button
            type="button"
            className="showcase-segmented-btn"
            aria-pressed={subTab === 'booking'}
            onClick={() => setSubTab('booking')}
            data-testid="scheduling-subtab-booking"
          >
            2. MJ Pages Booking Link (/book/…)
          </button>
        </div>
      </div>

      {subTab === 'team' ? (
        <MJTeamScheduler Model={teamModel} Callbacks={teamCallbacks} />
      ) : (
        <MJBookingWidget
          Model={bookingModel}
          Callbacks={bookingCallbacks}
          Options={{ ShowShowcaseToolbar: true }}
        />
      )}
    </section>
  );
}
