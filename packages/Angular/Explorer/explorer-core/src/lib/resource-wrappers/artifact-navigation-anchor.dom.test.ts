import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, Subject } from 'rxjs';
import { NavigationService } from '@memberjunction/ng-shared';
import { ResourceData } from '@memberjunction/core-entities';
import { AnalyzeArtifactService, InteractiveFormApplyService } from '@memberjunction/ng-artifacts';
import {
  ArtifactNavigationAnchorsEqual,
  BuildArtifactNavigationAnchor,
} from './artifact-navigation-anchor';
import { ArtifactResource } from './artifact-resource.component';

describe('BuildArtifactNavigationAnchor', () => {
  it('returns null when no location or comment params exist', () => {
    expect(BuildArtifactNavigationAnchor({})).toBeNull();
    expect(BuildArtifactNavigationAnchor({ version: '2' })).toBeNull();
  });

  it('parses direct viewer location params without setting OpenComments', () => {
    expect(
      BuildArtifactNavigationAnchor({
        blockId: 'blk-1',
        heading: 'Overview',
        sheet: 'Summary',
        range: 'B2:D4',
        slideId: 's-2',
        slideNumber: '3',
        elementId: 'el-5',
      })
    ).toEqual({
      BlockID: 'blk-1',
      Heading: 'Overview',
      Sheet: 'Summary',
      Range: 'B2:D4',
      SlideID: 's-2',
      SlideNumber: 3,
      ElementID: 'el-5',
    });
  });

  it('maps DocBlock, SheetRange (! and :), and SlideRegion comment anchors and sets OpenComments', () => {
    expect(
      BuildArtifactNavigationAnchor({
        conversationId: 'conv-doc',
        conversationDetailId: 'detail-doc',
        anchorType: 'DocBlock',
        anchorKey: 'block-42',
        suggestionId: 'sug-1',
      })
    ).toEqual({
      BlockID: 'block-42',
      ConversationID: 'conv-doc',
      ConversationDetailID: 'detail-doc',
      SuggestionID: 'sug-1',
      OpenComments: true,
    });

    expect(
      BuildArtifactNavigationAnchor({
        conversationId: 'conv-sheet-1',
        anchorType: 'SheetRange',
        anchorKey: 'Sheet1!A1:C10',
      })
    ).toEqual({
      Sheet: 'Sheet1',
      Range: 'A1:C10',
      ConversationID: 'conv-sheet-1',
      OpenComments: true,
    });

    expect(
      BuildArtifactNavigationAnchor({
        conversationId: 'conv-sheet-2',
        anchorType: 'SheetRange',
        anchorKey: 'sheet-id-1:B2:C5',
      })
    ).toEqual({
      Sheet: 'sheet-id-1',
      Range: 'B2:C5',
      ConversationID: 'conv-sheet-2',
      OpenComments: true,
    });

    expect(
      BuildArtifactNavigationAnchor({
        conversationId: 'conv-sheet-3',
        anchorType: 'SheetRange',
        anchorKey: 'A1:B5',
      })
    ).toEqual({
      Range: 'A1:B5',
      ConversationID: 'conv-sheet-3',
      OpenComments: true,
    });

    expect(
      BuildArtifactNavigationAnchor({
        conversationId: 'conv-slide',
        anchorType: 'SlideRegion',
        anchorKey: 'slide-7:elem-9',
      })
    ).toEqual({
      SlideID: 'slide-7',
      ElementID: 'elem-9',
      ConversationID: 'conv-slide',
      OpenComments: true,
    });
  });

  it('maps TimelineRange and ImageRegion comment anchors (delimited, JSON, and direct params)', () => {
    expect(
      BuildArtifactNavigationAnchor({
        conversationId: 'conv-tl-1',
        anchorType: 'TimelineRange',
        anchorKey: 'beat-hook:1500-4500',
      })
    ).toEqual({
      AnchorType: 'TimelineRange',
      BeatID: 'beat-hook',
      StartOffsetTicks: 1500,
      EndOffsetTicks: 4500,
      ConversationID: 'conv-tl-1',
      OpenComments: true,
    });

    expect(
      BuildArtifactNavigationAnchor({
        conversationId: 'conv-tl-2',
        anchorType: 'TimelineRange',
        anchorKey: 'beat-2:line-7:500-2500',
      })
    ).toEqual({
      AnchorType: 'TimelineRange',
      BeatID: 'beat-2',
      LineID: 'line-7',
      StartOffsetTicks: 500,
      EndOffsetTicks: 2500,
      ConversationID: 'conv-tl-2',
      OpenComments: true,
    });

    expect(
      BuildArtifactNavigationAnchor({
        conversationId: 'conv-img-1',
        anchorType: 'ImageRegion',
        anchorKey: 'var-hero:0.25,0.6,0.3,0.2',
      })
    ).toEqual({
      AnchorType: 'ImageRegion',
      VariantID: 'var-hero',
      RegionX: 0.25,
      RegionY: 0.6,
      RegionWidth: 0.3,
      RegionHeight: 0.2,
      ConversationID: 'conv-img-1',
      OpenComments: true,
    });

    expect(
      BuildArtifactNavigationAnchor({
        conversationId: 'conv-img-json',
        anchorType: 'ImageRegion',
        anchorKey: JSON.stringify({
          VariantID: 'var-2',
          RenditionID: 'ren-9',
          X: 0.4,
          Y: 0.7,
        }),
      })
    ).toEqual({
      AnchorType: 'ImageRegion',
      VariantID: 'var-2',
      RenditionID: 'ren-9',
      RegionX: 0.4,
      RegionY: 0.7,
      ConversationID: 'conv-img-json',
      OpenComments: true,
    });

    expect(
      BuildArtifactNavigationAnchor({
        beatId: 'beat-3',
        startOffsetTicks: '2000',
        endOffsetTicks: '5000',
      })
    ).toEqual({
      AnchorType: 'TimelineRange',
      BeatID: 'beat-3',
      StartOffsetTicks: 2000,
      EndOffsetTicks: 5000,
    });
  });

  it('compares anchors cleanly including TimelineRange and ImageRegion fields', () => {
    const a = { BlockID: 'b1', ConversationID: 'c1', OpenComments: true };
    const b = { BlockID: 'b1', ConversationID: 'c1', OpenComments: true };
    const c = { BlockID: 'b2', ConversationID: 'c1', OpenComments: true };
    expect(ArtifactNavigationAnchorsEqual(a, b)).toBe(true);
    expect(ArtifactNavigationAnchorsEqual(a, c)).toBe(false);

    const tl1 = { AnchorType: 'TimelineRange' as const, BeatID: 'b1', StartOffsetTicks: 0, EndOffsetTicks: 2000 };
    const tl2 = { AnchorType: 'TimelineRange' as const, BeatID: 'b1', StartOffsetTicks: 0, EndOffsetTicks: 3000 };
    expect(ArtifactNavigationAnchorsEqual(tl1, { ...tl1 })).toBe(true);
    expect(ArtifactNavigationAnchorsEqual(tl1, tl2)).toBe(false);

    const img1 = { AnchorType: 'ImageRegion' as const, VariantID: 'v1', RegionX: 0.2, RegionY: 0.5 };
    const img2 = { AnchorType: 'ImageRegion' as const, VariantID: 'v1', RegionX: 0.3, RegionY: 0.5 };
    expect(ArtifactNavigationAnchorsEqual(img1, { ...img1 })).toBe(true);
    expect(ArtifactNavigationAnchorsEqual(img1, img2)).toBe(false);
  });
});

describe('ArtifactResource anchor query-param round-trip', () => {
  let tabParams$: BehaviorSubject<Record<string, string>>;
  let resource: ArtifactResource;

  beforeEach(() => {
    tabParams$ = new BehaviorSubject<Record<string, string>>({});
    const nav = {
      AppContextSnapshot$: new BehaviorSubject(null),
      QueryParamChanged$: new Subject<unknown>(),
      ResourceReattached$: new Subject<unknown>(),
      ObserveTabQueryParams: () => tabParams$.asObservable(),
      NotifyLoadComplete: vi.fn(),
    };

    TestBed.configureTestingModule({
      providers: [
        { provide: NavigationService, useValue: nav },
        { provide: AnalyzeArtifactService, useValue: {} },
        { provide: InteractiveFormApplyService, useValue: {} },
      ],
    });
    resource = TestBed.runInInjectionContext(() => new ArtifactResource());
    vi.spyOn(resource, 'ResolveArtifactPermissions').mockResolvedValue(undefined);
    Object.defineProperty(resource, 'ProviderToUse', {
      value: { CurrentUser: { ID: 'user-1' } },
      configurable: true,
    });
  });

  afterEach(() => {
    resource?.ngOnDestroy();
    TestBed.resetTestingModule();
  });

  it('parses NavigationAnchor on ngOnInit and updates on OnQueryParamsChanged', () => {
    tabParams$.next({
      conversationId: 'conv-1',
      conversationDetailId: 'detail-1',
      anchorType: 'DocBlock',
      anchorKey: 'blk-10',
      version: '3',
    });
    resource.Data = new ResourceData({
      ResourceRecordID: 'art-1',
      Configuration: { tabId: 'tab-art-1' },
    });
    resource.ngOnInit();

    expect(resource.VersionNumber).toBe(3);
    expect(resource.NavigationAnchor).toEqual({
      BlockID: 'blk-10',
      ConversationID: 'conv-1',
      ConversationDetailID: 'detail-1',
      OpenComments: true,
    });

    tabParams$.next({
      conversationId: 'conv-2',
      anchorType: 'SlideRegion',
      anchorKey: 'slide-2:shape-8',
      suggestionId: 'sug-5',
      version: '4',
    });

    expect(resource.VersionNumber).toBe(4);
    expect(resource.NavigationAnchor).toEqual({
      SlideID: 'slide-2',
      ElementID: 'shape-8',
      ConversationID: 'conv-2',
      SuggestionID: 'sug-5',
      OpenComments: true,
    });
  });

  it('resyncs NavigationAnchor on same-id RebindTabId', () => {
    resource.Data = new ResourceData({
      ResourceRecordID: 'art-1',
      Configuration: { tabId: 'tab-art-1' },
    });
    resource.ngOnInit();
    expect(resource.NavigationAnchor).toBeNull();

    // Mutate underlying query param stream and trigger same-id rebind
    tabParams$.next({
      conversationId: 'conv-rebind',
      anchorType: 'SheetRange',
      anchorKey: 'Sheet2!C3:D9',
    });
    resource.RebindTabId('tab-art-1');

    expect(resource.NavigationAnchor).toEqual({
      Sheet: 'Sheet2',
      Range: 'C3:D9',
      ConversationID: 'conv-rebind',
      OpenComments: true,
    });
  });
});
