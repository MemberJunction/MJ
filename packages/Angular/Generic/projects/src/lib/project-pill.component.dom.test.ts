import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectRecordLinkSummary } from '@memberjunction/core-entities';
import type { ProjectSummaryModel } from '@memberjunction/projects-core';
import { ProjectPillComponent } from './project-pill.component';

const SAMPLE_PROJECT: ProjectSummaryModel = {
  ID: '10000000-0000-4000-8000-000000000101',
  ParentID: null,
  Name: 'Q1 Board Prep',
  Description: 'Board narrative and KPI deck',
  Instructions: 'Summarize ARR and gross margin.',
  Color: 'blue',
  Icon: 'fa-solid fa-rocket',
  IsArchived: false,
  OwnerUserID: 'user-1',
  Visibility: 'Shared',
  EffectivePermission: 'Owner',
  MemberCount: 3,
  ChildCount: 1,
  TotalItemCount: 4,
};

const SAMPLE_LINK: ProjectRecordLinkSummary = {
  LinkID: 'link-1',
  ProjectID: '10000000-0000-4000-8000-000000000102',
  ProjectName: 'Series B Dataroom',
  ProjectColor: 'emerald',
  ProjectIcon: 'fa-solid fa-folder',
  LinkTypeID: null,
  LinkTypeName: 'Deliverable',
  IsPinned: true,
  LinkSource: 'record-link',
};

@Component({
  standalone: false,
  template: `
    <mj-project-pill
      [Project]="Project()"
      [LinkSummary]="LinkSummary()"
      [Size]="Size"
      [ShowHoverCard]="ShowHoverCard"
      [ShowVisibilitySublabel]="ShowVisibilitySublabel"
      [ShowUnlinkButton]="ShowUnlinkButton"
      [ShowExternalArrow]="ShowExternalArrow"
      (OpenHub)="OnOpenHub($event)"
      (ShareProject)="OnShare($event)"
      (UnlinkProject)="OnUnlink($event)"
    ></mj-project-pill>
  `,
})
class PillHostComponent {
  public Project = signal<ProjectSummaryModel | null>(SAMPLE_PROJECT);
  public LinkSummary = signal<ProjectRecordLinkSummary | null>(null);
  public Size: 'xs' | 'sm' | 'md' = 'md';
  public ShowHoverCard = true;
  public ShowVisibilitySublabel = true;
  public ShowUnlinkButton = true;
  public ShowExternalArrow = true;
  public OnOpenHub = vi.fn();
  public OnShare = vi.fn();
  public OnUnlink = vi.fn();
}

@Component({
  standalone: false,
  template: `
    <mj-project-pill
      [Project]="Project"
      (ProjectClick)="OnProjectClick($event)"
      (OpenHub)="OnOpenHub($event)"
    ></mj-project-pill>
  `,
})
class PillClickOverrideHostComponent {
  public Project: ProjectSummaryModel = SAMPLE_PROJECT;
  public OnProjectClick = vi.fn();
  public OnOpenHub = vi.fn();
}

describe('ProjectPillComponent', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('renders pill DOM with sublabel and arrow, and emits OpenHub and UnlinkProject', () => {
    TestBed.configureTestingModule({
      declarations: [ProjectPillComponent, PillHostComponent],
    });
    const fixture = TestBed.createComponent(PillHostComponent);
    fixture.detectChanges();

    const hostEl = fixture.nativeElement as HTMLElement;
    const pillBtn = hostEl.querySelector<HTMLButtonElement>('.mj-proj-pill');
    expect(pillBtn).not.toBeNull();
    expect(pillBtn!.classList.contains('mj-proj-pill--md')).toBe(true);
    expect(hostEl.querySelector('.mj-proj-pill__name')?.textContent).toBe('Q1 Board Prep');
    expect(hostEl.querySelector('.mj-proj-pill__sub')?.textContent).toContain('3');
    expect(hostEl.querySelector('.mj-proj-pill__arrow')).not.toBeNull();

    pillBtn!.click();
    expect(fixture.componentInstance.OnOpenHub).toHaveBeenCalledWith(SAMPLE_PROJECT);

    const unlinkBtn = hostEl.querySelector<HTMLButtonElement>('.mj-proj-pill__unlink');
    expect(unlinkBtn).not.toBeNull();
    unlinkBtn!.click();
    expect(fixture.componentInstance.OnUnlink).toHaveBeenCalledWith(SAMPLE_PROJECT);
  });

  it('emits ProjectClick instead of OpenHub when ProjectClick is observed', () => {
    TestBed.configureTestingModule({
      declarations: [ProjectPillComponent, PillClickOverrideHostComponent],
    });
    const fixture = TestBed.createComponent(PillClickOverrideHostComponent);
    fixture.detectChanges();

    const pillBtn = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.mj-proj-pill');
    expect(pillBtn).not.toBeNull();
    pillBtn!.click();

    expect(fixture.componentInstance.OnProjectClick).toHaveBeenCalledWith(SAMPLE_PROJECT);
    expect(fixture.componentInstance.OnOpenHub).not.toHaveBeenCalled();
  });

  it('opens hover card on pointer hover, emits ShareProject, and updates cleanly from LinkSummary to null', () => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      declarations: [ProjectPillComponent, PillHostComponent],
    });
    const fixture = TestBed.createComponent(PillHostComponent);
    fixture.detectChanges();

    const pillBtn = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.mj-proj-pill');
    expect(pillBtn).not.toBeNull();
    pillBtn!.dispatchEvent(new MouseEvent('mouseenter'));
    vi.advanceTimersByTime(250);

    const shareBtn = document.body.querySelector<HTMLButtonElement>(
      '.mj-proj-hover-card__footer .mj-proj-action-btn:not(.mj-proj-action-btn--primary)',
    );
    expect(shareBtn).not.toBeNull();
    shareBtn?.click();
    expect(fixture.componentInstance.OnShare).toHaveBeenCalledWith(SAMPLE_PROJECT);

    fixture.componentInstance.Project.set(null);
    fixture.componentInstance.LinkSummary.set(SAMPLE_LINK);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('.mj-proj-pill__name')?.textContent).toBe(
      'Series B Dataroom',
    );

    fixture.componentInstance.LinkSummary.set(null);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('.mj-proj-pill')).toBeNull();
    fixture.destroy();
  });
});
