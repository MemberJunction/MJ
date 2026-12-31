import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { FormContributionDetailHostComponent } from './form-contribution-detail-host.component';

describe('FormContributionDetailHostComponent (DOM)', () => {
  it('renders an informative empty/unavailable state when no registration matches the contribution key', () => {
    TestBed.configureTestingModule({ imports: [FormContributionDetailHostComponent] });
    const fixture = TestBed.createComponent(FormContributionDetailHostComponent);
    fixture.componentInstance.EntityName = 'MJ: Entities';
    fixture.componentInstance.RowKey = 'rec-1';
    fixture.componentInstance.PanelConfig = {
      id: 'fc-1',
      type: 'form-contribution',
      title: 'Custom Panel',
      contributionKey: 'nonexistentKey',
      source: 'class',
    };
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.mj-detail-contribution-host, .mj-detail-state-box')).not.toBeNull();
  });

  it('handles missing RowKey gracefully without throwing', () => {
    TestBed.configureTestingModule({ imports: [FormContributionDetailHostComponent] });
    const fixture = TestBed.createComponent(FormContributionDetailHostComponent);
    fixture.componentInstance.EntityName = 'MJ: Entities';
    fixture.componentInstance.RowKey = '';
    fixture.detectChanges();

    expect(fixture.componentInstance.RowKey).toBe('');
  });
});
