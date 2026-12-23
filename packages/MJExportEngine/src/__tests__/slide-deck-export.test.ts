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
import { BuildPrintableSlideDeckHtml, BuildSlideDeckPptx } from '../slide-deck-export';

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
    expect(html).toContain('@page { size: 16in 9in; margin: 0; }');
    expect(html).toContain('Speaker Notes:');
  });

  it('shows the block title and LiveBlockNote for a live block without results, and keeps frozen rows', () => {
    const html = BuildPrintableSlideDeckHtml(buildDeck(), noResults, { LiveBlockNote: LIVE_NOTE });
    expect(html).toContain('Open Opportunities');
    expect(html).toContain(LIVE_NOTE);
    expect(html).not.toContain('Artifact / Block ID: blk-live-opps');
    expect(html).toContain('Saved Member Row');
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

    const html = BuildPrintableSlideDeckHtml(deck, noResults, {
      ContextUser: viewer,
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
      Provider: emptyProvider,
    });

    expect(html).toContain('Frozen snapshot restricted.');
    expect(html).not.toContain('Saved Member Row');
  });
});
