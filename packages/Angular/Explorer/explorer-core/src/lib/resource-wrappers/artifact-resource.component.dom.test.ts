/**
 * The artifact page (`/resource/artifact/<id>`), which links from chat messages open.
 *
 * The artifact viewer panel is replaced with a stub that takes the same inputs, so these tests
 * assert the page around the panel, not the panel itself.
 */
import { describe, expect, it, vi, afterEach } from 'vitest';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { UserInfo } from '@memberjunction/core';
import { AnalyzeArtifactService, InteractiveFormApplyService } from '@memberjunction/ng-artifacts';
import { NavigationService } from '@memberjunction/ng-shared';
import { ArtifactResource } from './artifact-resource.component';

@Component({ selector: 'mj-empty-state', standalone: true, template: '' })
class StubEmptyState {
  @Input() Icon = '';
  @Input() Title = '';
  @Input() Message = '';
}

@Component({ selector: 'mj-artifact-viewer-panel', standalone: true, template: '' })
class StubArtifactViewerPanel {
  @Input() artifactId = '';
  @Input() currentUser: UserInfo | null = null;
  @Input() environmentId = '';
  @Input() VersionNumber: number | undefined = undefined;
  @Input() NavigationAnchor: unknown = null;
  @Input() showSaveToCollection = false;
  @Input() canShare = false;
  @Input() canEdit = false;
  @Output() analyzeRequested = new EventEmitter<void>();
  @Output() applyFormRequested = new EventEmitter<void>();
  @Output() openEntityRecord = new EventEmitter<void>();
  @Output() navigationRequest = new EventEmitter<void>();
}

describe('ArtifactResource: the artifact page (DOM)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The page once the user's read permission on the artifact is resolved. */
  const readablePage = (): ComponentFixture<ArtifactResource> => {
    // Loading the resource data and the permissions needs a provider; these tests start from the resolved page.
    vi.spyOn(ArtifactResource.prototype, 'ngOnInit').mockImplementation(() => undefined);
    TestBed.configureTestingModule({
      declarations: [ArtifactResource],
      imports: [StubEmptyState, StubArtifactViewerPanel],
      providers: [
        { provide: NavigationService, useValue: {} },
        { provide: AnalyzeArtifactService, useValue: {} },
        { provide: InteractiveFormApplyService, useValue: {} },
      ],
    });
    const f = TestBed.createComponent(ArtifactResource);
    f.componentInstance.artifactId = 'art-1';
    f.componentInstance.CurrentUser = { ID: 'user-1' } as UserInfo;
    f.componentInstance.IsPermissionResolved = true;
    f.componentInstance.CanRead = true;
    f.detectChanges();
    return f;
  };

  it('lets the artifact viewer panel fill the width of the page', () => {
    const panel = readablePage().nativeElement.querySelector('mj-artifact-viewer-panel') as HTMLElement;

    expect(panel).not.toBeNull();
    expect(getComputedStyle(panel).flexGrow).toBe('1');
    expect(getComputedStyle(panel).minWidth).toMatch(/^0(px)?$/);
  });
});
