import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, RemoteOpResult } from '@memberjunction/core';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { MJInboxRecordTimelineComponent } from './mj-inbox-record-timeline.component';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createTimelineProvider(
  handler: (key: string, input: Record<string, unknown>) => Promise<RemoteOpResult<unknown>>,
): IMetadataProvider {
  return {
    Entities: [{ ID: 'ent-members', Name: 'Members', PrimaryKeys: [{ Name: 'ID' }], NameField: { Name: 'Name' }, Fields: [] }],
    EntityByName: (name: string) =>
      name.toLowerCase() === 'members'
        ? { ID: 'ent-members', Name: 'Members', PrimaryKeys: [{ Name: 'ID' }], NameField: { Name: 'Name' }, Fields: [] }
        : undefined,
    CurrentUser: { ID: 'u-1', Name: 'Test User', Email: 'test@acme.internal' },
    RouteOperation: vi.fn((key: string, input: Record<string, unknown>) => handler(key, input)),
  } as unknown as IMetadataProvider;
}

describe('MJInboxRecordTimelineComponent', () => {
  it('renders empty state when no shared snapshots are attached', async () => {
    const provider = createTimelineProvider(async () => ({
      Success: true,
      ResultCode: 'SUCCESS',
      Output: { Allowed: true, SnapshotsJSON: '[]' },
    }));
    const fixture = RenderComponentFixture(MJInboxRecordTimelineComponent, {
      inputs: { Provider: provider, EntityName: 'Members', RecordID: 'rec-1' },
    });
    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="inbox-timeline-empty"]')).toBeTruthy();
    fixture.destroy();
  });

  it('renders access denied message when server returns Allowed=false', async () => {
    const provider = createTimelineProvider(async () => ({
      Success: true,
      ResultCode: 'SUCCESS',
      Output: { Allowed: false, SnapshotsJSON: '[]', Reason: 'Insufficient permission to view snapshots.' },
    }));
    const fixture = RenderComponentFixture(MJInboxRecordTimelineComponent, {
      inputs: { Provider: provider, EntityName: 'Members', RecordID: 'rec-2' },
    });
    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    const denied = el.querySelector('[data-testid="inbox-timeline-denied"]');
    expect(denied?.textContent).toContain('Insufficient permission');
    fixture.destroy();
  });

  it('renders redacted snapshots and emits ThreadOpenRequested when Open in Inbox is clicked', async () => {
    const provider = createTimelineProvider(async () => ({
      Success: true,
      ResultCode: 'SUCCESS',
      Output: {
        Allowed: true,
        SnapshotsJSON: JSON.stringify([
          {
            LinkID: 'snap-1',
            TargetEntityID: 'ent-members',
            TargetRecordID: 'rec-3',
            AccessibleThreadID: 't-1',
            SinkDisplayName: 'CRM Activity Log',
            SinkDriverClass: 'DefaultCrmSink',
            SinkRecordID: null,
            RedactedSnapshotText: 'Approved renewal with [REDACTED] terms.',
            PreflightWarningsJSON: '[]',
            RedactionCount: 1,
            PromotedAt: '2026-12-25T10:00:00.000Z',
          },
        ]),
      },
    }));
    const fixture = RenderComponentFixture(MJInboxRecordTimelineComponent, {
      inputs: { Provider: provider, EntityName: 'Members', RecordID: 'rec-3' },
    });
    const openSpy = vi.fn();
    fixture.componentInstance.ThreadOpenRequested.subscribe(openSpy);
    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="inbox-timeline-body-snap-1"]')?.textContent).toContain('Approved renewal');
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-timeline-open-snap-1"]')?.click();
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy.mock.calls[0]?.[0]?.ThreadID).toBe('t-1');
    fixture.destroy();
  });
});
