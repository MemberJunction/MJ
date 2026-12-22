import { describe, it, expect, vi } from 'vitest';
import { RunView, type IMetadataProvider } from '@memberjunction/core';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { TimelineGroup } from '@memberjunction/ng-timeline';
import { CreateTimelineEntityLoader, EntityTimelineComponent } from './entity-timeline.component';

function flushMacrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('EntityTimelineComponent & CreateTimelineEntityLoader (L2A)', () => {
  it('loads entity groups via RunView.FromMetadataProvider using the supplied provider (F-3)', async () => {
    const mockProvider = {
      EntityByName: vi.fn().mockReturnValue({ Fields: [{ Name: 'DueDate', Type: 'datetime' }] }),
    } as unknown as IMetadataProvider;

    const fakeRunView = {
      RunView: vi.fn().mockResolvedValue({
        Success: true,
        Results: [
          { ID: '1', Name: 'Task One', DueDate: new Date(2025, 0, 10) },
          { ID: '2', Name: 'Task Two', DueDate: new Date(2025, 1, 15) },
        ],
      }),
    };
    const fromProviderSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(fakeRunView as unknown as RunView);

    try {
      const fixture = renderComponentFixture(EntityTimelineComponent, {
        imports: [EntityTimelineComponent],
        inputs: {
          Provider: mockProvider,
          DisplayOrientation: 'horizontal',
          Groups: [
            {
              EntityName: 'MJ: Tasks',
              DataSourceType: 'entity',
              Filter: "Status = 'Open'",
              TitleFieldName: 'Name',
              DateFieldName: 'DueDate',
            },
          ],
        },
      });
      await flushMacrotask();
      fixture.detectChanges();
      await fixture.whenStable();

      expect(fromProviderSpy).toHaveBeenCalledWith(mockProvider);
      expect(fakeRunView.RunView).toHaveBeenCalledWith(
        expect.objectContaining({
          EntityName: 'MJ: Tasks',
          ExtraFilter: "Status = 'Open'",
          ResultType: 'entity_object',
        }),
      );
      const titles = Array.from(fixture.nativeElement.querySelectorAll('.mj-timeline__card-title')).map((el) =>
        (el as HTMLElement).textContent?.trim(),
      );
      expect(titles).toContain('Task One');
      expect(titles).toContain('Task Two');
    } finally {
      fromProviderSpy.mockRestore();
    }
  });

  it('throws when CreateTimelineEntityLoader receives a failed RunView result', async () => {
    const mockProvider = {} as IMetadataProvider;
    const fakeRunView = {
      RunView: vi.fn().mockResolvedValue({ Success: false, ErrorMessage: 'Permission denied' }),
    };
    const spy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(fakeRunView as unknown as RunView);
    try {
      const group = new TimelineGroup<Record<string, unknown>>();
      group.EntityName = 'MJ: Tasks';
      group.DataSourceType = 'entity';
      const loader = CreateTimelineEntityLoader(mockProvider);
      await expect(loader(group)).rejects.toThrow('Permission denied');
    } finally {
      spy.mockRestore();
    }
  });
});
