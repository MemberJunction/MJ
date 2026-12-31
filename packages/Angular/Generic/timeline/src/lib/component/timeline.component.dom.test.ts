import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, vi } from 'vitest';
import { CommonModule } from '@angular/common';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { TimelineComponent } from './timeline.component';
import { TimelineGroup } from '../timeline-group';
import { TimelineModule } from '../module';
import type { AfterEventClickArgs, BeforeEventClickArgs } from '../events';

interface SampleRecord {
  id: string;
  title: string;
  date: Date;
  subtitle?: string;
}

const SAMPLE: SampleRecord[] = [
  { id: 'a', title: 'Alpha event', date: new Date('2025-05-10T12:00:00Z'), subtitle: 'First note' },
  { id: 'b', title: 'Beta event', date: new Date('2025-06-15T12:00:00Z'), subtitle: 'Second note' },
];

function makeGroup(records: SampleRecord[], overrides: Partial<TimelineGroup<SampleRecord>> = {}): TimelineGroup<SampleRecord> {
  const g = new TimelineGroup<SampleRecord>();
  g.DataSourceType = 'array';
  g.EntityObjects = records;
  g.IdFieldName = 'id';
  g.TitleFieldName = 'title';
  g.DateFieldName = 'date';
  g.SubtitleFieldName = 'subtitle';
  Object.assign(g, overrides);
  return g;
}

function flushMacrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function renderTimeline(inputs: Record<string, unknown>) {
  const fixture = renderComponentFixture(TimelineComponent, {
    imports: [CommonModule],
    declarations: [TimelineComponent],
    inputs,
  });
  await flushMacrotask();
  fixture.detectChanges();
  await fixture.whenStable();
  return fixture;
}

@Component({
  standalone: true,
  imports: [TimelineModule],
  template: `
    <mj-timeline [Groups]="Groups">
      <ng-template #cardTemplate let-event="event">
        <div class="custom-tl-card">{{ event.title }} :: custom</div>
      </ng-template>
      <ng-template #segmentHeaderTemplate let-segment="segment">
        <span class="custom-tl-seg">{{ segment.label }} ({{ segment.eventCount }})</span>
      </ng-template>
    </mj-timeline>
  `,
})
class SlottedTimelineHostComponent {
  public Groups = [makeGroup(SAMPLE)];
}

describe('TimelineComponent (DOM — L1A Pure Containment)', () => {
  it('mounts MJTimelineController into .mj-ng-l1-host and destroys cleanly on unmount', async () => {
    const fixture = await renderTimeline({ groups: [makeGroup(SAMPLE)], ariaLabel: 'My Timeline' });
    const ctrl = fixture.componentInstance.Controller;
    expect(ctrl).not.toBeNull();
    expect(ctrl?.IsMounted).toBe(true);
    const feed = fixture.nativeElement.querySelector('[data-mj-timeline="true"]') as HTMLElement;
    expect(feed).not.toBeNull();
    expect(feed.getAttribute('aria-label')).toBe('My Timeline');

    fixture.destroy();
    expect(ctrl?.IsDestroyed).toBe(true);
    expect(fixture.componentInstance.Controller).toBeNull();
  });

  it('applies orientation and layout classes from inputs onto the contained L1 shell', async () => {
    const fixture = await renderTimeline({
      groups: [makeGroup(SAMPLE)],
      orientation: 'horizontal',
      layout: 'alternating',
    });
    const shell = fixture.nativeElement.querySelector('.mj-tl-shell') as HTMLElement;
    expect(shell).not.toBeNull();
    expect(shell.getAttribute('data-orientation')).toBe('horizontal');
    expect(shell.getAttribute('data-layout')).toBe('alternating');
    expect(shell.classList.contains('mj-tl--horizontal')).toBe(true);
    expect(shell.classList.contains('mj-tl--alternating')).toBe(true);
  });

  it('shows the empty state with the configured message when a group has no records', async () => {
    const fixture = await renderTimeline({
      groups: [makeGroup([])],
      emptyMessage: 'Nothing here',
    });
    const empty = fixture.nativeElement.querySelector('[data-mj-empty="true"]') as HTMLElement;
    expect(empty).not.toBeNull();
    expect(empty.textContent?.trim()).toBe('Nothing here');
    expect(fixture.nativeElement.querySelectorAll('.mj-tl-event').length).toBe(0);
  });

  it('renders one L1 event card per record with the title bound', async () => {
    const fixture = await renderTimeline({ groups: [makeGroup(SAMPLE)] });
    const events = fixture.nativeElement.querySelectorAll('.mj-tl-event');
    expect(events.length).toBe(2);
    const titles = Array.from(fixture.nativeElement.querySelectorAll('.mj-tl-card-title')).map((el) =>
      (el as HTMLElement).textContent?.trim(),
    );
    expect(titles).toContain('Alpha event');
    expect(titles).toContain('Beta event');
  });

  it('groups events into month segments by default and omits headers when segmentGrouping is none', async () => {
    const grouped = await renderTimeline({ groups: [makeGroup(SAMPLE)], segmentGrouping: 'month' });
    expect(grouped.nativeElement.querySelectorAll('.mj-tl-segment').length).toBe(2);
    expect(grouped.nativeElement.querySelectorAll('.mj-tl-segment-pill').length).toBe(2);

    grouped.componentRef.setInput('segmentGrouping', 'none');
    grouped.detectChanges();
    expect(grouped.nativeElement.querySelectorAll('.mj-tl-segment-pill').length).toBe(0);
    expect(grouped.nativeElement.querySelectorAll('.mj-tl-event').length).toBe(2);
  });

  it('emits BeforeEventClick and AfterEventClick when an event card is clicked, and honors Cancel = true', async () => {
    const before = vi.fn((args: BeforeEventClickArgs<SampleRecord>) => {
      args.Cancel = true;
      args.CancelReason = 'Vetoed';
    });
    const after = vi.fn();
    const fixture = await renderTimeline({ groups: [makeGroup(SAMPLE)] });
    const sub = fixture.componentInstance.BeforeEventClick.subscribe(before);
    fixture.componentInstance.AfterEventClick.subscribe(after);

    const card = fixture.nativeElement.querySelector('.mj-tl-card') as HTMLElement;
    expect(card).not.toBeNull();
    card.click();

    expect(before).toHaveBeenCalledTimes(1);
    expect(after).not.toHaveBeenCalled();

    sub.unsubscribe();
    card.click();
    expect(after).toHaveBeenCalledTimes(1);
    const emitted = after.mock.calls[0][0] as AfterEventClickArgs<SampleRecord>;
    expect(['a', 'b']).toContain(emitted.Event.id);
  });

  it('loads async entity groups via DataLoader callback', async () => {
    const g = makeGroup([], { DataSourceType: 'entity', EntityName: 'Orders' });
    const loader = vi.fn(async () => SAMPLE);
    const fixture = await renderTimeline({ Groups: [g], DataLoader: loader });

    expect(loader).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.GetAllEvents()).toHaveLength(2);
    expect(fixture.nativeElement.querySelectorAll('.mj-tl-event').length).toBe(2);
  });

  it('projects #cardTemplate and #segmentHeaderTemplate slots via ViewContainerRef', async () => {
    TestBed.configureTestingModule({ imports: [SlottedTimelineHostComponent] });
    const fixture = TestBed.createComponent(SlottedTimelineHostComponent);
    fixture.detectChanges();
    await flushMacrotask();
    fixture.detectChanges();

    const customCards = Array.from(fixture.nativeElement.querySelectorAll('.custom-tl-card')).map((el) =>
      (el as HTMLElement).textContent?.trim(),
    );
    expect(customCards).toHaveLength(2);
    expect(customCards).toContain('Alpha event :: custom');
    expect(fixture.nativeElement.querySelectorAll('.custom-tl-seg').length).toBe(2);
  });
});
