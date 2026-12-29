import { describe, it, expect, vi } from 'vitest';
import { TimelineRelatedEntityGenerator } from '../Angular/timeline-related-entity-component';
import type { GenerationInput } from '../Angular/related-entity-components';

describe('TimelineRelatedEntityGenerator (F-3)', () => {
  it('targets @memberjunction/ng-entity-viewer EntityTimelineComponent and emits <mj-entity-timeline>', async () => {
    const generator = new TimelineRelatedEntityGenerator();
    expect(generator.ImportPath).toBe('@memberjunction/ng-entity-viewer');
    expect(generator.ImportItems).toEqual([
      {
        ClassName: 'EntityTimelineComponent',
        AngularSelectorName: 'mj-entity-timeline',
        ModuleName: 'EntityViewerModule',
      },
    ]);

    vi.spyOn(generator, 'GetForeignKey').mockReturnValue({
      Name: 'TaskID',
      NeedsQuotes: true,
      RelatedEntityFieldName: 'ID',
    } as unknown as ReturnType<TimelineRelatedEntityGenerator['GetForeignKey']>);
    vi.spyOn(generator, 'GetParentKeyFieldName').mockReturnValue('ID');

    const input = {
      Entity: {
        Name: 'MJ: Tasks',
        PrimaryKeys: [{ Name: 'ID', Type: 'uniqueidentifier', NeedsQuotes: true }],
      },
      RelationshipInfo: {
        ID: 'rel-1',
        RelatedEntity: 'MJ: Task Notes',
        RelatedEntityJoinField: 'TaskID',
        DisplayComponentConfiguration: JSON.stringify({
          TitleField: 'Title',
          DateField: 'CreatedAt',
          DisplayOrientation: 'horizontal',
        }),
      },
      SectionKey: 'notes',
      TabName: 'Notes',
    } as unknown as GenerationInput;

    const result = await generator.Generate(input);
    expect(result.Success).toBe(true);
    expect(result.TemplateOutput).toContain('<mj-entity-timeline');
    expect(result.TemplateOutput).toContain('</mj-entity-timeline>');
    expect(result.TemplateOutput).not.toContain('<mj-timeline');
  });
});
