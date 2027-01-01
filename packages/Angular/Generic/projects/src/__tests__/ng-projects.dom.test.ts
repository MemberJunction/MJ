import { describe, it, expect } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import { BaseProjectItemCard, ResolveCustomProjectItemCard } from '../lib/base-project-item-card';
import { ToProjectSummaryModel } from '../lib/project-pill.component';

@RegisterClass(BaseProjectItemCard, 'MJ: Tasks')
class MockTaskProjectItemCard extends BaseProjectItemCard {}

describe('@memberjunction/ng-projects — L3A helpers & plugin seam', () => {
  it('resolves registered BaseProjectItemCard subclasses via ClassFactory and returns null otherwise', () => {
    void MockTaskProjectItemCard;
    expect(ResolveCustomProjectItemCard('MJ: Tasks')).toBe(MockTaskProjectItemCard);
    expect(ResolveCustomProjectItemCard('Unknown: Entity')).toBeNull();
  });

  it('normalizes ProjectRecordLinkSummary into a ProjectSummaryModel for pills', () => {
    const summary = ToProjectSummaryModel({
      LinkID: 'L1',
      ProjectID: 'P1',
      ProjectName: 'Q1 Board Prep',
      ProjectColor: '#3B82F6',
      ProjectIcon: 'fa-solid fa-folder',
      LinkTypeID: null,
      LinkTypeName: 'Deliverable',
      IsPinned: true,
      LinkSource: 'record-link',
    });
    expect(summary.ID).toBe('P1');
    expect(summary.Name).toBe('Q1 Board Prep');
    expect(summary.IsPinned).toBe(true);
  });
});
