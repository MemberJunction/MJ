import { By } from '@angular/platform-browser';
import { EMPTY } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { IMetadataProvider, RunView } from '@memberjunction/core';
import { BrandKitEngine, MJBrandKitEntity } from '@memberjunction/core-entities';
import { GraphQLDataProvider, GraphQLFileStorageClient } from '@memberjunction/graphql-dataprovider';
import { MediaStudioPublishService } from '@memberjunction/ng-artifacts';
import { ArtifactPermissionService } from '@memberjunction/ng-conversations';
import { NavigationService } from '@memberjunction/ng-shared';
import { query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { VSCopilotPanelComponent } from '../components/vs-copilot-panel.component';
import { VSStudioSlideInStateService } from '../services/vs-studio-slide-in-state.service';
import {
  AUDIO_PRODUCTION_ARTIFACT_TYPE_ID,
  IMAGE_PRODUCTION_ARTIFACT_TYPE_ID,
  VIDEO_PRODUCTION_ARTIFACT_TYPE_ID,
  VideoStudioProductionsResourceComponent,
} from './video-studio-productions-resource.component';
import { ExpectConsoleLines } from '@memberjunction/ng-test-utils';

/** The lines these tests log on purpose: reads against doubles with no attribute rows, no recent-access entity, no tab id and no GraphQL server (which is also why the artifact viewer's relation-graph check fails). Any other line fails its test. */
ExpectConsoleLines({
  log: [/^AIEngineBase: entity '[^']+' not found in metadata — dataset skipped/],
  error: [/^TypeError: (p\.GetAndCacheDatasetByName is not a function|Cannot read properties of undefined \(reading '(GetAndCacheDatasetByName|RunViews)'\))/, /^\[GraphQL\] ExecuteGQL error caught:/, /^\{"name":"TypeError","message":"GraphQL Error \(Code: unknown\)"/, /^VSCopilotPanelComponent(\.ResolveVideoStudioAgent)?: ('Video Studio' agent not found|(Media|Video) Studio isn't installed or you can't run it)/, /^Attribute query timed out/, /^RecentAccessService: Error logging access/, /^VideoStudioProductionsResourceComponent\.UpdateQueryParams: no tab id/, /^Error tracking artifact usage: TypeError: usage\.Save is not a function/, /^Artifact viewer: could not check for relation graphs:/, /^Simulated save rejection$/],
});

function createNavigationServiceStub(): {
  QueryParamChanged$: typeof EMPTY;
  ResourceReattached$: typeof EMPTY;
  ObserveTabQueryParams: ReturnType<typeof vi.fn>;
  GetTabQueryParams: ReturnType<typeof vi.fn>;
  SetAgentContext: ReturnType<typeof vi.fn>;
  SetAgentClientTools: ReturnType<typeof vi.fn>;
  UpdateTabQueryParams: ReturnType<typeof vi.fn>;
  IsTabShowingResource: ReturnType<typeof vi.fn>;
  OpenEntityRecord: ReturnType<typeof vi.fn>;
} {
  return {
    QueryParamChanged$: EMPTY,
    ResourceReattached$: EMPTY,
    ObserveTabQueryParams: vi.fn().mockReturnValue(EMPTY),
    GetTabQueryParams: vi.fn().mockReturnValue({}),
    SetAgentContext: vi.fn(),
    SetAgentClientTools: vi.fn(),
    UpdateTabQueryParams: vi.fn(),
    IsTabShowingResource: vi.fn().mockReturnValue(true),
    OpenEntityRecord: vi.fn(),
  };
}

function createGraphQLProviderStub(currentUserId: string | null = 'user-1'): IMetadataProvider {
  const provider = Object.create(GraphQLDataProvider.prototype);
  Object.defineProperty(provider, 'CurrentUser', {
    value: currentUserId ? { ID: currentUserId } : null,
    configurable: true,
    writable: true,
  });
  provider.GetEntityObject = vi.fn().mockImplementation(async (entityName: string) => {
    if (entityName === 'MJ: Artifact Versions') {
      return {
        ID: '',
        ArtifactID: '',
        VersionNumber: 1,
        Name: 'Loaded Version',
        Content: JSON.stringify({
          SpecVersion: '1.0',
          Status: 'Delivered',
          Archetype: {
            ArchetypeID: '11111111-1111-4111-8111-111111111111',
            Name: 'Product Launch',
          },
          Film: {
            OneSentence: 'Overview film',
            Audience: 'General',
            Purpose: 'Demo',
            DurationSeconds: 30,
            Formats: ['16:9'],
            Language: 'en-US',
          },
          Beats: [{ ID: 'b1', Label: 'Hook', StartSec: 0, EndSec: 5 }],
          Scenes: [],
        }),
        Load: vi.fn().mockImplementation(async function (this: { ID: string }, id: string) {
          this.ID = id;
          return true;
        }),
      };
    }
    return {
      Load: vi.fn().mockResolvedValue(true),
    };
  });
  return provider as unknown as IMetadataProvider;
}

async function flushAsync(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
}

describe('VideoStudioProductionsResourceComponent DOM', () => {
  it('joins version attributes via ArtifactVersionID -> ArtifactID (even when attributes are in reverse artifact order or an artifact has no attributes), maps VideoProductionStatus badges, populates status filter options from data, and uses BrandKitEngine.GetProviderInstance', async () => {
    const navStub = createNavigationServiceStub();
    const customProvider = createGraphQLProviderStub('user-1');
    const permStub = {
      Provider: null,
      GetReadableArtifactsFilter: vi.fn().mockResolvedValue("UserID = 'user-1'"),
      GetUserPermissions: vi.fn().mockResolvedValue({
        canRead: true,
        canEdit: true,
        canShare: true,
      }),
    };

    const fakeBrandKitEngine = {
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [
        {
          ID: 'kit-1',
          Name: 'Acme Primary Kit',
          CompanyID: 'comp-1',
          Company: 'Acme Corp',
        } as unknown as MJBrandKitEntity,
        {
          ID: 'kit-2',
          Name: 'Beta Launch Kit',
          CompanyID: 'comp-2',
          Company: 'Beta Inc',
        } as unknown as MJBrandKitEntity,
      ],
    } as unknown as BrandKitEngine;
    const getProviderInstanceSpy = vi
      .spyOn(BrandKitEngine, 'GetProviderInstance')
      .mockReturnValue(fakeBrandKitEngine);

    const runViewSpy = vi.fn().mockImplementation(async (params: { EntityName: string }) => {
      if (params.EntityName === 'MJ: Artifacts') {
        return {
          Success: true,
          Results: [
            {
              ID: 'prod-1',
              Name: 'Q3 Revenue Recap',
              Description: 'Quarterly executive summary',
              __mj_UpdatedAt: new Date('2026-04-14T12:00:00Z'),
            },
            {
              ID: 'prod-2',
              Name: 'Product Launch Teaser',
              Description: 'Social teaser clip',
              __mj_UpdatedAt: new Date('2026-04-12T12:00:00Z'),
            },
            {
              ID: 'prod-3',
              Name: 'Unattributed Concept',
              Description: 'Artifact with no version attributes yet',
              __mj_UpdatedAt: new Date('2026-04-10T12:00:00Z'),
            },
          ],
        };
      }
      if (params.EntityName === 'MJ: Artifact Versions') {
        return {
          Success: true,
          Results: [
            { ID: 'ver-2', ArtifactID: 'prod-2', VersionNumber: 4 },
            { ID: 'ver-1', ArtifactID: 'prod-1', VersionNumber: 2 },
          ],
        };
      }
      return { Success: true, Results: [] };
    });

    // Note: attribute rows intentionally omit ArtifactID and are returned in reverse artifact order
    // (ver-2 for prod-2 first, then ver-1 for prod-1; prod-3 has no version/attributes at all).
    const runViewsSpy = vi.fn().mockResolvedValue([
      {
        Success: true,
        Results: [
          { ArtifactVersionID: 'ver-2', Name: 'status', Value: 'Blocked' },
          { ArtifactVersionID: 'ver-2', Name: 'brandKitID', Value: 'kit-2' },
          { ArtifactVersionID: 'ver-1', Name: 'status', Value: 'Delivered' },
          { ArtifactVersionID: 'ver-1', Name: 'brandKitID', Value: 'kit-1' },
          { ArtifactVersionID: 'ver-1', Name: 'durationSeconds', Value: '75' },
        ],
      },
      {
        Success: true,
        Results: [
          { ID: 'comp-1', Name: 'Acme Corp' },
          { ID: 'comp-2', Name: 'Beta Inc' },
        ],
      },
    ]);

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: runViewSpy,
      RunViews: runViewsSpy,
    } as unknown as RunView);

    const notifySpy = vi.spyOn(
      VideoStudioProductionsResourceComponent.prototype as unknown as {
        NotifyLoadComplete: () => void;
      },
      'NotifyLoadComplete',
    );

    const fixture = renderComponentFixture(VideoStudioProductionsResourceComponent, {
      inputs: { ParentTabId: 'tab-productions', Provider: customProvider },
      providers: [
        { provide: NavigationService, useValue: navStub },
        { provide: ArtifactPermissionService, useValue: permStub },
      ],
    });

    await flushAsync();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    expect(notifySpy).toHaveBeenCalledTimes(1);
    expect(getProviderInstanceSpy).toHaveBeenCalledWith(customProvider, BrandKitEngine);
    expect(instance.AllProductions).toHaveLength(3);

    // Verify each card received its own attributes via ArtifactVersionID -> ArtifactID join
    const prod1 = instance.AllProductions.find((p) => p.ID === 'prod-1')!;
    const prod2 = instance.AllProductions.find((p) => p.ID === 'prod-2')!;
    const prod3 = instance.AllProductions.find((p) => p.ID === 'prod-3')!;

    expect(prod1.Status).toBe('Delivered');
    expect(prod1.BrandKitID).toBe('kit-1');
    expect(prod1.BrandKitName).toBe('Acme Primary Kit');
    expect(prod1.VersionNumber).toBe(2);

    expect(prod2.Status).toBe('Blocked');
    expect(prod2.BrandKitID).toBe('kit-2');
    expect(prod2.BrandKitName).toBe('Beta Launch Kit');
    expect(prod2.VersionNumber).toBe(4);

    // Artifact without version/attributes gets 'Unknown' status and does not steal another artifact's attributes
    expect(prod3.Status).toBe('Unknown');
    expect(prod3.BrandKitID).toBeNull();
    expect(prod3.VersionNumber).toBe(0);

    // Verify DOM status badges render inside mj-video-badge for Delivered, Blocked, and Unknown
    const card1Badge = query(fixture, '[data-testid="production-card-prod-1"] mj-video-badge .vp-video-badge');
    const card2Badge = query(fixture, '[data-testid="production-card-prod-2"] mj-video-badge .vp-video-badge');
    const card3Badge = query(fixture, '[data-testid="production-card-prod-3"] mj-video-badge .vp-video-badge');
    expect(card1Badge?.classList.contains('vp-video-badge--success')).toBe(true);
    expect(card1Badge?.textContent?.trim()).toBe('Delivered');
    expect(card2Badge?.classList.contains('vp-video-badge--error')).toBe(true);
    expect(card2Badge?.textContent?.trim()).toBe('Blocked');
    expect(card3Badge?.classList.contains('vp-video-badge--neutral')).toBe(true);
    expect(card3Badge?.textContent?.trim()).toBe('Unknown');

    // Status filter dropdown options list only statuses actually present in AllProductions
    const statusField = instance.FilterFields.find((f) => f.key === 'status');
    expect(statusField?.options?.map((o) => o.value)).toEqual(['Blocked', 'Delivered', 'Unknown']);

    // Filtering by BrandKitID returns the right card
    instance.OnFilterValuesChange({
      archetype: null,
      status: null,
      brandKitId: 'kit-2',
      companyId: null,
    });
    fixture.detectChanges();
    expect(instance.FilteredProductions.map((p) => p.ID)).toEqual(['prod-2']);
    instance.ClearAllFilters();
    fixture.detectChanges();

    // Select a card and verify query param round-trip + detail pane
    await instance.SelectProduction(instance.AllProductions[0]);
    fixture.detectChanges();

    expect(navStub.UpdateTabQueryParams).toHaveBeenCalledWith(
      'tab-productions',
      { production: 'prod-1' },
      expect.any(Object),
    );
    expect(query(fixture, '[data-testid="production-detail-pane"]')).not.toBeNull();

    // Filter by search narrows grid
    instance.OnSearchChange('Teaser');
    fixture.detectChanges();
    expect(instance.FilteredProductions).toHaveLength(1);
    expect(instance.FilteredProductions[0].ID).toBe('prod-2');

    // Empty state when no items match
    instance.OnSearchChange('no-matching-production-xyz');
    fixture.detectChanges();
    expect(instance.FilteredProductions).toHaveLength(0);
    expect(query(fixture, '[data-testid="productions-empty"]')).not.toBeNull();

    // Deep-link popstate updates selection
    instance.OnSearchChange('');
    (instance as unknown as {
      OnQueryParamsChanged: (p: Record<string, string>, s: 'popstate' | 'deeplink') => void;
    }).OnQueryParamsChanged({ production: 'prod-2' }, 'popstate');
    await flushAsync();
    fixture.detectChanges();
    expect(instance.SelectedProduction?.ID).toBe('prod-2');

    fixture.destroy();
    vi.restoreAllMocks();
  });

  it('resolves a production CompanyName from its own companyID via MJ: Companies rather than its brand kit company', async () => {
    const navStub = createNavigationServiceStub();
    const customProvider = createGraphQLProviderStub('user-1');
    const permStub = {
      Provider: null,
      GetReadableArtifactsFilter: vi.fn().mockResolvedValue("UserID = 'user-1'"),
      GetUserPermissions: vi.fn().mockResolvedValue({
        canRead: true,
        canEdit: true,
        canShare: true,
      }),
    };

    const fakeBrandKitEngine = {
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [
        {
          ID: 'kit-1',
          Name: 'Shared Corporate Kit',
          CompanyID: 'comp-1',
          Company: 'Acme Corp',
        } as unknown as MJBrandKitEntity,
      ],
    } as unknown as BrandKitEngine;
    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue(fakeBrandKitEngine);

    const runViewSpy = vi.fn().mockImplementation(async (params: { EntityName: string }) => {
      if (params.EntityName === 'MJ: Artifact Versions') {
        return {
          Success: true,
          Results: [{ ID: 'ver-cross', ArtifactID: 'prod-cross-company', VersionNumber: 1 }],
        };
      }
      return {
        Success: true,
        Results: [
          {
            ID: 'prod-cross-company',
            Name: 'Beta Subsidiary Overview',
            Description: 'Subsidiary launch clip',
            __mj_UpdatedAt: new Date('2026-04-14T12:00:00Z'),
          },
        ],
      };
    });

    const runViewsSpy = vi.fn().mockResolvedValue([
      {
        Success: true,
        Results: [
          { ArtifactVersionID: 'ver-cross', Name: 'status', Value: 'Delivered' },
          { ArtifactVersionID: 'ver-cross', Name: 'brandKitID', Value: 'kit-1' },
          { ArtifactVersionID: 'ver-cross', Name: 'companyID', Value: 'comp-2' },
        ],
      },
      {
        Success: true,
        Results: [
          { ID: 'comp-1', Name: 'Acme Corp' },
          { ID: 'comp-2', Name: 'Beta Inc' },
        ],
      },
    ]);

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: runViewSpy,
      RunViews: runViewsSpy,
    } as unknown as RunView);

    const fixture = renderComponentFixture(VideoStudioProductionsResourceComponent, {
      inputs: { Provider: customProvider },
      providers: [
        { provide: NavigationService, useValue: navStub },
        { provide: ArtifactPermissionService, useValue: permStub },
      ],
    });

    await flushAsync();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    expect(instance.AllProductions).toHaveLength(1);
    const prod = instance.AllProductions[0];
    expect(prod.CompanyID).toBe('comp-2');
    expect(prod.CompanyName).toBe('Beta Inc');

    const companyField = instance.FilterFields.find((f) => f.key === 'companyId');
    const comp2Option = companyField?.options?.find((o) => o.value === 'comp-2');
    expect(comp2Option?.text).toBe('Beta Inc');

    instance.OnSearchChange('Acme');
    fixture.detectChanges();
    expect(instance.FilteredProductions).toEqual([]);

    fixture.destroy();
    vi.restoreAllMocks();
  });

  it('surfaces LoadError in productions-error when the attributes RunViews query returns Success: false', async () => {
    const navStub = createNavigationServiceStub();
    const customProvider = createGraphQLProviderStub('user-1');
    const permStub = {
      Provider: null,
      GetReadableArtifactsFilter: vi.fn().mockResolvedValue("UserID = 'user-1'"),
      GetUserPermissions: vi.fn(),
    };

    const fakeBrandKitEngine = {
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine;
    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue(fakeBrandKitEngine);

    const runViewSpy = vi.fn().mockImplementation(async (params: { EntityName: string }) => {
      if (params.EntityName === 'MJ: Artifact Versions') {
        return {
          Success: true,
          Results: [{ ID: 'ver-1', ArtifactID: 'prod-1', VersionNumber: 1 }],
        };
      }
      return {
        Success: true,
        Results: [
          {
            ID: 'prod-1',
            Name: 'Q3 Revenue Recap',
            Description: 'Summary',
            __mj_UpdatedAt: new Date('2026-04-14T12:00:00Z'),
          },
        ],
      };
    });

    const runViewsSpy = vi.fn().mockResolvedValue([
      {
        Success: false,
        ErrorMessage: 'Attribute query timed out',
        Results: [],
      },
      {
        Success: true,
        Results: [],
      },
    ]);

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: runViewSpy,
      RunViews: runViewsSpy,
    } as unknown as RunView);

    const fixture = renderComponentFixture(VideoStudioProductionsResourceComponent, {
      inputs: { Provider: customProvider },
      providers: [
        { provide: NavigationService, useValue: navStub },
        { provide: ArtifactPermissionService, useValue: permStub },
      ],
    });

    await flushAsync();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    expect(instance.AllProductions).toEqual([]);
    expect(instance.LoadError).toContain("Couldn't load production details: Attribute query timed out");
    const errorEl = query(fixture, '[data-testid="productions-error"]');
    expect(errorEl).not.toBeNull();
    expect(errorEl?.textContent).toContain("Couldn't load production details: Attribute query timed out");

    fixture.destroy();
    vi.restoreAllMocks();
  });

  it('fails closed when CurrentUser.ID is missing without running an unfiltered artifacts query', async () => {
    const navStub = createNavigationServiceStub();
    const providerWithoutUser = createGraphQLProviderStub(null);
    const permStub = {
      Provider: null,
      GetReadableArtifactsFilter: vi.fn(),
      GetUserPermissions: vi.fn(),
    };

    const runViewSpy = vi.fn();
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: runViewSpy,
      RunViews: vi.fn(),
    } as unknown as RunView);

    const fixture = renderComponentFixture(VideoStudioProductionsResourceComponent, {
      inputs: { Provider: providerWithoutUser },
      providers: [
        { provide: NavigationService, useValue: navStub },
        { provide: ArtifactPermissionService, useValue: permStub },
      ],
    });

    await flushAsync();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    expect(instance.AllProductions).toEqual([]);
    expect(instance.LoadError).toContain('no current user context');
    expect(runViewSpy).not.toHaveBeenCalled();
    expect(query(fixture, '[data-testid="productions-error"]')).not.toBeNull();

    fixture.destroy();
    vi.restoreAllMocks();
  });

  it('enables Iterate when a conversation is linked via MJ: Conversation Detail Artifacts -> MJ: Conversation Details and binds ConversationId, PendingArtifactId, and PendingArtifactVersionNumber on vs-copilot-panel', async () => {
    const navStub = createNavigationServiceStub();
    const customProvider = createGraphQLProviderStub('user-1');
    const permStub = {
      Provider: null,
      GetReadableArtifactsFilter: vi.fn().mockResolvedValue("UserID = 'user-1'"),
      GetUserPermissions: vi.fn().mockResolvedValue({
        canRead: true,
        canEdit: true,
        canShare: true,
      }),
    };

    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);

    const runViewSpy = vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
      if (params.EntityName === 'MJ: Artifacts') {
        return {
          Success: true,
          Results: [
            {
              ID: 'prod-iter-1',
              Name: 'Launch Video v3',
              Description: 'Created in Studio',
              __mj_UpdatedAt: new Date('2026-04-15T12:00:00Z'),
            },
          ],
        };
      }
      if (params.EntityName === 'MJ: Artifact Versions') {
        return {
          Success: true,
          Results: [{ ID: 'ver-iter-1', ArtifactID: 'prod-iter-1', VersionNumber: 3 }],
        };
      }
      if (params.EntityName === 'MJ: Conversation Detail Artifacts') {
        return {
          Success: true,
          Results: [{ ConversationDetailID: 'cd-999' }],
        };
      }
      if (params.EntityName === 'MJ: Conversation Details') {
        return {
          Success: true,
          Results: [{ ConversationID: 'conv-777' }],
        };
      }
      return { Success: true, Results: [] };
    });

    const runViewsSpy = vi.fn().mockResolvedValue([
      {
        Success: true,
        Results: [{ ArtifactVersionID: 'ver-iter-1', Name: 'status', Value: 'Reviewed' }],
      },
      {
        Success: true,
        Results: [],
      },
    ]);

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: runViewSpy,
      RunViews: runViewsSpy,
    } as unknown as RunView);

    const fixture = renderComponentFixture(VideoStudioProductionsResourceComponent, {
      inputs: { Provider: customProvider },
      providers: [
        { provide: NavigationService, useValue: navStub },
        { provide: ArtifactPermissionService, useValue: permStub },
        { provide: VSStudioSlideInStateService, useFactory: () => new VSStudioSlideInStateService() },
      ],
    });

    await flushAsync();
    fixture.detectChanges();

    expect(query(fixture, '.vs-resource-shell > vs-studio-slide-in')).not.toBeNull();

    const card = query(fixture, '[data-testid^="production-card-"]');
    expect(card).not.toBeNull();
    card!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushAsync();
    await flushAsync();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    expect(instance.SelectedProductionConversationId).toBe('conv-777');
    expect(instance.IsIterateFocusMode).toBe(true);
    expect(query(fixture, '[data-testid="productions-grid"]')).toBeNull();
    expect(query(fixture, '[data-testid="production-overview-viewer"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="production-full-viewer"]')).toBeNull();

    // Toggling "Storyboard, review & versions" swaps overview for full artifact viewer panel, and "Back to overview" restores overview
    const openFullBtn = query(fixture, '[data-testid="production-open-full-viewer-button"]');
    expect(openFullBtn).not.toBeNull();
    expect(openFullBtn?.textContent).toContain('Storyboard, review & versions');
    openFullBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    fixture.detectChanges();
    expect(instance.IsFullViewerMode).toBe(true);
    expect(query(fixture, '[data-testid="production-full-viewer"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="production-overview-viewer"]')).toBeNull();

    const backToOverviewBtn = query(fixture, '[data-testid="production-back-to-overview-button"]');
    expect(backToOverviewBtn).not.toBeNull();
    expect(backToOverviewBtn?.textContent).toContain('Back to overview');
    backToOverviewBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    fixture.detectChanges();
    expect(instance.IsFullViewerMode).toBe(false);
    expect(query(fixture, '[data-testid="production-overview-viewer"]')).not.toBeNull();

    const iterateBtn = query(fixture, '[data-testid="production-iterate-button"]');
    expect(iterateBtn).not.toBeNull();
    expect(iterateBtn!.hasAttribute('disabled')).toBe(false);

    iterateBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    fixture.detectChanges();

    expect(instance.IsCopilotSlideInOpen).toBe(true);
    expect(instance.IsIterateFocusMode).toBe(true);
    expect(query(fixture, '[data-testid="productions-grid"]')).toBeNull();
    expect(instance.SlideInConversationId).toBe('conv-777');
    expect(instance.SlideInPendingArtifactId).toBe('prod-iter-1');
    expect(instance.SlideInPendingArtifactVersionNumber).toBe(3);
    expect(query(fixture, '[data-testid="production-iterate-copilot"]')).toBeNull();
    expect(query(fixture, '[data-testid="productions-copilot-slidein"]')).not.toBeNull();

    // Clicking "All productions" in the viewer toolbar returns to the grid while keeping the slide-in open
    const allProdsBtn = query(fixture, '[data-testid="production-all-productions-button"]');
    expect(allProdsBtn).not.toBeNull();
    allProdsBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushAsync();
    fixture.detectChanges();
    expect(instance.SelectedProduction).toBeNull();
    expect(instance.IsIterateFocusMode).toBe(false);
    expect(query(fixture, '[data-testid="productions-grid"]')).not.toBeNull();

    const copilotDebug = fixture.debugElement.query(By.directive(VSCopilotPanelComponent));
    expect(copilotDebug).not.toBeNull();
    const copilotInstance = copilotDebug.componentInstance as VSCopilotPanelComponent;
    expect(copilotInstance.ConversationId).toBe('conv-777');
    expect(copilotInstance.PendingArtifactId).toBe('prod-iter-1');
    expect(copilotInstance.PendingArtifactVersionNumber).toBe(3);

    // Clicking "New production" clears SlideInConversationId to null in the same slide-in and never changes its label
    const newProdBtn = query(fixture, '[data-testid="productions-open-copilot-button"]');
    expect(newProdBtn?.textContent?.trim()).toBe('New production');
    newProdBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    fixture.detectChanges();

    expect(newProdBtn?.textContent?.trim()).toBe('New production');
    expect(instance.IsCopilotSlideInOpen).toBe(true);
    expect(instance.SlideInConversationId).toBeNull();
    expect(instance.SlideInPendingArtifactId).toBeNull();
    expect(copilotInstance.ConversationId).toBeNull();

    fixture.destroy();
    vi.restoreAllMocks();
  });

  it('ignores stale SelectProduction async completions when the user clicks a second production card before the first resolves', async () => {
    const navStub = createNavigationServiceStub();
    const customProvider = createGraphQLProviderStub('user-1');
    const permStub = {
      Provider: null,
      GetReadableArtifactsFilter: vi.fn().mockResolvedValue("UserID = 'user-1'"),
      GetUserPermissions: vi.fn().mockResolvedValue({
        canRead: true,
        canEdit: true,
        canShare: true,
      }),
    };

    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);

    let resolveFirstDetailArtifact!: (value: {
      Success: boolean;
      Results: Array<{ ConversationDetailID?: string }>;
    }) => void;

    const runViewSpy = vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
      if (params.EntityName === 'MJ: Artifacts') {
        return {
          Success: true,
          Results: [
            {
              ID: 'prod-a',
              Name: 'Production A',
              Description: 'First card',
              __mj_UpdatedAt: new Date('2026-04-15T12:00:00Z'),
            },
            {
              ID: 'prod-b',
              Name: 'Production B',
              Description: 'Second card',
              __mj_UpdatedAt: new Date('2026-04-14T12:00:00Z'),
            },
          ],
        };
      }
      if (params.EntityName === 'MJ: Artifact Versions') {
        if (params.ExtraFilter?.includes('prod-a')) {
          return {
            Success: true,
            Results: [{ ID: 'ver-a', ArtifactID: 'prod-a', VersionNumber: 1 }],
          };
        }
        if (params.ExtraFilter?.includes('prod-b')) {
          return {
            Success: true,
            Results: [{ ID: 'ver-b', ArtifactID: 'prod-b', VersionNumber: 2 }],
          };
        }
        return {
          Success: true,
          Results: [
            { ID: 'ver-a', ArtifactID: 'prod-a', VersionNumber: 1 },
            { ID: 'ver-b', ArtifactID: 'prod-b', VersionNumber: 2 },
          ],
        };
      }
      if (params.EntityName === 'MJ: Conversation Detail Artifacts') {
        if (params.ExtraFilter?.includes('ver-a')) {
          return new Promise((resolve) => {
            resolveFirstDetailArtifact = resolve;
          });
        }
        return {
          Success: true,
          Results: [{ ConversationDetailID: 'cd-b' }],
        };
      }
      if (params.EntityName === 'MJ: Conversation Details') {
        if (params.ExtraFilter?.includes('cd-a')) {
          return {
            Success: true,
            Results: [{ ConversationID: 'conv-a-stale' }],
          };
        }
        return {
          Success: true,
          Results: [{ ConversationID: 'conv-b-active' }],
        };
      }
      return { Success: true, Results: [] };
    });

    const runViewsSpy = vi.fn().mockResolvedValue([
      {
        Success: true,
        Results: [],
      },
      {
        Success: true,
        Results: [],
      },
    ]);

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: runViewSpy,
      RunViews: runViewsSpy,
    } as unknown as RunView);

    const fixture = renderComponentFixture(VideoStudioProductionsResourceComponent, {
      inputs: { Provider: customProvider },
      providers: [
        { provide: NavigationService, useValue: navStub },
        { provide: ArtifactPermissionService, useValue: permStub },
      ],
    });

    await flushAsync();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    const prodA = instance.AllProductions.find((p) => p.ID === 'prod-a')!;
    const prodB = instance.AllProductions.find((p) => p.ID === 'prod-b')!;

    // Trigger selection of A (slow) then let GetUserPermissions resolve so A is parked inside resolveProductionConversationId
    const selectAPromise = instance.SelectProduction(prodA);
    await Promise.resolve();
    const selectBPromise = instance.SelectProduction(prodB);

    await selectBPromise;
    expect(instance.SelectedProduction?.ID).toBe('prod-b');
    expect(instance.SelectedProductionConversationId).toBe('conv-b-active');

    // Now let A's delayed RunView resolve after B has already settled
    resolveFirstDetailArtifact({
      Success: true,
      Results: [{ ConversationDetailID: 'cd-a' }],
    });
    await selectAPromise;
    await flushAsync();
    fixture.detectChanges();

    expect(instance.SelectedProduction?.ID).toBe('prod-b');
    expect(instance.SelectedProductionConversationId).toBe('conv-b-active');

    fixture.destroy();
    vi.restoreAllMocks();
  });

  it('enables Produce with AI button for productions made outside a conversation and opens copilot slide-in with brief', async () => {
    const navStub = createNavigationServiceStub();
    const customProvider = createGraphQLProviderStub('user-1');
    const permStub = {
      Provider: null,
      GetReadableArtifactsFilter: vi.fn().mockResolvedValue("UserID = 'user-1'"),
      GetUserPermissions: vi.fn().mockResolvedValue({
        canRead: true,
        canEdit: true,
        canShare: true,
      }),
    };

    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);

    const runViewSpy = vi.fn().mockImplementation(async (params: { EntityName: string }) => {
      if (params.EntityName === 'MJ: Artifacts') {
        return {
          Success: true,
          Results: [
            {
              ID: 'prod-standalone',
              Name: 'Imported Production',
              Description: 'No conversation link',
              __mj_UpdatedAt: new Date('2026-04-15T12:00:00Z'),
            },
          ],
        };
      }
      return { Success: true, Results: [] };
    });

    const runViewsSpy = vi.fn().mockResolvedValue([
      {
        Success: true,
        Results: [{ ID: 'ver-standalone', ArtifactID: 'prod-standalone', VersionNumber: 1 }],
      },
      {
        Success: true,
        Results: [],
      },
    ]);

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: runViewSpy,
      RunViews: runViewsSpy,
    } as unknown as RunView);

    const fixture = renderComponentFixture(VideoStudioProductionsResourceComponent, {
      inputs: { Provider: customProvider },
      providers: [
        { provide: NavigationService, useValue: navStub },
        { provide: ArtifactPermissionService, useValue: permStub },
        { provide: VSStudioSlideInStateService, useFactory: () => new VSStudioSlideInStateService() },
      ],
    });

    await flushAsync();
    fixture.detectChanges();

    const card = query(fixture, '[data-testid^="production-card-"]');
    expect(card).not.toBeNull();
    card!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushAsync();
    await flushAsync();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    expect(instance.SelectedProductionConversationId).toBeNull();

    const iterateBtn = query(fixture, '[data-testid="production-iterate-button"]');
    expect(iterateBtn).not.toBeNull();
    expect(iterateBtn!.hasAttribute('disabled')).toBe(false);
    expect(iterateBtn!.textContent).toContain('Produce with AI');
    expect(iterateBtn!.getAttribute('title')).toBe('Open Media Studio AI copilot with this production brief');

    iterateBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    fixture.detectChanges();
    expect(instance.IsCopilotSlideInOpen).toBe(true);
    expect(instance.SlideInState.ConversationId).toBeNull();
    expect(instance.SlideInState.PendingGenerationPrompt).toContain(instance.SelectedProduction!.ID);

    fixture.destroy();
    vi.restoreAllMocks();
  });

  it('opens the single right slide-in with New production (keeping its label unchanged) and registers the 4 Studio brief client tools that update brief state', async () => {
    const navStub = createNavigationServiceStub();
    const customProvider = createGraphQLProviderStub('user-1');
    const permStub = {
      Provider: null,
      GetReadableArtifactsFilter: vi.fn().mockResolvedValue("UserID = 'user-1'"),
      GetUserPermissions: vi.fn().mockResolvedValue({
        canRead: true,
        canEdit: true,
        canShare: true,
      }),
    };

    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
      RunViews: vi.fn().mockResolvedValue([]),
    } as unknown as RunView);

    const fixture = renderComponentFixture(VideoStudioProductionsResourceComponent, {
      inputs: { Provider: customProvider },
      providers: [
        { provide: NavigationService, useValue: navStub },
        { provide: ArtifactPermissionService, useValue: permStub },
        { provide: VSStudioSlideInStateService, useFactory: () => new VSStudioSlideInStateService() },
      ],
    });

    await flushAsync();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    expect(instance.IsCopilotSlideInOpen).toBe(false);
    expect(query(fixture, '[data-testid="productions-copilot-slidein"]')).toBeNull();
    expect(query(fixture, '[data-testid="productions-copilot-strip"]')).not.toBeNull();

    const openBtn = query(fixture, '[data-testid="productions-open-copilot-button"]');
    expect(openBtn).not.toBeNull();
    expect(openBtn!.textContent?.trim()).toBe('New production');
    openBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    fixture.detectChanges();

    expect(instance.IsCopilotSlideInOpen).toBe(true);
    expect(openBtn!.textContent?.trim()).toBe('New production');
    const slideIn = query(fixture, '[data-testid="productions-copilot-slidein"]');
    expect(slideIn).not.toBeNull();
    expect(query(fixture, '[data-testid="copilot-audio-options"]')).toBeNull();

    // Verify the 4 Studio brief client tools are registered on Productions
    expect(navStub.SetAgentClientTools).toHaveBeenCalled();
    const registeredTools = navStub.SetAgentClientTools.mock.calls.at(-1)?.[1] as Array<{
      Name: string;
      Handler: (params: Record<string, unknown>) => Promise<{ Success: boolean; Message?: string; Data?: unknown }>;
    }>;
    const toolNames = registeredTools.map((t) => t.Name);
    expect(toolNames).toContain('SelectStudioArchetype');
    expect(toolNames).toContain('SelectStudioBrandKit');
    expect(toolNames).toContain('SetStudioFormats');
    expect(toolNames).toContain('SetStudioTopic');

    const setTopicTool = registeredTools.find((t) => t.Name === 'SetStudioTopic')!;
    const topicResult = await setTopicTool.Handler({ topic: 'Q4 board highlights' });
    expect(topicResult.Success).toBe(true);

    const setFormatsTool = registeredTools.find((t) => t.Name === 'SetStudioFormats')!;
    const formatsResult = await setFormatsTool.Handler({ formats: ['16:9', '4:5'] });
    expect(formatsResult.Success).toBe(true);
    expect((instance.CopilotAppContext['VideoStudio'] as Record<string, unknown>)['Formats']).toEqual([
      '16:9',
      '4:5',
    ]);

    // Closing the slide-in and running brief client tools while closed updates the service state and survives reopen
    instance.CloseCopilotSlideIn();
    fixture.detectChanges();
    expect(instance.IsCopilotSlideInOpen).toBe(false);
    expect(instance.SlideInState.BriefTopic).toBe('Q4 board highlights');
    expect(instance.SlideInState.BriefSelectedFormats).toEqual(['16:9', '4:5']);

    await setTopicTool.Handler({ topic: 'Updated while closed' });
    instance.ReopenCopilotSlideIn();
    fixture.detectChanges();
    expect(instance.IsCopilotSlideInOpen).toBe(true);
    expect(instance.SlideInState.BriefTopic).toBe('Updated while closed');

    fixture.destroy();
    vi.restoreAllMocks();
  });

  it('under TZ=America/Chicago picking Oct 5 in the Productions date filter shows Oct 5 (not the day before)', async () => {
    const previousTz = process.env.TZ;
    process.env.TZ = 'America/Chicago';
    try {
      const navStub = createNavigationServiceStub();
      const customProvider = createGraphQLProviderStub('user-1');
      const permStub = {
        Provider: null,
        GetReadableArtifactsFilter: vi.fn().mockResolvedValue("UserID = 'user-1'"),
        GetUserPermissions: vi.fn().mockResolvedValue({
          canRead: true,
          canEdit: true,
          canShare: true,
        }),
      };

      vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
        Config: vi.fn().mockResolvedValue(undefined),
        BrandKits: [],
      } as unknown as BrandKitEngine);

      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        RunViews: vi.fn().mockResolvedValue([]),
      } as unknown as RunView);

      const fixture = renderComponentFixture(VideoStudioProductionsResourceComponent, {
        inputs: { Provider: customProvider },
        providers: [
          { provide: NavigationService, useValue: navStub },
          { provide: ArtifactPermissionService, useValue: permStub },
          { provide: VSStudioSlideInStateService, useFactory: () => new VSStudioSlideInStateService() },
        ],
      });

      await flushAsync();
      fixture.detectChanges();

      const instance = fixture.componentInstance;
      const filterTrigger = query(fixture, 'mj-filter-popover button');
      filterTrigger?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      fixture.detectChanges();

      // Pick Oct 5, 2026 in local time (America/Chicago)
      const pickedOct5 = new Date(2026, 9, 5);
      instance.OnDateFromChange(pickedOct5);
      fixture.detectChanges();
      await flushAsync();
      fixture.detectChanges();

      expect(instance.DateFrom).toBe('2026-10-05');
      expect(instance.DateFromDate).not.toBeNull();
      expect(instance.DateFromDate!.getFullYear()).toBe(2026);
      expect(instance.DateFromDate!.getMonth()).toBe(9);
      expect(instance.DateFromDate!.getDate()).toBe(5);

      const dateFromInput = document.querySelector(
        '[data-testid="productions-date-from"] input.mj-datepicker-input',
      ) as HTMLInputElement | null;
      expect(dateFromInput).not.toBeNull();
      expect(dateFromInput!.value).toBe('10/05/2026');

      fixture.destroy();
      vi.restoreAllMocks();
    } finally {
      if (previousTz === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = previousTz;
      }
    }
  });

  it('handles Escape only when dispatched inside the slide-in (never from outside or during conversation creation) and opens the artifact when Iterate is clicked on the already-open conversation', async () => {
    const navStub = createNavigationServiceStub();
    const customProvider = createGraphQLProviderStub('user-1');
    const permStub = {
      Provider: null,
      GetReadableArtifactsFilter: vi.fn().mockResolvedValue("UserID = 'user-1'"),
      GetUserPermissions: vi.fn().mockResolvedValue({
        canRead: true,
        canEdit: true,
        canShare: true,
      }),
    };

    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
      RunViews: vi.fn().mockResolvedValue([]),
    } as unknown as RunView);

    const slideInState = new VSStudioSlideInStateService();
    const fixture = renderComponentFixture(VideoStudioProductionsResourceComponent, {
      inputs: { Provider: customProvider },
      providers: [
        { provide: NavigationService, useValue: navStub },
        { provide: ArtifactPermissionService, useValue: permStub },
        { provide: VSStudioSlideInStateService, useValue: slideInState },
      ],
    });

    await flushAsync();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    instance.OpenNewProductionCopilot();
    fixture.detectChanges();
    expect(instance.IsCopilotSlideInOpen).toBe(true);

    const copilotDebug = fixture.debugElement.query(By.directive(VSCopilotPanelComponent));
    expect(copilotDebug).not.toBeNull();
    const copilotPanel = copilotDebug.componentInstance as VSCopilotPanelComponent;

    // 1. Escape on document.body (outside the slide-in) does NOT close the slide-in
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(instance.IsCopilotSlideInOpen).toBe(true);

    // 2. Escape inside the slide-in while a conversation is being created (PendingMessage set on panel) does NOT close the slide-in
    copilotPanel.PendingMessage = 'Creating conversation...';
    fixture.detectChanges();
    const slideInAside = query(fixture, '[data-testid="productions-copilot-slidein"]')!;
    slideInAside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(instance.IsCopilotSlideInOpen).toBe(true);

    // 3. Once PendingMessage is cleared, Escape inside the slide-in closes it
    copilotPanel.PendingMessage = null;
    fixture.detectChanges();
    slideInAside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(instance.IsCopilotSlideInOpen).toBe(false);

    // 4. Iterate when the panel already shows that production's conversation calls OpenIterateArtifact on the panel
    slideInState.OpenIterate('conv-already-open-1', 'prod-initial', 1);
    fixture.detectChanges();

    const reopenedCopilotDebug = fixture.debugElement.query(By.directive(VSCopilotPanelComponent));
    expect(reopenedCopilotDebug).not.toBeNull();
    const reopenedCopilotPanel = reopenedCopilotDebug.componentInstance as VSCopilotPanelComponent;
    const openIterateSpy = vi.spyOn(reopenedCopilotPanel, 'OpenIterateArtifact').mockReturnValue(true);

    instance.SelectedProduction = {
      ID: 'prod-same-conv-2',
      Name: 'Second Production In Same Conversation',
      Description: '',
      VersionID: 'ver-2',
      VersionNumber: 4,
      PosterFileID: null,
      PosterUrl: null,
      Status: 'Delivered',
      Archetype: 'Product Launch',
      BrandKitID: null,
      BrandKitName: null,
      CompanyID: null,
      CompanyName: null,
      DurationSeconds: 25,
      AspectRatio: '16:9',
      SceneCount: 4,
      UpdatedAt: new Date(),
    };
    instance.SelectedProductionConversationId = 'conv-already-open-1';

    instance.StartIterate();
    fixture.detectChanges();

    expect(openIterateSpy).toHaveBeenCalledWith('prod-same-conv-2', 4);

    fixture.destroy();
    vi.restoreAllMocks();
  });

  it('shows mj-empty-state with Try again when MJ: Artifact Versions Load(VersionID) returns false, and recovers on retry', async () => {
    const navStub = createNavigationServiceStub();
    const customProvider = createGraphQLProviderStub('user-1');
    let shouldSucceed = false;
    (customProvider as unknown as { GetEntityObject: ReturnType<typeof vi.fn> }).GetEntityObject = vi
      .fn()
      .mockImplementation(async () => ({
        ID: 'ver-retry-1',
        ArtifactID: 'prod-retry-1',
        VersionNumber: 2,
        Name: 'Retry Version',
        LatestResult: { CompleteMessage: 'Version network failure' },
        Content: JSON.stringify({
          SpecVersion: '1.0',
          Status: 'Delivered',
          Archetype: { Name: 'Product Launch' },
          Film: {
            OneSentence: 'Recovered film',
            Audience: 'General',
            Purpose: 'Demo',
            DurationSeconds: 15,
            Formats: ['16:9'],
            Language: 'en-US',
          },
          Scenes: [],
        }),
        Load: vi.fn().mockImplementation(async () => shouldSucceed),
      }));

    const permStub = {
      Provider: null,
      GetReadableArtifactsFilter: vi.fn().mockResolvedValue("UserID = 'user-1'"),
      GetUserPermissions: vi.fn().mockResolvedValue({
        canRead: true,
        canEdit: true,
        canShare: true,
      }),
    };

    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Artifact Versions') {
          return {
            Success: true,
            Results: [{ ID: 'ver-retry-1', ArtifactID: 'prod-retry-1', VersionNumber: 2 }],
          };
        }
        if (params.EntityName === 'MJ: Artifacts') {
          return {
            Success: true,
            Results: [
              {
                ID: 'prod-retry-1',
                Name: 'Retry Production',
                Description: '',
                __mj_UpdatedAt: new Date('2026-04-15T12:00:00Z'),
              },
            ],
          };
        }
        return { Success: true, Results: [] };
      }),
      RunViews: vi.fn().mockResolvedValue([
        {
          Success: true,
          Results: [{ ArtifactVersionID: 'ver-retry-1', Name: 'status', Value: 'Delivered' }],
        },
        {
          Success: true,
          Results: [],
        },
      ]),
    } as unknown as RunView);

    const fixture = renderComponentFixture(VideoStudioProductionsResourceComponent, {
      inputs: { Provider: customProvider },
      providers: [
        { provide: NavigationService, useValue: navStub },
        { provide: ArtifactPermissionService, useValue: permStub },
      ],
    });

    await flushAsync();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    await instance.SelectProduction(instance.AllProductions[0]);
    fixture.detectChanges();

    expect(instance.VersionLoadError).toContain('Version network failure');
    expect(query(fixture, '[data-testid="production-overview-error"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="production-overview-viewer"]')).toBeNull();

    shouldSucceed = true;
    await instance.RetryLoadSelectedProductionVersion();
    fixture.detectChanges();

    expect(instance.VersionLoadError).toBeNull();
    expect(query(fixture, '[data-testid="production-overview-error"]')).toBeNull();
    expect(query(fixture, '[data-testid="production-overview-viewer"]')).not.toBeNull();

    fixture.destroy();
    vi.restoreAllMocks();
  });

  it('lists and filters Video, Audio, and Image Productions with subtype badges and opens them in shared <mj-media-studio>', async () => {
    const navStub = createNavigationServiceStub();
    const customProvider = createGraphQLProviderStub('user-1');
    (customProvider as unknown as { GetEntityObject: ReturnType<typeof vi.fn> }).GetEntityObject = vi
      .fn()
      .mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Artifact Versions') {
          return {
            ID: 'ver-img-1',
            ArtifactID: 'prod-img-1',
            VersionNumber: 1,
            Name: 'Hero Visual v1',
            Content: JSON.stringify({
              SpecVersion: '1.0',
              ProjectID: 'prod-img-1',
              MediaKind: 'image',
              Title: 'Hero Visual',
              TimebaseTicksPerSecond: 1000,
              SourcesById: {},
              DataBindingsById: {},
              RenditionsById: {},
              Image: {
                CreativeBrief: {
                  Objective: 'Launch hero visual',
                  Audience: 'Leadership',
                  Subject: 'Data studio skyline',
                  StylePreset: 'editorial',
                  AspectRatio: '16:9',
                  OutputFormat: 'png',
                },
                IterationsById: {},
                VariantsById: {},
                RegionAnnotations: {},
              },
            }),
            Load: vi.fn().mockResolvedValue(true),
          };
        }
        return { Load: vi.fn().mockResolvedValue(true) };
      });

    const permStub = {
      Provider: null,
      GetReadableArtifactsFilter: vi.fn().mockResolvedValue("UserID = 'user-1'"),
      GetUserPermissions: vi.fn().mockResolvedValue({
        canRead: true,
        canEdit: true,
        canShare: true,
      }),
    };

    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Artifacts') {
          return {
            Success: true,
            Results: [
              {
                ID: 'prod-vid-1',
                Name: 'Q4 Keynote Video',
                TypeID: VIDEO_PRODUCTION_ARTIFACT_TYPE_ID,
                Type: 'Video Production',
                __mj_UpdatedAt: new Date('2026-04-16T12:00:00Z'),
              },
              {
                ID: 'prod-aud-1',
                Name: 'Weekly Executive Audio Briefing',
                TypeID: AUDIO_PRODUCTION_ARTIFACT_TYPE_ID,
                Type: 'Audio Production',
                __mj_UpdatedAt: new Date('2026-04-15T12:00:00Z'),
              },
              {
                ID: 'prod-img-1',
                Name: 'Q4 Launch Hero Image',
                TypeID: IMAGE_PRODUCTION_ARTIFACT_TYPE_ID,
                Type: 'Image Production',
                __mj_UpdatedAt: new Date('2026-04-14T12:00:00Z'),
              },
            ],
          };
        }
        if (params.EntityName === 'MJ: Artifact Versions') {
          return {
            Success: true,
            Results: [
              { ID: 'ver-vid-1', ArtifactID: 'prod-vid-1', VersionNumber: 1 },
              { ID: 'ver-aud-1', ArtifactID: 'prod-aud-1', VersionNumber: 1 },
              { ID: 'ver-img-1', ArtifactID: 'prod-img-1', VersionNumber: 1 },
            ],
          };
        }
        return { Success: true, Results: [] };
      }),
      RunViews: vi.fn().mockResolvedValue([
        { Success: true, Results: [] },
        { Success: true, Results: [] },
      ]),
    } as unknown as RunView);

    const fixture = renderComponentFixture(VideoStudioProductionsResourceComponent, {
      inputs: { Provider: customProvider },
      providers: [
        { provide: NavigationService, useValue: navStub },
        { provide: ArtifactPermissionService, useValue: permStub },
      ],
    });

    await flushAsync();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    expect(instance.AllProductions.map((p) => p.MediaKind)).toEqual(['video', 'audio', 'image']);

    // Verify subtype badges render on each card
    expect(
      query(fixture, '[data-testid="production-card-prod-vid-1"] [data-testid="production-media-kind-badge"]')?.textContent?.trim(),
    ).toBe('Video');
    expect(
      query(fixture, '[data-testid="production-card-prod-aud-1"] [data-testid="production-media-kind-badge"]')?.textContent?.trim(),
    ).toBe('Audio');
    expect(
      query(fixture, '[data-testid="production-card-prod-img-1"] [data-testid="production-media-kind-badge"]')?.textContent?.trim(),
    ).toBe('Image');

    // Filter by Audio Production
    instance.OnFilterValuesChange({
      mediaKind: 'audio',
      archetype: null,
      status: null,
      brandKitId: null,
      companyId: null,
    });
    fixture.detectChanges();
    expect(instance.FilteredProductions.map((p) => p.ID)).toEqual(['prod-aud-1']);

    // Filter by Image Production and open in shared <mj-media-studio>
    instance.OnFilterValuesChange({
      mediaKind: 'image',
      archetype: null,
      status: null,
      brandKitId: null,
      companyId: null,
    });
    fixture.detectChanges();
    expect(instance.FilteredProductions.map((p) => p.ID)).toEqual(['prod-img-1']);

    await instance.SelectProduction(instance.FilteredProductions[0]);
    await flushAsync();
    fixture.detectChanges();

    const studioEl = query(fixture, 'mj-media-studio[data-testid="production-overview-viewer"]');
    expect(studioEl).not.toBeNull();
    expect(query(fixture, '[data-testid="media-studio-image-view"]')).not.toBeNull();

    fixture.destroy();
    vi.restoreAllMocks();
  });

  it('F-1 & F-7: serializes overlapping OnStudioContentCommitted calls with DB max VersionNumber, preserves Configuration, surfaces Save failures, and routes GenerationRequested through slide-in', async () => {
    const navStub = createNavigationServiceStub();
    let highestDbVersion = 3;
    let releaseFirstSave!: () => void;
    const firstSaveGate = new Promise<void>((resolve) => {
      releaseFirstSave = resolve;
    });
    let saveCallCount = 0;
    let failNextSave = false;
    const savedVersions: Array<{
      ArtifactID: string;
      VersionNumber: number;
      Content: string;
      Configuration: string | null;
    }> = [];

    const initialConfig = JSON.stringify({
      suggestions: [{ SuggestionID: 'sug-1', Status: 'Rejected' }],
    });

    const customProvider = createGraphQLProviderStub('user-1');
    (customProvider as unknown as { GetEntityObject: ReturnType<typeof vi.fn> }).GetEntityObject = vi
      .fn()
      .mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Artifact Versions') {
          const rec: {
            ID: string;
            ArtifactID: string;
            VersionNumber: number;
            Name: string;
            UserID: string;
            ContentMode: string;
            Content: string;
            Configuration: string | null;
            LatestResult?: { CompleteMessage: string };
            NewRecord: ReturnType<typeof vi.fn>;
            Load: ReturnType<typeof vi.fn>;
            Save: ReturnType<typeof vi.fn>;
          } = {
            ID: '',
            ArtifactID: 'prod-ser-1',
            VersionNumber: 3,
            Name: 'Serialized Hero',
            UserID: 'user-1',
            ContentMode: 'Text',
            Content: JSON.stringify({
              SpecVersion: '1.0',
              ProjectID: 'prod-ser-1',
              MediaKind: 'image',
              Title: 'Serialized Hero',
              TimebaseTicksPerSecond: 1000,
              SourcesById: {},
              DataBindingsById: {},
              RenditionsById: {},
              Image: {
                CreativeBrief: {
                  Objective: 'Launch hero visual',
                  Audience: 'Leadership',
                  Subject: 'Atrium',
                  StylePreset: 'editorial',
                  AspectRatio: '16:9',
                  OutputFormat: 'png',
                },
                IterationsById: {},
                VariantsById: {},
                RegionAnnotations: {},
              },
            }),
            Configuration: initialConfig,
            NewRecord: vi.fn(),
            Load: vi.fn().mockImplementation(async (id: string) => {
              rec.ID = id;
              return true;
            }),
            Save: vi.fn().mockImplementation(async () => {
              const call = ++saveCallCount;
              if (call === 1) {
                await firstSaveGate;
              }
              if (failNextSave) {
                rec.LatestResult = { CompleteMessage: 'Simulated save rejection' };
                return false;
              }
              rec.ID = `ver-saved-${call}`;
              highestDbVersion = Math.max(highestDbVersion, rec.VersionNumber);
              savedVersions.push({
                ArtifactID: rec.ArtifactID,
                VersionNumber: rec.VersionNumber,
                Content: rec.Content,
                Configuration: rec.Configuration,
              });
              return true;
            }),
          };
          return rec;
        }
        return { Load: vi.fn().mockResolvedValue(true) };
      });

    const permStub = {
      Provider: null,
      GetReadableArtifactsFilter: vi.fn().mockResolvedValue("UserID = 'user-1'"),
      GetUserPermissions: vi.fn().mockResolvedValue({
        canRead: true,
        canEdit: true,
        canShare: true,
      }),
    };

    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockImplementation(async (params: { EntityName: string; MaxRows?: number }) => {
        if (params.EntityName === 'MJ: Artifacts') {
          return {
            Success: true,
            Results: [
              {
                ID: 'prod-ser-1',
                Name: 'Serialized Hero',
                TypeID: IMAGE_PRODUCTION_ARTIFACT_TYPE_ID,
                Type: 'Image Production',
                __mj_UpdatedAt: new Date('2026-04-16T12:00:00Z'),
              },
            ],
          };
        }
        if (params.EntityName === 'MJ: Artifact Versions') {
          return {
            Success: true,
            Results: [{ ID: `ver-db-${highestDbVersion}`, ArtifactID: 'prod-ser-1', VersionNumber: highestDbVersion }],
          };
        }
        return { Success: true, Results: [] };
      }),
      RunViews: vi.fn().mockResolvedValue([
        { Success: true, Results: [] },
        { Success: true, Results: [] },
      ]),
    } as unknown as RunView);

    const fixture = renderComponentFixture(VideoStudioProductionsResourceComponent, {
      inputs: { Provider: customProvider },
      providers: [
        { provide: NavigationService, useValue: navStub },
        { provide: ArtifactPermissionService, useValue: permStub },
      ],
    });

    await flushAsync();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    await instance.SelectProduction(instance.AllProductions[0]);
    await flushAsync();
    fixture.detectChanges();

    // Simulate three overlapping commits while the first save is in flight
    const p1 = instance.OnStudioContentCommitted('{"step":1}');
    const p2 = instance.OnStudioContentCommitted('{"step":2-dropped}');
    const p3 = instance.OnStudioContentCommitted('{"step":3-latest}');

    releaseFirstSave();
    await Promise.all([p1, p2, p3]);

    expect(savedVersions.map((v) => v.VersionNumber)).toEqual([4, 5]);
    expect(savedVersions.map((v) => v.Content)).toEqual(['{"step":1}', '{"step":3-latest}']);
    expect(savedVersions[0].Configuration).toBe(initialConfig);
    expect(savedVersions[1].Configuration).toBe(initialConfig);
    expect(instance.SelectedProduction?.VersionNumber).toBe(5);
    expect(instance.StudioSaveError).toBeNull();

    // Save failure is surfaced visually instead of silently logged
    failNextSave = true;
    await instance.OnStudioContentCommitted('{"step":4-fails}');
    fixture.detectChanges();
    expect(instance.StudioSaveError).toContain('Simulated save rejection');
    expect(query(fixture, '[data-testid="production-save-error"]')?.textContent).toContain(
      'Simulated save rejection',
    );

    // F-7: GenerationRequested routes into the Video Studio slide-in conversation path
    const dispatchSpy = vi.spyOn(instance.StudioSlideIn!, 'DispatchGenerationPrompt');
    instance.OnStudioGenerationRequested({
      ArtifactID: 'prod-ser-1',
      MediaKind: 'image',
      EditMode: 'restyle',
      Prompt: 'Golden hour architectural atrium',
      BrandKitID: 'kit-1',
      IterationID: 'iter-99',
    });
    await flushAsync();
    fixture.detectChanges();
    expect(instance.SlideInState.IsOpen).toBe(true);
    expect(instance.SlideInState.BriefTopic).toBe('Golden hour architectural atrium');
    expect(dispatchSpy).toHaveBeenCalledWith(expect.stringContaining('Golden hour architectural atrium'));
    expect(dispatchSpy.mock.results[0]?.value).toBe(true);

    // Also verify video and audio render requests dispatch modality-specific render prompts
    dispatchSpy.mockClear();
    await instance.OnStudioGenerationRequested({
      ArtifactID: 'prod-ser-1',
      MediaKind: 'video',
      EditMode: 'generate',
      Prompt: 'Render video cut for Q4 Export Outlook',
      IterationID: 'render-vid-1',
    });
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.stringContaining('Render video cut for'),
    );
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.stringContaining('Render video cut for Q4 Export Outlook'),
    );

    dispatchSpy.mockClear();
    await instance.OnStudioGenerationRequested({
      ArtifactID: 'prod-ser-1',
      MediaKind: 'audio',
      EditMode: 'generate',
      Prompt: 'Render audio cut for Weekly Briefing',
      IterationID: 'render-aud-1',
    });
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.stringContaining('Render audio cut for'),
    );

    fixture.destroy();
    vi.restoreAllMocks();
  });

  it('Cycle 4 F-2: delivers structured generation prompt into panel PendingMessage (with conversation) and ComposerDraft (without conversation) when slide-in starts closed', async () => {
    const navStub = createNavigationServiceStub();
    const customProvider = createGraphQLProviderStub('user-1');
    const permStub = {
      Provider: null,
      GetReadableArtifactsFilter: vi.fn().mockResolvedValue("UserID = 'user-1'"),
      GetUserPermissions: vi.fn().mockResolvedValue({
        canRead: true,
        canEdit: true,
        canShare: true,
      }),
    };

    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);

    let activeConversationId: string | null = 'conv-existing-img-1';

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Artifacts') {
          return {
            Success: true,
            Results: [
              {
                ID: 'prod-img-gen-1',
                Name: 'Launch Hero Studio',
                TypeID: IMAGE_PRODUCTION_ARTIFACT_TYPE_ID,
                Type: 'Image Production',
                __mj_UpdatedAt: new Date('2026-04-16T12:00:00Z'),
              },
            ],
          };
        }
        if (params.EntityName === 'MJ: Artifact Versions') {
          return {
            Success: true,
            Results: [{ ID: 'ver-img-gen-1', ArtifactID: 'prod-img-gen-1', VersionNumber: 1 }],
          };
        }
        if (params.EntityName === 'MJ: Conversation Detail Artifacts' && activeConversationId) {
          return { Success: true, Results: [{ ConversationDetailID: 'detail-1' }] };
        }
        if (params.EntityName === 'MJ: Conversation Details' && activeConversationId) {
          return { Success: true, Results: [{ ConversationID: activeConversationId }] };
        }
        return { Success: true, Results: [] };
      }),
      RunViews: vi.fn().mockResolvedValue([
        { Success: true, Results: [] },
        { Success: true, Results: [] },
      ]),
    } as unknown as RunView);

    const fixture = renderComponentFixture(VideoStudioProductionsResourceComponent, {
      inputs: { Provider: customProvider },
      providers: [
        { provide: NavigationService, useValue: navStub },
        { provide: ArtifactPermissionService, useValue: permStub },
      ],
    });

    await flushAsync();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    instance.SlideInState.Reset();
    fixture.detectChanges();

    // Case 1: Image production WITH an existing conversation, starting with slide-in CLOSED
    await instance.SelectProduction(instance.AllProductions[0]);
    await flushAsync();
    fixture.detectChanges();
    expect(instance.SlideInState.IsOpen).toBe(false);
    expect(instance.CopilotPanel).toBeUndefined();
    expect(instance.SelectedProductionConversationId).toBe('conv-existing-img-1');

    instance.OnStudioGenerationRequested({
      ArtifactID: 'prod-img-gen-1',
      MediaKind: 'image',
      EditMode: 'inpaint',
      Prompt: 'Brighten glass skylight reflection',
      NegativePrompt: 'harsh glare',
      SourceVariantID: 'var-1',
      BrandKitID: 'kit-editorial-1',
      IterationID: 'iter-closed-1',
    });
    fixture.detectChanges();

    expect(instance.SlideInState.IsOpen).toBe(true);
    const panelWithConv = fixture.debugElement.query(By.directive(VSCopilotPanelComponent))
      ?.componentInstance as VSCopilotPanelComponent | undefined;
    expect(panelWithConv).toBeDefined();
    expect(panelWithConv!.PendingMessage).toContain('inpaint');
    expect(panelWithConv!.PendingMessage).toContain('Brighten glass skylight reflection');
    expect(panelWithConv!.PendingMessage).toContain('Avoid: harsh glare');
    expect(panelWithConv!.PendingMessage).toContain('Source Variant: var-1');
    expect(panelWithConv!.PendingMessage).toContain('Brand Kit ID: kit-editorial-1');

    // Case 2: Image production WITHOUT a conversation, starting with slide-in CLOSED -> full structured prompt in ComposerDraft
    instance.SlideInState.Reset();
    activeConversationId = null;
    await instance.SelectProduction(instance.AllProductions[0]);
    await flushAsync();
    fixture.detectChanges();
    expect(instance.SlideInState.IsOpen).toBe(false);
    expect(instance.SelectedProductionConversationId).toBeNull();

    instance.OnStudioGenerationRequested({
      ArtifactID: 'prod-img-gen-1',
      MediaKind: 'image',
      EditMode: 'variation',
      Prompt: 'Warm editorial twilight contrast',
      SourceVariantID: 'var-2',
      BrandKitID: 'kit-editorial-2',
      IterationID: 'iter-closed-2',
    });
    fixture.detectChanges();

    expect(instance.SlideInState.IsOpen).toBe(true);
    const panelNewConv = fixture.debugElement.query(By.directive(VSCopilotPanelComponent))
      ?.componentInstance as VSCopilotPanelComponent | undefined;
    expect(panelNewConv).toBeDefined();
    expect(panelNewConv!.ComposerDraft).toContain('variation');
    expect(panelNewConv!.ComposerDraft).toContain('Warm editorial twilight contrast');
    expect(panelNewConv!.ComposerDraft).toContain('Source Variant: var-2');
    expect(panelNewConv!.ComposerDraft).toContain('Brand Kit ID: kit-editorial-2');

    fixture.destroy();
    vi.restoreAllMocks();
  });

  it('Cycle 4 F-7: refuses to overwrite a newer agent version in executeSerializedStudioSave and surfaces reload conflict UI', async () => {
    const navStub = createNavigationServiceStub();
    let dbLatestVersion = 2;
    let dbLatestContent = '{"version":2,"source":"initial"}';
    const saveSpy = vi.fn().mockResolvedValue(true);

    const customProvider = createGraphQLProviderStub('user-1');
    (customProvider as unknown as { GetEntityObject: ReturnType<typeof vi.fn> }).GetEntityObject = vi
      .fn()
      .mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Artifact Versions') {
          const rec = {
            ID: 'ver-c-2',
            ArtifactID: 'prod-conflict-1',
            VersionNumber: 2,
            Name: 'Conflict Hero',
            Content: dbLatestContent,
            Configuration: null,
            NewRecord: vi.fn(),
            Load: vi.fn().mockImplementation(async (id: string) => {
              rec.ID = id;
              rec.VersionNumber = dbLatestVersion;
              rec.Content = dbLatestContent;
              return true;
            }),
            Save: saveSpy,
          };
          return rec;
        }
        return { Load: vi.fn().mockResolvedValue(true) };
      });

    const permStub = {
      Provider: null,
      GetReadableArtifactsFilter: vi.fn().mockResolvedValue("UserID = 'user-1'"),
      GetUserPermissions: vi.fn().mockResolvedValue({
        canRead: true,
        canEdit: true,
        canShare: true,
      }),
    };

    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Artifacts') {
          return {
            Success: true,
            Results: [
              {
                ID: 'prod-conflict-1',
                Name: 'Conflict Hero',
                TypeID: IMAGE_PRODUCTION_ARTIFACT_TYPE_ID,
                Type: 'Image Production',
                __mj_UpdatedAt: new Date('2026-04-16T12:00:00Z'),
              },
            ],
          };
        }
        if (params.EntityName === 'MJ: Artifact Versions') {
          return {
            Success: true,
            Results: [
              {
                ID: `ver-c-${dbLatestVersion}`,
                ArtifactID: 'prod-conflict-1',
                VersionNumber: dbLatestVersion,
                Content: dbLatestContent,
              },
            ],
          };
        }
        return { Success: true, Results: [] };
      }),
      RunViews: vi.fn().mockResolvedValue([
        { Success: true, Results: [] },
        { Success: true, Results: [] },
      ]),
    } as unknown as RunView);

    const fixture = renderComponentFixture(VideoStudioProductionsResourceComponent, {
      inputs: { Provider: customProvider },
      providers: [
        { provide: NavigationService, useValue: navStub },
        { provide: ArtifactPermissionService, useValue: permStub },
      ],
    });

    await flushAsync();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    await instance.SelectProduction(instance.AllProductions[0]);
    await flushAsync();
    fixture.detectChanges();
    expect(instance.SelectedProduction?.VersionNumber).toBe(2);

    // Agent saves v3 in the database while user is editing v2
    dbLatestVersion = 3;
    dbLatestContent = '{"version":3,"source":"agent-generated"}';

    await instance.OnStudioContentCommitted('{"version":2,"source":"stale-user-edit"}');
    fixture.detectChanges();

    expect(saveSpy).not.toHaveBeenCalled();
    expect(instance.SelectedProduction?.VersionNumber).toBe(2);
    expect(instance.StudioSaveConflictVersionNumber).toBe(3);
    expect(instance.StudioSaveError).toContain('v3');
    expect(query(fixture, '[data-testid="production-save-conflict-reload-btn"]')).not.toBeNull();

    fixture.destroy();
    vi.restoreAllMocks();
  });

  it('Cycle 4 F-8: OnStudioPublished awaits pending studioSavePromise, preserves <mj-media-studio> & LastPublishBanner, and lands on the final IsPublished version', async () => {
    const navStub = createNavigationServiceStub();
    let releaseSave!: () => void;
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    const orderLog: string[] = [];

    const initialImageSpec = {
      SpecVersion: '1.0',
      ProjectID: 'prod-pub-1',
      MediaKind: 'image',
      Title: 'Publish Banner Hero',
      TimebaseTicksPerSecond: 1000,
      SourcesById: {},
      DataBindingsById: {},
      RenditionsById: {},
      Image: {
        CreativeBrief: {
          Objective: 'Launch visual',
          Audience: 'Executives',
          Subject: 'Atrium',
          StylePreset: 'editorial',
          AspectRatio: '16:9',
          OutputFormat: 'png',
        },
        IterationsById: {},
        VariantsById: {
          'var-1': {
            VariantID: 'var-1',
            IterationID: 'iter-1',
            FileID: '55555555-5555-4555-8555-555555555588',
            Width: 1920,
            Height: 1080,
            Format: 'png',
            Label: 'Hero A',
            IsSelected: true,
            IsPublished: false,
          },
        },
        RegionAnnotations: {},
      },
    };
    let latestSavedVersion = {
      ID: 'ver-pub-1',
      VersionNumber: 1,
      Content: JSON.stringify(initialImageSpec),
    };

    const customProvider = createGraphQLProviderStub('user-1');
    (customProvider as unknown as { GetEntityObject: ReturnType<typeof vi.fn> }).GetEntityObject = vi
      .fn()
      .mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Artifact Versions') {
          const rec: {
            ID: string;
            ArtifactID: string;
            VersionNumber: number;
            Name: string;
            UserID: string;
            ContentMode: string;
            Content: string;
            Configuration: string | null;
            NewRecord: ReturnType<typeof vi.fn>;
            Load: ReturnType<typeof vi.fn>;
            Save: ReturnType<typeof vi.fn>;
          } = {
            ID: latestSavedVersion.ID,
            ArtifactID: 'prod-pub-1',
            VersionNumber: latestSavedVersion.VersionNumber,
            Name: 'Publish Banner Hero',
            UserID: 'user-1',
            ContentMode: 'Text',
            Content: latestSavedVersion.Content,
            Configuration: null,
            NewRecord: vi.fn(),
            Load: vi.fn().mockImplementation(async () => {
              rec.ID = latestSavedVersion.ID;
              rec.VersionNumber = latestSavedVersion.VersionNumber;
              rec.Content = latestSavedVersion.Content;
              return true;
            }),
            Save: vi.fn().mockImplementation(async () => {
              orderLog.push('save:start');
              await saveGate;
              rec.ID = 'ver-pub-2';
              latestSavedVersion = {
                ID: rec.ID,
                VersionNumber: rec.VersionNumber,
                Content: rec.Content,
              };
              orderLog.push('save:done');
              return true;
            }),
          };
          return rec;
        }
        return { Load: vi.fn().mockResolvedValue(true) };
      });

    const permStub = {
      Provider: null,
      GetReadableArtifactsFilter: vi.fn().mockResolvedValue("UserID = 'user-1'"),
      GetUserPermissions: vi.fn().mockResolvedValue({
        canRead: true,
        canEdit: true,
        canShare: true,
      }),
    };

    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);
    vi.spyOn(GraphQLFileStorageClient.prototype, 'CreateMediaAccessToken').mockResolvedValue({
      Success: true,
      Url: 'https://storage.example/hero-a.png',
    } as Awaited<ReturnType<GraphQLFileStorageClient['CreateMediaAccessToken']>>);
    vi.spyOn(MediaStudioPublishService.prototype, 'PublishMediaCut').mockResolvedValue({
      Success: true,
      ChildArtifactID: 'child-img-1',
      ChildArtifactVersionID: 'child-ver-1',
      ChildVersionNumber: 1,
      TargetKind: 'Image',
      Title: 'Hero A',
    });

    let artifactsListQueries = 0;
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Artifacts') {
          artifactsListQueries++;
          if (artifactsListQueries > 1) {
            orderLog.push('refresh:artifacts');
          }
          return {
            Success: true,
            Results: [
              {
                ID: 'prod-pub-1',
                Name: 'Publish Banner Hero',
                TypeID: IMAGE_PRODUCTION_ARTIFACT_TYPE_ID,
                Type: 'Image Production',
                __mj_UpdatedAt: new Date('2026-04-16T12:00:00Z'),
              },
            ],
          };
        }
        if (params.EntityName === 'MJ: Artifact Versions') {
          return {
            Success: true,
            Results: [
              {
                ID: latestSavedVersion.ID,
                ArtifactID: 'prod-pub-1',
                VersionNumber: latestSavedVersion.VersionNumber,
                Content: latestSavedVersion.Content,
              },
            ],
          };
        }
        return { Success: true, Results: [] };
      }),
      RunViews: vi.fn().mockResolvedValue([
        { Success: true, Results: [] },
        { Success: true, Results: [] },
      ]),
    } as unknown as RunView);

    const fixture = renderComponentFixture(VideoStudioProductionsResourceComponent, {
      inputs: { Provider: customProvider },
      providers: [
        { provide: NavigationService, useValue: navStub },
        { provide: ArtifactPermissionService, useValue: permStub },
      ],
    });

    await flushAsync();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    await instance.SelectProduction(instance.AllProductions[0]);
    await flushAsync();
    fixture.detectChanges();

    const studioElBefore = query(fixture, 'mj-media-studio[data-testid="production-overview-viewer"]');
    expect(studioElBefore).not.toBeNull();
    const studioDebugBefore = fixture.debugElement.query(
      (el) => el.nativeElement === studioElBefore,
    );
    const studioInstanceBefore = studioDebugBefore.componentInstance as {
      LastPublishBanner: string | null;
      PublishMetadata: unknown;
      IsPublishGovernanceVerified: boolean;
      OnPublishConfirmed: (e: { Title: string; Description: string; TargetKind: 'Image' }) => Promise<void>;
    };

    // Drive the REAL MediaStudioComponent.OnPublishConfirmed flow:
    // 1. Sets variant.IsPublished = true & emits ContentCommitted -> starts async studioSavePromise
    // 2. Sets LastPublishBanner and emits Published -> triggers OnStudioPublished immediately
    studioInstanceBefore.PublishMetadata = {
      TargetKind: 'Image',
      DefaultTitle: 'Hero A',
      Audience: 'Executives',
      Sources: [],
      ContainsRestrictedData: false,
      RestrictedDataSummary: 'No restricted data',
      AsOfDate: null,
      EstimatedCost: 0.04,
      RestrictedFields: [],
      HasUnmappedRestrictedSources: false,
      SourceFileID: '55555555-5555-4555-8555-555555555588',
      RenditionID: null,
      RecipeKey: 'image-16x9-png',
      Format: 'png',
      MimeType: 'image/png',
      Width: 1920,
      Height: 1080,
      DurationSeconds: null,
      SizeBytes: null,
    };
    studioInstanceBefore.IsPublishGovernanceVerified = true;

    const onStudioPublishedSpy = vi.spyOn(instance, 'OnStudioPublished');
    await studioInstanceBefore.OnPublishConfirmed({
      Title: 'Hero A',
      Description: '',
      TargetKind: 'Image',
    });
    fixture.detectChanges();

    expect(query(fixture, '[data-testid="media-studio-publish-success"]')?.textContent).toContain(
      'Published "Hero A"',
    );
    expect(onStudioPublishedSpy).toHaveBeenCalledTimes(1);
    const publishRefreshPromise = onStudioPublishedSpy.mock.results[0]?.value as Promise<void>;

    // Refresh MUST wait for studioSavePromise before querying MJ: Artifacts
    await Promise.resolve();
    expect(orderLog).toEqual(['save:start']);

    releaseSave();
    await publishRefreshPromise;
    await flushAsync();
    fixture.detectChanges();

    // Save completed strictly BEFORE refresh ran
    expect(orderLog).toEqual(['save:start', 'save:done', 'refresh:artifacts']);

    // Same <mj-media-studio> DOM node & instance preserved (NOT recreated!) and banner remains visible
    const studioElAfter = query(fixture, 'mj-media-studio[data-testid="production-overview-viewer"]');
    expect(studioElAfter).toBe(studioElBefore);
    expect(query(fixture, '[data-testid="media-studio-publish-success"]')?.textContent).toContain(
      'Published "Hero A"',
    );

    // Final version is v2 containing IsPublished: true (note JSON.stringify uses pretty formatting in SerializeMediaStudioSpec)
    expect(instance.SelectedVersionEntity?.VersionNumber).toBe(2);
    const savedSpecParsed = JSON.parse(instance.SelectedVersionEntity?.Content ?? '{}') as {
      Image?: { VariantsById?: Record<string, { IsPublished?: boolean }> };
    };
    expect(savedSpecParsed.Image?.VariantsById?.['var-1']?.IsPublished).toBe(true);
    expect(instance.SelectedProduction?.VersionNumber).toBe(2);

    fixture.destroy();
    vi.restoreAllMocks();
  });

  it('refreshes and opens a newly created Library production on OnQueryParamsChanged(?production=<id>&produce=1) and pre-populates the copilot brief', async () => {
    const navStub = createNavigationServiceStub();
    const newProdId = '99999999-9999-4999-8999-999999999901';
    const newVerId = '99999999-9999-4999-8999-999999999902';
    const kitId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    let loadCount = 0;

    const newVideoSpec = JSON.stringify({
      SpecVersion: '1.0',
      ProjectID: newProdId,
      Title: 'ICF Member Growth Reel',
      MediaKind: 'video',
      TimebaseTicksPerSecond: 1000,
      BrandKitID: kitId,
      SourcesById: {},
      DataBindingsById: {},
      Video: {
        Status: 'Briefing',
        Brief: {
          OneSentence: 'Highlight 18% membership growth across global chapters in 45 seconds',
          Audience: 'Executive Leadership',
          Purpose: 'Drive chapter summit registrations',
          TargetDurationTicks: 45_000,
          Formats: ['16:9', '9:16'],
          Language: 'en-US',
        },
        SpeakersById: {},
        BeatsById: {},
        NarrationLinesById: {},
        LineMetaById: {},
        AudioTracksById: {},
        CaptionsMode: 'Sidecar',
      },
    });

    const customProvider = createGraphQLProviderStub('user-1');
    (customProvider as unknown as { GetEntityObject: ReturnType<typeof vi.fn> }).GetEntityObject = vi
      .fn()
      .mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Artifact Versions') {
          return {
            ID: newVerId,
            ArtifactID: newProdId,
            VersionNumber: 1,
            Name: 'ICF Member Growth Reel',
            Content: newVideoSpec,
            Configuration: null,
            Load: vi.fn().mockResolvedValue(true),
          };
        }
        return { Load: vi.fn().mockResolvedValue(true) };
      });

    const permStub = {
      Provider: null,
      GetReadableArtifactsFilter: vi.fn().mockResolvedValue("UserID = 'user-1'"),
      GetUserPermissions: vi.fn().mockResolvedValue({
        canRead: true,
        canEdit: true,
        canShare: true,
      }),
    };

    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [
        {
          ID: kitId,
          Name: 'ICF Brand Kit',
          Status: 'Active',
          CompanyID: null,
          Company: null,
          Description: '',
          IsDefault: true,
        },
      ],
    } as unknown as BrandKitEngine);

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Artifacts') {
          loadCount++;
          // First load (cached tab): does NOT yet contain the brand-new Library production
          if (loadCount === 1) {
            return { Success: true, Results: [] };
          }
          // Second load (triggered by OnQueryParamsChanged cache miss): returns the new production
          return {
            Success: true,
            Results: [
              {
                ID: newProdId,
                Name: 'ICF Member Growth Reel',
                Description: 'Highlight 18% membership growth',
                TypeID: VIDEO_PRODUCTION_ARTIFACT_TYPE_ID,
                Type: 'Video Production',
                __mj_UpdatedAt: new Date('2026-12-29T12:00:00Z'),
              },
            ],
          };
        }
        if (params.EntityName === 'MJ: Artifact Versions') {
          return {
            Success: true,
            Results: [{ ID: newVerId, ArtifactID: newProdId, VersionNumber: 1 }],
          };
        }
        return { Success: true, Results: [] };
      }),
      RunViews: vi.fn().mockResolvedValue([
        {
          Success: true,
          Results: [
            { ArtifactVersionID: newVerId, Name: 'status', Value: 'Briefing' },
            { ArtifactVersionID: newVerId, Name: 'brandKitID', Value: kitId },
          ],
        },
        { Success: true, Results: [] },
      ]),
    } as unknown as RunView);

    const fixture = renderComponentFixture(VideoStudioProductionsResourceComponent, {
      inputs: { Provider: customProvider },
      providers: [
        { provide: NavigationService, useValue: navStub },
        { provide: ArtifactPermissionService, useValue: permStub },
      ],
    });

    await flushAsync();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    expect(instance.AllProductions).toHaveLength(0);

    // Simulate navigating from Library "Produce / Iterate in Video Studio" onto a cached Video Studio tab
    (instance as unknown as {
      OnQueryParamsChanged: (p: Record<string, string>, s: 'popstate' | 'deeplink') => void;
    }).OnQueryParamsChanged({ production: newProdId, produce: '1' }, 'deeplink');

    await flushAsync();
    fixture.detectChanges();

    expect(loadCount).toBe(2);
    expect(instance.SelectedProduction?.ID).toBe(newProdId);
    expect(instance.SlideInState.IsOpen).toBe(true);
    expect(instance.SlideInState.BriefTopic).toBe(
      'Highlight 18% membership growth across global chapters in 45 seconds',
    );
    expect(instance.SlideInState.BriefDurationSeconds).toBe(45);
    expect(instance.SlideInState.BriefSelectedFormats).toEqual(['16:9', '9:16']);
    expect(instance.SlideInState.BriefSelectedBrandKit?.Name).toBe('ICF Brand Kit');
    expect(instance.SlideInState.PendingGenerationPrompt).toContain(newProdId);
    expect(instance.SlideInState.PendingGenerationPrompt).toContain('18% membership growth');

    // Verify Produce with AI button is enabled even without a prior conversation
    const produceBtn = query(fixture, '[data-testid="production-iterate-button"]') as HTMLButtonElement;
    expect(produceBtn).not.toBeNull();
    expect(produceBtn.disabled).toBe(false);
    expect(produceBtn.textContent).toContain('Produce with AI');

    fixture.destroy();
    vi.restoreAllMocks();
  });
});

