import { describe, expect, it } from 'vitest';
import { ComputeScheduleTimelineLayout } from './schedule-timeline-layout';

interface DummySchedule {
  id: string;
  name: string;
  hour24: number;
}

describe('ComputeScheduleTimelineLayout', () => {
  it('places well-separated schedules in a single lane with compact height', () => {
    const items: DummySchedule[] = [
      { id: '1', name: 'HubSpot CRM', hour24: 3 },
      { id: '2', name: 'Salesforce', hour24: 11 },
      { id: '3', name: 'Stripe Billing', hour24: 19 },
    ];
    const layout = ComputeScheduleTimelineLayout(items, i => i.hour24, i => i.name);
    expect(layout.LaneCount).toBe(1);
    expect(layout.Pins.every(p => p.Lane === 0)).toBe(true);
    expect(layout.TrackHeightPx).toBe(56);
  });

  it('stacks two simultaneous schedules into distinct non-overlapping lanes', () => {
    const items: DummySchedule[] = [
      { id: '1', name: 'Adaptive Planning', hour24: 9 },
      { id: '2', name: 'Stripe Billing', hour24: 9 },
    ];
    const layout = ComputeScheduleTimelineLayout(items, i => i.hour24, i => i.name);
    expect(layout.LaneCount).toBe(2);
    expect(layout.Pins.map(p => p.Lane)).toEqual([0, 1]);
    expect(layout.Pins[1].TopPx - layout.Pins[0].TopPx).toBe(30);
    expect(layout.TrackHeightPx).toBe(80);
  });

  it('expands to three lanes when three schedules collide at the same time', () => {
    const items: DummySchedule[] = [
      { id: '1', name: 'Adaptive Planning', hour24: 9 },
      { id: '2', name: 'Stripe Billing', hour24: 9 },
      { id: '3', name: 'HubSpot CRM', hour24: 9.1 },
    ];
    const layout = ComputeScheduleTimelineLayout(items, i => i.hour24, i => i.name);
    expect(layout.LaneCount).toBe(3);
    expect(layout.Pins.map(p => p.Lane)).toEqual([0, 1, 2]);
    expect(layout.TrackHeightPx).toBe(110);
  });

  it('reuses lane 0 once horizontal clearance is restored after a collision', () => {
    const items: DummySchedule[] = [
      { id: '1', name: 'Adaptive', hour24: 9 },
      { id: '2', name: 'Stripe', hour24: 9 },
      { id: '3', name: 'Salesforce', hour24: 18 },
    ];
    const layout = ComputeScheduleTimelineLayout(items, i => i.hour24, i => i.name);
    expect(layout.LaneCount).toBe(2);
    expect(layout.Pins[2].Lane).toBe(0);
  });
});
