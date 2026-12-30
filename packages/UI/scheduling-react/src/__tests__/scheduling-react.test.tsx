import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import {
  BuildIcfBookingWidgetFixture,
  BuildIcfTeamSchedulerFixture,
} from '@memberjunction/scheduling-core';
import { MJBookingWidget, MJTeamScheduler } from '../index.js';

describe('L1R React 19 Scheduling Wrappers', () => {
  it('renders MJTeamScheduler and forwards perspective changes', () => {
    const model = BuildIcfTeamSchedulerFixture();
    const onPerspective = vi.fn();
    const { getByTestId, container } = render(
      <MJTeamScheduler Model={model} Callbacks={{ OnPerspectiveChange: onPerspective }} />,
    );
    expect(container.querySelector('[data-mj-ui-layer="L1R"]')).toBeTruthy();
    fireEvent.click(getByTestId('sched-perspective-colleague'));
    expect(onPerspective).toHaveBeenCalledWith('Colleague');
  });

  it('renders MJBookingWidget in Collective and RoundRobin modes and confirms booking', () => {
    const model = BuildIcfBookingWidgetFixture('RoundRobin');
    const onConfirm = vi.fn();
    const { getByTestId, container } = render(
      <MJBookingWidget
        Model={model}
        Callbacks={{ OnConfirmBooking: onConfirm }}
        Options={{ ShowShowcaseToolbar: true }}
      />,
    );
    expect(container.textContent).toContain('/book/icf/enterprise-demo');
    fireEvent.click(getByTestId('booking-confirm-btn'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
