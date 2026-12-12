import { describe, expect, it } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { capture, query, queryAll, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { ViewTypeEngine } from '../view-type.engine';
import { TagCloudViewRendererComponent } from './tag-cloud-view-renderer.component';

function makeEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E-TAG-02',
    Name: 'Articles',
    DisplayName: 'Articles',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'Title', DisplayName: 'Title', Type: 'nvarchar', AllowsNull: false, IsNameField: true },
      { ID: 'F3', Name: 'Tags', DisplayName: 'Tags', Type: 'nvarchar', AllowsNull: true },
      { ID: 'F4', Name: 'Views', DisplayName: 'Views', Type: 'int', AllowsNull: true },
    ],
  });
}

describe('TagCloudViewRendererComponent (DOM)', () => {
  it('registers TagCloudViewType descriptor discoverable by ViewTypeEngine', () => {
    const desc = ViewTypeEngine.Instance.GetDescriptor('TagCloudViewType');
    expect(desc).not.toBeNull();
    expect(desc?.Name).toBe('TagCloudViewType');
    expect(desc?.DisplayName).toBe('Tag Cloud');
    expect(desc?.RequiresAllRecords).toBe(true);
    expect(desc?.IsAvailableFor(makeEntity())).toBe(true);
  });

  it('aggregates delimited tags, renders mj-word-cloud, and opens drill-down tab on word click', () => {
    const entity = makeEntity();
    const records: Record<string, unknown>[] = [
      { ID: '1', Title: 'Intro to AI', Tags: 'AI, Cloud', Views: 100 },
      { ID: '2', Title: 'Cloud Scale', Tags: 'Cloud; Analytics', Views: 250 },
      { ID: '3', Title: 'Agent Patterns', Tags: 'AI, Agents', Views: 150 },
    ];

    const fixture = renderComponentFixture(TagCloudViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = entity;
        c.records = records;
        c.config = { sourceMode: 'field', fieldName: 'Tags', weightOp: 'count', colorScheme: 'categorical' };
      },
    });

    expect(query(fixture, '[data-testid="tag-cloud-widget"]')).not.toBeNull();
    const words = queryAll(fixture, '.mj-word-cloud-item');
    expect(words.length).toBe(4);

    // Click a word to open color-matched drill-down tab
    const drilldownEmitted = capture(fixture.componentInstance.DrilldownToGridRequested);
    fixture.componentInstance.OnWordClick({
      Item: { Text: 'AI', Weight: 1 },
      Event: new MouseEvent('click'),
    });
    fixture.detectChanges();

    expect(fixture.componentInstance.HydratedDrilldownTabs.length).toBe(1);
    expect(fixture.componentInstance.HydratedDrilldownTabs[0].Records.length).toBe(2);
    expect(query(fixture, '[data-testid="tag-cloud-drilldown-panel"]')).not.toBeNull();

    fixture.componentInstance.OnOpenAsGridFilter(fixture.componentInstance.HydratedDrilldownTabs[0].Tab);
    expect(drilldownEmitted.length).toBe(1);
    expect(drilldownEmitted[0].Label).toBe('AI');
  });
});
