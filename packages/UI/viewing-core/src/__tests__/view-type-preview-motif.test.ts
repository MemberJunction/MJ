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

  it('P2: enforces strict single-root XML by dropping trailing markup after </svg> or self-closing <svg/>', () => {
    // Trailing sibling after closing </svg>
    expect(SanitizePreviewSvg('<svg viewBox="0 0 10 10"></svg><rect width="1"/>')).toBe(
      '<svg viewBox="0 0 10 10"></svg>'
    );

    // Trailing sibling after self-closing <svg/>
    expect(SanitizePreviewSvg('<svg viewBox="0 0 10 10"/><path d="M0 0"/>')).toBe(
      '<svg viewBox="0 0 10 10"/>'
    );

    // Second root <svg> after first closes
    expect(SanitizePreviewSvg('<svg viewBox="0 0 10 10"><rect x="1" y="1" width="2" height="2"/></svg><svg><circle cx="1" cy="1" r="1"/></svg>')).toBe(
      '<svg viewBox="0 0 10 10"><rect x="1" y="1" width="2" height="2"/></svg>'
    );
  });

  it('P2: deduplicates repeated attributes per element keeping only the first valid occurrence', () => {
    const dupes =
      '<svg viewBox="0 0 10 10" viewbox="0 0 20 20"><rect x="1" x="2" X="3" fill="#ff0000" fill="var(--mj-brand-primary)" fill="var(--mj-status-success)"/></svg>';
    const sanitized = SanitizePreviewSvg(dupes);
    expect(sanitized).toBe(
      '<svg viewBox="0 0 10 10"><rect x="1" fill="var(--mj-brand-primary)"/></svg>'
    );
  });

  it('strips comments, CDATA, DOCTYPE, and PIs in linear O(N) time without ReDoS on repeated unclosed <!-- prefixes', () => {
    const repeatedUnclosed = '<!--'.repeat(20_000) + '<svg viewBox="0 0 10 10"><rect x="1" y="1" width="2" height="2"/></svg>';
    const start = performance.now();
    const outUnclosed = SanitizePreviewSvg(repeatedUnclosed);
    const elapsedUnclosed = performance.now() - start;
    expect(outUnclosed).toBe('<svg viewBox="0 0 10 10"><rect x="1" y="1" width="2" height="2"/></svg>');
    expect(elapsedUnclosed).toBeLessThan(250);

    const repeatedClosed =
      '<?xml version="1.0"?><!doctype svg>' +
      '<!--'.repeat(20_000) +
      '-->' +
      '<svg viewBox="0 0 10 10"><![cdata[ignored]]><rect x="2" y="2" width="4" height="4"/></svg>';
    const start2 = performance.now();
    const outClosed = SanitizePreviewSvg(repeatedClosed);
    const elapsedClosed = performance.now() - start2;
    expect(outClosed).toBe('<svg viewBox="0 0 10 10"><rect x="2" y="2" width="4" height="4"/></svg>');
    expect(elapsedClosed).toBeLessThan(250);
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

  it('completes in linear O(N) time on ReDoS inputs (<A + 50k tabs and <svg + 50k colons)', () => {
    const startMs = Date.now();
    const tabFloodA = '<' + '\t'.repeat(50_000);
    const tabFloodB = '<A' + '\t'.repeat(50_000);
    const colonFlood = `<svg ${':'.repeat(50_000)} viewBox="0 0 160 56"><rect x="1" y="2" width="10" height="10" fill="var(--mj-brand-primary)"/></svg>`;

    expect(SanitizePreviewSvg(tabFloodA)).toBe('');
    expect(SanitizePreviewSvg(tabFloodB)).toBe('');
    const sanitizedColon = SanitizePreviewSvg(colonFlood);
    expect(sanitizedColon).toContain('viewBox="0 0 160 56"');
    expect(sanitizedColon).toContain('<rect');
    expect(Date.now() - startMs).toBeLessThan(250);
  });
});
