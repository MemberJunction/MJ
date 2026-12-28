import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, vi } from 'vitest';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { MJStorageMediaPlayerComponent } from './storage-media-player.component';

type StubMediaProvider = IMetadataProvider & {
  ExecuteGQL: ReturnType<typeof vi.fn>;
  CurrentUser?: UserInfo;
};

/**
 * Builds a stub provider whose `ExecuteGQL` returns a scripted `CreateMediaAccessToken`
 * payload keyed by fileId, so the wrapper resolves streaming URLs without any network.
 */
function stubProvider(
  byFileId: Record<string, { Success: boolean; Url?: string; MimeType?: string; Peaks?: number[]; ErrorMessage?: string }>,
): StubMediaProvider {
  const ExecuteGQL = vi.fn(async (_query: string, vars: { fileId: string }) => ({
    CreateMediaAccessToken: byFileId[vars.fileId] ?? { Success: false, ErrorMessage: 'unknown' },
  }));
  return { ExecuteGQL } as Partial<StubMediaProvider> as StubMediaProvider;
}

/** Waits for the component's async ngOnInit/coalesced resolveTracks chain to settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

describe('MJStorageMediaPlayerComponent — streaming-URL resolution', () => {
  it('sets the MediaTrack Url to the authenticated streaming URL and derives audio Kind', async () => {
    const provider = stubProvider({
      'FILE-A': { Success: true, Url: 'http://localhost:4000/media/FILE-A?token=abc', MimeType: 'audio/webm' },
    });
    const fixture = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: { Provider: provider, FileID: 'FILE-A' },
    });
    await flush();

    const tracks = fixture.componentInstance.ResolvedTracks;
    expect(tracks).toHaveLength(1);
    expect(tracks[0].Url).toBe('http://localhost:4000/media/FILE-A?token=abc');
    expect(tracks[0].Kind).toBe('audio');
    expect(tracks[0].MimeType).toBe('audio/webm');
    expect(fixture.componentInstance.AccessError).toBeNull();
  });

  it('derives video Kind from a video MIME type', async () => {
    const provider = stubProvider({
      'FILE-V': { Success: true, Url: 'http://localhost:4000/media/FILE-V?token=xyz', MimeType: 'video/mp4' },
    });
    const fixture = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: { Provider: provider, FileID: 'FILE-V' },
    });
    await flush();

    const tracks = fixture.componentInstance.ResolvedTracks;
    expect(tracks).toHaveLength(1);
    expect(tracks[0].Kind).toBe('video');
  });

  it('surfaces the no-access state when the mint mutation fails for every file', async () => {
    const provider = stubProvider({
      'FILE-X': { Success: false, ErrorMessage: 'You do not have access to this file or it does not exist.' },
    });
    const fixture = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: { Provider: provider, FileID: 'FILE-X' },
    });
    await flush();

    expect(fixture.componentInstance.ResolvedTracks).toHaveLength(0);
    expect(fixture.componentInstance.AccessError).toContain('do not have access');
  });

  it('sets MediaTrack.Peaks from the mutation result so the player skips client-side decode', async () => {
    const provider = stubProvider({
      'FILE-P': {
        Success: true,
        Url: 'http://localhost:4000/media/FILE-P?token=p',
        MimeType: 'audio/wav',
        Peaks: [0, 0.5, 1, 0.25],
      },
    });
    const fixture = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: { Provider: provider, FileID: 'FILE-P' },
    });
    await flush();

    const tracks = fixture.componentInstance.ResolvedTracks;
    expect(tracks).toHaveLength(1);
    expect(tracks[0].Peaks).toEqual([0, 0.5, 1, 0.25]);
  });

  it('leaves MediaTrack.Peaks undefined when the result omits peaks', async () => {
    const provider = stubProvider({
      'FILE-NP': { Success: true, Url: 'http://localhost:4000/media/FILE-NP?token=np', MimeType: 'audio/wav' },
    });
    const fixture = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: { Provider: provider, FileID: 'FILE-NP' },
    });
    await flush();

    const tracks = fixture.componentInstance.ResolvedTracks;
    expect(tracks).toHaveLength(1);
    expect(tracks[0].Peaks).toBeUndefined();
  });

  it('defaults Kind to audio when MimeType is absent', async () => {
    const provider = stubProvider({
      'FILE-N': { Success: true, Url: 'http://localhost:4000/media/FILE-N?token=t' },
    });
    const fixture = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: { Provider: provider, FileID: 'FILE-N' },
    });
    await flush();

    const tracks = fixture.componentInstance.ResolvedTracks;
    expect(tracks).toHaveLength(1);
    expect(tracks[0].Kind).toBe('audio');
  });

  it('sets PosterUrl on the first video track when PosterFileID is set and calls MintMediaAccessUrl once per file', async () => {
    const provider = stubProvider({
      'FILE-V1': { Success: true, Url: 'http://localhost:4000/media/FILE-V1?token=v1', MimeType: 'video/mp4' },
      'FILE-V2': { Success: true, Url: 'http://localhost:4000/media/FILE-V2?token=v2', MimeType: 'video/mp4' },
      'POSTER-1': { Success: true, Url: 'http://localhost:4000/media/POSTER-1?token=p1', MimeType: 'image/png' },
    });
    const fixture = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: { Provider: provider, FileIDs: ['FILE-V1', 'FILE-V2'], PosterFileID: 'POSTER-1' },
    });
    await flush();

    const tracks = fixture.componentInstance.ResolvedTracks;
    expect(tracks).toHaveLength(2);
    expect(tracks[0].PosterUrl).toBe('http://localhost:4000/media/POSTER-1?token=p1');
    expect(tracks[1].PosterUrl).toBeUndefined();

    const executeGql = (provider as unknown as { ExecuteGQL: ReturnType<typeof vi.fn> }).ExecuteGQL;
    expect(executeGql).toHaveBeenCalledTimes(3);
    expect(executeGql.mock.calls.map((c: unknown[]) => (c[1] as { fileId: string }).fileId)).toEqual([
      'FILE-V1',
      'FILE-V2',
      'POSTER-1',
    ]);
  });

  it('reuses a non-expired cached poster URL and re-mints the poster when ExpiresAt has passed or is within the expiry margin (30s away)', async () => {
    let posterMintCount = 0;
    let posterExpiresAt = new Date(Date.now() + 300_000).toISOString();
    const ExecuteGQL = vi.fn(async (_query: string, vars: { fileId: string }) => {
      if (vars.fileId === 'POSTER-1') {
        posterMintCount += 1;
        return {
          CreateMediaAccessToken: {
            Success: true,
            Url: `http://localhost:4000/media/POSTER-1?token=p${posterMintCount}`,
            ExpiresAt: posterExpiresAt,
            MimeType: 'image/png',
          },
        };
      }
      return {
        CreateMediaAccessToken: {
          Success: true,
          Url: `http://localhost:4000/media/${vars.fileId}?token=v`,
          MimeType: 'video/mp4',
        },
      };
    });
    const provider = { ExecuteGQL } as unknown as IMetadataProvider;

    const fixture = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: { Provider: provider, FileID: 'FILE-V1', PosterFileID: 'POSTER-1' },
    });
    await flush();
    expect(fixture.componentInstance.ResolvedTracks[0].PosterUrl).toBe(
      'http://localhost:4000/media/POSTER-1?token=p1',
    );
    expect(posterMintCount).toBe(1);

    // Switching FileID while poster token is still well outside the margin reuses cached poster without re-minting
    fixture.componentInstance.FileID = 'FILE-V2';
    await flush();
    expect(fixture.componentInstance.ResolvedTracks[0].PosterUrl).toBe(
      'http://localhost:4000/media/POSTER-1?token=p1',
    );
    expect(posterMintCount).toBe(1);

    // A cached poster whose ExpiresAt is 30 s away (within the 60 s margin) is re-minted on the next resolve
    posterExpiresAt = new Date(Date.now() + 30_000).toISOString();
    ExecuteGQL.mockImplementation(async (_query: string, vars: { fileId: string }) => {
      if (vars.fileId === 'POSTER-1-SOON') {
        posterMintCount += 1;
        return {
          CreateMediaAccessToken: {
            Success: true,
            Url: `http://localhost:4000/media/POSTER-1-SOON?token=p${posterMintCount}`,
            ExpiresAt: posterExpiresAt,
            MimeType: 'image/png',
          },
        };
      }
      return {
        CreateMediaAccessToken: {
          Success: true,
          Url: `http://localhost:4000/media/${vars.fileId}?token=v`,
          MimeType: 'video/mp4',
        },
      };
    });
    fixture.componentInstance.PosterFileID = 'POSTER-1-SOON';
    await flush();
    expect(fixture.componentInstance.ResolvedTracks[0].PosterUrl).toBe(
      'http://localhost:4000/media/POSTER-1-SOON?token=p2',
    );

    // Next track resolution sees ExpiresAt 30 s away (within margin) and re-mints -> p3
    posterExpiresAt = new Date(Date.now() + 300_000).toISOString();
    fixture.componentInstance.FileID = 'FILE-V3';
    await flush();
    expect(fixture.componentInstance.ResolvedTracks[0].PosterUrl).toBe(
      'http://localhost:4000/media/POSTER-1-SOON?token=p3',
    );
    expect(posterMintCount).toBe(3);
  });

  it('skips CreateMediaAccessToken GraphQL calls when given an ephemeral inline:<uuid> file ID', async () => {
    const provider = stubProvider({
      'FILE-V1': { Success: true, Url: 'http://localhost:4000/media/FILE-V1?token=v1', MimeType: 'video/mp4' },
    });
    const fixture = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: {
        Provider: provider,
        FileID: 'FILE-V1',
        PosterFileID: 'inline:11111111-1111-4111-8111-111111111111',
      },
    });
    await flush();

    const tracks = fixture.componentInstance.ResolvedTracks;
    expect(tracks).toHaveLength(1);
    expect(tracks[0].PosterUrl).toBeUndefined();

    const executeGql = (provider as unknown as { ExecuteGQL: ReturnType<typeof vi.fn> }).ExecuteGQL;
    expect(executeGql).toHaveBeenCalledTimes(1);
    expect(executeGql.mock.calls.map((c: unknown[]) => (c[1] as { fileId: string }).fileId)).toEqual([
      'FILE-V1',
    ]);
  });

  it('mints CaptionsFileID in parallel and attaches CaptionsUrl, CaptionsLang, and CaptionsDefault onto the first video track while skipping inline: IDs', async () => {
    const provider = stubProvider({
      'FILE-V1': { Success: true, Url: 'http://localhost:4000/media/FILE-V1?token=v1', MimeType: 'video/mp4' },
      'CAPTIONS-1': { Success: true, Url: 'http://localhost:4000/media/CAPTIONS-1/captions.vtt?token=c1', MimeType: 'text/vtt' },
    });
    const fixture = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: {
        Provider: provider,
        FileID: 'FILE-V1',
        CaptionsFileID: 'CAPTIONS-1',
        CaptionsLang: 'en-US',
        CaptionsDefault: true,
      },
    });
    await flush();

    const tracks = fixture.componentInstance.ResolvedTracks;
    expect(tracks).toHaveLength(1);
    expect(tracks[0].CaptionsUrl).toBe('http://localhost:4000/media/CAPTIONS-1/captions.vtt?token=c1');
    expect(tracks[0].CaptionsLang).toBe('en-US');
    expect(tracks[0].CaptionsDefault).toBe(true);

    // Reactive CaptionsDefault / CaptionsLang update modifies resolved track WITHOUT re-minting URLs (M9)
    const callCountBeforeMetaChange = provider.ExecuteGQL.mock.calls.length;
    fixture.componentInstance.CaptionsDefault = false;
    fixture.componentInstance.CaptionsLang = 'fr';
    fixture.detectChanges();
    expect(fixture.componentInstance.ResolvedTracks[0].CaptionsDefault).toBe(false);
    expect(fixture.componentInstance.ResolvedTracks[0].CaptionsLang).toBe('fr');
    expect(provider.ExecuteGQL.mock.calls.length).toBe(callCountBeforeMetaChange);

    // Ephemeral inline: captions ID should be skipped cleanly without calling ExecuteGQL
    fixture.componentInstance.CaptionsFileID = 'inline:22222222-2222-4222-8222-222222222222';
    await flush();
    expect(fixture.componentInstance.ResolvedTracks[0].CaptionsUrl).toBeUndefined();
  });

  it('scopes URL caches to Provider identity and bounds caption error recovery to a single independent re-mint without disrupting video playback (H5, H6, M9)', async () => {
    const providerA = stubProvider({
      'FILE-V1': { Success: true, Url: 'http://provider-a/media/FILE-V1?token=a1', MimeType: 'video/mp4' },
      'CAPTIONS-1': { Success: true, Url: 'http://provider-a/media/CAPTIONS-1?token=ca1', MimeType: 'text/vtt' },
    });
    const providerB = stubProvider({
      'FILE-V1': { Success: true, Url: 'http://provider-b/media/FILE-V1?token=b1', MimeType: 'video/mp4' },
      'CAPTIONS-1': { Success: true, Url: 'http://provider-b/media/CAPTIONS-1?token=cb1', MimeType: 'text/vtt' },
    });

    const fixture = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: {
        Provider: providerA,
        FileID: 'FILE-V1',
        CaptionsFileID: 'CAPTIONS-1',
      },
    });
    await flush();
    expect(fixture.componentInstance.ResolvedTracks[0].Url).toBe('http://provider-a/media/FILE-V1?token=a1');

    // H6: 3 caption errors produce at most 1 retry (total 2 caption mints on providerA: initial + 1 retry)
    const execA = providerA.ExecuteGQL;
    const initialCaptionCalls = execA.mock.calls.filter((c: unknown[]) => (c[1] as { fileId: string }).fileId === 'CAPTIONS-1').length;
    expect(initialCaptionCalls).toBe(1);
    fixture.componentInstance.OnPlayerCaptionsError();
    await flush();
    fixture.componentInstance.OnPlayerCaptionsError();
    await flush();
    fixture.componentInstance.OnPlayerCaptionsError();
    await flush();
    const finalCaptionCalls = execA.mock.calls.filter((c: unknown[]) => (c[1] as { fileId: string }).fileId === 'CAPTIONS-1').length;
    expect(finalCaptionCalls).toBe(2);

    // H5: switching Provider invalidates tracks and NEVER reuses providerA's cached URL!
    fixture.componentRef.setInput('Provider', providerB);
    fixture.detectChanges();
    await flush();
    expect(fixture.componentInstance.ResolvedTracks[0].Url).toBe('http://provider-b/media/FILE-V1?token=b1');
    expect(fixture.componentInstance.ResolvedTracks[0].CaptionsUrl).toBe('http://provider-b/media/CAPTIONS-1?token=cb1');
  });

  it('rejects a mint completed after the principal changes on the same Provider, clears IsLoading, and invalidates User A tracks on User B caption update (Round 3 H6 + Round 4 H4)', async () => {
    const provider = {
      CurrentUser: new UserInfo(undefined, { ID: 'A', Name: 'User A', Email: 'a@example.com' }),
      ExecuteGQL: vi.fn(async () => ({
        CreateMediaAccessToken: {
          Success: true,
          Url: `https://stub/video-for-${provider.CurrentUser.ID}`,
          MimeType: 'video/mp4',
        },
      })),
    } as Partial<StubMediaProvider> as StubMediaProvider;

    const fixture = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: { Provider: provider, FileID: 'V' },
    });

    provider.CurrentUser = new UserInfo(undefined, { ID: 'B', Name: 'User B', Email: 'b@example.com' });
    await flush();
    await flush();
    await fixture.whenStable();

    expect(fixture.componentInstance.ResolvedTracks.map((t) => t.Url)).not.toContain('https://stub/video-for-A');
    expect(fixture.componentInstance.ResolvedTracks.map((t) => t.Url)).toEqual(['https://stub/video-for-B']);
    expect(fixture.componentInstance.IsLoading).toBe(false);

    // Part 2 (R4-H4): Playback resolves for user A; switching to user B and updating CaptionsFileID
    // MUST invalidate User A's video URL and re-mint video + captions for User B!
    let activeUserTag = 'A';
    const ExecuteGQL = vi.fn(async (_query: string, vars: { fileId: string }) => ({
      CreateMediaAccessToken: {
        Success: true,
        Url: `https://stub/${vars.fileId}-for-${activeUserTag}`,
        MimeType: vars.fileId.startsWith('CAP') ? 'text/vtt' : 'video/mp4',
      },
    }));
    const userAwareProvider = {
      ExecuteGQL,
      CurrentUser: new UserInfo(undefined, { ID: 'A', Name: 'User A', Email: 'a@example.com' }),
    } as Partial<StubMediaProvider> as StubMediaProvider;

    const fixture2 = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: { Provider: userAwareProvider, FileID: 'VID-1', CaptionsFileID: 'CAP-1' },
    });
    await flush();
    expect(fixture2.componentInstance.ResolvedTracks[0].Url).toBe('https://stub/VID-1-for-A');

    // Principal changes to B on the same provider, then captions update arrives
    activeUserTag = 'B';
    userAwareProvider.CurrentUser = new UserInfo(undefined, { ID: 'B', Name: 'User B', Email: 'b@example.com' });
    fixture2.componentInstance.CaptionsFileID = 'CAP-2';
    await flush();

    expect(fixture2.componentInstance.ResolvedTracks[0].Url).toBe('https://stub/VID-1-for-B');
    expect(fixture2.componentInstance.ResolvedTracks[0].CaptionsUrl).toBe('https://stub/CAP-2-for-B');

    // Part 2b (R6-H3): In-place principal switch with NO other input changes MUST clear User B's src on CD and re-resolve for User C!
    fixture2.changeDetectorRef.markForCheck();
    fixture2.detectChanges();
    await fixture2.whenStable();
    activeUserTag = 'C0';
    userAwareProvider.CurrentUser = new UserInfo(undefined, { ID: 'C0', Name: 'User C0', Email: 'c0@example.com' });
    fixture2.changeDetectorRef.markForCheck();
    fixture2.detectChanges();
    await flush();
    await flush();
    fixture2.detectChanges();
    expect(fixture2.nativeElement.querySelector('video')?.getAttribute('src')).not.toBe('https://stub/VID-1-for-B');
    expect(fixture2.componentInstance.ResolvedTracks[0].Url).toBe('https://stub/VID-1-for-C0');

    // Part 3 (R5-H4 + R6-M3): Switching principal DURING an auxiliary captions mint clears prior primary video URL and resolves for User C!
    let resolveDelayedCap:
      | ((val: { CreateMediaAccessToken: { Success: boolean; Url: string; MimeType: string } }) => void)
      | null = null;
    ExecuteGQL.mockImplementationOnce(
      () =>
        new Promise<{ CreateMediaAccessToken: { Success: boolean; Url: string; MimeType: string } }>((resolve) => {
          resolveDelayedCap = resolve;
        }),
    );
    fixture2.componentInstance.CaptionsFileID = 'CAP-3';
    await Promise.resolve();
    activeUserTag = 'C';
    userAwareProvider.CurrentUser = new UserInfo(undefined, { ID: 'C', Name: 'User C', Email: 'c@example.com' });
    resolveDelayedCap!({
      CreateMediaAccessToken: { Success: true, Url: 'https://stub/CAP-3-for-B', MimeType: 'text/vtt' },
    });
    await flush();
    await flush();
    expect(fixture2.componentInstance.ResolvedTracks[0].Url).toBe('https://stub/VID-1-for-C');

    // Part 4 (R5-H4): Switching principal and updating ONLY CaptionsLang clears stale tracks and resolves for User D (never empty)!
    activeUserTag = 'D';
    userAwareProvider.CurrentUser = new UserInfo(undefined, { ID: 'D', Name: 'User D', Email: 'd@example.com' });
    fixture2.componentInstance.CaptionsLang = 'es';
    await flush();
    expect(fixture2.componentInstance.ResolvedTracks[0].Url).toBe('https://stub/VID-1-for-D');
    expect(fixture2.componentInstance.ResolvedTracks[0].CaptionsLang).toBe('es');

    // Part 5 (R6-H3): During initial resolution, switching principal and updating CaptionsLang restarts resolution for User E (never empty)!
    let resolveInitialForD:
      | ((val: { CreateMediaAccessToken: { Success: boolean; Url: string; MimeType: string } }) => void)
      | null = null;
    const initExec = vi.fn(async (_query: string, vars: { fileId: string }) => ({
      CreateMediaAccessToken: {
        Success: true,
        Url: `https://stub/${vars.fileId}-for-${activeUserTag}`,
        MimeType: 'video/mp4',
      },
    }));
    initExec.mockImplementationOnce(
      () =>
        new Promise<{ CreateMediaAccessToken: { Success: boolean; Url: string; MimeType: string } }>((resolve) => {
          resolveInitialForD = resolve;
        }),
    );
    activeUserTag = 'D';
    const initProvider = {
      ExecuteGQL: initExec,
      CurrentUser: new UserInfo(undefined, { ID: 'D', Name: 'User D', Email: 'd@example.com' }),
    } as Partial<StubMediaProvider> as StubMediaProvider;
    const fixture3 = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: { Provider: initProvider, FileID: 'VID-INIT' },
    });
    activeUserTag = 'E';
    initProvider.CurrentUser = new UserInfo(undefined, { ID: 'E', Name: 'User E', Email: 'e@example.com' });
    fixture3.componentInstance.CaptionsLang = 'de';
    resolveInitialForD!({
      CreateMediaAccessToken: { Success: true, Url: 'https://stub/VID-INIT-for-D', MimeType: 'video/mp4' },
    });
    await flush();
    await flush();
    expect(fixture3.componentInstance.ResolvedTracks[0]?.Url).toBe('https://stub/VID-INIT-for-E');

    // Part 6 (R7-M1): Switching principal during initial resolution with ONLY change detection (no input changes)
    // MUST restart resolution for User F instead of leaving the player permanently empty!
    let resolveInitialForE:
      | ((val: { CreateMediaAccessToken: { Success: boolean; Url: string; MimeType: string } }) => void)
      | null = null;
    initExec.mockImplementationOnce(
      () =>
        new Promise<{ CreateMediaAccessToken: { Success: boolean; Url: string; MimeType: string } }>((resolve) => {
          resolveInitialForE = resolve;
        }),
    );
    activeUserTag = 'E';
    const initProvider2 = {
      ExecuteGQL: initExec,
      CurrentUser: new UserInfo(undefined, { ID: 'E', Name: 'User E', Email: 'e@example.com' }),
    } as Partial<StubMediaProvider> as StubMediaProvider;
    const fixture4 = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: { Provider: initProvider2, FileID: 'VID-INIT-2' },
    });
    activeUserTag = 'F';
    initProvider2.CurrentUser = new UserInfo(undefined, { ID: 'F', Name: 'User F', Email: 'f@example.com' });
    fixture4.changeDetectorRef.markForCheck();
    fixture4.detectChanges();
    resolveInitialForE!({
      CreateMediaAccessToken: { Success: true, Url: 'https://stub/VID-INIT-2-for-E', MimeType: 'video/mp4' },
    });
    await flush();
    await flush();
    expect(fixture4.componentInstance.ResolvedTracks[0]?.Url).toBe('https://stub/VID-INIT-2-for-F');

    // Part 7 (R8-M3): Switching principal during initial resolution when the stale response settles
    // BEFORE ngDoCheck() runs MUST still restart resolution for User G (never stranded empty)!
    let resolveInitialForF:
      | ((val: { CreateMediaAccessToken: { Success: boolean; Url: string; MimeType: string } }) => void)
      | null = null;
    initExec.mockImplementationOnce(
      () =>
        new Promise<{ CreateMediaAccessToken: { Success: boolean; Url: string; MimeType: string } }>((resolve) => {
          resolveInitialForF = resolve;
        }),
    );
    activeUserTag = 'F';
    const initProvider3 = {
      ExecuteGQL: initExec,
      CurrentUser: new UserInfo(undefined, { ID: 'F', Name: 'User F', Email: 'f@example.com' }),
    } as Partial<StubMediaProvider> as StubMediaProvider;
    const fixture5 = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: { Provider: initProvider3, FileID: 'VID-INIT-3' },
    });
    activeUserTag = 'G';
    initProvider3.CurrentUser = new UserInfo(undefined, { ID: 'G', Name: 'User G', Email: 'g@example.com' });
    // Stale response resolves BEFORE any ngDoCheck / detectChanges runs:
    resolveInitialForF!({
      CreateMediaAccessToken: { Success: true, Url: 'https://stub/VID-INIT-3-for-F', MimeType: 'video/mp4' },
    });
    await flush();
    await flush();
    expect(fixture5.componentInstance.ResolvedTracks[0]?.Url).toBe('https://stub/VID-INIT-3-for-G');

    // Part 8 (R9-M15): A settled access denial for User X MUST recover when principal switches to authorized User Y!
    const denialProvider = {
      CurrentUser: new UserInfo(undefined, { ID: 'X', Name: 'Denied X', Email: 'x@example.com' }),
      ExecuteGQL: vi.fn(async () =>
        denialProvider.CurrentUser.ID === 'X'
          ? { CreateMediaAccessToken: { Success: false, ErrorMessage: 'Access denied' } }
          : { CreateMediaAccessToken: { Success: true, Url: 'https://stub/VID-RECOVER-for-Y', MimeType: 'video/mp4' } },
      ),
    } as Partial<StubMediaProvider> as StubMediaProvider;
    const fixture6 = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: { Provider: denialProvider, FileID: 'VID-RECOVER' },
    });
    await flush();
    expect(fixture6.componentInstance.AccessError).toBe('Access denied');
    denialProvider.CurrentUser = new UserInfo(undefined, { ID: 'Y', Name: 'Allowed Y', Email: 'y@example.com' });
    fixture6.changeDetectorRef.markForCheck();
    fixture6.detectChanges();
    await flush();
    expect(fixture6.componentInstance.AccessError).toBeNull();
    expect(fixture6.componentInstance.ResolvedTracks[0]?.Url).toBe('https://stub/VID-RECOVER-for-Y');

    // Part 9 (R9-M16): Simultaneous FileID + Provider change MUST coalesce and NEVER dispatch new FileID through old Provider!
    const oldExec = vi.fn(async (_q: string, vars: { fileId: string }) => ({
      CreateMediaAccessToken: { Success: true, Url: `https://old/${vars.fileId}`, MimeType: 'video/mp4' },
    }));
    const newExec = vi.fn(async (_q: string, vars: { fileId: string }) => ({
      CreateMediaAccessToken: { Success: true, Url: `https://new/${vars.fileId}`, MimeType: 'video/mp4' },
    }));
    const oldP = { ExecuteGQL: oldExec } as Partial<StubMediaProvider> as StubMediaProvider;
    const newP = { ExecuteGQL: newExec } as Partial<StubMediaProvider> as StubMediaProvider;
    const fixture7 = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: { Provider: oldP, FileID: 'OLD-FILE' },
    });
    await flush();
    oldExec.mockClear();
    fixture7.componentInstance.FileID = 'NEW-SECRET-FILE';
    fixture7.componentInstance.Provider = newP;
    await flush();
    expect(oldExec).not.toHaveBeenCalled();
    expect(newExec).toHaveBeenCalledTimes(1);
    expect(fixture7.componentInstance.ResolvedTracks[0]?.Url).toBe('https://new/NEW-SECRET-FILE');
  });

  it('updates CaptionsFileID in-place without entering loading state or replacing the active video element (Round 3 M9)', async () => {
    const provider = stubProvider({
      'FILE-V1': { Success: true, Url: 'http://localhost:4000/media/FILE-V1?token=v1', MimeType: 'video/mp4' },
      'CAPTIONS-1': { Success: true, Url: 'http://localhost:4000/media/CAPTIONS-1?token=c1', MimeType: 'text/vtt' },
      'CAPTIONS-2': { Success: true, Url: 'http://localhost:4000/media/CAPTIONS-2?token=c2', MimeType: 'text/vtt' },
    });
    const fixture = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: { Provider: provider, FileID: 'FILE-V1', CaptionsFileID: 'CAPTIONS-1' },
    });
    await flush();
    fixture.detectChanges();

    const videoElBefore = fixture.nativeElement.querySelector('video');
    expect(videoElBefore).not.toBeNull();
    expect(fixture.componentInstance.IsLoading).toBe(false);

    fixture.componentInstance.CaptionsFileID = 'CAPTIONS-2';
    // Must stay out of loading branch while refreshing auxiliary captions track
    expect(fixture.componentInstance.IsLoading).toBe(false);
    fixture.detectChanges();
    await flush();
    fixture.detectChanges();

    const videoElAfter = fixture.nativeElement.querySelector('video');
    expect(videoElAfter).toBe(videoElBefore);
    expect(fixture.componentInstance.ResolvedTracks[0].CaptionsUrl).toBe(
      'http://localhost:4000/media/CAPTIONS-2?token=c2',
    );
  });

  it('drops stale captions if CaptionsFileID is cleared mid-resolution, coalesces scope restarts without duplicate mints, and resets recovery state on principal switch (Round 10 M16 + M17 + M18)', async () => {
    // R10-M16: Clearing CaptionsFileID during initial resolution MUST NOT attach the old caption track.
    let resolveVideo!: (val: unknown) => void;
    let resolveCaps!: (val: unknown) => void;
    const provider1 = {
      Entities: [],
      EntityByName: () => undefined,
      CurrentUser: new UserInfo(undefined, { ID: 'user-a', Name: 'User A', Email: 'a@example.com' }),
      ExecuteGQL: vi.fn((_q: string, vars: { fileId: string }) => {
        if (vars.fileId === 'FILE-M16') {
          return new Promise((r) => {
            resolveVideo = r;
          });
        }
        return new Promise((r) => {
          resolveCaps = r;
        });
      }),
    } as Partial<StubMediaProvider> as StubMediaProvider;

    const f1 = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: { Provider: provider1, FileID: 'FILE-M16', CaptionsFileID: 'CAPS-M16' },
    });
    await flush();
    // Clear CaptionsFileID while the initial Promise.all is still in flight:
    f1.componentInstance.CaptionsFileID = null;
    resolveVideo({
      CreateMediaAccessToken: {
        Success: true,
        Url: 'http://localhost:4000/media/FILE-M16?token=v1',
        MimeType: 'video/mp4',
      },
    });
    resolveCaps({
      CreateMediaAccessToken: {
        Success: true,
        Url: 'http://localhost:4000/media/CAPS-M16?token=c1',
        MimeType: 'text/vtt',
      },
    });
    await flush();
    expect(f1.componentInstance.ResolvedTracks).toHaveLength(1);
    expect(f1.componentInstance.ResolvedTracks[0].CaptionsUrl).toBeUndefined();

    // R10-M18: Principal switch resets _resumeAtMs and _mediaErrorRetryCount so next principal starts fresh and can recover!
    f1.componentInstance.OnPlayerMediaError(5321);
    expect(f1.componentInstance.EffectiveStartAtMs).toBe(5321);
    await flush();
    provider1.ExecuteGQL.mockImplementation(async (_q: string, vars: { fileId: string }) => ({
      CreateMediaAccessToken: {
        Success: true,
        Url: `http://localhost:4000/media/${vars.fileId}?u=${provider1.CurrentUser?.ID ?? 'anon'}`,
        MimeType: vars.fileId.startsWith('POSTER') ? 'image/png' : vars.fileId.startsWith('CAPS') ? 'text/vtt' : 'video/mp4',
      },
    }));
    provider1.CurrentUser = new UserInfo(undefined, { ID: 'user-b', Name: 'User B', Email: 'b@example.com' });
    f1.changeDetectorRef.markForCheck();
    f1.detectChanges();
    await flush();
    expect(f1.componentInstance.EffectiveStartAtMs).toBeNull();
    // Next principal gets a fresh error-recovery budget (must trigger a re-mint on its first media error):
    const callsBeforeBError = provider1.ExecuteGQL.mock.calls.length;
    f1.componentInstance.OnPlayerMediaError(1200);
    await flush();
    expect(provider1.ExecuteGQL.mock.calls.length).toBeGreaterThan(callsBeforeBError);

    // R10-M17: Replacing Provider with FileID + PosterFileID + CaptionsFileID mints each URL ONCE (not twice)!
    const provider2 = {
      Entities: [],
      EntityByName: () => undefined,
      CurrentUser: new UserInfo(undefined, { ID: 'user-c', Name: 'User C', Email: 'c@example.com' }),
      ExecuteGQL: vi.fn(async (_q: string, vars: { fileId: string }) => ({
        CreateMediaAccessToken: {
          Success: true,
          Url: `http://localhost:4000/media/${vars.fileId}?p=2`,
          MimeType: vars.fileId.startsWith('POSTER') ? 'image/png' : vars.fileId.startsWith('CAPS') ? 'text/vtt' : 'video/mp4',
        },
      })),
    } as Partial<StubMediaProvider> as StubMediaProvider;

    const f2 = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: {
        Provider: provider1,
        FileID: 'VIDEO-M17',
        PosterFileID: 'POSTER-M17',
        CaptionsFileID: 'CAPS-M17',
      },
    });
    await flush();
    provider2.ExecuteGQL.mockClear();
    f2.componentRef.setInput('Provider', provider2);
    f2.detectChanges();
    await flush();
    expect(provider2.ExecuteGQL).toHaveBeenCalledTimes(3);

    // R11-H10: Switching TenantContext.TenantID on the same provider & user purges prior tenant's tracks and re-mints!
    const tenantUserA = new UserInfo(undefined, { ID: 'user-c', Name: 'User C', Email: 'c@example.com' });
    Object.defineProperty(tenantUserA, 'TenantContext', { value: { TenantID: 'tenant-a' }, configurable: true });
    provider2.CurrentUser = tenantUserA;
    f2.changeDetectorRef.markForCheck();
    f2.detectChanges();
    await flush();
    expect(f2.componentInstance.ResolvedTracks).toHaveLength(1);

    provider2.ExecuteGQL.mockClear();
    const tenantUserB = new UserInfo(undefined, { ID: 'user-c', Name: 'User C', Email: 'c@example.com' });
    Object.defineProperty(tenantUserB, 'TenantContext', { value: { TenantID: 'tenant-b' }, configurable: true });
    provider2.CurrentUser = tenantUserB;
    f2.changeDetectorRef.markForCheck();
    f2.detectChanges();
    await flush();
    expect(provider2.ExecuteGQL).toHaveBeenCalledTimes(3);

    // R11-M13: A stale media error delivered right after principal switch (before CD) MUST NOT
    // carry over prior resume position (5321ms) or consume the next principal's retry allowance!
    const userD = new UserInfo(undefined, { ID: 'user-d', Name: 'User D', Email: 'd@example.com' });
    provider2.CurrentUser = userD;
    // Deliver stale error from tenantUserB BEFORE change detection runs:
    f2.componentInstance.OnPlayerMediaError(5321);
    await flush();
    expect(f2.componentInstance.EffectiveStartAtMs).toBeNull();
    // User D still has their full recovery budget for their own first media error:
    const callsBeforeUserDError = provider2.ExecuteGQL.mock.calls.length;
    f2.componentInstance.OnPlayerMediaError(1500);
    await flush();
    expect(f2.componentInstance.EffectiveStartAtMs).toBe(1500);
    expect(provider2.ExecuteGQL.mock.calls.length).toBeGreaterThan(callsBeforeUserDError);
  });

  it('invalidates clean OnPush views immediately on ApplicationRef.tick() after principal change (Round 12 H5)', async () => {
    const p = stubProvider({
      VID: {
        Success: true,
        Url: 'https://stub/VID-for-A',
        MimeType: 'video/mp4',
      },
    });
    p.CurrentUser = new UserInfo(undefined, { ID: 'user-a' });
    const f = renderComponentFixture(MJStorageMediaPlayerComponent, {
      inputs: { Provider: p, FileID: 'VID' },
    });
    await flush();
    f.detectChanges();
    await f.whenStable();
    expect(f.nativeElement.querySelector('video')?.getAttribute('src')).toBe('https://stub/VID-for-A');

    p.ExecuteGQL.mockResolvedValue({
      CreateMediaAccessToken: { Success: false },
    });
    p.CurrentUser = new UserInfo(undefined, { ID: 'user-b' });
    TestBed.inject(ApplicationRef).tick();
    await flush();
    await f.whenStable();

    expect(f.nativeElement.querySelector('video')?.getAttribute('src')).not.toBe('https://stub/VID-for-A');
  });
});


