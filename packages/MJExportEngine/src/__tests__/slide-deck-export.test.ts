import { describe, it, expect, vi } from 'vitest';
import {
  BuildBlockIdentityBinding,
  ComputeFrozenSnapshotHash,
  SlideDeckEngine,
  SpreadsheetEngine,
  type DocumentBlockExecutionResult,
  type DocumentBlockSpec,
  type FrozenBlockSnapshot,
  type SlideDeckPptxExportOptions,
  type SlideDeckSpec,
  type SlideRegionSpec,
} from '@memberjunction/core-entities';
import { EncodeRgbaToPng } from '../diagram-png-encoder.js';
import { BuildPrintableSlideDeckHtml, BuildSlideDeckPptx, BuildSlideDeckPptxAsync } from '../slide-deck-export';

const LIVE_NOTE = 'Open the presentation in MJ Explorer to see live data.';

const liveBlock: DocumentBlockSpec = {
  BlockID: 'blk-live-opps',
  Kind: 'EntityView',
  Mode: 'Live',
  Title: 'Open Opportunities',
  EntityName: 'Opportunities',
};

const frozenBlock: DocumentBlockSpec = {
  BlockID: 'blk-frozen-members',
  Kind: 'EntityView',
  Mode: 'Frozen',
  Title: 'Member Snapshot',
  EntityName: 'Members',
  FrozenSnapshot: {
    FrozenAt: '2026-11-01T00:00:00.000Z',
    FrozenByUserID: 'user-1',
    FrozenByUserName: 'Alice',
    Columns: [{ Name: 'Name', DisplayName: 'Member Name', Type: 'nvarchar' }],
    Rows: [{ Name: 'Saved Member Row' }],
    TotalRowCount: 1,
  },
};

function blockRegion(regionId: string, block: DocumentBlockSpec): SlideRegionSpec {
  return { RegionID: regionId, Label: block.Title ?? regionId, Kind: 'mj-block', MarkdownContent: '', BlockSpec: block };
}

/** The default deck, with its third slide holding one live block and one frozen block. */
function buildDeck(): SlideDeckSpec {
  const deck = SlideDeckEngine.Instance.CreateDefaultDeck('Board Deck', 'deck-server-1');
  const slides = deck.Slides.map((slide, idx) =>
    idx === 2 ? { ...slide, Regions: [blockRegion('live', liveBlock), blockRegion('frozen', frozenBlock)] } : slide,
  );
  return { ...deck, Slides: slides };
}

function slideXml(bytes: Uint8Array, slideNumber: number): string {
  const entry = SpreadsheetEngine.Instance.ExtractZipArchive(bytes).get(`ppt/slides/slide${slideNumber}.xml`);
  return entry ? new TextDecoder('utf-8').decode(entry) : '';
}

const noResults = new Map<string, DocumentBlockExecutionResult>();

describe('BuildSlideDeckPptx', () => {
  it('makes a .pptx archive with the deck title and frozen live results', () => {
    const results = new Map<string, DocumentBlockExecutionResult>([
      [
        'blk-live-opps',
        {
          Success: true,
          BlockID: 'blk-live-opps',
          Kind: 'EntityView',
          Mode: 'Live',
          Columns: [{ Name: 'Name', DisplayName: 'Opportunity', Type: 'nvarchar' }],
          Rows: [{ Name: 'Renewal Deal' }],
          TotalRowCount: 1,
        },
      ],
    ]);
    const pkg = BuildSlideDeckPptx(buildDeck(), results, { ExportedBy: { ID: 'user-1', Name: 'Alice' } });
    expect(pkg.Bytes[0]).toBe(0x50);
    expect(pkg.Bytes[1]).toBe(0x4b);
    expect(pkg.SlideCount).toBe(3);
    expect(pkg.FrozenBlockCount).toBe(2);
    expect(slideXml(pkg.Bytes, 1)).toContain('Board Deck');
    expect(slideXml(pkg.Bytes, 3)).toContain('Renewal Deal');
  });

  it('shows the block title and LiveBlockNote for a live block without results', () => {
    const pkg = BuildSlideDeckPptx(buildDeck(), noResults, { LiveBlockNote: LIVE_NOTE });
    const xml = slideXml(pkg.Bytes, 3);
    expect(xml).toContain('Open Opportunities');
    expect(xml).toContain(LIVE_NOTE);
    expect(xml).not.toContain('EntityView • Live');
  });

  it('keeps the live block placeholder when LiveBlockNote is not set', () => {
    const pkg = BuildSlideDeckPptx(buildDeck(), noResults);
    const xml = slideXml(pkg.Bytes, 3);
    expect(xml).toContain('EntityView • Live');
    expect(xml).not.toContain(LIVE_NOTE);
  });

  it('forwards ContextUser, Provider, and HostArtifactID so frozen entity snapshot rows render in .pptx', () => {
    vi.stubEnv('MJ_FROZEN_BLOCK_HMAC_SECRET', 'test-hmac-secret-at-least-32-bytes-long-012345');
    const spy = vi.spyOn(SlideDeckEngine.Instance, 'ExportDeckToPptxBytes');
    const contextUser = { ID: 'user-1', Name: 'Alice', Email: 'alice@example.com', UserRoles: [{ Role: 'UI', RoleID: 'role-ui' }] } as unknown as NonNullable<SlideDeckPptxExportOptions['ContextUser']>;
    const membersEntity = {
      Name: 'Members',
      Fields: [{ Name: 'Name', DisplayName: 'Member Name', GetUserPermissions: () => ({ CanRead: true }) }],
      GetUserPermisions: () => ({ CanRead: true }),
      GetUserPermissions: () => ({ CanRead: true }),
    };
    const provider = {
      Entities: [membersEntity],
      EntityByName: (name: string) => (name === 'Members' ? membersEntity : undefined),
    } as unknown as NonNullable<SlideDeckPptxExportOptions['Provider']>;
    try {
      const signedSnapBase: FrozenBlockSnapshot = {
        ...frozenBlock.FrozenSnapshot!,
        EntityName: 'Members',
        SecurityWarningAcknowledged: true,
        Binding: BuildBlockIdentityBinding(frozenBlock, 'art-1'),
      };
      const signedBlock: DocumentBlockSpec = {
        ...frozenBlock,
        FrozenSnapshot: {
          ...signedSnapBase,
          SnapshotContentHash: ComputeFrozenSnapshotHash(signedSnapBase),
        },
      };
      const deck = buildDeck();
      deck.Slides[2] = { ...deck.Slides[2], Regions: [blockRegion('frozen', signedBlock)] };
      const restrictedPkg = BuildSlideDeckPptx(deck, noResults);
      expect(slideXml(restrictedPkg.Bytes, 3)).toContain('Frozen snapshot restricted');

      const pkg = BuildSlideDeckPptx(deck, noResults, {
        ContextUser: contextUser,
        Provider: provider,
        HostArtifactID: 'art-1',
      });
      expect(spy).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({
          ContextUser: contextUser,
          Provider: provider,
          HostArtifactID: 'art-1',
        }),
      );
      const xml = slideXml(pkg.Bytes, 3);
      expect(xml).toContain('Saved Member Row');
      expect(xml).not.toContain('Frozen snapshot restricted');
    } finally {
      spy.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('keeps one native picture across both export passes', () => {
    const deck = buildDeck();
    deck.Slides[0].Regions = [{
      RegionID: 'photo', Label: 'Photo', MarkdownContent: '', Kind: 'image',
      ImageUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    }];
    const xml = slideXml(BuildSlideDeckPptx(deck, noResults).Bytes, 1);
    expect(xml.match(/<p:pic>/g)).toHaveLength(1);
    expect(xml).not.toContain('Source:');
  });

  it('skips an inline PNG image with invalid base64 without failing the .pptx export', () => {
    const deck = buildDeck();
    deck.Slides[0] = {
      ...deck.Slides[0],
      Regions: [{ RegionID: 'bad-img', Label: 'Broken', Kind: 'image', MarkdownContent: '', ImageUrl: 'data:image/png;base64,a' }],
    };
    const pkg = BuildSlideDeckPptx(deck, noResults);
    expect(pkg.Bytes[0]).toBe(0x50);
    expect(pkg.Bytes[1]).toBe(0x4b);
  });
});

describe('BuildPrintableSlideDeckHtml', () => {
  it('makes a complete printable HTML document with print CSS and speaker notes', () => {
    const html = BuildPrintableSlideDeckHtml(buildDeck(), noResults, { IncludeSpeakerNotes: true });
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('<title>Board Deck</title>');
    expect(html).toContain('960pt 540pt');
    expect(html).toContain('mj-slide-scene');
    expect(html).toContain(buildDeck().Slides[0].SpeakerNotes);
  });

  it('shows the LiveBlockNote and withholds unverified frozen rows and presenter notes by default', () => {
    const html = BuildPrintableSlideDeckHtml(buildDeck(), noResults, { LiveBlockNote: LIVE_NOTE });
    expect(html).toContain('Open Opportunities');
    expect(html).toContain(LIVE_NOTE);
    expect(html).not.toContain('Artifact / Block ID: blk-live-opps');
    expect(html).not.toContain('Saved Member Row');
    expect(html).not.toContain(buildDeck().Slides[0].SpeakerNotes);
  });

  it('handles a frozen block with missing Columns without throwing', () => {
    const deck = buildDeck();
    const brokenFrozenBlock: DocumentBlockSpec = {
      ...frozenBlock,
      FrozenSnapshot: { ...frozenBlock.FrozenSnapshot!, Columns: undefined as never },
    };
    deck.Slides[2] = { ...deck.Slides[2], Regions: [blockRegion('broken', brokenFrozenBlock)] };
    const html = BuildPrintableSlideDeckHtml(deck, noResults);
    expect(html).toContain('Member Snapshot');
  });

  it('projects frozen entity snapshots for the viewer in printable HTML and omits restricted fields', () => {
    const restrictedBlock: DocumentBlockSpec = {
      ...frozenBlock,
      FrozenSnapshot: {
        ...frozenBlock.FrozenSnapshot!,
        EntityName: 'Members',
        Columns: [
          { Name: 'Name', DisplayName: 'Member Name', Type: 'nvarchar' },
          { Name: 'SecretCode', DisplayName: 'Secret Code', Type: 'nvarchar' },
        ],
        Rows: [{ Name: 'Saved Member Row', SecretCode: 'TOP-SECRET-42' }],
        SecurityWarningAcknowledged: true,
      },
    };
    const deck = buildDeck();
    deck.Slides[2] = { ...deck.Slides[2], Regions: [blockRegion('frozen', restrictedBlock)] };
    const viewer = { ID: 'user-ui', Name: 'Viewer', UserRoles: [{ Role: 'UI', RoleID: 'role-ui' }] } as unknown as NonNullable<SlideDeckPptxExportOptions['ContextUser']>;
    const membersEntity = {
      Name: 'Members',
      FieldLevelSecurityApplies: true,
      EffectiveReadFieldSecurityApplies: true,
      GetDeniedReadFields: () => new Set(['SecretCode']),
      GetEffectiveDeniedReadFields: () => new Set(['SecretCode']),
      Fields: [
        { Name: 'Name', DisplayName: 'Member Name', GetUserPermissions: () => ({ CanRead: true }) },
        { Name: 'SecretCode', DisplayName: 'Secret Code', GetUserPermissions: () => ({ CanRead: false }) },
      ],
      GetUserPermisions: () => ({ CanRead: true }),
      GetUserPermissions: () => ({ CanRead: true }),
    };
    const provider = {
      Entities: [membersEntity],
      EntityByName: (name: string) => (name === 'Members' ? membersEntity : undefined),
    } as unknown as NonNullable<SlideDeckPptxExportOptions['Provider']>;

    deck.Slides[2].Regions[0].MarkdownContent = ':::mj-block\n' + JSON.stringify(restrictedBlock) + '\n:::';
    const pkg = BuildSlideDeckPptx(deck, noResults, {
      ContextUser: viewer, Provider: provider, VerifiedBlockIds: new Set([`${deck.Slides[2].SlideID}:frozen:${frozenBlock.BlockID}`])
    });
    expect(JSON.stringify(pkg.FrozenDeck)).not.toContain('TOP-SECRET-42');
    expect(JSON.stringify(pkg.FrozenDeck)).toContain('Saved Member Row');
    const html = BuildPrintableSlideDeckHtml(deck, noResults, {
      ContextUser: viewer,
      VerifiedBlockIds: new Set([`${deck.Slides[2].SlideID}:frozen:${frozenBlock.BlockID}`]),
      Provider: provider,
    });

    expect(html).toContain('Saved Member Row');
    expect(html).not.toContain('TOP-SECRET-42');
    expect(html).not.toContain('Secret Code');
  });

  it('writes restricted note and omits saved rows when frozen snapshot projection is refused in printable HTML', () => {
    const unknownBlock: DocumentBlockSpec = {
      ...frozenBlock,
      EntityName: 'UnknownEntity',
      FrozenSnapshot: {
        ...frozenBlock.FrozenSnapshot!,
        EntityName: 'UnknownEntity',
        Columns: [{ Name: 'Name', DisplayName: 'Member Name', Type: 'nvarchar' }],
        Rows: [{ Name: 'Saved Member Row' }],
        SecurityWarningAcknowledged: true,
      },
    };
    const deck = buildDeck();
    deck.Slides[2] = { ...deck.Slides[2], Regions: [blockRegion('frozen', unknownBlock)] };
    const viewer = { ID: 'user-ui', Name: 'Viewer', UserRoles: [{ Role: 'UI', RoleID: 'role-ui' }] } as unknown as NonNullable<SlideDeckPptxExportOptions['ContextUser']>;
    const emptyProvider = {
      Entities: [],
      EntityByName: () => undefined,
    } as unknown as NonNullable<SlideDeckPptxExportOptions['Provider']>;

    const html = BuildPrintableSlideDeckHtml(deck, noResults, {
      ContextUser: viewer,
      VerifiedBlockIds: new Set([`${deck.Slides[2].SlideID}:frozen:${frozenBlock.BlockID}`]),
      Provider: emptyProvider,
    });

    expect(html).toContain('Frozen snapshot restricted');
    expect(html).not.toContain('Saved Member Row');
  });
});

describe('prepared export decisions', () => {
  const live: DocumentBlockExecutionResult = {
    BlockID: liveBlock.BlockID, Kind: liveBlock.Kind, Mode: 'Live', Success: true,
    Columns: [{ Name: 'Name', DisplayName: 'Opportunity', Type: 'nvarchar' }],
    Rows: [{ Name: 'HOST_SENTINEL' }], TotalRowCount: 1
  };
  const host = { HostArtifactID: 'host', VerifiedSnapshotKeys: new Set<string>() };

  it('H10 binds a fresh live result to the host for both print and native export', () => {
    const results = new Map([[live.BlockID, live]]);
    expect(BuildPrintableSlideDeckHtml(buildDeck(), results, host)).toContain('HOST_SENTINEL');
    const pkg = BuildSlideDeckPptx(buildDeck(), results, host);
    expect(slideXml(pkg.Bytes, 3)).toContain('HOST_SENTINEL');
    expect(pkg.FrozenDeck.Slides[2].Regions[0].BlockSpec?.FrozenSnapshot?.Binding?.ArtifactID).toBe('host');
    expect(host.VerifiedSnapshotKeys.size).toBe(0);
  });

  it('H10 applies the same host decision to a whiteboard raster exactly once', () => {
    const deck = buildDeck();
    const block: DocumentBlockSpec = { BlockID: 'drawing', Kind: 'Artifact', Mode: 'Live', ArtifactID: 'board' };
    deck.Slides[2].Regions = [blockRegion('drawing', block)];
    const results = new Map([[block.BlockID, { ...live, ...block, ArtifactType: 'Whiteboard' }]]);
    const pkg = BuildSlideDeckPptx(deck, results, {
      ...host, RasterizedImagesByBlockId: new Map([[block.BlockID, new Uint8Array([137,80,78,71,13,10,26,10])]])
    });
    expect(slideXml(pkg.Bytes, 3).match(/<p:pic>/g)).toHaveLength(1);
  });

  it('H16 removes unverified structured and serialized snapshots from FrozenDeck', () => {
    const deck = buildDeck();
    deck.Slides[2].Regions[1].MarkdownContent = 'Before\n:::mj-block\n' + JSON.stringify(frozenBlock) + '\n:::\nAfter';
    const pkg = BuildSlideDeckPptx(deck, noResults);
    expect(JSON.stringify(pkg.FrozenDeck)).not.toContain('Saved Member Row');
    expect(pkg.FrozenDeck.Slides[2].Regions[1].MarkdownContent).toContain('After');
  });

  it('C02 refuses ambiguous live IDs and explicit denials during preparation', () => {
    const deck = buildDeck();
    deck.Slides[1].Regions = [blockRegion('live', liveBlock)];
    const key = `${deck.Slides[2].SlideID}:live:${live.BlockID}`;
    const results = new Map<string, DocumentBlockExecutionResult>([[live.BlockID, live], [key, {
      ...live, FrozenMetadata: { FrozenAt: '', FrozenByUserID: '', FrozenByUserName: '', SnapshotVerified: false }
    }]]);
    expect(BuildPrintableSlideDeckHtml(deck, results)).not.toContain('HOST_SENTINEL');
    expect(JSON.stringify(BuildSlideDeckPptx(deck, results).FrozenDeck)).not.toContain('HOST_SENTINEL');
  });
});

it('M03 reports unresolved remote assets in synchronous exports', () => {
  const deck = buildDeck();
  deck.Slides = [SlideDeckEngine.Instance.CreateSlide('FullBleedImage')];
  deck.Slides[0].Regions[0].ImageUrl = 'https://cdn.example/photo';
  deck.Theme.LogoVariants = { ForDarkSurface: 'https://cdn.example/logo' };
  expect(BuildSlideDeckPptx(deck, noResults).Warnings).toHaveLength(2);
});

it('M03 resolves approved photos and logo variants and reports denied assets', async () => {
  const deck = buildDeck();
  deck.Slides = [SlideDeckEngine.Instance.CreateSlide('FullBleedImage')];
  deck.Slides[0].Regions[0].ImageUrl = 'https://cdn.example/photo';
  deck.Theme.LogoVariants = { ForDarkSurface: 'https://cdn.example/logo', ForLightSurface: 'https://other.example/logo' };
  const png = new Uint8Array(EncodeRgbaToPng(1, 1, new Uint8Array([1, 2, 3, 255])));
  const load = vi.fn(async () => new Response(png));
  const result = await BuildSlideDeckPptxAsync(deck, noResults, {
    ApproveAssetUrl: url => new URL(url).origin === 'https://cdn.example', AssetFetchImpl: load,
  });
  expect(load).toHaveBeenCalledTimes(2);
  expect(result.Warnings).toHaveLength(1);
  expect(result.FrozenDeck.Theme.LogoVariants?.ForDarkSurface).toMatch(/^data:image/);
  expect(slideXml(result.Bytes, 1)).toContain('<p:pic>');
});

it('M07 rejects a truncated PNG download instead of embedding a native picture', async () => {
  const deck = buildDeck();
  deck.Slides = [SlideDeckEngine.Instance.CreateSlide('FullBleedImage')];
  deck.Slides[0].Regions[0].ImageUrl = 'https://cdn.example/photo';
  const result = await BuildSlideDeckPptxAsync(deck, noResults, {
    ApproveAssetUrl: () => true,
    AssetFetchImpl: async () => new Response(new Uint8Array([137,80,78,71,13,10,26,10,1])),
  });
  expect(result.Warnings).toHaveLength(1);
  expect(result.Warnings?.[0]).toContain('Could not embed image');
  expect(result.FrozenDeck.Slides[0].Regions[0].ImageUrl).toBeUndefined();
  expect(slideXml(result.Bytes, 1)).not.toContain('<p:pic>');
});
