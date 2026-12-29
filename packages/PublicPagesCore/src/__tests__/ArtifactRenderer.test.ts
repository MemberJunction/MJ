import { describe, expect, it } from 'vitest';
import { RenderArtifactModel, type ArtifactRenderModel, type ArtifactTableRenderSpec } from '../index.js';

const url = '/pages/_media/00000000-0000-4000-8000-000000000001/block';
const approved = { Audience: 'Public', Verified: true } as const;
const image = { Kind: 'Image', Url: url, ContentType: 'image/png', AltText: 'A < B' } as const;
const table: ArtifactTableRenderSpec = { Headers: ['<header>', 'Formula'], Rows: [['<b>secret</b>', '=SUM(2,2)']] };
const doc: ArtifactRenderModel = {
    ...approved, Kind: 'Document', Title: 'Private <label>', CapturedAt: '2026-01-01', Sections: [
        { Kind: 'Html', Html: '<p onclick="x">Safe</p><script>active()</script><img src="https://external.example.org/t">' },
        { Kind: 'Markdown', Markdown: '**Important**' }, { Kind: 'Table', Table: table }
    ]
};

describe('static artifact renderer', () => {
    it('sanitizes HTML and Markdown and renders projected tables as text only', () => {
        const { Html } = RenderArtifactModel(doc);
        expect(Html).toContain('<p>Safe</p>');
        expect(Html).toContain('<strong>Important</strong>');
        expect(Html).not.toMatch(/onclick|active\(|external\.example|<script|Private/);
        const sheet = RenderArtifactModel({ ...approved, Kind: 'Sheet', Tables: [table] });
        for (const output of [Html, sheet.Html]) {
            expect(output).toContain('&lt;header&gt;');
            expect(output).toContain('&lt;b&gt;secret&lt;/b&gt;');
            expect(output).toContain('=SUM(2,2)');
        }
    });
    it.each(['Image', 'Whiteboard', 'Diagram'] as const)('isolates %s in a lazy image', Kind => {
        const rendered = RenderArtifactModel({ ...approved, Kind, Media: { ...image, ContentType: 'image/svg+xml' } });
        expect(rendered.Html).toContain(`<img src="${url}" alt="A &lt; B" loading="lazy" decoding="async">`);
        expect(rendered.Html).not.toContain('<svg');
    });
    it.each(['Video', 'Audio'] as const)('keeps %s autoplay opt-in and always muted', Kind => {
        const tag = Kind.toLowerCase();
        const Media = { Kind, Url: url, ContentType: tag + '/mp4' };
        const defaults = RenderArtifactModel({ ...approved, Kind, Media });
        expect(defaults.HasMedia).toBe(true);
        expect(defaults.Html).toContain('<' + tag);
        expect(defaults.Html).toContain(' controls');
        expect(defaults.Html).not.toMatch(/ autoplay| loop/);
        const configured = RenderArtifactModel({ ...approved, Kind, Media, MediaPlayback: { AutoplayMuted: true, Loop: true, ShowControls: false } });
        expect(configured.Html).toContain('playsinline autoplay muted loop');
        expect(configured.Html).not.toContain(' controls');
        expect(configured.Html).toContain(`<source src="${url}" type="${tag}/mp4">`);
    });
    it('reports rendered slides and media, constraining coordinates and source types', () => {
        const rendered = RenderArtifactModel({
            ...approved, Kind: 'Slides', Slides: [{ Items: [
                { Kind: 'Media', Media: { ...image, Url: url + '?asset=hero' }, X: 5, Y: 15, Width: 60, Height: 50 },
                { Kind: 'Html', Html: 'bad item', X: NaN, Y: 10, Width: 50, Height: 30 }
            ] }]
        });
        expect(rendered).toMatchObject({ HasSlides: true, HasMedia: true });
        expect(rendered.Html).toContain('left:5%;top:15%');
        expect(rendered.Html).toContain('?asset=hero');
        expect(rendered.Html).not.toContain('bad item');
    });
    it('propagates per-instance playback to media inside document sections', () => {
        const { Html } = RenderArtifactModel({ ...approved, Kind: 'Document', MediaPlayback: { AutoplayMuted: true },
            Sections: [{ Kind: 'Media', Media: { Kind: 'Video', Url: url, ContentType: 'video/mp4' } }] },
            { Audience: 'Public', ArtifactID: 'source', VersionID: 'version', MediaPlayback: { Loop: true, ShowControls: false } });
        expect(Html).toContain('playsinline autoplay muted loop');
        expect(Html).not.toContain(' controls');
    });
    it('keeps source warnings and Both links in every chrome mode without a content-only header', () => {
        for (const EmbedChrome of ['content-only', 'minimal', 'full'] as const) {
            const { Html } = RenderArtifactModel({ ...doc, Audience: 'Both', UnverifiedSnapshot: true, EmbedChrome,
                ExplorerArtifactUrl: 'https://explorer.example.org/app' });
            expect(Html).toContain('Unverified snapshot');
            expect(Html).toContain('Open in MemberJunction');
            expect(Html.includes('<header')).toBe(EmbedChrome !== 'content-only');
            expect(Html.includes('Private &lt;label&gt;')).toBe(EmbedChrome !== 'content-only');
            expect(Html.includes('2026-01-01')).toBe(EmbedChrome === 'full');
        }
    });
    it('does not leak data, labels or IDs on a missing, invalid or withdrawn snapshot', () => {
        const missing = RenderArtifactModel(null);
        expect(missing.Html).toContain('This embedded content is currently unavailable.');
        expect(RenderArtifactModel({ ...doc, Verified: false })).toEqual(missing);
        expect(RenderArtifactModel({ ...doc, Withdrawn: true })).toEqual(missing);
        expect(RenderArtifactModel({ ...approved, Kind: 'Video', Media: image })).toEqual(missing);
        expect(RenderArtifactModel({ ...approved, Kind: 'Audio', Media: { ...image, Kind: 'Audio', ContentType: 'audio/mp3" onload="x' } })).toEqual(missing);
    });
    it('renders just a safe link for an authenticated model even if the host accidentally attaches content', () => {
        const privateModel = { ...doc, Audience: 'Authenticated' as const, ExplorerArtifactUrl: 'https://explorer.example.org/app' };
        const { Html } = RenderArtifactModel(privateModel);
        expect(Html).toMatch(/^<a [^>]+>Open in MemberJunction<\/a>$/);
        expect(Html).not.toMatch(/Private|label|secret|Important|2026/);
        expect(RenderArtifactModel({ ...privateModel, ExplorerArtifactUrl: 'javascript:alert(1)' })).toEqual(RenderArtifactModel(null));
    });
});
