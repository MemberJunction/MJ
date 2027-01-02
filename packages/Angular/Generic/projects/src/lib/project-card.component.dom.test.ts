import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ProjectCardDensity,
  ProjectItemModel,
  ProjectSummaryModel,
} from '@memberjunction/projects-core';
import { ProjectCardComponent } from './project-card.component';

const SAMPLE_PROJECT: ProjectSummaryModel = {
  ID: '20000000-0000-4000-8000-000000000201',
  ParentID: null,
  Name: 'FY27 Revenue Plan',
  Description: 'Cross-functional revenue planning workspace',
  Instructions: 'Prioritize enterprise pipeline conversion.',
  Color: 'indigo',
  Icon: 'fa-solid fa-chart-line',
  IsArchived: false,
  OwnerUserID: 'user-1',
  Visibility: 'Shared',
  EffectivePermission: 'Owner',
  MemberCount: 2,
  Members: [
    { ID: 'm1', PrincipalType: 'User', PrincipalID: 'user-1', DisplayName: 'Test Owner', Initials: 'TO', PermissionLevel: 'Owner', Status: 'Approved', IsOwner: true },
  ],
  ChildCount: 0,
  TotalItemCount: 1,
};

const SAMPLE_ITEMS: ProjectItemModel[] = [
  {
    LinkID: 'link-item-1',
    ProjectID: SAMPLE_PROJECT.ID,
    EntityID: 'entity-1',
    EntityName: 'MJ: Artifacts',
    EntityDisplayName: 'Artifacts',
    EntityIcon: 'fa-regular fa-file-lines',
    ApplicationID: 'app-1',
    ApplicationName: 'Library',
    ApplicationIcon: 'fa-solid fa-book-open',
    RecordID: 'rec-1',
    DisplayTitle: 'Executive Summary Deck',
    LinkSource: 'record-link',
    LinkTypeID: null,
    LinkTypeName: 'Deliverable',
    LinkTypeIcon: null,
    LinkTypeColor: null,
    IsPinned: true,
    SortOrder: 10,
    Notes: null,
    CoreSection: 'docs',
  },
];

@Component({
  standalone: false,
  template: `
    <mj-project-card
      [Project]="Project"
      [Density]="Density"
      [Items]="Items"
      [ShowActions]="ShowActions"
      [ShowPinToggle]="ShowPinToggle"
      (OpenProject)="OnOpenProject($event)"
      (ShareProject)="OnShareProject($event)"
      (AskAI)="OnAskAI($event)"
      (LinkItem)="OnLinkItem($event)"
      (OpenItem)="OnOpenItem($event)"
      (PinToggle)="OnPinToggle($event)"
    ></mj-project-card>
  `,
})
class CardHostComponent {
  public Project: ProjectSummaryModel = SAMPLE_PROJECT;
  public Density: ProjectCardDensity = 'rich';
  public Items: ReadonlyArray<ProjectItemModel> = SAMPLE_ITEMS;
  public ShowActions = true;
  public ShowPinToggle = true;
  public OnOpenProject = vi.fn();
  public OnShareProject = vi.fn();
  public OnAskAI = vi.fn();
  public OnLinkItem = vi.fn();
  public OnOpenItem = vi.fn();
  public OnPinToggle = vi.fn();
}

describe('ProjectCardComponent', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('renders rich density card and emits OpenProject, PinToggle, AskAI, and ShareProject', () => {
    TestBed.configureTestingModule({
      declarations: [ProjectCardComponent, CardHostComponent],
    });
    const fixture = TestBed.createComponent(CardHostComponent);
    fixture.detectChanges();

    const hostEl = fixture.nativeElement as HTMLElement;
    expect(hostEl.querySelector('.mj-proj-card__title')?.textContent).toBe('FY27 Revenue Plan');
    expect(hostEl.querySelector('.mj-proj-card__desc')?.textContent).toContain('Cross-functional');

    const pinBtn = hostEl.querySelector<HTMLButtonElement>('.mj-proj-pin-btn');
    expect(pinBtn).not.toBeNull();
    pinBtn!.click();
    expect(fixture.componentInstance.OnPinToggle).toHaveBeenCalledWith(SAMPLE_PROJECT);

    const aiBtn = hostEl.querySelector<HTMLButtonElement>('.mj-proj-action-btn--ai');
    expect(aiBtn).not.toBeNull();
    aiBtn!.click();
    expect(fixture.componentInstance.OnAskAI).toHaveBeenCalledWith(SAMPLE_PROJECT);

    const shareBtn = hostEl.querySelector<HTMLButtonElement>('button[aria-label="Share FY27 Revenue Plan"]');
    expect(shareBtn).not.toBeNull();
    shareBtn!.click();
    expect(fixture.componentInstance.OnShareProject).toHaveBeenCalledWith(SAMPLE_PROJECT);

    const cardEl = hostEl.querySelector<HTMLElement>('.mj-proj-card');
    expect(cardEl).not.toBeNull();
    cardEl!.click();
    expect(fixture.componentInstance.OnOpenProject).toHaveBeenCalledWith(SAMPLE_PROJECT);
  });

  it('switches to mini-hub density via ngOnChanges and emits LinkItem and OpenItem', () => {
    TestBed.configureTestingModule({
      declarations: [ProjectCardComponent, CardHostComponent],
    });
    const fixture = TestBed.createComponent(CardHostComponent);
    fixture.componentInstance.Density = 'mini-hub';
    fixture.detectChanges();

    const hostEl = fixture.nativeElement as HTMLElement;
    expect(hostEl.querySelector('.mj-proj-minihub__title')?.textContent).toBe('FY27 Revenue Plan');

    const linkBtn = hostEl.querySelector<HTMLButtonElement>(
      '.mj-proj-minihub__actions .mj-proj-action-btn:not(.mj-proj-action-btn--primary)',
    );
    expect(linkBtn).not.toBeNull();
    linkBtn!.click();
    expect(fixture.componentInstance.OnLinkItem).toHaveBeenCalledWith(SAMPLE_PROJECT);

    const itemRow = hostEl.querySelector<HTMLButtonElement>('.mj-proj-minihub__row');
    expect(itemRow).not.toBeNull();
    itemRow!.click();
    expect(fixture.componentInstance.OnOpenItem).toHaveBeenCalledWith(SAMPLE_ITEMS[0]);
  });

  it('renders pill density and tears down controller DOM on destroy', () => {
    TestBed.configureTestingModule({
      declarations: [ProjectCardComponent, CardHostComponent],
    });
    const fixture = TestBed.createComponent(CardHostComponent);
    fixture.componentInstance.Density = 'pill';
    fixture.detectChanges();

    const hostEl = fixture.nativeElement as HTMLElement;
    const cardHost = hostEl.querySelector<HTMLElement>('.mj-ng-project-card-host');
    expect(cardHost).not.toBeNull();
    expect(cardHost!.querySelector('.mj-proj-pill__name')?.textContent).toBe('FY27 Revenue Plan');

    fixture.destroy();
    expect(cardHost!.children.length).toBe(0);
  });
});
