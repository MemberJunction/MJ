import { Component, EventEmitter, Input, Output } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IMetadataProvider } from '@memberjunction/core';
import { MJArtifactVersionEntity } from '@memberjunction/core-entities';
import { GraphQLDataProvider, GraphQLProviderConfigData } from '@memberjunction/graphql-dataprovider';
import { Click, RenderComponentFixture, Query } from '@memberjunction/ng-test-utils';
import {
  BuildPreVerifiedFrozenSnapshotsMap,
  DescribeGuestShareError,
  type PreVerifiedFrozenSnapshotEntry,
  PublicArtifactGuestComponent,
  PublicArtifactGuestShareResult,
  SanitizeGuestConfigurationJson,
} from './public-artifact-guest.component';

@Component({
  standalone: false,
  selector: 'mj-artifact-type-plugin-viewer',
  template: `
    <div
      class="stub-plugin-viewer"
      [attr.data-type]="ArtifactTypeName"
      [attr.data-driver-class]="DriverClass ?? ''"
      [attr.data-readonly]="readonly ? 'true' : 'false'"
      [attr.data-version-id]="artifactVersion?.ID ?? ''"
      [attr.data-artifact-id]="artifactVersion?.ArtifactID ?? ''"
      [attr.data-has-provider]="Provider ? 'true' : 'false'"
      [attr.data-guest-mode]="GuestSnapshotMode ? 'true' : 'false'"
    ></div>
  `,
})
class StubArtifactTypePluginViewerComponent {
  @Input() public artifactVersion: MJArtifactVersionEntity | null = null;
  @Input() public ArtifactTypeName = '';
  @Input() public DriverClass?: string;
  @Input() public PreVerifiedFrozenSnapshots: Record<string, PreVerifiedFrozenSnapshotEntry> | null = null;
  @Input() public GuestSnapshotMode = false;
  @Input() public readonly = false;
  @Input() public Provider: IMetadataProvider | null = null;
  @Input() public height = '100%';
  @Output() public PluginLoaded = new EventEmitter<void>();
}

function makeValidSharePayload(overrides: Partial<PublicArtifactGuestShareResult> = {}): PublicArtifactGuestShareResult {
  return {
    Success: true,
    Valid: true,
    ArtifactID: 'art-100',
    ArtifactName: 'Q4 Strategy',
    Title: 'Q4 Executive Strategy',
    ArtifactTypeName: 'Markdown Document',
    DriverClass: 'MarkdownArtifactViewerPlugin',
    VersionID: 'ver-100',
    VersionNumber: 3,
    Content: '# Q4 Strategy\n\nAll revenue targets aligned.',
    Configuration: JSON.stringify({
      theme: 'light',
      apiKey: 'secret-should-be-stripped',
      tokenHash: 'hash-should-be-stripped',
    }),
    ExpiresAt: '2027-01-15T00:00:00.000Z',
    Label: 'Board Preview',
    ShareMode: 'Frozen',
    ReadOnly: true,
    ...overrides,
  };
}

function makeMockGraphQLProvider(
  resolveResult: PublicArtifactGuestShareResult | null | Error,
): GraphQLDataProvider & { ExecuteGQL: ReturnType<typeof vi.fn> } {
  const provider = Object.create(GraphQLDataProvider.prototype) as GraphQLDataProvider & {
    ExecuteGQL: ReturnType<typeof vi.fn>;
  };
  provider.ExecuteGQL = vi.fn(async () => {
    if (resolveResult instanceof Error) {
      throw resolveResult;
    }
    return {
      ResolveGuestArtifactSnapshot: resolveResult,
    };
  });
  return provider;
}

const guestStream = 'https://media.example.org/mj/media/b8d50b55-d7e7-454b-adfe-452e82206209?token=transient';

function mediaFixture(kind: NonNullable<PublicArtifactGuestShareResult['MediaKind']>, stream: string | null = guestStream) {
  const provider = Object.create(GraphQLDataProvider.prototype) as GraphQLDataProvider;
  const config = new GraphQLProviderConfigData('', 'https://graphql.example.org/graphql', '', async () => '');
  config.MJAPIURL = 'https://media.example.org/mj';
  Object.defineProperty(provider, 'ConfigData', { value: config });
  const snapshot = makeValidSharePayload({
    HasGuestMedia: true, MediaKind: kind, ArtifactTypeName: kind,
    Content: null, Configuration: null, DriverClass: null,
  });
  const request = vi.fn(async (query: string) => query.includes('MintGuestMediaAccessToken')
    ? { MintGuestMediaAccessToken: { Success: !!stream, Url: stream } }
    : { ResolveGuestArtifactSnapshot: { ...snapshot } });
  provider.ExecuteGQL = request;
  return { provider, request, snapshot };
}

async function settle(fixture: ComponentFixture<PublicArtifactGuestComponent>): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
    fixture.detectChanges();
  }
}

async function renderGuestPage(options: {
  queryParamMap?: Record<string, string>;
  provider?: IMetadataProvider;
  viewerFallbackOnly?: boolean;
}): Promise<ComponentFixture<PublicArtifactGuestComponent>> {
  const querySnapshot = {
    get: (k: string) => options.queryParamMap?.[k] ?? null,
  };
  const queryParamMapSubject = new BehaviorSubject(querySnapshot);

  const fixture = RenderComponentFixture(PublicArtifactGuestComponent, {
    declarations: [PublicArtifactGuestComponent, StubArtifactTypePluginViewerComponent],
    providers: [
      {
        provide: ActivatedRoute,
        useValue: {
          queryParamMap: queryParamMapSubject.asObservable(),
          snapshot: {
            queryParamMap: querySnapshot,
          },
        },
      },
    ],
    inputs: {
      ViewerFallbackOnly: options.viewerFallbackOnly ?? false,
      ...(options.provider ? { Provider: options.provider } : {}),
    },
  });

  await settle(fixture);
  return fixture;
}

describe('PublicArtifactGuestComponent (Magic Link resource-share guest route)', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('invite-bound native media', () => {
    beforeEach(() => {
      // jsdom has no playback engine. Observe both browser teardown calls.
      vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
      vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    });

    it.each([['Image', 'img'], ['Video', 'video'], ['Audio', 'audio']] as const)(
      'mounts %s from the zero-argument grant, without a plugin or persisted URL',
      async (kind, tag) => {
        const { provider, request } = mediaFixture(kind);
        const fixture = await renderGuestPage({ provider });
        expect(request).toHaveBeenCalledTimes(2);
        expect(request).toHaveBeenNthCalledWith(1, expect.stringMatching(/HasGuestMedia\s+MediaKind/), {});
        expect(request).toHaveBeenNthCalledWith(2, expect.stringMatching(/mutation MintGuestMediaAccessToken\s*\{\s*MintGuestMediaAccessToken\s*\{/), {});
        const native = Query(fixture, '.guest-media ' + tag)!;
        expect(native.getAttribute('src')).toBe(guestStream);
        expect(native.getAttribute(tag === 'img' ? 'alt' : 'aria-label')).toBe('Q4 Executive Strategy');
        if (tag !== 'img') expect(native.hasAttribute('controls')).toBe(true);
        if (tag === 'video') expect(native.hasAttribute('playsinline')).toBe(true);
        expect(Query(fixture, '.stub-plugin-viewer')).toBeNull();
        expect(fixture.componentInstance.GuestArtifactVersion).toBeNull();
        expect(JSON.stringify(fixture.componentInstance.Payload)).not.toContain('transient');
        fixture.destroy();
        expect(native.hasAttribute('src')).toBe(false);
        if (tag !== 'img') {
          expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
          expect(HTMLMediaElement.prototype.load).toHaveBeenCalled();
        }
      },
    );

    it.each(['REVOKED', 'EXPIRED'])('shows %s on initial load without requesting a player', async code => {
      const { provider, request, snapshot } = mediaFixture('Video');
      Object.assign(snapshot, { Success: false, Valid: false, ErrorCode: code });
      const fixture = await renderGuestPage({ provider });
      expect(request).toHaveBeenCalledTimes(1);
      expect(fixture.componentInstance.ErrorCode).toBe(code);
      expect(Query(fixture, '.guest-media')).toBeNull();
    });

    it.each(['REVOKED', 'EXPIRED'])('clears the player, verifies once and reports %s on stream failure', async code => {
      const { provider, request, snapshot } = mediaFixture('Audio');
      const fixture = await renderGuestPage({ provider });
      Object.assign(snapshot, { Success: false, Valid: false, ErrorCode: code });
      const audio = Query(fixture, 'audio')!;
      audio.dispatchEvent(new Event('error'));
      await settle(fixture);
      expect(request).toHaveBeenCalledTimes(3);
      expect(audio.hasAttribute('src')).toBe(false);
      expect(Query(fixture, '.guest-media')).toBeNull();
      expect(fixture.componentInstance.GuestMedia).toBeNull();
      expect(fixture.componentInstance.ErrorCode).toBe(code);
      expect(Query(fixture, '.guest-error-title')?.textContent?.toUpperCase()).toContain(code);
    });

    it('handles revocation between verification and token issuance', async () => {
      const { provider, request, snapshot } = mediaFixture('Video', null);
      request.mockResolvedValueOnce({ ResolveGuestArtifactSnapshot: { ...snapshot } });
      Object.assign(snapshot, { Success: false, Valid: false, ErrorCode: 'REVOKED' });
      const fixture = await renderGuestPage({ provider });
      await settle(fixture);
      expect(fixture.componentInstance.ErrorCode).toBe('REVOKED');
      expect(Query(fixture, 'video')).toBeNull();
    });

    it('ignores a late grant after a newer verification has revoked access', async () => {
      const { provider, request, snapshot } = mediaFixture('Video');
      let issue!: () => void;
      const pending = new Promise<void>(resolve => { issue = resolve; });
      request.mockResolvedValueOnce({ ResolveGuestArtifactSnapshot: { ...snapshot } });
      request.mockImplementationOnce(async () => {
        await pending;
        return { MintGuestMediaAccessToken: { Success: true, Url: guestStream } };
      });
      const fixture = await renderGuestPage({ provider });
      expect(request).toHaveBeenCalledTimes(2);
      Object.assign(snapshot, { Success: false, Valid: false, ErrorCode: 'REVOKED' });
      await fixture.componentInstance.LoadGuestShare();
      issue();
      await settle(fixture);
      expect(fixture.componentInstance.ErrorCode).toBe('REVOKED');
      expect(fixture.componentInstance.GuestMedia).toBeNull();
      expect(Query(fixture, 'video')).toBeNull();
    });

    it('rejects an unapproved storage URL and never copies it into the error banner', async () => {
      const { provider, request } = mediaFixture('Image', 'https://storage.example.org/raw?key=private');
      const fixture = await renderGuestPage({ provider });
      await settle(fixture);
      expect(fixture.componentInstance.ErrorCode).toBe('MEDIA_UNAVAILABLE');
      expect(request).toHaveBeenCalledTimes(3);
      expect((fixture.nativeElement as HTMLElement).innerHTML).not.toContain('storage.example.org');
      expect(Query(fixture, 'img')).toBeNull();
    });

    it('does not loop when the file fails despite the invite remaining valid', async () => {
      const { provider, request } = mediaFixture('Image');
      const fixture = await renderGuestPage({ provider });
      Query(fixture, 'img')!.dispatchEvent(new Event('error'));
      await settle(fixture);
      expect(request).toHaveBeenCalledTimes(3);
      expect(fixture.componentInstance.ErrorCode).toBe('MEDIA_UNAVAILABLE');
      Click(fixture, '.guest-error-actions button');
      await settle(fixture);
      expect(request).toHaveBeenCalledTimes(5);
      expect(Query(fixture, 'img')?.getAttribute('src')).toBe(guestStream);
    });
  });

  it('strips residual secret keys via SanitizeGuestConfigurationJson', () => {
    const cleaned = SanitizeGuestConfigurationJson(
      JSON.stringify({
        slideTheme: 'executive',
        apiKey: 'sk-123',
        __mj_guestLinks: [{ id: '1' }],
        accessToken: 'tok-xyz',
        credentials: { user: 'x' },
      }),
    );

    expect(JSON.parse(cleaned)).toEqual({ slideTheme: 'executive' });
    expect(SanitizeGuestConfigurationJson('not-json')).toBe('');
    expect(SanitizeGuestConfigurationJson('[1,2,3]')).toBe('');
  });

  it('maps EXPIRED, REVOKED, CONSUMED, ACCESS_DENIED, FROZEN_REQUIRED, and RATE_LIMITED error codes cleanly', () => {
    expect(DescribeGuestShareError('EXPIRED').title).toContain('Expired');
    expect(DescribeGuestShareError('REVOKED').title).toContain('Revoked');
    expect(DescribeGuestShareError('CONSUMED').title).toContain('Limit Reached');
    expect(DescribeGuestShareError('ACCESS_DENIED').title).toContain('Guest Session Required');
    expect(DescribeGuestShareError('FROZEN_REQUIRED').title).toContain('Frozen');
    expect(DescribeGuestShareError('RATE_LIMITED').title).toContain('Too Many');
    expect(DescribeGuestShareError('INVALID_TOKEN').title).toContain('Invalid');
  });

  it.each(['Markdown Document', 'Presentation', 'Excel Spreadsheet'] as const)(
    'resolves frozen snapshot via Magic-Link-authenticated ResolveGuestArtifactSnapshot query for %s',
    async (artifactType) => {
      const gqlProvider = makeMockGraphQLProvider(
        makeValidSharePayload({
          ArtifactTypeName: artifactType,
          Content: artifactType === 'Presentation' ? '{"slides":[]}' : 'content',
        }),
      );

      const fixture = await renderGuestPage({
        provider: gqlProvider,
      });

      expect(gqlProvider.ExecuteGQL).toHaveBeenCalledWith(
        expect.stringContaining('ResolveGuestArtifactSnapshot'),
        {},
      );
      expect(fixture.componentInstance.ErrorMessage).toBe('');
      expect(fixture.componentInstance.GuestArtifactVersion?.ID).toBe('ver-100');
      expect(fixture.componentInstance.GuestArtifactVersion?.ArtifactID).toBe('');
      const sanitizedConfig = JSON.parse(fixture.componentInstance.GuestArtifactVersion?.Configuration || '{}');
      expect(sanitizedConfig).toEqual({ theme: 'light' });

      const viewer = Query(fixture, '.stub-plugin-viewer');
      expect(viewer).not.toBeNull();
      expect(viewer?.getAttribute('data-has-provider')).toBe('false');
      expect(viewer?.getAttribute('data-artifact-id')).toBe('');
      expect(viewer?.getAttribute('data-driver-class')).toBe('MarkdownArtifactViewerPlugin');
      expect(viewer?.getAttribute('data-type')).toBe(artifactType);
      expect(viewer?.getAttribute('data-readonly')).toBe('true');
      expect(viewer?.getAttribute('data-guest-mode')).toBe('true');
      expect((fixture.nativeElement as HTMLElement).textContent).toContain('Q4 Executive Strategy');
      expect((fixture.nativeElement as HTMLElement).textContent).toContain('Frozen');
    },
  );

  it('renders EXPIRED banner immediately from ?mlError=expired without calling GraphQL', async () => {
    const gqlProvider = makeMockGraphQLProvider(makeValidSharePayload());

    const expiredFixture = await renderGuestPage({
      queryParamMap: { mlError: 'expired' },
      provider: gqlProvider,
    });

    expect(gqlProvider.ExecuteGQL).not.toHaveBeenCalled();
    const banner = Query(expiredFixture, '.guest-error-banner');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('Guest Share Link Expired');
    expect(Query(expiredFixture, '.stub-plugin-viewer')).toBeNull();
  });

  it('renders REVOKED banner immediately from ?mlError=revoked', async () => {
    const viaQueryFixture = await renderGuestPage({
      queryParamMap: { mlError: 'revoked' },
    });
    const viaQueryBanner = Query(viaQueryFixture, '.guest-error-banner');
    expect(viaQueryBanner?.textContent).toContain('Guest Share Link Revoked');
  });

  it('renders REVOKED banner when GraphQL ResolveGuestArtifactSnapshot returns REVOKED', async () => {
    const gqlProvider = makeMockGraphQLProvider({
      Success: false,
      Valid: false,
      ErrorCode: 'REVOKED',
      ErrorMessage: 'Owner revoked this link.',
      ShareMode: 'Frozen',
      ReadOnly: true,
    });
    const viaGqlFixture = await renderGuestPage({ provider: gqlProvider });
    const viaGqlBanner = Query(viaGqlFixture, '.guest-error-banner');
    expect(viaGqlBanner?.textContent).toContain('Guest Share Link Revoked');
    expect(viaGqlBanner?.textContent).toContain('Owner revoked this link.');
  });

  it('shows Guest Session Required banner when GraphQL returns null snapshot', async () => {
    const nullResultProvider = makeMockGraphQLProvider(null);
    const nullFixture = await renderGuestPage({ provider: nullResultProvider });
    expect(Query(nullFixture, '.guest-error-banner')?.textContent).toContain('Guest Session Required');
    expect(Query(nullFixture, '.guest-error-banner')?.textContent).toContain('Magic Link guest session');
  });

  it('shows Guest Session Required banner when GraphQL rejects with unauthorized error', async () => {
    const unauthProvider = makeMockGraphQLProvider(new Error('401 Unauthorized: invalid token'));
    const unauthFixture = await renderGuestPage({ provider: unauthProvider });
    expect(unauthFixture.componentInstance.ErrorCode).toBe('ACCESS_DENIED');
    expect(Query(unauthFixture, '.guest-error-banner')?.textContent).toContain('Guest Session Required');
  });

  it('renders sanitized fallback text when ViewerFallbackOnly is enabled', async () => {
    const gqlProvider = makeMockGraphQLProvider(
      makeValidSharePayload({
        Content: '# Frozen Markdown Snapshot',
      }),
    );

    const fixture = await renderGuestPage({
      provider: gqlProvider,
      viewerFallbackOnly: true,
    });

    const fallback = Query(fixture, '.guest-fallback-content');
    expect(fallback?.textContent).toContain('# Frozen Markdown Snapshot');
  });

  it('passes DriverClass and PreVerifiedFrozenSnapshots for safe artifact types while failing closed on unverified snapshots', async () => {
    const gqlProvider = makeMockGraphQLProvider(
      makeValidSharePayload({
        ArtifactTypeName: 'Code',
        DriverClass: 'CodeArtifactViewerPlugin',
        Title: 'SQL Migration Preview',
        FrozenProvenance: [
          {
            TargetType: 'DocumentBlock',
            TargetID: 'blk-verified',
            BlockID: 'blk-verified',
            SnapshotVerified: true,
            FrozenByUserName: 'Alice Reviewer',
            FrozenAt: '2026-11-15T12:00:00Z',
          },
          {
            TargetType: 'LiveTable',
            TargetID: 'tbl-tampered',
            LiveTableID: 'tbl-tampered',
            SnapshotVerified: false,
            FrozenByUserName: 'Mallory',
            FrozenAt: '2026-11-15T12:05:00Z',
          },
        ],
      }),
    );

    const fixture = await renderGuestPage({
      provider: gqlProvider,
    });

    const viewer = Query(fixture, '.stub-plugin-viewer');
    expect(viewer?.getAttribute('data-type')).toBe('Code');
    expect(viewer?.getAttribute('data-driver-class')).toBe('CodeArtifactViewerPlugin');
    expect(viewer?.getAttribute('data-has-provider')).toBe('false');

    const map = fixture.componentInstance.PreVerifiedFrozenSnapshots;
    expect(map?.['blk-verified']).toEqual({
      Verified: true,
      FrozenByUserName: 'Alice Reviewer',
      FrozenAt: '2026-11-15T12:00:00Z',
    });
    expect(map?.['tbl-tampered']?.Verified).toBe(false);
    expect(BuildPreVerifiedFrozenSnapshotsMap([])).toBeNull();
  });

  it('waits on cold load until GraphQLDataProvider.Instance populates ConfigData URL & Token before resolving', async () => {
    const singletonMock = Object.create(GraphQLDataProvider.prototype) as GraphQLDataProvider & {
      ConfigData: GraphQLProviderConfigData;
      ExecuteGQL: ReturnType<typeof vi.fn>;
    };
    const initialConfig = new GraphQLProviderConfigData('', '', '', async () => '');
    Object.defineProperty(singletonMock, 'ConfigData', {
      value: initialConfig,
      writable: true,
      configurable: true,
    });
    singletonMock.ExecuteGQL = vi.fn(async () => ({
      ResolveGuestArtifactSnapshot: makeValidSharePayload({ Title: 'Delayed Cold Load Snapshot' }),
    }));
    vi.spyOn(GraphQLDataProvider, 'Instance', 'get').mockReturnValue(singletonMock);

    const fixture = await renderGuestPage({});
    // Before auth initialization finishes ConfigData.Token, ExecuteGQL must not fire prematurely
    expect(singletonMock.ExecuteGQL).not.toHaveBeenCalled();
    expect(fixture.componentInstance.IsLoading).toBe(true);

    // Simulate WorkspaceInitializer setting ConfigData URL & Bearer token asynchronously
    singletonMock.ConfigData = new GraphQLProviderConfigData(
      'ml-jwt-cold',
      'https://api.example.org/graphql',
      '',
      async () => '',
    );
    await new Promise((resolve) => setTimeout(resolve, 90));
    await settle(fixture);

    expect(singletonMock.ExecuteGQL).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.IsLoading).toBe(false);
    expect(fixture.componentInstance.ErrorMessage).toBe('');
    expect(fixture.componentInstance.DisplayTitle).toBe('Delayed Cold Load Snapshot');
  });

  it('clears mj_magic_link_token from sessionStorage when Sign In link is clicked', async () => {
    window.sessionStorage.setItem('mj_magic_link_token', 'stale-guest-jwt');
    const gqlProvider = makeMockGraphQLProvider(makeValidSharePayload());
    const fixture = await renderGuestPage({ provider: gqlProvider });

    const signInLink = Query(fixture, '.guest-signin-link') as HTMLAnchorElement | null;
    expect(signInLink).not.toBeNull();
    signInLink?.addEventListener('click', (e) => e.preventDefault());
    signInLink?.click();

    expect(window.sessionStorage.getItem('mj_magic_link_token')).toBeNull();
  });
});

it('M01 maps independently approved directives and retains duplicate denials', () => {
  const provenance = { TargetType: 'SlideRegion', TargetID: 'r', SlideID: 's', RegionID: 'r',
    SnapshotVerified: true, FrozenByUserName: 'Owner', FrozenAt: '2026-01-01' } as const;
  const result = BuildPreVerifiedFrozenSnapshotsMap([
    { ...provenance, BlockID: 'a' }, { ...provenance, BlockID: 'b' },
    { ...provenance, BlockID: 'b', SnapshotVerified: false },
  ]);
  expect(result?.['s:r:a']?.Verified).toBe(true);
  expect(result?.['s:r:b']?.Verified).toBe(false);
});
