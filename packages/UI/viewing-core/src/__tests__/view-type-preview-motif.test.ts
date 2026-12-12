import { describe, it, expect } from 'vitest';
import {
  FALLBACK_VIEW_TYPE_PREVIEW_SVG,
  ParseViewTypeConfiguration,
  ResolveViewTypePreviewMotif,
  SanitizePreviewSvg,
  type ViewTypeConfiguration,
} from '../utils/view-type-preview-motif.util.js';

describe('SanitizePreviewSvg', () => {
  it('preserves safe tokenized geometric SVG markup', () => {
    const svg =
      '<svg viewBox="0 0 160 56" fill="none"><rect x="10" y="10" width="40" height="20" rx="4" fill="var(--mj-brand-primary)" fill-opacity="0.5"/><circle cx="80" cy="28" r="10" stroke="var(--mj-status-success)" stroke-width="2"/></svg>';
    const sanitized = SanitizePreviewSvg(svg);
    expect(sanitized).toContain('<svg viewBox="0 0 160 56" fill="none">');
    expect(sanitized).toContain('fill="var(--mj-brand-primary)"');
    expect(sanitized).toContain('stroke="var(--mj-status-success)"');
  });

  it('strips <script>, <foreignObject>, <image>, event handlers, href, javascript:, and external url()', () => {
    const hostile =
      '<svg viewBox="0 0 160 56" onload="alert(1)"><script>alert(2)</script><foreignObject><div onclick="alert(3)">x</div></foreignObject><image href="https://evil.test/x.png"/><a xlink:href="javascript:alert(4)"><circle cx="1" cy="1" r="1"/></a><rect x="4" y="4" width="10" height="10" onclick="alert(5)" fill="url(https://evil.test/g)" stroke="var(--mj-brand-primary)"/></svg>';
    const sanitized = SanitizePreviewSvg(hostile);
    expect(sanitized).not.toContain('script');
    expect(sanitized).not.toContain('alert');
    expect(sanitized).not.toContain('foreignObject');
    expect(sanitized).not.toContain('image');
    expect(sanitized).not.toContain('<a');
    expect(sanitized).not.toContain('<circle');
    expect(sanitized).not.toContain('onload');
    expect(sanitized).not.toContain('onclick');
    expect(sanitized).not.toContain('href');
    expect(sanitized).not.toContain('javascript');
    expect(sanitized).not.toContain('evil.test');
    expect(sanitized).toContain('stroke="var(--mj-brand-primary)"');
  });

  it('rejects hardcoded hex/rgb fill colors and arbitrary style attributes', () => {
    const svg =
      '<svg viewBox="0 0 160 56"><rect x="1" y="1" width="10" height="10" fill="#ff0000" stroke="rgb(0,0,0)" style="background:url(javascript:alert(1))"/></svg>';
    const sanitized = SanitizePreviewSvg(svg);
    expect(sanitized).not.toContain('#ff0000');
    expect(sanitized).not.toContain('rgb(');
    expect(sanitized).not.toContain('style=');
  });

  it('returns empty string when input lacks a root <svg>', () => {
    expect(SanitizePreviewSvg('<div onclick="alert(1)">nope</div>')).toBe('');
    expect(SanitizePreviewSvg(null)).toBe('');
  });
});

describe('ResolveViewTypePreviewMotif', () => {
  const chartConfig: ViewTypeConfiguration = {
    DefaultPreviewSvg:
      '<svg viewBox="0 0 160 56" fill="none"><rect x="20" y="10" width="20" height="36" fill="var(--mj-brand-primary)"/></svg>',
    PreviewMotifs: [
      {
        MatchField: 'chartType',
        MatchValue: 'donut',
        SubtypeLabel: 'Donut',
        PreviewSvg:
          '<svg viewBox="0 0 160 56" fill="none"><circle cx="80" cy="28" r="18" stroke="var(--mj-brand-primary)" stroke-width="8"/></svg>',
      },
      {
        MatchField: 'chartType',
        MatchValue: 'combo',
        SubtypeLabel: 'Combo',
        PreviewSvg:
          '<svg viewBox="0 0 160 56" fill="none"><polyline points="20,40 80,20 140,12" stroke="var(--mj-status-warning)" stroke-width="2"/></svg>',
      },
      {
        MatchField: 'chartType',
        MatchValue: 'scatter',
        SubtypeLabel: 'Scatter',
        PreviewSvg:
          '<svg viewBox="0 0 160 56" fill="none"><circle cx="40" cy="30" r="3" fill="var(--mj-status-success)"/></svg>',
      },
    ],
  };

  it('matches subtype motifs case-insensitively and appends SubtypeLabel to BadgeLabel', () => {
    const donut = ResolveViewTypePreviewMotif('Chart', 'Chart', chartConfig, { chartType: 'DONUT' });
    expect(donut.BadgeLabel).toBe('Chart · Donut');
    expect(donut.SubtypeLabel).toBe('Donut');
    expect(donut.PreviewSvg).toContain('<circle');

    const combo = ResolveViewTypePreviewMotif('Chart', 'Chart', chartConfig, { chartType: 'combo' });
    expect(combo.BadgeLabel).toBe('Chart · Combo');
    expect(combo.PreviewSvg).toContain('<polyline');

    const scatter = ResolveViewTypePreviewMotif('Chart', 'Chart', chartConfig, { ChartType: 'scatter' });
    expect(scatter.BadgeLabel).toBe('Chart · Scatter');
    expect(scatter.PreviewSvg).toContain('var(--mj-status-success)');
  });

  it('falls back to DefaultPreviewSvg when no subtype rule matches', () => {
    const bar = ResolveViewTypePreviewMotif('Chart', 'Chart', chartConfig, { chartType: 'bar' });
    expect(bar.BadgeLabel).toBe('Chart');
    expect(bar.SubtypeLabel).toBeUndefined();
    expect(bar.PreviewSvg).toContain('<rect');
  });

  it('renders custom third-party ViewTypes directly from JSON string Configuration with zero hardcoded view types', () => {
    const customConfigJson = JSON.stringify({
      DefaultPreviewSvg:
        '<svg viewBox="0 0 160 56" fill="none"><polygon points="80,6 140,50 20,50" fill="var(--mj-status-info)"/></svg>',
    });
    const custom = ResolveViewTypePreviewMotif('SankeyFlow', 'Sankey Flow', customConfigJson, null);
    expect(custom.BadgeLabel).toBe('Sankey Flow');
    expect(custom.PreviewSvg).toContain('<polygon');
    expect(ParseViewTypeConfiguration(customConfigJson)?.DefaultPreviewSvg).toContain('polygon');
  });

  it('falls back safely to FALLBACK_VIEW_TYPE_PREVIEW_SVG if metadata SVG is malicious or missing', () => {
    const hostileConfig: ViewTypeConfiguration = {
      DefaultPreviewSvg: '<script>alert(1)</script>',
    };
    const result = ResolveViewTypePreviewMotif('Custom', 'Custom', hostileConfig, null);
    expect(result.PreviewSvg).toBe(FALLBACK_VIEW_TYPE_PREVIEW_SVG);
  });
});
