// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  BuildIcfBookingWidgetFixture,
  BuildIcfTeamSchedulerFixture,
} from '@memberjunction/scheduling-core';
import {
  BookingWidgetController,
  TeamSchedulerController,
} from '@memberjunction/scheduling-core/dom';
import { MJInboxSchedulingPanelComponent } from './mj-inbox-scheduling-panel.component';

describe('MJInboxSchedulingPanelComponent & L1 scheduling controllers', () => {
  it('exports the standalone L3A scheduling panel component class', () => {
    expect(MJInboxSchedulingPanelComponent).toBeDefined();
  });

  it('mounts TeamSchedulerController in jsdom and switches Owner vs Colleague privacy views', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const fixture = BuildIcfTeamSchedulerFixture();
    const ctrl = new TeamSchedulerController(host, fixture, {});
    expect(host.textContent).toContain('Claire Donovan');
    ctrl.Update({ ...fixture, Perspective: 'Colleague' });
    expect(host.textContent).not.toContain('Board Acquisition Strategy');
    ctrl.Destroy();
    host.remove();
  });

  it('mounts BookingWidgetController in jsdom and renders /book/{profile}/{event} slots', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const fixture = BuildIcfBookingWidgetFixture('Collective');
    const ctrl = new BookingWidgetController(host, fixture, {}, { ShowShowcaseToolbar: true });
    expect(host.textContent).toContain('Collective');
    ctrl.Destroy();
    host.remove();
  });
});
